'use strict';
// 소켓 봇: 화면 없이 서버 API 로 실제 유저처럼 논다 (부하용 · 경제 데모용).
//   로그인 → 저장 불러오기 → [두뇌가 고른 일] 반복:
//     상점(분해·제작·팩) / 덱 최적화 후 저장 / 유저 대전(웹소켓) / AI 대전 · 배팅(화면과 같은 방식)
//   행동 사이에 사람처럼 생각하는 시간(speed)을 둔다. 409(다른 곳에서 먼저 저장)는 다시 불러와 이어서 한다.
const { Api } = require('./api.js');
const Meta = require('../sim/meta.js');
const GameLog = require('./gamelog.js');
const HP = require('../sim/hero_power.js');
const { getBot } = require('../sim/env.js');
const B = require('../sim/brain.js');
const R = require('../sim/rules.js');
const D = require('../sim/deck_rules.js');
const { playLocal, chooseMulligan, think, newStats, countAction, sleep, safeDecide } = require('./local_game.js');
const fs = require('node:fs');
const path = require('node:path');
const ERR_LOG = path.join(__dirname, '..', 'out', 'pvp_errors.log');
const STATE_DIR = process.env.BOT_STATE_DIR || path.join(__dirname, 'state');
const stateFile = u => path.join(STATE_DIR, String(u).replace(/[^\w가-힣-]/g, '_') + '.json');
// 봇이 서버 DB 밖에서 기억하는 것: 누적 판 수·승·팩·제작, 덱 최적화 진행, 결정 기록, 로그인 세션
function loadBotState(u) { try { return JSON.parse(fs.readFileSync(stateFile(u), 'utf8')); } catch (_) { return null; } }
function saveBotState(u, o) { try { fs.mkdirSync(STATE_DIR, { recursive: true }); fs.writeFileSync(stateFile(u), JSON.stringify(o)); } catch (_) {} }

function dayKey(now = new Date()) {                         // economy.js 와 같은 하루 기준 (새벽 RESET_HOUR 시)
  const d = new Date(now.getTime() - R.ECON.RESET_HOUR * 3600 * 1000), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

class SocketBot {
  constructor({ base, account, persona = 'collector', metrics, planner, speed = 'human', pilot = 'rl_dqn_best', ai = 'rule2', maxGames = Infinity, queueTimeoutMs = 90000, rankMode = false, order = null, onOrderDone = null }) {
    this.order = order; this.onOrderDone = onOrderDone;
    this.account = account; this.name = account.nickname || account.username; this.persona = persona;
    this.metrics = metrics; this.planner = planner; this.speed = speed; this.pilotName = pilot; this.ai = ai; this.maxGames = maxGames;
    this.queueTimeoutMs = queueTimeoutMs; this.pvpMode = rankMode ? 'rank' : 'normal';
    this.api = new Api(base, { metrics, name: this.name });
    this.api.on('fail', f => this.ev('error', `${f.method} ${f.url} → ${f.status} ${f.error || ''}`));
    this.running = false; this.paused = false; this.st = null; this.last = null; this.waiters = [];
  }
  ev(kind, text) { if (this.metrics) this.metrics.event(this.name, kind, text); if (this.st) B.note(this.st, kind, text); }
  status(state, extra = {}) {
    this.state = state;
    if (!this.metrics) return;
    const s = this.st || {};
    this.metrics.bot(this.name, { kind: 'socket', rank: this.rankText || '', username: this.account.username, heroPower: s.heroPower ? HP.info(s.heroPower) : '', order: B.orderLabel(this.order), fallbacks: this.fallbackActs || 0, persona: B.PERSONAS[this.persona] ? `${B.PERSONAS[this.persona].icon} ${B.PERSONAS[this.persona].label}` : this.persona, state, gold: s.gold, dust: s.dust,
      games: s.games, wins: s.wins, packs: s.packs, cards: s.collection ? s.collection.size() : 0, ...extra });
  }

  // ---------- 시작 ----------
  async login() {
    const saved = loadBotState(this.account.username);
    if (saved && saved.cookie) {                                  // 지난번 세션이 살아 있으면 로그인 없이 이어서
      this.api.cookie = saved.cookie;
      const me = await this.api.me();
      if (me.ok) { this.resumed = true; return; }
      this.api.cookie = '';
    }
    let r = await this.api.login(this.account.username, this.account.password);
    if (r.status === 401 && this.account.autoSignup) r = await this.api.signup(this.account.username, this.account.nickname || this.account.username, this.account.password);
    if (!r.ok) throw new Error(`로그인 실패 (${r.status}): ${r.data.error || ''}`);
  }
  async load() {
    const s = await this.api.save(); if (!s.ok) throw new Error('저장 불러오기 실패 ' + s.status);
    const p = await this.api.progress(), sh = await this.api.shop();
    const st = this.st || B.newState({ rng: Math.random });
    if (!this.st) { const saved = loadBotState(this.account.username);
      if (saved && saved.stats) { for (const k of ['games', 'wins', 'packs', 'crafted', 'newCards', 'gamesSinceOpt']) if (Number.isFinite(saved.stats[k])) st[k] = saved.stats[k]; st.everOptimized = !!saved.stats.everOptimized; st.heroPower = saved.stats.heroPower || null; st.log = Array.isArray(saved.log) ? saved.log : []; this.prevGames = st.games; } }
    const w = s.data.wallet;
    st.gold = w.gold; st.wallet = { ...w };
    st.collection = D.Collection.fromJSON(s.data.collection || {});
    const deck = s.data.deck && !D.checkDeck(s.data.deck, st.collection) ? s.data.deck : require('../sim/env.js').E.defaultDeckList();
    if (!this.st || D.deckKey(deck) !== D.deckKey(st.deck)) st.deck = deck;
    st.dust = p.ok ? p.data.dust || 0 : 0;
    if (p.ok) B.takeProgress(st, p.data);                                            // 오늘 퀘스트 · 특성 도감
    if (sh.ok && sh.data.pity) st.pity = { sinceEpic: sh.data.pity.sinceEpic, sinceLegend: sh.data.pity.sinceLegend };
    st.order = this.order || null;
    this.st = st;
    Meta.record(this.account.username, { name: this.name, deck: st.deck, heroPower: st.heroPower });
  }
  async connectWs() {
    const onMsg = m => {
      if (m.t === 'replaced') { this.ev('ws', '다른 연결에 자리를 넘김 (탭 4개 제한)'); return; }
      if (m.t === 'match' || m.t === 'status' || m.t === 'error' || m.t === 'presence') { if (m.t === 'match') this.last = m; if (m.t === 'status') this.lastStatus = m; }
      const ws = this.waiters; this.waiters = []; ws.forEach(f => f(m));
    };
    const ws = await this.api.openWs(onMsg);
    ws.on('close', () => {                                       // 일부러 닫은 게 아니면 다시 붙는다 (한 번만)
      if (!this.running || ws.__manual || this.api.ws) return;
      setTimeout(() => { if (this.running && !this.api.ws) this.connectWs().catch(e => this.ev('ws', '다시 연결 실패: ' + e.message)); }, 1000 + Math.random() * 2000);
    });
  }
  nextMsg(ms) { return new Promise(res => { const t = setTimeout(() => { this.waiters = this.waiters.filter(f => f !== h); res(null); }, ms); const h = m => { clearTimeout(t); res(m); }; this.waiters.push(h); }); }

  async start() {
    this.running = true; this.status('login');
    try {
      await this.login(); await this.load(); await this.connectWs(); await this.loadRank();
      this.ev('login', `${this.resumed ? '저장된 세션으로 재접속' : '로그인'} · 골드 ${this.st.gold} · 카드 ${this.st.collection.size()}장${this.prevGames ? ` · 지난번까지 ${this.prevGames}판` : ''}`);
      const startGames = this.st.games;
      while (this.running && this.st.games - startGames < this.maxGames) {
        if (this.paused) { this.status('paused'); await sleep(500); continue; }
        await this.step(); this.persist();
        await sleep(think(this.speed, { legal: [] }) / 2);                          // 로비에서 잠깐 머뭇
      }
      this.status('stopped');
    } catch (e) { this.status('error', { error: e.message }); this.ev('error', e.message); }
    finally { this.running = false; this.persist(); this.api.closeWs(); }
  }
  async stop() {                                              // 판 도중에 멈추면 항복하고 나간다 (상대가 60초 동안 기다리지 않게)
    this.running = false;
    if (this.liveMatch()) { try { await this.api.action(this.last.matchId, this.last.seq, { type: 'SURRENDER' }); } catch (_) {} }
    else if (this.state === 'queue') { try { await this.api.cancelQueue(); } catch (_) {} }
    this.api.closeWs(); const ws = this.waiters; this.waiters = []; ws.forEach(f => f(null));
  }

  // ---------- 두뇌가 고른 일 하나 ----------
  // 랭크전 등급 (서버). 실패해도 넘어간다
  async loadRank() { try { const r = await this.api.ranking(); if (r.ok && r.data.me) { this.rank = r.data.me; this.rankText = B.rankText(r.data.me); this.status(this.state); } } catch (_) {} }
  // 지시 바꾸기 (실행 중이면 다음 행동부터)
  setOrder(order) { this.order = order || null; if (this.st) this.st.order = this.order; this.status(this.state || 'idle'); }
  async step() {
    if (this.liveMatch()) { this.ev('pvp', '진행 중인 판이 있어 이어서 함'); return this.doPvp(true).catch(e => this.ev('error', 'pvp: ' + e.message)); }
    const a = B.next(this.st, this.persona), g0 = this.st.games;
    if (a.why && a.order) this.status(this.state, { last: a.why });
    try {
      if (a.type === 'shop') await this.doShop(a.advice);
      else if (a.type === 'optimize') await this.doOptimize(a.opt);
      else if (a.type === 'odds') { this.status('thinking'); this.st.odds = await this.planner.odds(this.st.deck, this.st.heroPower); this.st.oddsKey = D.deckKey(this.st.deck); }
      else if (a.type === 'rest') await this.doRest(a.ms);
      else if (a.type === 'pvp') await this.doPvp(false, a.mode);
      else if (a.type === 'bet') await this.doLocal('bet', a);
      else await this.doLocal('ai', a);
    } catch (e) { this.ev('error', `${a.type}: ${e.message}`); await sleep(2000); await this.load().catch(() => {}); }
    this.orderStep(a, this.st.games > g0);
  }
  orderStep(a, played) {
    const msg = B.afterStep(this.st, a, { played });
    if (this.st.order && this.st.order !== this.order) this.order = this.st.order;   // 남은 팩 수 같은 진행 상황
    if (msg) { this.order = null; this.ev('order', msg); if (this.onOrderDone) this.onOrderDone(this); this.status(this.state); }
  }
  // 쉬기 지시: 접속(웹소켓)은 그대로 두고 기다린다. 지시가 바뀌거나 멈추면 바로 깬다
  async doRest(ms) {
    const o = this.order; this.status('idle', { last: '💤 쉬는 중 (지시)' });
    const t = Date.now(); while (this.running && Date.now() - t < ms && this.order === o) await sleep(500);
  }

  takeCollection(col) {                                        // 서버가 준 컬렉션으로 바꾸고, 새로 덱에 넣을 수 있게 된 장수를 센다
    const before = this.st.collection, after = D.Collection.fromJSON(col);
    let fresh = 0; for (const n of after.names()) fresh += Math.max(0, after.usable(n) - before.usable(n));
    this.st.collection = after; this.st.newCards += fresh; return fresh;
  }
  async doShop(adv) {
    this.status('shop', { last: adv.reason });
    if (adv.action === 'disenchant') {
      const r = await this.api.disenchantExtra();
      if (r.ok) { this.st.dust = r.data.dust ?? this.st.dust; if (r.data.collection) this.takeCollection(r.data.collection); this.ev('shop', adv.reason); }
      else { this.st.collection = D.Collection.fromJSON(Object.fromEntries(this.st.collection.names().map(n => [n, Math.min(this.st.collection.count(n), D.COPIES)]))); }   // 서버가 거부하면 남는 카드는 없는 걸로
    } else if (adv.action === 'craft') {
      const r = await this.api.craft(adv.card);
      if (r.ok) { this.st.dust = r.data.dust; this.takeCollection(r.data.collection); this.st.crafted++; this.metrics && this.metrics.econ.crafted++; this.ev('shop', adv.reason); }
      else await this.load();
    } else if (adv.action === 'pack') {
      await sleep(think(this.speed, { legal: [] }));
      const r = await this.api.openPacks(adv.count);
      if (r.status === 409) { this.ev('shop', '팩 구매 409 (골드가 다른 곳에서 바뀜) → 다시 불러옴'); return this.load(); }
      if (!r.ok) { await this.load(); return; }
      const d = r.data, fresh = this.takeCollection(d.collection);
      this.st.gold = d.wallet.gold; this.st.wallet = { ...d.wallet }; this.st.packs += adv.count; if (d.pity) this.st.pity = { sinceEpic: d.pity.sinceEpic, sinceLegend: d.pity.sinceLegend };
      if (this.metrics) this.metrics.econ.packs += adv.count;
      const best = d.packs.flatMap(p => p.cards).filter(c => c.rarity === '전설' || c.rarity === '특급').map(c => `${c.rarity} ${c.name}`);
      this.ev('shop', `${adv.reason} → 새 카드 ${fresh}장${best.length ? ' (' + best.join(', ') + ')' : ''}`);
      await sleep(think(this.speed, { legal: new Array(8) }) * 2);                   // 팩 연출 보는 시간
    }
  }
  async doOptimize(extra) {
    this.status('thinking', { last: `덱 최적화 대기 (${this.planner.waiting}명 앞)` });
    const r = await this.planner.optimize(this.st.deck, this.st.collection, extra, { self: this.account.username, heroPower: this.st.heroPower });
    if (r.changed) {
      const s = await this.api.putDeck(r.deck);
      if (s.ok) { r.notes.forEach(n => this.ev('deck', n)); B.afterOptimize(this.st, r.deck, r.heroPower); this.st.odds = null; }
      else { this.ev('deck', `덱 저장 거부 ${s.status}: ${s.data.error || ''}`); B.afterOptimize(this.st, this.st.deck); await this.load(); }
    } else { B.afterOptimize(this.st, this.st.deck, r.heroPower); this.ev('deck', '덱 점검: 지금 덱 유지' + (r.hpChanged ? ' · ' + r.notes[r.notes.length - 1] : '')); }
    if (r.hpChanged) this.st.odds = null;                                             // 영웅 능력이 바뀌면 배팅 승률도 다시
    Meta.record(this.account.username, { name: this.name, deck: this.st.deck, heroPower: this.st.heroPower });
  }

  // ---------- AI 대전 · 배팅 (게임 서버 v179: 판 번호를 받고, 끝나면 서버가 정산) ----------
  async doLocal(kind, plan) {
    const w = { ...(this.api.wallet || this.st.wallet) };
    let mods = {}, cheatIds = [];
    if (kind === 'bet' && plan.bet > w.gold) return;
    const diff = kind === 'bet' && plan.ai === 'hard' ? 'hard' : 'normal2';
    const st = await this.api.aiStart(kind === 'bet' ? { difficulty: diff, mode: 'bet', bet: plan.bet, tier: plan.tier } : { difficulty: diff, mode: 'normal' });   // 배팅금은 서버가 바로 뺀다 (도중에 나가면 몰수)
    if (!st.ok) { this.ev(kind, `판 시작 거부 ${st.status}: ${st.data.error || ''} → 다시 불러옴`); return this.load(); }
    const ticket = st.data.id;
    if (kind === 'bet') {
      const roll = st.data.roll || { mods: {}, list: [] }; mods = roll.mods || {}; cheatIds = roll.list.map(c => c.id);   // 상대 특성은 서버가 뽑는다
      this.ev('bet', `${plan.reason}${roll.list.length ? ` · 치트 ${roll.list.length}개: ` + roll.list.slice(0, 6).map(c => c.name).join(', ') + (roll.list.length > 6 ? ' …' : '') : ''}`);
      if (this.metrics) this.metrics.econ.goldBet += plan.bet;
    }
    this.status(kind, { last: kind === 'bet' ? `${plan.ai === 'hard' ? '상급' : '중급2'} 배팅 ${plan.bet}G ${plan.tier}%` : 'AI 대전 (중급2)' });
    const g = await playLocal({ heroPower: this.st.heroPower, pilot: this.pilotName, ai: kind === 'bet' && plan.ai === 'hard' ? 'rl_dqn_best' : this.ai, deck: this.st.deck, mods, cheatIds, speed: this.speed, stop: () => !this.running });
    if (!g) return;                                                                   // 도중에 멈춤 → 판은 다음 시작 때 서버가 무효로 한다
    if (g.result === 1 && this.st) this.status(kind, { last: '결과 확인 중 (서버 최소 시간)' });
    const fin = await this.api.aiFinish(ticket, g.result === 1 ? 'me' : g.result === 0 ? 'opp' : 'draw', { stop: () => !this.running });
    if (!fin.ok) { this.ev(kind, `결과 저장 실패 ${fin.status}: ${fin.data.error || ''}`); await this.load(); }
    const pay = fin.ok && fin.data.summary ? fin.data.summary.payout : 0;               // 서버가 계산한 지급액 (배팅은 건 금액 포함)
    const next = this.api.wallet || w;
    const rep = fin.ok ? await this.api.reportGame(g.stats, g.beaten, 'ai:' + ticket) : null;   // 퀘스트·특성 도감 (서버가 골드를 더 줄 수 있음)
    if (rep && rep.ok) B.takeProgress(this.st, rep.data);
    GameLog.record({ u: this.account.username, kind, ai: kind === 'bet' ? plan.ai || 'mid' : 'mid', n: cheatIds.length, s: B.deckStrength(this.st), hp: this.st.heroPower || null, r: g.result });
    B.afterGame(this.st, kind, g.result, 0); this.st.gold = (this.api.wallet || next).gold;
    if (this.metrics) { this.metrics.game(kind, g.result === 1); this.metrics.econ.goldWon += pay; }
    this.ev(kind, `${kind === 'bet' ? '배팅' : 'AI 대전'} ${g.result === 1 ? '승' : g.result === 0 ? '패' : '무'} (${g.turns}턴)${pay ? ` +${pay}G` : ''}`);
  }

  // ---------- 유저 대전 (서버가 판 진행, 봇은 행동만 보냄) ----------
  // 판단 오류·서버 거부 기록: 대시보드 + out\pvp_errors.log (같은 오류는 봇마다 3번까지만 자세히)
  logDecideError(who, e, view) {
    const key = who + ':' + String(e.message).slice(0, 80); this.errSeen = this.errSeen || {};
    const n = this.errSeen[key] = (this.errSeen[key] || 0) + 1;
    if (n === 1) this.ev('error', `${who === 'pilot' ? '학습 봇 판단 오류 → 규칙 봇이 대신' : who === 'server' ? '서버가 행동 거부' : '규칙 봇 오류'}: ${e.message}`);
    if (n > 3) return;
    try {
      fs.mkdirSync(path.dirname(ERR_LOG), { recursive: true });
      const hand = (view.me && view.me.hand || []).map(c => `${c.name}(${c.cost})`).join(', '), board = [...((view.me && view.me.board) || []), ...((view.opp && view.opp.board) || [])].map(c => c.name).join(', ');
      fs.appendFileSync(ERR_LOG, `\n[${new Date().toISOString()}] ${this.name} · ${who}\n${e.stack || e.message}\n손패: ${hand}\n전장: ${board}\n영웅 능력: ${JSON.stringify(view.me && view.me.heroPower)}\n합법 행동: ${JSON.stringify((view.legal || []).slice(0, 12))}\n`);
    } catch (_) {}
  }
  persist() {
    if (!this.st) return;
    const s = this.st;
    saveBotState(this.account.username, { persona: this.persona, cookie: this.api.cookie, at: new Date().toISOString(),
      stats: { everOptimized: !!s.everOptimized, heroPower: s.heroPower || null, games: s.games, wins: s.wins, packs: s.packs, crafted: s.crafted, newCards: s.newCards, gamesSinceOpt: s.gamesSinceOpt, gold: s.gold, cards: s.collection ? s.collection.size() : 0 },
      log: (s.log || []).slice(-60) });
  }
  // 유저 대전 추적: 봇마다 처음 2판은 매 턴 받은 화면·보낸 행동·서버 응답을 out\pvp_trace.log 에 한 줄씩
  trace(line) {
    if ((this.tracedMatches || 0) > 2 && !process.env.BOT_TRACE) return;
    try { fs.mkdirSync(path.dirname(ERR_LOG), { recursive: true }); fs.appendFileSync(path.join(path.dirname(ERR_LOG), 'pvp_trace.log'), `[${new Date().toISOString().slice(11, 23)}] ${this.name} ${line}\n`); } catch (_) {}
  }
  liveMatch() { return !!(this.last && this.last.matchId && !this.last.result && this.last.phase !== 'over'); }
  // mode: 'normal' | 'rank' (없으면 실행기 설정 --rank). 기본은 일반전 (실제 유저 순위를 건드리지 않게)
  async doPvp(resume = false, mode) {
    if (!this.api.ws) await this.connectWs();
    const md = mode === 'rank' || mode === 'normal' ? mode : this.pvpMode, label = md === 'rank' ? '랭크전' : '일반전';
    if (!resume) {
      this.status('queue', { last: `${label} 상대 찾는 중` });
      this.last = null;
      const q = await this.api.queue(md, this.st.heroPower || undefined);   // 이 덱에 고른 영웅 능력 ('random' 이면 서버가 무작위)
      if (!q.ok) { this.ev('pvp', `대기열 거부: ${q.data.error || q.status}`); return this.doLocal('ai', {}); }
      const t0 = Date.now();
      while (this.running && !this.liveMatch()) {
        if (Date.now() - t0 > this.queueTimeoutMs) {
          const c = await this.api.cancelQueue();
          if (!c.ok) { await this.nextMsg(1500); if (this.liveMatch()) break; }       // 취소하는 순간 잡혔다 → 그 판을 한다
          if (!this.liveMatch()) { this.ev('pvp', `${Math.round(this.queueTimeoutMs / 1000)}초 동안 상대 없음 → 취소`); return; }
        }
        await this.nextMsg(2000);
      }
    }
    if (!this.running) return;
    const matchId = this.last.matchId, stats = newStats(); stats.pvp = 1;
    const ranked = !!this.last.ranked;
    this.status('pvp', { last: `${ranked ? '랭크전' : '일반전'} vs ${this.last.opp && this.last.opp.name}` });
    this.ev('pvp', `${ranked ? '랭크전' : '일반전'} 매칭: vs ${this.last.opp && this.last.opp.name}`);
    const pilot = getBot(this.pilotName).bot;
    this.tracedMatches = (this.tracedMatches || 0) + 1;
    this.trace(`=== 매칭 ${matchId} vs ${this.last.opp && this.last.opp.name} · 내 좌석 ${this.last.seat} · phase ${this.last.phase}`);
    let acted = -1, mullDone = false, result = null, lastSeen = '';
    while (this.running) {
      const m = this.last;
      if (!m || m.matchId !== matchId) { await this.nextMsg(3000); continue; }
      if (m.result || m.phase === 'over') { result = m.result; this.trace(`끝: ${JSON.stringify(m.result)}`); break; }
      { const sig = `seq ${m.seq} phase ${m.phase} turnSeat ${m.turnSeat} seat ${m.seat} 행동수 ${(m.view && m.view.legal || []).length} 마나 ${m.view && m.view.me ? m.view.me.mana : '?'} 손패 ${m.view && m.view.me ? m.view.me.hand.length : '?'}`;
        if (sig !== lastSeen) { lastSeen = sig; this.trace('받음 ' + sig + ' 합법 ' + (m.view && m.view.legal || []).map(l => l.type).join(',')); } }
      if (m.phase === 'mulligan' && !m.mulligan.done && !mullDone) {
        mullDone = true; await sleep((m.introMs || 0) + think(this.speed, { legal: [] }));
        const ids = chooseMulligan(m.view.me.hand, m.mulligan.startIds || [], { first: m.turnSeat === m.seat });
        const mr = await this.api.mulligan(matchId, ids); this.trace(`멀리건 ${JSON.stringify(ids)} → ${mr.status} ${mr.ok ? '' : mr.data.error || ''}`);
      } else if (m.phase === 'play' && m.turnSeat === m.seat && m.seq !== acted && (m.view.legal || []).length) {
        acted = m.seq;
        await sleep(think(this.speed, m.view));
        if (this.last !== m && this.last.seq !== m.seq) continue;                     // 생각하는 사이 화면이 바뀜
        const { a, by } = safeDecide(pilot, m.view, (who, e) => this.logDecideError(who, e, m.view));
        if (by !== 'pilot') this.fallbackActs = (this.fallbackActs || 0) + 1;
        countAction(stats, m.view, a);
        const r = await this.api.action(matchId, m.seq, a);
        this.trace(`보냄 seq ${m.seq} ${JSON.stringify(a)} (판단: ${by}) → ${r.status}${r.ok ? '' : ' ' + (r.data.error || '')}`);
        if (r.status === 409) { this.ev('pvp', '낡은 화면(409) → 다시 동기화'); acted = -1; if (this.api.ws) this.api.ws.__manual = true; this.api.closeWs(); await sleep(300); await this.connectWs(); }
        else if (r.status === 400) {                                                  // 서버가 거부: 이유를 남기고, 다른 행동으로 한 번 더
          this.logDecideError('server', new Error(`서버 거부 400: ${r.data.error || ''} · 행동 ${JSON.stringify(a)}`), m.view);
          const alt = (m.view.legal || []).find(l => l.type !== 'END_TURN' && JSON.stringify(l) !== JSON.stringify(a));
          const r2 = alt ? await this.api.action(matchId, m.seq, alt) : { status: 400 };
          if (r2.status === 400) await this.api.action(matchId, m.seq, { type: 'END_TURN' });
        }
        else if (r.status === 429) { await sleep(3000); acted = -1; }
      }
      if (this.last === m) await this.nextMsg(m.phase === 'play' ? 15000 : 5000);   // 그 사이 새 화면이 이미 왔으면 기다리지 않는다
    }
    if (!result) return;
    const won = !!result.youWon;
    stats.wins = won ? 1 : 0;
    await this.api.save();                                                            // 보상은 서버가 지갑에 넣었다 → 새 rev 받기
    const rep = await this.api.reportGame(stats, [], 'pvp:' + matchId); if (rep && rep.ok) B.takeProgress(this.st, rep.data);
    GameLog.record({ u: this.account.username, kind: 'pvp', ai: 'mid', n: 0, s: B.deckStrength(this.st), hp: this.st.heroPower || null, r: won ? 1 : result.draw ? 0.5 : 0, rank: ranked ? 1 : 0 });
    B.afterGame(this.st, 'pvp', won ? 1 : result.draw ? 0.5 : 0, 0); this.st.gold = this.api.wallet.gold;
    if (this.metrics) { this.metrics.game('pvp', won); this.metrics.econ.goldWon += result.reward || 0; }
    if (ranked) await this.loadRank();
    this.ev('pvp', `${ranked ? '랭크전' : '일반전'} ${won ? '승' : '패'} (${result.reason || '끝'})${result.reward ? ` +${result.reward}G` : ''}${ranked && this.rankText ? ' · ' + this.rankText : ''}`);
    this.last = null;
  }
}

module.exports = { SocketBot, dayKey, loadBotState, saveBotState, STATE_DIR };
