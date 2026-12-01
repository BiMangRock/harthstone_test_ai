'use strict';
// 브라우저 봇: 진짜 크롬 창에서 사람처럼 마우스로 클릭한다 (시연 화면용).
//   - 판단은 소켓 봇과 같은 두뇌(sim\brain.js) + 학습 봇(pilot). 화면에서 상태(view·골드·컬렉션)를 읽고, 행동은 클릭으로.
//   - 마우스는 곡선으로 움직이고, 화면에 봇 이름표가 붙은 커서 점이 보인다.
//   - 클릭으로 안 되면(선택자가 다르거나 연출 중) 화면 안의 같은 함수(playerAction 등)를 불러 이어간다. 그 횟수를 센다(fallbacks).
//     → node bots\browser_bot.js --check 로 내 화면에 선택자가 다 있는지 먼저 확인할 것.
// 필요: npm install playwright  →  npx playwright install chromium
const B = require('../sim/brain.js');
const R = require('../sim/rules.js');
const D = require('../sim/deck_rules.js');
const { getBot } = require('../sim/env.js');
const { think, chooseMulligan, sleep, safeDecide } = require('./local_game.js');
const Meta = require('../sim/meta.js');
const GameLog = require('./gamelog.js');
const HP = require('../sim/hero_power.js');

const SEL = {   // 게임 화면(index.html · ui.js) 기준. 화면이 바뀌면 여기만 고친다
  endTurn: '#endTurnBtn', hand: '#hand .card:not(.draw-ghost)', myZone: '#playerZone', oppZone: '#aiZone', myHero: '#playerHero', oppHero: '#aiHero',
  mullModal: '#mulliganModal.show', mullCard: id => `#mulliganGrid .mull-card[data-mid="${id}"]`, mullOk: '#mulliganOk',
  discover: '#discoverModal.show #discoverGrid .card', overlay: '#overlay.show', pvpFind: '#pvpFindBtn',
  btnNormal: '#btnNormalMode', btnBet: '#btnBetMode', betInput: '#betInput', betGo: '#betGo', tier: t => `#tierToggle button:text-is("${t}%")`,
  shopBuy1: '#shopBuy1', shopBuy5: '#shopBuy5', packModal: '#packModal.show', pkPack: '#packModal .pk-pack', pkFlipAll: '#pkFlipAll', pkNext: '#pkNext',
  login: { user: '#username', pass: '#password', go: '#go' },
};
const CHECK_SELECTORS = ['#endTurnBtn', '#hand', '#playerZone', '#aiZone', '#playerHero', '#aiHero', '#mulliganOk', '#discoverGrid', '#overlay', '#pvpFindBtn', '#btnNormalMode', '#btnBetMode', '#betInput', '#betGo', '#tierToggle', '#shopBuy1', '#shopBuy5', '#packModal', '#difficultyList'];
const CHECK_GLOBALS = ['view', 'game', 'ui', 'MY', 'playerAction', 'startGame', 'openShop', 'showScreen', 'openPlayMode', 'openBetScreen', 'confirmBet', 'goToMenu', 'PvpClient', 'ServerStore', 'Economy', 'DeckBook'];

// 커서 점 + 이름표 (보는 사람이 봇의 마우스를 볼 수 있게)
const CURSOR_JS = name => `(() => { if (window.__botCursor) return; const add = () => { const c = document.createElement('div'); c.id = '__botCursor';
  c.style.cssText = 'position:fixed;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(255,80,80,.85);border:2px solid #fff;box-shadow:0 0 8px rgba(0,0,0,.6);z-index:2147483647;pointer-events:none;transition:transform .08s';
  const t = document.createElement('span'); t.textContent = ${JSON.stringify(name)}; t.style.cssText = 'position:absolute;left:16px;top:12px;font:700 11px sans-serif;color:#fff;background:rgba(0,0,0,.65);padding:1px 6px;border-radius:8px;white-space:nowrap';
  c.appendChild(t); document.body.appendChild(c); window.__botCursor = c;
  addEventListener('mousemove', e => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
  addEventListener('mousedown', () => { c.style.transform = 'scale(.7)'; }, true); addEventListener('mouseup', () => { c.style.transform = ''; }, true); };
  if (document.body) add(); else addEventListener('DOMContentLoaded', add); })()`;

// 입력 차단막: 진짜 마우스·키보드·터치 입력은 페이지에 닿기 전에(창 맨 앞, 캡처 단계) 버린다.
//  - 봇의 가상 마우스는 움직이기 직전에 '지나갈 좌표'를 알려 준다(allow). 그 좌표의 마우스 이벤트만 통과한다.
//    → 봇이 누르는 순간 진짜 마우스가 다른 곳에 있어도, 진짜 마우스의 이벤트는 좌표가 달라서 버려진다.
//  - 키보드는 봇이 글자를 칠 때만 잠깐 연다(keys).
//  - 「내가 조작」(manual) 이면 차단을 풀고 표시를 바꾼다. 봇은 그동안 멈춘다.
//  - 크롬의 Input.setIgnoreInputEvents 는 봇의 가상 입력까지 막아서 쓸 수 없다 (직접 확인함).
const GATE_JS = `(() => { if (window.__botGate) return;
  const G = window.__botGate = { pts: [], until: 0, keysUntil: 0, manual: false, blocked: 0 };
  const MOUSE = new Set(['mousemove','mousedown','mouseup','click','dblclick','contextmenu','auxclick','mouseover','mouseout','mouseenter','mouseleave',
    'pointermove','pointerdown','pointerup','pointerover','pointerout','pointerenter','pointerleave','pointercancel','pointerrawupdate','wheel',
    'dragstart','drag','dragend','dragenter','dragover','dragleave','drop']);
  const OTHER = ['keydown','keyup','keypress','beforeinput','touchstart','touchmove','touchend','touchcancel','selectstart'];
  const near = e => { if (Date.now() > G.until) return false; const x = e.clientX, y = e.clientY; for (const p of G.pts) if (Math.abs(p[0] - x) <= 1.5 && Math.abs(p[1] - y) <= 1.5) return true; return false; };
  let badge = null, flashT = 0;
  const paint = () => { if (!badge) return;
    badge.textContent = G.manual ? '🖐 직접 조작 중 · 봇 일시정지' : '🤖 봇이 조작 중 · 마우스 입력 무시됨';
    badge.style.background = G.manual ? 'rgba(0,120,40,.85)' : 'rgba(20,20,20,.72)';
    document.documentElement.classList.toggle('__botLocked', !G.manual); };
  const flash = () => { if (!badge || G.manual || Date.now() - flashT < 600) return; flashT = Date.now(); badge.style.outline = '2px solid #ff5050'; setTimeout(() => { if (badge) badge.style.outline = ''; }, 350); };
  const block = e => {
    if (G.manual) return;
    if (MOUSE.has(e.type) ? near(e) : (e.type.startsWith('key') || e.type === 'beforeinput') && Date.now() < G.keysUntil) return;
    e.stopImmediatePropagation(); if (e.cancelable) e.preventDefault(); G.blocked++; if (e.type === 'mousedown' || e.type === 'keydown' || e.type === 'touchstart') flash();
  };
  for (const t of [...MOUSE, ...OTHER]) window.addEventListener(t, block, { capture: true, passive: false });
  G.allow = (pts, ms) => { G.pts = pts; G.until = Date.now() + (ms || 4000); };
  G.keys = ms => { G.keysUntil = Date.now() + ms; };
  G.setManual = on => { G.manual = !!on; paint(); };
  const add = () => { if (badge) return;
    const st = document.createElement('style'); st.textContent = 'html.__botLocked, html.__botLocked * { cursor: not-allowed !important; }'; document.head ? document.head.appendChild(st) : document.documentElement.appendChild(st);
    badge = document.createElement('div'); badge.id = '__botBadge';
    badge.style.cssText = 'position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:2147483646;pointer-events:none;font:600 12px sans-serif;color:#fff;padding:3px 12px;border-radius:999px;box-shadow:0 1px 4px rgba(0,0,0,.4);white-space:nowrap;transition:outline .1s';
    document.body.appendChild(badge); paint(); };
  if (document.body) add(); else addEventListener('DOMContentLoaded', add);
})()`;

class BrowserBot {
  constructor({ base, account, persona = 'collector', metrics, planner, browser, headed = true, speed = 'human', pilot = 'rl_dqn_best', thumbs = true, maxGames = Infinity, queueTimeoutMs = 90000, order = null, onOrderDone = null }) {
    this.base = base.replace(/\/$/, ''); this.account = account; this.name = account.nickname || account.username; this.persona = persona;
    this.metrics = metrics; this.planner = planner; this.browser = browser; this.headed = headed; this.speed = speed; this.pilotName = pilot;
    this.thumbs = thumbs; this.maxGames = maxGames; this.queueTimeoutMs = queueTimeoutMs;
    this.viewport = arguments[0].viewport || { width: 1280, height: 720 };   // 창 크기 (작은 화면 시험: --viewport=900x560)
    this.running = false; this.paused = false; this.manual = false; this.fallbacks = 0; this.clicks = 0; this.st = B.newState({ rng: Math.random }); this.mouse = { x: 640, y: 360 };
    this.order = order; this.st.order = order; this.onOrderDone = onOrderDone;
  }
  // 「내가 조작」: 차단을 풀고 봇은 멈춘다. 끄면 차단을 다시 걸고 이어서 한다
  async setManual(on) {
    this.manual = !!on; this.status(on ? 'manual' : (this.state === 'manual' ? 'idle' : this.state));
    this.ev('manual', on ? '🖐 직접 조작 시작 · 봇 일시정지 · 마우스 입력 받음' : '🤖 직접 조작 끝 · 봇이 다시 조작 (마우스 입력 무시)');
    await this.applyGate();
  }
  applyGate() { return this.page ? this.page.evaluate(m => window.__botGate && window.__botGate.setManual(m), this.manual).catch(() => {}) : Promise.resolve(); }
  setOrder(order) { this.order = order || null; this.st.order = this.order; this.status(this.state || 'idle'); }
  // 일시정지·직접 조작 중이면 여기서 기다린다 (판 도중에도)
  async hold() { if (!(this.paused || this.manual)) return; const was = this.state; while (this.running && (this.paused || this.manual)) { this.status(this.manual ? 'manual' : 'paused'); await sleep(400); } if (this.running) this.status(was); }
  ev(kind, text) { if (this.metrics) this.metrics.event(this.name, kind, text); B.note(this.st, kind, text); }
  status(state, extra = {}) {
    if (state !== 'manual' && state !== 'paused') this.state = state;
    if (!this.metrics) return; const s = this.st;
    this.metrics.bot(this.name, { kind: 'browser', username: this.account.username, heroPower: s.heroPower ? HP.info(s.heroPower) : '', manual: this.manual, order: B.orderLabel(this.order), persona: B.PERSONAS[this.persona] ? `${B.PERSONAS[this.persona].icon} ${B.PERSONAS[this.persona].label}` : this.persona, state, gold: s.gold, dust: s.dust, games: s.games, wins: s.wins, packs: s.packs,
      cards: s.collection ? s.collection.size() : 0, clicks: this.clicks, fallbacks: this.fallbacks, ...extra });
  }
  // ---------- 마우스 ----------
  async moveTo(x, y) {
    await this.hold();
    const p = this.page, from = { ...this.mouse }, steps = this.speed === 'instant' ? 2 : 14 + Math.floor(Math.random() * 10);
    x = Math.round(x); y = Math.round(y);
    const cx = (from.x + x) / 2 + (Math.random() - 0.5) * 160, cy = (from.y + y) / 2 + (Math.random() - 0.5) * 120;   // 곡선(2차 베지어)
    const pts = [[from.x, from.y]];
    for (let i = 1; i <= steps; i++) { const t = i / steps, e = t * t * (3 - 2 * t);
      pts.push([Math.round((1 - e) * (1 - e) * from.x + 2 * (1 - e) * e * cx + e * e * x), Math.round((1 - e) * (1 - e) * from.y + 2 * (1 - e) * e * cy + e * e * y)]); }
    pts[pts.length - 1] = [x, y];
    await this.allow(pts, steps * 30 + 4000);                                          // 이 좌표들만 통과 (진짜 마우스는 무시)
    for (const [bx, by] of pts.slice(1)) { await p.mouse.move(bx, by); if (this.speed === 'human') await sleep(8 + Math.random() * 10); }
    this.mouse = { x, y };
  }
  allow(pts, ms) { return this.page.evaluate(([pts, ms]) => window.__botGate && window.__botGate.allow(pts, ms), [pts, ms]).catch(() => {}); }
  async typeText(text, delay) { await this.hold(); await this.page.evaluate(ms => window.__botGate && window.__botGate.keys(ms), 1500 + String(text).length * (delay + 60)).catch(() => {}); await this.page.keyboard.type(text, { delay }); }
  async press(key) { await this.page.evaluate(() => window.__botGate && window.__botGate.keys(1500)).catch(() => {}); await this.page.keyboard.press(key); }
  // 화면 밖(작은 창·긴 메뉴)이면 먼저 보이게 스크롤한다. 사람처럼 휠로 굴린 뒤, 그래도 안 보이면 scrollIntoView
  async ensureVisible(loc) {
    const vp = this.page.viewportSize() || { width: 1280, height: 720 };
    let box = await loc.boundingBox().catch(() => null); if (!box) return null;
    const inView = b => b.y >= 0 && b.y + Math.min(b.height, 40) <= vp.height && b.x >= 0 && b.x + Math.min(b.width, 40) <= vp.width;
    for (let k = 0; k < 6 && !inView(box); k++) {                                     // 휠: 요소 쪽으로 몇 번 굴린다 (커서는 화면 가운데)
      const dy = box.y < 0 ? Math.max(-500, box.y - 80) : Math.min(500, box.y + box.height - vp.height + 80);
      await this.moveTo(vp.width / 2, vp.height / 2); await this.allow([[this.mouse.x, this.mouse.y]], 2000); await this.page.mouse.wheel(0, dy); await sleep(this.speed === 'human' ? 180 : 40);
      box = await loc.boundingBox().catch(() => null); if (!box) return null;
    }
    if (!inView(box)) { await loc.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {}); await sleep(120); box = await loc.boundingBox().catch(() => null); }
    return box;
  }
  async clickEl(loc) {
    const box = await this.ensureVisible(loc); if (!box) return false;
    const x = box.x + box.width * (0.35 + Math.random() * 0.3), y = box.y + box.height * (0.35 + Math.random() * 0.3);
    await this.moveTo(x, y); if (this.speed === 'human') await sleep(60 + Math.random() * 140);
    await this.allow([[this.mouse.x, this.mouse.y]], 3000);
    await this.page.mouse.down(); await sleep(40 + Math.random() * 60); await this.page.mouse.up(); this.clicks++;
    return true;
  }
  // 선택자(또는 Locator)를 사람처럼 클릭. 못 찾으면 false
  async click(sel, { timeout = 1500 } = {}) {
    const loc = typeof sel === 'string' ? this.page.locator(sel).first() : sel;
    try { await loc.waitFor({ state: 'visible', timeout }); } catch (_) { return false; }
    return this.clickEl(loc);
  }
  async clickText(text, scope = 'button') { return this.click(this.page.locator(scope, { hasText: text }).first()); }
  js(expr) { return this.page.evaluate(expr); }
  async fallback(why, expr) { this.fallbacks++; this.ev('ui', `클릭 대신 직접 호출: ${why}`); try { return await this.page.evaluate(expr); } catch (e) { this.ev('error', `호출 실패 ${why}: ${e.message}`); } }

  // ---------- 화면 상태 읽기 ----------
  async readState() {
    const s = await this.js(`(() => ({ gold: Economy.get().gold, wallet: ServerStore.wallet, collection: ServerStore.collection || {},
      deck: (typeof DeckBook !== 'undefined' && DeckBook.get) ? DeckBook.get() : ServerStore.deck, dust: ServerStore.progress ? ServerStore.progress.dust : 0, progress: ServerStore.progress || null }))()`).catch(() => null);
    if (!s) return;
    this.st.gold = s.gold; this.st.dust = s.dust || 0; B.takeProgress(this.st, s.progress);
    const col = D.Collection.fromJSON(s.collection), before = this.st.collection;
    if (before) { let fresh = 0; for (const n of col.names()) fresh += Math.max(0, col.usable(n) - before.usable(n)); if (this.st.games) this.st.newCards += fresh; }
    this.st.collection = col;
    if (Array.isArray(s.deck) && s.deck.length === 30 && !D.checkDeck(s.deck, col)) this.st.deck = s.deck;
  }
  battle() {
    return this.js(`(() => { if (typeof view === 'undefined' || !view || typeof game === 'undefined' || !game) return null;
      return { view, my: MY, busy: !!ui.busy, anim: !!ui.anim, over: !!(view.over || game.settled), mode: game.mode, turn: view.turn,
        mull: !!document.querySelector('#mulliganModal.show'), overlay: !!document.querySelector('#overlay.show'), menu: !document.getElementById('menu').classList.contains('hidden') }; })()`).catch(() => null);
  }
  sig(b) { const v = b.view; return JSON.stringify([v.me.hand.length, v.me.board.map(m => m.id + ':' + m.hp + (m.attacked ? 'a' : '')), v.opp.board.map(m => m.id + ':' + m.hp), v.me.mana, v.turn, v.opp.hp, v.me.hp, !!v.pending, b.over]); }

  // ---------- 시작 ----------
  async start() {
    this.running = true; this.status('login');
    try {
      const ctx = this.ctx = await this.browser.newContext({ viewport: this.viewport, locale: 'ko-KR' });
      await ctx.addInitScript(GATE_JS); await ctx.addInitScript(CURSOR_JS(this.name));
      this.page = await ctx.newPage();
      this.page.on('load', () => this.applyGate());                                  // 새로 고침해도 직접 조작 상태 유지
      this.page.on('dialog', d => d.dismiss().catch(() => {}));
      await this.login();
      if (this.thumbs && this.metrics) this.thumbTimer = setInterval(() => this.page.screenshot({ type: 'jpeg', quality: 45, scale: 'css' }).then(b => this.metrics.thumb(this.name, b.toString('base64'))).catch(() => {}), 2000);
      await this.readState(); this.ev('login', `화면 접속 · 골드 ${this.st.gold}`);
      while (this.running && this.st.games < this.maxGames) {
        if (this.paused || this.manual) { await this.hold(); continue; }
        await this.step(); await sleep(think(this.speed, { legal: [] }) / 2);
      }
      this.status('stopped');
    } catch (e) { this.status('error', { error: e.message }); this.ev('error', e.message); }
    finally { this.running = false; clearInterval(this.thumbTimer); }
  }
  async stop() { this.running = false; clearInterval(this.thumbTimer); try { await this.ctx.close(); } catch (_) {} }
  async login() {
    const p = this.page; await p.goto(this.base + '/login.html', { waitUntil: 'domcontentloaded' });
    if (!/login/.test(p.url())) return this.ready();
    await this.click(SEL.login.user); await this.typeText(this.account.username, this.speed === 'human' ? 70 : 5);
    await this.click(SEL.login.pass); await this.typeText(this.account.password, this.speed === 'human' ? 60 : 5);
    await this.click(SEL.login.go);
    await p.waitForURL(u => !/login/.test(String(u)), { timeout: 15000 });
    await this.ready();
  }
  async ready() { await this.page.waitForFunction(`typeof ServerStore !== 'undefined' && ServerStore.wallet && typeof Economy !== 'undefined'`, null, { timeout: 30000 }); await sleep(800); }
  async toMenu() { await this.js(`(() => { try { if (typeof goToMenu === 'function' && document.querySelector('#overlay.show')) goToMenu(); } catch (_) {} document.getElementById('menu').classList.remove('hidden'); showScreen('main'); })()`).catch(() => {}); await sleep(300); }

  async step() {
    await this.readState();
    const a = B.next(this.st, this.persona), g0 = this.st.games;
    if (a.why && a.order) this.status(this.state, { last: a.why });
    try {
      if (a.type === 'shop') await this.doShop(a.advice);
      else if (a.type === 'optimize') await this.doOptimize(a.opt);
      else if (a.type === 'odds') { this.status('thinking'); this.st.odds = await this.planner.odds(this.st.deck, this.st.heroPower); this.st.oddsKey = D.deckKey(this.st.deck); }
      else if (a.type === 'rest') { const o = this.order; this.status('idle', { last: '💤 쉬는 중 (지시)' }); const t = Date.now(); while (this.running && Date.now() - t < a.ms && this.order === o) await sleep(500); }
      else if (a.type === 'pvp') await this.doPvp();
      else await this.doAi(a.type === 'bet' ? a : null);
    } catch (e) { this.ev('error', `${a.type}: ${e.message}`); await this.toMenu(); await sleep(1500); }
    const msg = B.afterStep(this.st, a, { played: this.st.games > g0 });
    if (this.st.order && this.st.order !== this.order) this.order = this.st.order;
    if (msg) { this.order = null; this.ev('order', msg); if (this.onOrderDone) this.onOrderDone(this); this.status(this.state); }
  }

  // ---------- 상점 ----------
  async doShop(adv) {
    this.status('shop', { last: adv.reason });
    if (adv.action === 'disenchant') { await this.js(`ServerStore.disenchantExtra()`); this.ev('shop', adv.reason); return this.readState(); }
    if (adv.action === 'craft') { const r = await this.js(`ServerStore.craft(${JSON.stringify(adv.card)})`); if (r && r.ok) { this.st.crafted++; this.ev('shop', adv.reason); } return this.readState(); }
    await this.toMenu();
    if (!(await this.clickText('상점'))) await this.fallback('상점 열기', `openShop()`);
    await sleep(800);
    let left = adv.count;
    while (left > 0 && this.running) {
      const five = left >= 5, sel = five ? SEL.shopBuy5 : SEL.shopBuy1;
      await this.page.waitForFunction(s => { const b = document.querySelector(s); return b && !b.disabled; }, sel, { timeout: 8000 }).catch(() => {});
      if (!(await this.click(sel))) await this.fallback('팩 사기', `shopBuy(${five ? 5 : 1})`);
      await this.watchPack(); left -= five ? 5 : 1; this.st.packs += five ? 5 : 1; if (this.metrics) this.metrics.econ.packs += five ? 5 : 1;
    }
    const before = this.st.collection.size(); await this.readState();
    this.ev('shop', `${adv.reason} → 카드 ${this.st.collection.size() - before}장 늘어남`);
    await this.toMenu();
  }
  async watchPack() {
    const p = this.page;
    for (let k = 0; k < 12; k++) {                                                     // 팩마다: 팩 누르기 → 모두 뒤집기 → 다음
      if (!(await p.locator(SEL.packModal).count())) { await sleep(500); if (!(await p.locator(SEL.packModal).count())) return; }
      if (await this.click(SEL.pkPack, { timeout: 600 })) { await sleep(1300); continue; }
      if (await this.click(SEL.pkFlipAll, { timeout: 600 })) { await sleep(1500); continue; }
      if (await this.click(SEL.pkNext, { timeout: 600 })) { await sleep(700); continue; }
      const slots = p.locator('#packModal .pk-slot:not(.flipped)');
      if (await slots.count()) { await this.clickEl(slots.first()); await sleep(400); continue; }
      if (await this.clickText('닫기') || await this.clickText('확인')) { await sleep(500); continue; }
      await this.fallback('팩 창 닫기', `document.getElementById('packModal').classList.remove('show')`); return;
    }
  }
  async doOptimize(extra) {
    this.status('thinking', { last: '덱 최적화' });
    const r = await this.planner.optimize(this.st.deck, this.st.collection, extra, { self: this.account.username, heroPower: this.st.heroPower });
    if (r.changed) {
      const s = await this.js(`fetch('/api/deck', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deck: ${JSON.stringify(r.deck)} }) }).then(x => x.status)`);
      if (s === 200) { r.notes.forEach(n => this.ev('deck', n)); B.afterOptimize(this.st, r.deck, r.heroPower); this.st.odds = null; await this.page.reload(); await this.ready(); }
      else { this.ev('deck', `덱 저장 거부 ${s}`); B.afterOptimize(this.st, this.st.deck); }
    } else { B.afterOptimize(this.st, this.st.deck, r.heroPower); this.ev('deck', '덱 점검: 지금 덱 유지' + (r.hpChanged ? ' · ' + r.notes[r.notes.length - 1] : '')); }
    if (r.hpChanged) this.st.odds = null;
    await this.applyHeroPower();
    Meta.record(this.account.username, { name: this.name, deck: this.st.deck, heroPower: this.st.heroPower });
  }

  // 화면의 영웅 능력 선택(이 기기 저장)을 이 덱에 고른 것으로. 'random' 도 화면이 아는 값
  applyHeroPower() { const h = this.st.heroPower; return h ? this.js(`(() => { try { HeroPowerPref.set(${JSON.stringify(h)}); } catch (_) {} })()`).catch(() => {}) : Promise.resolve(); }

  // ---------- AI 대전 · 배팅 ----------
  async doAi(bet) {
    const kind = bet ? 'bet' : 'ai';
    this.status(kind, { last: bet ? `${bet.ai === 'hard' ? '상급' : '중급2'} 배팅 ${bet.bet}G ${bet.tier}%` : 'AI 대전 (중급2)' });
    await this.toMenu();
    if (!(await this.clickText('AI 대전'))) await this.fallback('AI 대전 화면', `showScreen('difficulty')`);
    await sleep(500);
    const hard = bet && bet.ai === 'hard', lvl = hard ? '상급' : '중급2', key = hard ? 'hard' : 'normal2';
    if (!(await this.click(this.page.locator('#difficultyList button', { hasText: lvl }).first()))) await this.fallback(lvl, `openPlayMode('${key}')`);
    await sleep(500);
    if (!bet) { if (!(await this.click(SEL.btnNormal))) await this.fallback('일반 모드', `startGame(curKey, { mode: 'normal' })`); }
    else {
      if (!(await this.click(SEL.btnBet))) await this.fallback('배팅 모드', `openBetScreen()`);
      await sleep(400);
      if (!(await this.click(SEL.tier(bet.tier)))) await this.fallback('배당 고르기', `(() => { betTier = ${bet.tier}; refreshBetUI(); })()`);
      if (await this.click(SEL.betInput)) { await this.press('Control+A'); await this.typeText(String(bet.bet), 60); }
      else await this.fallback('금액 입력', `(() => { document.getElementById('betInput').value = ${bet.bet}; refreshBetUI(); })()`);
      await sleep(300);
      this.ev('bet', bet.reason);
      if (!(await this.click(SEL.betGo))) await this.fallback('배팅 시작', `confirmBet()`);
      if (this.metrics) this.metrics.econ.goldBet += bet.bet;
      await sleep(1200); await this.clickText('대전 시작').catch(() => {});                // 특성 뽑기 연출 → 대전 시작
    }
    const before = this.st.gold;
    const res = await this.playBattle();
    await this.readState();
    GameLog.record({ u: this.account.username, kind, ai: bet ? bet.ai || 'mid' : 'mid', n: bet ? (bet.ai === 'hard' ? R.hardCheatCount(bet.tier) : R.cheatCount(bet.tier)) : 0, s: B.deckStrength(this.st), hp: this.st.heroPower || null, r: res });
    B.afterGame(this.st, kind, res, 0);
    if (this.metrics) { this.metrics.game(kind, res === 1); if (this.st.gold > before) this.metrics.econ.goldWon += this.st.gold - before; }
    this.ev(kind, `${bet ? '배팅' : 'AI 대전'} ${res === 1 ? '승' : res === 0 ? '패' : '무'} · 골드 ${before} → ${this.st.gold}`);
    await this.toMenu();
  }

  // ---------- 유저 대전 ----------
  async doPvp() {
    this.status('queue', { last: '상대 찾는 중' });
    await this.toMenu();
    if (!(await this.clickText('유저 대전'))) await this.fallback('유저 대전 화면', `PvpClient.openScreen()`);
    await sleep(1500);
    if (!(await this.click(SEL.pvpFind, { timeout: 5000 }))) { this.ev('pvp', '상대 찾기 버튼을 못 누름'); return; }
    const t0 = Date.now();
    while (this.running) {
      const b = await this.battle(); if (b && b.mode === 'pvp' && !b.over) break;
      if (Date.now() - t0 > this.queueTimeoutMs) { await this.click(SEL.pvpFind); this.ev('pvp', '상대 없음 → 취소'); return; }
      await sleep(700);
    }
    this.status('pvp', { last: '유저 대전 중' });
    const before = this.st.gold, res = await this.playBattle();
    await sleep(1000); await this.readState();
    GameLog.record({ u: this.account.username, kind: 'pvp', ai: 'mid', n: 0, s: B.deckStrength(this.st), hp: this.st.heroPower || null, r: res });
    B.afterGame(this.st, 'pvp', res, 0);
    if (this.metrics) { this.metrics.game('pvp', res === 1); if (this.st.gold > before) this.metrics.econ.goldWon += this.st.gold - before; }
    this.ev('pvp', `유저 대전 ${res === 1 ? '승' : res === 0 ? '패' : '무'} · 골드 ${before} → ${this.st.gold}`);
    await this.toMenu();
  }

  // ---------- 한 판 (AI·배팅·유저 대전 공통: 화면 안의 판) ----------
  async playBattle() {
    const pilot = getBot(this.pilotName).bot, t0 = Date.now(); let mullDone = false, stuck = 0;
    while (this.running && Date.now() - t0 < 30 * 60 * 1000) {
      await this.hold();
      const b = await this.battle();
      if (!b) { await sleep(500); continue; }
      if (b.mull && !mullDone) { mullDone = true; await this.doMulligan(b); continue; }
      if (b.over || b.overlay) { await sleep(1500); return this.resultOf(); }
      if (b.turn !== b.my || b.busy || b.anim || !(b.view.legal || []).length) { await sleep(250); continue; }
      await sleep(think(this.speed, b.view));
      const { a, by } = safeDecide(pilot, b.view, (who, e) => { const k = who + e.message; this.errSeen = this.errSeen || new Set(); if (!this.errSeen.has(k)) { this.errSeen.add(k); this.ev('error', `${who === 'pilot' ? '학습 봇 판단 오류 → 규칙 봇이 대신' : '규칙 봇 오류'}: ${e.message}`); } });
      const ok = await this.doAction(a, b);
      try { require('node:fs').mkdirSync(require('node:path').join(__dirname, '..', 'out'), { recursive: true }); require('node:fs').appendFileSync(require('node:path').join(__dirname, '..', 'out', 'pvp_trace.log'), `[${new Date().toISOString().slice(11, 23)}] ${this.name}(브라우저) ${b.mode} 턴 ${b.turn}/내 ${b.my} busy ${b.busy} 행동수 ${(b.view.legal || []).length} → ${JSON.stringify(a)} (${by}) 클릭 ${ok ? '성공' : '실패→직접 호출'}\n`); } catch (_) {}
      if (!ok) { stuck++; await this.fallback(`행동 ${a.type}`, `(() => { ui.selected = null; ui.place = null; ui.pending = null; ui.busy = false; return playerAction(${JSON.stringify(a)}); })()`); }
      else stuck = 0;
      await this.waitChange(b, 4000);
    }
    return 0.5;
  }
  // 판 결과: AI 대전은 엔진 상태(Host.state.winner), 유저 대전은 결과 창 글자
  async resultOf() {
    return this.js(`(() => {
      if (game && game.mode !== 'pvp' && typeof Host !== 'undefined' && Host.state && Host.state.over) return Host.state.winner === null ? 0.5 : Host.state.winner === MY ? 1 : 0;
      if (view && view.over && view.winner !== undefined) return view.winner === null ? 0.5 : view.winner === MY ? 1 : 0;
      const t = (document.getElementById('overlayText') || {}).textContent || '';
      return /승리/.test(t) ? 1 : /패배/.test(t) ? 0 : 0.5; })()`).catch(() => 0.5);
  }
  async doMulligan(b) {
    await sleep(think(this.speed, { legal: [] }));
    const start = await this.js(`(() => [...document.querySelectorAll('#mulliganGrid .mull-card')].map(e => +e.dataset.mid))()`).catch(() => []);
    const ids = chooseMulligan(b.view.me.hand, start, { first: !(b.view.me.hand || []).some(c => /동전/.test(c.name || '')) });
    for (const id of ids) await this.click(SEL.mullCard(id));
    await sleep(400);
    if (!(await this.click(SEL.mullOk))) await this.fallback('멀리건 확정', `document.getElementById('mulliganOk').click()`);
    await sleep(1500);
  }
  async waitChange(b, ms) { const s0 = this.sig(b), t = Date.now(); while (Date.now() - t < ms) { await sleep(150); const n = await this.battle(); if (!n || n.over || this.sig(n) !== s0 || n.turn !== b.turn) return true; } return false; }
  targetLoc(t, b) {
    const p = this.page; if (!t) return null;
    if (t.kind === 'hero') return p.locator(t.seat === b.my ? SEL.myHero : SEL.oppHero).first();
    if (t.kind === 'minion') return p.locator(`${t.seat === b.my ? SEL.myZone : SEL.oppZone} .card[data-id="${t.id}"]`).first();
    if (t.kind === 'hand') { const i = b.view.me.hand.findIndex(c => c.id === t.id); return i < 0 ? null : p.locator(SEL.hand).nth(i); }
    return null;
  }
  // 행동 하나를 클릭으로. 화면이 바뀌면 true
  async doAction(a, b) {
    const p = this.page, v = b.view;
    const go = async loc => loc && await this.clickEl(loc);
    if (a.type === 'END_TURN') return (await this.click(SEL.endTurn)) && this.waitChange(b, 2500);
    if (a.type === 'CHOOSE') return (await go(p.locator(SEL.discover).nth(a.index))) && this.waitChange(b, 2500);
    if (a.type === 'TARGET') return (await go(this.targetLoc(a.target, b))) && this.waitChange(b, 2500);
    if (a.type === 'ATTACK' || a.type === 'HERO_ATTACK') {
      const src = a.type === 'ATTACK' ? p.locator(`${SEL.myZone} .card[data-id="${a.attackerId}"]`).first() : p.locator(SEL.myHero).first();
      if (!(await go(src))) return false; await sleep(250);
      return (await go(this.targetLoc(a.target, b))) && this.waitChange(b, 2500);
    }
    if (a.type === 'PLAY_CARD') {
      const i = v.me.hand.findIndex(c => c.id === a.cardId), card = v.me.hand[i]; if (i < 0) return false;
      if (!(await go(p.locator(SEL.hand).nth(i)))) return false; await sleep(300);
      if (card.type !== 'spell' && v.me.board.length) {                                // 하수인: 놓을 자리 (오른쪽 끝)
        const z = await this.ensureVisible(p.locator(SEL.myZone).first()); if (z) { await this.moveTo(z.x + z.width - 20, z.y + z.height / 2); await this.allow([[this.mouse.x, this.mouse.y]], 3000); await p.mouse.down(); await p.mouse.up(); this.clicks++; await sleep(300); }
      }
      if (a.target) { await sleep(200); await go(this.targetLoc(a.target, b)); }
      return this.waitChange(b, 2500);
    }
    return false;                                                                       // HERO_POWER 등: 직접 호출로
  }
}

// 브라우저 띄우기: playwright 의 크로미움 → 없으면 PC 에 설치된 크롬(channel 'chrome') → CHROME_PATH
async function launchBrowser({ headed = false } = {}) {
  let pw; try { pw = require('playwright'); } catch (_) { throw new Error('playwright 가 없습니다: npm install playwright'); }
  const opts = { headless: !headed, args: ['--window-size=1280,760'] };
  if (process.env.CHROME_PATH) return pw.chromium.launch({ ...opts, executablePath: process.env.CHROME_PATH });
  try { return await pw.chromium.launch(opts); }
  catch (e) { try { return await pw.chromium.launch({ ...opts, channel: 'chrome' }); } catch (_) { throw new Error('브라우저를 못 띄움: npx playwright install chromium 또는 크롬 설치 (또는 CHROME_PATH)'); } }
}

// --check: 내 화면에 선택자·함수가 다 있는지
async function check(base, account, { headed = false } = {}) {
  const browser = await launchBrowser({ headed });
  const bot = new BrowserBot({ base, account, browser, speed: 'fast', thumbs: false });
  bot.running = true; bot.ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } }); bot.page = await bot.ctx.newPage();
  await bot.login();
  const sel = await bot.page.evaluate(list => list.map(s => [s, !!document.querySelector(s)]), CHECK_SELECTORS);
  const glob = await bot.page.evaluate(`(${JSON.stringify(CHECK_GLOBALS)}).map(n => { try { return [n, eval('typeof ' + n) !== 'undefined']; } catch (_) { return [n, false]; } })`);
  const texts = await bot.page.evaluate(() => ['상점', 'AI 대전', '유저 대전'].map(t => [t, [...document.querySelectorAll('button')].some(b => b.textContent.includes(t))]));
  await browser.close();
  return { selectors: sel, globals: glob, buttons: texts };
}

module.exports = { BrowserBot, SEL, check, launchBrowser, GATE_JS };

if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const base = o.server || process.env.GAME_SERVER || 'http://localhost:3000';
  const acc = require('./accounts.js').pick(1)[0];
  if (!acc) { console.error('계정이 없습니다: node bots\\accounts.js create 1'); process.exit(1); }
  if (o.check) {
    check(base, acc, { headed: !!o.headed }).then(r => {
      const show = (t, l) => { console.log(t); l.forEach(([k, ok]) => console.log(`  ${ok ? '✓' : '✗'} ${k}`)); };
      show('선택자', r.selectors); show('화면 함수', r.globals); show('메뉴 버튼 글자', r.buttons);
      const miss = [...r.selectors, ...r.globals, ...r.buttons].filter(x => !x[1]).length;
      console.log(miss ? `\n✗ ${miss}개 없음 → bots\\browser_bot.js 맨 위 SEL 을 화면에 맞게 고치세요 (없으면 직접 호출로 넘어갑니다)` : '\n모두 있음');
    }).catch(e => { console.error('오류:', e.message); process.exit(1); });
  } else console.log('사용: node bots\\browser_bot.js --check [--server=...]   (봇 실행은 demo\\runner.js)');
}
