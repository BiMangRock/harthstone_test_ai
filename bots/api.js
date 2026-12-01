'use strict';
// localhost → 127.0.0.1 (게임 서버는 기본으로 IPv4 127.0.0.1 에서만 열리는데, Node 는 localhost 를 IPv6 ::1 로 먼저 찾기도 한다)
const normBase = b => String(b).trim().replace(/\/$/, '').replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1');
// 게임 서버 API 클라이언트 (card_duel_server2 기준). 봇 한 명 = 클라이언트 한 개 (쿠키 세션 따로).
//  - 상태를 바꾸는 요청은 JSON + 같은 Origin 이어야 한다 (서버 auth.js 의 CSRF 검사).
//  - 지갑(rev): 골드를 바꾸는 요청(팩·퀘스트 보고)은 최신 rev 를 같이 보낸다. 409 면 다른 곳이 먼저 바꾼 것.
//  - 게임 서버 v179: 골드는 서버가 계산한다. AI 대전 · 배팅은 aiStart(판 번호) → aiFinish 로 알리고, 퀘스트는 그 판 번호(ref)로 보고한다.
//    PUT /api/wallet 은 보낸 값을 무시한다 (putWallet 은 예전 서버 호환용으로만 남김)
//  - 모든 요청의 응답 시간·상태 코드를 metrics 로 보낸다 (대시보드).
// 쓰는 API: signup · login · me · save · deck · decks · shop · shop/open · progress · craft · disenchant-extra
//           ai/start · ai/finish · quests/report · admin/stats · admin/bots · pvp/ws(웹소켓) · pvp/queue · pvp/cancel · pvp/mulligan · pvp/action · pvp/status
const { EventEmitter } = require('node:events');

class Api extends EventEmitter {
  constructor(base, { metrics, name } = {}) {
    super();
    this.base = normBase(base); this.host = new URL(this.base).host; this.origin = new URL(this.base).origin;
    this.cookie = ''; this.metrics = metrics; this.name = name || '';
    this.rev = null; this.wallet = null;
  }
  async call(method, url, body, { quiet, headers } = {}) {
    const t0 = performance.now();
    let res, data, status = 0;
    try {
      res = await fetch(this.base + url, {
        method, headers: { 'Content-Type': 'application/json', Origin: this.origin, ...(this.cookie ? { cookie: this.cookie } : {}), ...(headers || {}) },
        body: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body),
      });
      status = res.status;
      const sc = res.headers.get('set-cookie'); if (sc) { const m = /(^|,\s*)([^=;,\s]+=[^;]*)/.exec(sc); if (m) this.cookie = m[2]; }
      data = await res.json().catch(() => ({}));
    } catch (e) { data = { error: `게임 서버에 연결할 수 없음 (${this.base}) — 서버가 켜져 있는지 확인: ${(e.cause && e.cause.code) || e.message}` }; }
    const ms = performance.now() - t0;
    const key = method + ' ' + url.replace(/\/\d+(?=\/|$)/g, '/:n').replace(/\?.*$/, '');
    if (this.metrics) this.metrics.request(key, status, ms, this.name);
    if (data && data.wallet && Number.isInteger(data.wallet.rev)) { this.wallet = data.wallet; this.rev = data.wallet.rev; }
    const out = { ok: status >= 200 && status < 300, status, data: data || {}, ms };
    if (!out.ok && !quiet) this.emit('fail', { method, url, status, error: out.data.error });
    return out;
  }
  get(u, o) { return this.call('GET', u, undefined, o); }
  post(u, b, o) { return this.call('POST', u, b, o); }
  put(u, b, o) { return this.call('PUT', u, b, o); }

  // ---- 계정 ----
  signup(username, nickname, password) { return this.post('/api/signup', { username, nickname, password }); }
  login(username, password) { return this.post('/api/login', { username, password }); }
  me() { return this.get('/api/me', { quiet: true }); }
  // ---- 저장 ----
  async save() { const r = await this.get('/api/save'); if (r.ok && r.data.wallet) { this.wallet = r.data.wallet; this.rev = r.data.wallet.rev; } return r; }
  putWallet(w) { return this.put('/api/wallet', { gold: w.gold, pool: w.pool, poolDay: w.poolDay, bet: w.bet, rev: this.rev }); }
  putDeck(deck) { return this.put('/api/deck', { deck }); }
  decks() { return this.get('/api/decks'); }
  newDeckSlot(name, deck, heroPower = '') { return this.post('/api/decks', { name, deck, heroPower }); }
  updateDeckSlot(slot, deck, name) { return this.put(`/api/decks/${slot}`, name ? { deck, name } : { deck }); }
  activateDeck(slot) { return this.post(`/api/decks/${slot}/activate`); }
  // ---- 상점·제작 ----
  shop() { return this.get('/api/shop'); }
  openPacks(count) { return this.post('/api/shop/open', { count, rev: this.rev }); }
  progress() { return this.get('/api/progress'); }
  craft(name) { return this.post('/api/craft', { name }); }
  disenchantExtra() { return this.post('/api/disenchant-extra'); }
  ranking() { return this.get('/api/pvp/ranking'); }                       // { me: 내 랭크전 등급 }
  reportGame(stats, beaten = [], ref) { return this.post('/api/quests/report', { stats, rev: this.rev, beaten, ref }); }   // ref = 'ai:<판 번호>' | 'pvp:<판 번호>'
  // ---- AI 대전 · 배팅 (v179 서버가 정산) ----
  //  opts: {difficulty:'normal2'|'hard'…, mode:'normal'|'bet', bet, tier}. 응답 data: {id, roll?:{mods, list}, pool?, wallet}
  aiStart(opts) { return this.post('/api/ai/start', opts); }
  //  winner 'me'|'opp'|'draw'. 이긴 판이 너무 빨리 끝났으면 서버가 425 {waitMs} → 그만큼 기다렸다가 다시 보낸다 (연결 오류 · 5xx 도 몇 번 다시)
  async aiFinish(id, winner, { stop } = {}) {
    let r;
    for (let i = 0; i < 40; i++) {
      r = await this.post('/api/ai/finish', { id, winner }, { quiet: true });
      if (r.status === 425) { if (stop && stop()) return r; await new Promise(z => setTimeout(z, Math.min(120000, (r.data.waitMs || 2000) + 200))); continue; }
      if (r.status === 0 || r.status >= 500 || r.status === 429) { await new Promise(z => setTimeout(z, 2000)); continue; }
      break;
    }
    if (!r.ok) this.emit('fail', { method: 'POST', url: '/api/ai/finish', status: r.status, error: r.data.error });
    return r;
  }
  // ---- 운영 (v179) ----
  adminStats(token) { return token ? this.call('GET', '/api/admin/stats', undefined, { quiet: true, headers: { 'x-stats-token': token } }) : this.get('/api/admin/stats', { quiet: true }); }
  adminBots(count, prefix, nicknames) { return this.post('/api/admin/bots', { count, prefix, nicknames }); }
  // ---- 유저 대전 ----
  pvpStatus() { return this.get('/api/pvp/status'); }
  queue(mode = 'normal', heroPower) { return this.post('/api/pvp/queue', heroPower ? { mode, heroPower } : { mode }); }
  cancelQueue() { return this.post('/api/pvp/cancel'); }
  mulligan(matchId, ids) { return this.post('/api/pvp/mulligan', { matchId, ids }); }
  action(matchId, seq, action) { return this.post('/api/pvp/action', { matchId, seq, action }); }

  // 웹소켓 (/api/pvp/ws). 서버 → 봇 메시지만 받는다. 행동은 POST.  onMsg(m) · 끊기면 'close' 이벤트
  openWs(onMsg) {
    const WS = require('ws');
    const url = this.base.replace(/^http/, 'ws') + '/api/pvp/ws';
    return new Promise((resolve, reject) => {
      const ws = new WS(url, { headers: { cookie: this.cookie, Origin: this.origin } });
      let opened = false;
      ws.on('open', () => { opened = true; this.ws = ws; if (this.metrics) this.metrics.ws(+1, this.name); resolve(ws); });
      ws.on('message', d => { let m; try { m = JSON.parse(String(d)); } catch (_) { return; } if (this.metrics) this.metrics.wsMsg(m.t); onMsg(m); });
      ws.on('close', (code) => { if (opened && this.metrics) this.metrics.ws(-1, this.name); if (this.ws === ws) this.ws = null; this.emit('wsclose', code); });
      ws.on('unexpected-response', (req, res) => reject(new Error('웹소켓 거부 ' + res.statusCode)));
      ws.on('error', e => { if (!opened) reject(e); });
    });
  }
  closeWs() { if (this.ws) { try { this.ws.close(); } catch (_) {} this.ws = null; } }
}

module.exports = { Api, normBase };
