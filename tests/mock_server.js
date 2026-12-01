'use strict';
// 시험용 가짜 게임 서버 — 실제 서버(card_duel_server2)의 API 규칙을 따라 만든 것 (봇·시나리오를 서버 없이 시험하려고).
//  ⚠ 실제 서버가 아니다. 실제 서버와 다른 점이 있을 수 있으니 시연 전에는 반드시 실제 서버로 확인할 것.
//  같은 규칙: 쿠키 세션 · Origin/JSON 검사(403/415) · 가입 제한(IP당 1시간 10번 → 429) · 지갑 rev(409) · 팩 개봉 트랜잭션 ·
//            덱 보유 검사 · 제작/분해 · 퀘스트 보고(rev) · 유저 대전(웹소켓 받기 + POST 행동, seq 409, 멀리건, 연결 끊김/복귀 알림, 연결 4개 제한)
// 사용: node tests\mock_server.js [포트=3000]
const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const { E } = require('../sim/env.js');
const R = require('../sim/rules.js');

function createMock({ signupLimit = 10, turnMs = 60000, reconnectMs = 60000, log = () => {} } = {}) {
  const users = new Map(), byId = new Map(), sessions = new Map(), signups = new Map();
  const tickets = new Map(), reported = new Set();   // 게임 서버 v179: AI 판 번호 · 퀘스트에 쓴 판
  let nextId = 1;
  const S = id => byId.get(id);
  const walletOut = w => ({ gold: w.gold, pool: w.pool, poolDay: w.poolDay, bet: w.bet, rev: w.rev });
  function newUser(username, nickname, pw) {
    const id = nextId++, col = {};
    E.defaultDeckList().forEach(n => { col[n] = Math.min(2, (col[n] || 0) + 1); });
    R.POOLS['일반'].filter((c, i) => i % 2 === 0).forEach(c => { if (!col[c.name]) col[c.name] = 1; });
    const u = { id, username, nickname, pw, wallet: { gold: R.ECON.START_GOLD, pool: 100, poolDay: '2000-01-01', bet: 0, rev: 1 }, collection: col, deck: null, dust: 0, pity: { sinceEpic: 0, sinceLegend: 0 }, opened: 0 };
    users.set(username.toLowerCase(), u); byId.set(id, u); return u;
  }
  const deckProblem = (list, col) => E.validateDeckList(list) || (Object.entries(list.reduce((m, n) => (m[n] = (m[n] || 0) + 1, m), {})).some(([n, k]) => (col[n] || 0) < k) ? '보유하지 않은 카드가 있어요.' : null);

  // ---------------- 유저 대전 ----------------
  const pu = new Map(), matches = new Map(); let queue = [];
  const P = uid => { let x = pu.get(uid); if (!x) pu.set(uid, x = { uid, conns: new Set(), matchId: null, queued: false }); return x; };
  const send = (x, m) => { for (const c of [...x.conns]) { try { c.send(m); } catch (_) {} } };
  const statusMsg = x => ({ t: 'status', state: x.matchId ? 'match' : x.queued ? 'queue' : 'idle', mode: 'normal', waiting: queue.length, winGold: R.PVP.WIN_GOLD });
  function matchMsg(m, seat, extra = {}) {
    const st = m.state, now = Date.now(), opp = 1 - seat;
    return { t: 'match', matchId: m.id, seat, phase: m.over ? 'over' : m.phase, seq: m.seq, opp: { name: S(m.uids[opp]).nickname, online: m.offline[opp] == null },
      mulligan: { done: m.mull[seat], oppDone: m.mull[opp], startIds: m.mull[seat] ? [] : (st.seats[seat].startIds || []), remainMs: 30000 }, introMs: 0,
      turnMs, remainMs: m.phase === 'play' && !m.over ? Math.max(0, m.deadline - now) : 0, turnSeat: st.turn, deck: m.decks[seat], view: E.viewFor(st, seat), events: [], ...extra };
  }
  const broadcast = (m, extra) => m.uids.forEach((uid, seat) => send(P(uid), matchMsg(m, seat, typeof extra === 'function' ? extra(seat) : extra)));
  function startMatch(a, b) {
    const decks = [a, b].map(uid => { const u = S(uid); return u.deck && !deckProblem(u.deck, u.collection) ? u.deck : E.defaultDeckList(); });
    const state = E.newGame(Math.random, { decks, heroPowers: [E.randomHeroPower(), E.randomHeroPower()] });
    const m = { id: crypto.randomBytes(8).toString('hex'), uids: [a, b], state, decks, seq: 0, phase: 'mulligan', over: false, mull: [0, 1].map(s => !(state.seats[s].startIds || []).length), deadline: 0, offline: [null, null] };
    matches.set(m.id, m); [a, b].forEach(uid => { const x = P(uid); x.matchId = m.id; x.queued = false; });
    if (m.mull[0] && m.mull[1]) begin(m); else broadcast(m);
    log('판 시작', m.id);
  }
  function begin(m) { m.phase = 'play'; m.deadline = Date.now() + turnMs; broadcast(m); }
  function pump() { while (queue.length >= 2) { const a = queue.shift(), b = queue.shift(); startMatch(a, b); } }
  function finish(m, winnerSeat, reason) {
    m.over = true; m.phase = 'over';
    if (winnerSeat !== null) { const w = S(m.uids[winnerSeat]).wallet; w.gold += R.PVP.WIN_GOLD; w.rev++; }
    m.uids.forEach((uid, seat) => { const x = P(uid); x.matchId = null; send(x, matchMsg(m, seat, { result: { youWon: winnerSeat === seat, draw: winnerSeat === null, reward: winnerSeat === seat ? R.PVP.WIN_GOLD : 0, reason } })); send(x, statusMsg(x)); });
    matches.delete(m.id);
  }
  function presence(m, toSeat) { const off = m.offline[1 - toSeat]; send(P(m.uids[toSeat]), { t: 'presence', matchId: m.id, oppOnline: off == null, oppOfflineMs: off == null ? 0 : Date.now() - off, reconnectMs }); }
  function connect(uid, conn) {
    const x = P(uid);
    while (x.conns.size >= 4) { const old = x.conns.values().next().value; x.conns.delete(old); old.kick(); }
    x.conns.add(conn); conn.send(statusMsg(x));
    const m = x.matchId && matches.get(x.matchId);
    if (m) { const seat = m.uids.indexOf(uid); if (m.offline[seat] != null) { m.offline[seat] = null; presence(m, 1 - seat); } conn.send(matchMsg(m, seat)); }
  }
  function disconnect(uid, conn) {
    const x = P(uid); if (!x.conns.delete(conn) || x.conns.size) return;
    const m = x.matchId && matches.get(x.matchId);
    if (m) { const seat = m.uids.indexOf(uid); m.offline[seat] = Date.now(); presence(m, 1 - seat); }
    if (x.queued) { x.queued = false; queue = queue.filter(q => q !== uid); }
  }
  const timer = setInterval(() => {
    const now = Date.now();
    for (const m of [...matches.values()]) {
      const gone = [0, 1].filter(s => m.offline[s] != null && now - m.offline[s] > reconnectMs);
      if (gone.length) { finish(m, gone.length === 2 ? null : 1 - gone[0], 'disconnect'); continue; }
      if (m.phase === 'play' && now > m.deadline) {                                     // 시간 초과: 턴 넘김, 연속 3번이면 패배 (실제 서버 MAX_TIMEOUTS)
        const seat = m.state.turn; m.timeouts = m.timeouts || [0, 0]; m.timeouts[seat]++;
        if (m.timeouts[seat] >= 3) { finish(m, 1 - seat, 'timeout'); continue; }
        const r = E.apply(m.state, { type: 'END_TURN' }, seat); if (r.ok) { m.state = r.state; m.seq++; m.deadline = now + turnMs; broadcast(m, { timeoutSeat: seat }); }
      }
    }
  }, 200); timer.unref();

  // ---------------- HTTP ----------------
  const J = (res, code, obj, cookie) => { res.writeHead(code, { 'Content-Type': 'application/json', ...(cookie ? { 'Set-Cookie': cookie } : {}) }); res.end(JSON.stringify(obj)); };
  const who = req => { const m = /(?:^|;\s*)sid=([^;]+)/.exec(req.headers.cookie || ''); return m ? sessions.get(m[1]) : null; };
  const login = id => { const t = crypto.randomBytes(16).toString('hex'); sessions.set(t, id); return `sid=${t}; HttpOnly; SameSite=Lax; Path=/`; };
  const server = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; }); req.on('end', () => {
      try { route(req, res, raw); } catch (e) { J(res, 500, { error: e.message }); }
    });
  });
  function route(req, res, raw) {
    const url = new URL(req.url, 'http://x'), p = url.pathname, M = req.method;
    if (M !== 'GET') {
      const o = req.headers.origin; if (o && new URL(o).host !== req.headers.host) return J(res, 403, { error: '허용되지 않은 요청이에요.' });
      if (!/application\/json/.test(req.headers['content-type'] || '')) return J(res, 415, { error: 'JSON 요청만 받아요.' });
    }
    let b = {}; try { b = raw ? JSON.parse(raw) : {}; } catch (_) { return J(res, 400, { error: '잘못된 JSON' }); }
    if (p === '/api/health') return J(res, 200, { ok: true });
    if (p === '/api/signup' && M === 'POST') {
      const ip = req.socket.remoteAddress, hits = (signups.get(ip) || []).filter(t => Date.now() - t < 3600e3);
      if (!/^[A-Za-z0-9_가-힣]{3,16}$/.test(b.username || '') || (b.password || '').length < 8) return J(res, 400, { error: '형식' });
      if (!/^[A-Za-z0-9_가-힣]{2,12}$/.test(b.nickname || '')) return J(res, 400, { error: '닉네임' });
      if (hits.length >= signupLimit) return J(res, 429, { error: '가입 시도가 너무 많아요.' });
      hits.push(Date.now()); signups.set(ip, hits);
      if (users.has(b.username.toLowerCase()) || [...users.values()].some(u => u.nickname === b.nickname)) return J(res, 409, { error: '이미 사용 중' });
      const u = newUser(b.username, b.nickname, b.password); return J(res, 201, { user: { id: u.id, username: u.username, nickname: u.nickname } }, login(u.id));
    }
    if (p === '/api/login' && M === 'POST') { const u = users.get(String(b.username || '').toLowerCase()); if (!u || u.pw !== b.password) return J(res, 401, { error: '아이디 또는 비밀번호' }); return J(res, 200, { user: { id: u.id } }, login(u.id)); }
    const uid = who(req), u = uid && S(uid);
    if (!u) return J(res, 401, { error: '로그인이 필요해요.' });
    const w = u.wallet;
    if (p === '/api/me') return J(res, 200, { user: { id: u.id, username: u.username, name: u.nickname } });
    if (p === '/api/save') return J(res, 200, { wallet: walletOut(w), deck: u.deck && !deckProblem(u.deck, u.collection) ? u.deck : null, collection: u.collection, adventure: { cleared: {} } });
    if (p === '/api/wallet' && M === 'PUT') return J(res, 200, { wallet: walletOut(w), ignored: true });   // 게임 서버 v179: 골드는 서버가 계산 (보낸 값 무시)
    // 게임 서버 v179 판 번호: 시작할 때 배팅금을 빼고 특성을 뽑고, 끝날 때 서버가 정산
    if (p === '/api/ai/start' && M === 'POST') {
      for (const t of tickets.values()) if (t.uid === uid && t.status === 'open') { t.status = 'void'; w.bet = 0; }
      const id = require('crypto').randomBytes(12).toString('hex'), t = { id, uid, status: 'open', kind: b.mode === 'bet' ? 'bet' : 'normal', bet: 0, tier: 0, pool: w.pool, cheats: [] };
      const out = { ok: true, id };
      if (b.mode === 'bet') {
        if (!Number.isInteger(b.bet) || b.bet < 1 || b.bet > w.gold) return J(res, 400, { error: '금액', wallet: walletOut(w) });
        const roll = R.rollBetCheats(b.tier, b.difficulty === 'hard' ? 'hard' : 'mid'); t.bet = b.bet; t.tier = b.tier; t.cheats = roll.list.map(c => c.id);
        w.gold -= b.bet; w.bet = b.bet; w.rev++; out.roll = roll;
      } else out.pool = Math.round(w.pool);
      tickets.set(id, t); return J(res, 200, { ...out, wallet: walletOut(w) });
    }
    if (p === '/api/ai/finish' && M === 'POST') {
      const t = tickets.get(b.id); if (!t || t.uid !== uid) return J(res, 404, { error: '없는 판' });
      if (t.status !== 'open') return J(res, 409, { error: '이미 끝난 판', wallet: walletOut(w) });
      const result = b.winner === 'me' ? 1 : b.winner === 'opp' ? 0 : 0.5; let payout = 0;
      if (t.kind === 'bet') { payout = R.betPayout(t.bet, t.tier, result); w.bet = 0; }
      else if (result === 1) { payout = Math.round(R.clampPool(w.pool)); w.pool = R.clampPool(w.pool * R.ECON.POOL_UP); }
      else if (result === 0) w.pool = R.clampPool(w.pool * R.ECON.POOL_DOWN);
      w.gold += payout; w.rev++; t.status = 'done'; t.winner = b.winner;
      return J(res, 200, { ok: true, summary: { payout }, wallet: walletOut(w) });
    }
    if (p === '/api/deck' && M === 'PUT') { const bad = deckProblem(b.deck || [], u.collection); if (bad) return J(res, 400, { error: bad }); u.deck = b.deck.slice(); return J(res, 200, { ok: true }); }
    if (p === '/api/decks' && M === 'GET') return J(res, 200, { max: 10, active: 1, slots: [{ slot: 1, name: '내 덱', deck: u.deck || E.defaultDeckList() }] });
    if (p === '/api/shop' && M === 'GET') return J(res, 200, { price: R.SHOP.PACK_PRICE, packSize: R.SHOP.PACK_SIZE, pity: { ...u.pity }, opened: u.opened, history: [] });
    if (p === '/api/shop/open' && M === 'POST') {
      const count = b.count; if (!Number.isInteger(count) || count < 1 || count > 10) return J(res, 400, { error: '1~10팩' });
      if (!Number.isInteger(b.rev)) return J(res, 400, { error: '잘못된 요청' });
      if (b.rev !== w.rev) return J(res, 409, { error: '다른 기기에서 먼저 저장되었어요.', wallet: walletOut(w) });
      const cost = R.SHOP.PACK_PRICE * count; if (w.gold < cost) return J(res, 400, { error: '골드가 부족해요.', wallet: walletOut(w) });
      const packs = []; for (let i = 0; i < count; i++) { const r = R.rollPack(Math.random, u.pity); u.pity = r.pity; r.cards.forEach(c => { c.dup = (u.collection[c.name] || 0) >= 2; u.collection[c.name] = (u.collection[c.name] || 0) + 1; }); packs.push({ cards: r.cards, refund: 0 }); }
      w.gold -= cost; w.rev++; u.opened += count;
      return J(res, 200, { packs, spent: cost, refund: 0, wallet: walletOut(w), collection: u.collection, pity: u.pity, opened: u.opened });
    }
    if (p === '/api/progress') return J(res, 200, { dust: u.dust, quests: { list: [] } });
    if (p === '/api/craft' && M === 'POST') {
      const c = E.CARD_POOL.find(x => x.name === b.name); if (!c || !R.craftable(c)) return J(res, 400, { error: '만들 수 없는 카드' });
      if ((u.collection[c.name] || 0) >= 2) return J(res, 400, { error: '이미 2장' });
      const cost = R.PROGRESS.CRAFT[c.rarity]; if (u.dust < cost) return J(res, 400, { error: '가루가 부족해요.' });
      u.dust -= cost; u.collection[c.name] = (u.collection[c.name] || 0) + 1; return J(res, 200, { ok: true, dust: u.dust, collection: u.collection });
    }
    if (p === '/api/disenchant-extra' && M === 'POST') {
      let gain = 0, count = 0; for (const [n, k] of Object.entries(u.collection)) if (k > 2) { const c = E.CARD_POOL.find(x => x.name === n); gain += (k - 2) * R.PROGRESS.DISENCHANT[c.rarity]; count += k - 2; u.collection[n] = 2; }
      if (!count) return J(res, 400, { error: '남는 카드가 없어요.' });
      u.dust += gain; return J(res, 200, { ok: true, gain, count, dust: u.dust, collection: u.collection });
    }
    if (p === '/api/quests/report' && M === 'POST') {
      if (!/^(ai|pvp):/.test(String(b.ref || ''))) return J(res, 400, { error: '판 번호가 없어요.' });   // 게임 서버 v179
      if (reported.has(uid + b.ref)) return J(res, 409, { error: '이미 기록한 판' }); reported.add(uid + b.ref);
      if (b.rev !== w.rev) return J(res, 409, { error: '다른 기기', wallet: walletOut(w) }); return J(res, 200, { ok: true, completed: [], gold: 0, wallet: walletOut(w) }); }
    if (p === '/api/pvp/status') return J(res, 200, { state: statusMsg(P(uid)).state });
    if (p === '/api/pvp/queue' && M === 'POST') { const x = P(uid); if (!x.conns.size) return J(res, 400, { ok: false, error: '서버와 연결되어 있지 않아요.' }); if (x.matchId) return J(res, 400, { ok: false, error: '이미 대전 중' }); if (!x.queued) { x.queued = true; queue.push(uid); } pump(); return J(res, 200, { ok: true }); }
    if (p === '/api/pvp/cancel' && M === 'POST') { const x = P(uid); if (!x.queued) return J(res, 400, { ok: false }); x.queued = false; queue = queue.filter(q => q !== uid); send(x, statusMsg(x)); return J(res, 200, { ok: true }); }
    const m = P(uid).matchId && matches.get(P(uid).matchId);
    if (p === '/api/pvp/mulligan' && M === 'POST') {
      if (!m || m.id !== b.matchId) return J(res, 400, { ok: false, error: '진행 중인 판이 없어요.' });
      const seat = m.uids.indexOf(uid); if (m.phase !== 'mulligan' || m.mull[seat]) return J(res, 400, { ok: false, error: '멀리건 아님' });
      E.mulliganHand(m.state, seat, Array.isArray(b.ids) ? b.ids : []); m.mull[seat] = true;
      if (m.mull[0] && m.mull[1]) begin(m); else broadcast(m);
      return J(res, 200, { ok: true, hand: E.viewFor(m.state, seat).me.hand });
    }
    if (p === '/api/pvp/action' && M === 'POST') {
      if (!m || m.id !== b.matchId) return J(res, 400, { ok: false, error: '진행 중인 판이 없어요.' });
      const seat = m.uids.indexOf(uid), a = b.action || {};
      if (a.type === 'SURRENDER') { finish(m, 1 - seat, 'surrender'); return J(res, 200, { ok: true }); }
      if (m.phase !== 'play') return J(res, 400, { ok: false, error: '아직 멀리건 중이에요.' });
      if (b.seq !== m.seq) return J(res, 409, { ok: false, stale: true, error: '화면이 최신이 아니에요.' });
      const r = E.apply(m.state, a, seat); if (!r.ok) return J(res, 400, { ok: false, error: r.error });
      m.state = r.state; m.seq++; m.deadline = Date.now() + turnMs; if (m.timeouts) m.timeouts[seat] = 0;
      if (m.state.over) finish(m, m.state.winner, 'normal'); else broadcast(m);
      return J(res, 200, { ok: true });
    }
    return J(res, 404, { error: '없는 API예요.' });
  }
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    if (new URL(req.url, 'http://x').pathname !== '/api/pvp/ws') return socket.destroy();
    const o = req.headers.origin; if (o && new URL(o).host !== req.headers.host) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
    const uid = who(req); if (!uid) { socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n'); return socket.destroy(); }
    wss.handleUpgrade(req, socket, head, ws => {
      let closed = false;
      const conn = { send(obj) { if (closed || ws.readyState !== 1) throw new Error('closed'); ws.send(JSON.stringify(obj)); }, kick() { try { ws.send(JSON.stringify({ t: 'replaced' })); } catch (_) {} closed = true; try { ws.close(4000); } catch (_) {} } };
      ws.on('close', () => { closed = true; disconnect(uid, conn); }); ws.on('error', () => {});
      connect(uid, conn);
    });
  });
  return { server, users, matches, listen: port => new Promise(r => server.listen(port, () => r(server.address().port))), close: () => { clearInterval(timer); for (const c of wss.clients) c.terminate(); server.close(); } };
}

module.exports = { createMock };
if (require.main === module) { const m = createMock({ log: (...a) => console.log(...a) }); m.listen(+(process.argv[2] || 3000)).then(p => console.log(`가짜 서버: http://localhost:${p}`)); }
