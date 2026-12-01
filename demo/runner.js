'use strict';
// 시연 실행기: 봇 여러 명을 띄우고, 대시보드(웹 페이지)로 실시간 상황을 보여 준다.
//
//   node demo\runner.js --server=http://localhost:3000 --socket=6 --browser=2 [--headed] [--speed=human|fast] [--budget=light|full] [--port=3100]
//   → 브라우저에서 http://localhost:3100 (대시보드)
//
// 대시보드에서: 봇 추가(소켓·브라우저) / 빼기 / 일시정지 / 전체 정지 / 동시성 시나리오 실행
// 계정: bots\accounts.json (node bots\accounts.js create 8). 봇에게 안 준 계정은 시나리오가 쓴다.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { Metrics } = require('../bots/metrics.js');
const { Planner } = require('../bots/planner.js');
const { SocketBot } = require('../bots/socket_bot.js');
const Accounts = require('../bots/accounts.js');
const { SCENARIOS, runScenario } = require('./scenarios.js');
const { PERSONA_IDS } = require('../sim/brain.js');
const B = require('../sim/brain.js');
const Orders = require('../bots/orders.js');

async function startRunner(o = {}) {
  const base = require('../bots/api.js').normBase(o.server || process.env.GAME_SERVER || 'http://localhost:3000');
  const metrics = new Metrics();
  const planner = new Planner({ budget: o.budget || 'light', workers: o.workers ? +o.workers : Math.max(1, os.cpus().length - 2) });
  const personas = o.personas ? String(o.personas).split(',') : PERSONA_IDS;
  const all = Accounts.load(), used = new Set(), bots = new Map();
  let browser = null, pIdx = 0;
  const log = o.quiet ? () => {} : s => console.log(s);

  // 이번 실행에 쓸 계정: --accounts=a,b,c 로 고르면 그 계정만 (제어판 체크박스)
  const pickSet = o.accounts ? new Set(String(o.accounts).split(',').filter(Boolean)) : null;
  const pool = () => (pickSet ? all.filter(a => pickSet.has(a.username)) : all);
  const freeAccounts = () => all.filter(a => !used.has(a.username));
  const resting = new Map();                                          // 자동 운영: 쉬는 중인 계정 → 다시 들어올 시각
  const take = (n, names) => {
    const src = names ? all.filter(a => names.includes(a.username)) : pool();
    const l = src.filter(a => !used.has(a.username) && !(resting.get(a.username) > Date.now())).slice(0, n); l.forEach(a => used.add(a.username)); return l;
  };
  async function getBrowser() {
    if (browser) return browser;
    browser = await require('../bots/browser_bot.js').launchBrowser({ headed: !!o.headed });
    return browser;
  }
  // onEnd(bot, why): 봇이 끝났을 때 (자동 운영이 쓴다). session: 이번 접속에서 할 판 수
  async function add(kind, n = 1, names = null, { session, onEnd } = {}) {
    const accs = take(n, names); if (accs.length < n && !onEnd) log(`쓸 수 있는 계정이 모자랍니다 (${accs.length}/${n}) → 계정을 더 만들거나 다른 봇을 빼세요`);
    for (const acc of accs) {
      // 성격은 계정마다 고정: accounts.json 에 적힌 것 → 지난번 상태 파일 → 새로 정해서 accounts.json 에 저장
      let persona = acc.persona;
      if (!persona) { const sv = require('../bots/socket_bot.js').loadBotState(acc.username); persona = sv && sv.persona; }
      if (!persona || (o.personas && !personas.includes(persona))) persona = personas[pIdx++ % personas.length];
      if (acc.persona !== persona) { acc.persona = persona; Accounts.setPersona(acc.username, persona); }
      const order = Orders.get(acc.username);
      const onOrderDone = () => Orders.set(acc.username, null);                     // '한 번' 지시가 끝나면 지운다
      const common = { order, onOrderDone, base, account: acc, persona, metrics, planner, speed: o.speed || 'human', maxGames: session || (o.games ? +o.games : Infinity), queueTimeoutMs: o.queueTimeout ? +o.queueTimeout * 1000 : 90000 };
      let bot;
      if (kind === 'browser') { const { BrowserBot } = require('../bots/browser_bot.js'); const vp = /^(\d+)x(\d+)$/.exec(String(o.viewport || '')); bot = new BrowserBot({ ...common, browser: await getBrowser(), headed: !!o.headed, viewport: vp ? { width: +vp[1], height: +vp[2] } : undefined }); }
      else bot = new SocketBot(common);
      bots.set(bot.name, { bot, kind, account: acc });
      const name = bot.name; bot.start().finally(() => {
        const b = bots.get(name); if (!b || b.bot !== bot) return;
        if (onEnd) { bots.delete(name); used.delete(acc.username); onEnd(bot, bot.state === 'error' ? 'error' : 'done', acc); }
        else if (!bot.running) metrics.bot(name, { state: 'stopped' });
      });
      log(`+ ${kind} 봇 ${bot.name} (${persona})${order ? ' · 지시 ' + B.orderLabel(order) : ''}`);
      if (order) metrics.event(bot.name, 'order', `📣 지시 이어서: ${B.orderLabel(order)}`);
      await new Promise(r => setTimeout(r, o.stagger ? +o.stagger : 1200));          // 한꺼번에 몰리지 않게 조금씩
    }
  }
  async function remove(n = 1, names = null) {
    const list = names ? [...bots.values()].filter(b => names.includes(b.account.username) || names.includes(b.bot.name)) : [...bots.values()].slice(-n);
    for (const b of list) { await b.bot.stop(); bots.delete(b.bot.name); used.delete(b.account.username); metrics.dropBot(b.bot.name); log(`- 봇 ${b.bot.name}`); }
  }
  const pause = on => { for (const b of bots.values()) b.bot.paused = on; };   // 직접 조작 중인 봇은 manual 로 따로 멈춰 있다
  const findRun = names => [...bots.values()].filter(b => names.includes(b.account.username) || names.includes(b.bot.name));
  // 지시: 저장(다음 접속에도) + 실행 중이면 다음 행동부터
  function giveOrder(names, raw) {
    const order = B.normOrder(raw), label = order ? B.orderLabel(order) : '🔄 자동 (성격대로)';
    for (const u of names) {
      const a = all.find(x => x.username === u || x.nickname === u); if (!a) continue;
      Orders.set(a.username, order);
      const run = findRun([a.username])[0];
      if (run) { run.bot.setOrder(order); metrics.event(run.bot.name, 'order', `📣 지시: ${label}`); }
      else metrics.event(a.nickname || a.username, 'order', `📣 지시 저장 (다음 접속 때): ${label}`);
    }
  }
  async function setManual(names, on) {
    for (const b of findRun(names)) { if (b.kind !== 'browser') { metrics.event(b.bot.name, 'manual', '소켓 봇은 화면이 없어 직접 조작할 수 없습니다'); continue; } await b.bot.setManual(on); }
  }
  async function stopAll() { auto.stop(); await Promise.all([...bots.values()].map(b => b.bot.stop())); for (const b of bots.values()) used.delete(b.account.username); bots.clear(); log('전체 정지'); }
  let rot = 0;   // 시나리오마다 다른 계정을 쓰도록 돌려 가며 (골드를 쓴 계정이 다음 시나리오에 또 걸리지 않게)
  const scenarioCtx = () => ({ base, metrics, free: () => freeAccounts().length, stormSize: +(o.storm || 8),
    accounts: n => { const f = freeAccounts(); if (!f.length) return []; const out = []; for (let i = 0; i < Math.min(n, f.length); i++) out.push(f[(rot + i) % f.length]); rot += n; return out; } });

  // ---------- 자동 운영: 봇들이 사람처럼 들어왔다 나갔다 한다 ----------
  //  목표 동시 접속 = min~max 사이를 period 초 주기로 천천히 오르내림 (+ 조금 흔들림)
  //  봇은 들어오면 session 판(2~6) 하고 나가서 rest 초(30~180) 쉬고 다시 들어온다. 오류로 멈춘 봇은 20초 뒤 다시.
  const auto = (() => {
    const cfg = { on: false, min: 3, max: 8, period: 600, sessMin: 2, sessMax: 6, restMin: 30, restMax: 180, kind: 'socket' };
    let timer = null, t0 = Date.now(), target = 0, restarts = 0, joins = 0, leaves = 0;
    const rnd = (a, b) => a + Math.random() * (b - a);
    const onEnd = (bot, why, acc) => {
      leaves++; const rest = why === 'error' ? 20 : rnd(cfg.restMin, cfg.restMax); if (why === 'error') restarts++;
      resting.set(acc.username, Date.now() + rest * 1000);
      metrics.bot(bot.name, { state: 'resting', last: `${why === 'error' ? '오류 → ' : ''}${Math.round(rest)}초 쉬는 중` });
      metrics.event(bot.name, 'auto', why === 'error' ? `오류로 멈춤 → ${Math.round(rest)}초 뒤 다시 접속` : `접속 종료 (이번 접속 ${bot.st ? bot.st.games : '?'}판 누적) → ${Math.round(rest)}초 휴식`);
    };
    async function tick() {
      if (!cfg.on) return;
      const ph = ((Date.now() - t0) / 1000) / cfg.period * 2 * Math.PI;
      target = Math.round(cfg.min + (cfg.max - cfg.min) * (0.5 - 0.5 * Math.cos(ph)) + rnd(-0.6, 0.6));
      target = Math.max(cfg.min, Math.min(cfg.max, target));
      const online = [...bots.values()].filter(b => b.bot.running).length;
      if (online < target) {
        const ready = pool().filter(a => !used.has(a.username) && !(resting.get(a.username) > Date.now()));
        if (ready.length) {
          const acc = ready[Math.floor(Math.random() * ready.length)], session = Math.round(rnd(cfg.sessMin, cfg.sessMax));
          joins++; metrics.event(acc.nickname || acc.username, 'auto', `접속 (이번엔 ${session}판 할 예정 · 목표 ${target}명)`);
          await add(cfg.kind, 1, [acc.username], { session, onEnd });
        }
      } else if (online > target + 1) {                                 // 많으면 대전 중이 아닌 봇 하나를 내보낸다
        const idle = [...bots.values()].find(b => b.bot.running && !['pvp', 'ai', 'bet', 'queue'].includes(b.bot.state));
        if (idle) { idle.bot.maxGames = 0; idle.bot.running = false; }
      }
    }
    return {
      set(b) {
        for (const k of ['min', 'max', 'period', 'sessMin', 'sessMax', 'restMin', 'restMax']) if (Number.isFinite(+b[k]) && b[k] !== undefined && b[k] !== '') cfg[k] = Math.max(0, +b[k]);
        if (cfg.max < cfg.min) cfg.max = cfg.min;
        if (b.kind === 'browser' || b.kind === 'socket') cfg.kind = b.kind;
        if (b.on !== undefined) { cfg.on = !!b.on; if (cfg.on && !timer) { t0 = Date.now(); timer = setInterval(() => tick().catch(e => metrics.event('자동 운영', 'error', e.message)), 3000); tick(); } if (!cfg.on && timer) { clearInterval(timer); timer = null; } }
        log(`자동 운영 ${cfg.on ? '켜짐' : '꺼짐'} · 동시 접속 ${cfg.min}~${cfg.max}명`);
      },
      info: () => ({ ...cfg, target, joins, leaves, restarts, resting: [...resting.values()].filter(t => t > Date.now()).length }),
      stop() { if (timer) clearInterval(timer); timer = null; cfg.on = false; },
    };
  })();

  // ---------- 대시보드 서버 ----------
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const clients = new Set();
  // 게임 서버 v179 상태 (/api/admin/stats): 서버가 직접 잰 접속자 · 대기열 · 판 · 이벤트 루프 지연 · DB 크기 · 백업.
  //  게임 서버를 STATS_TOKEN=<비밀값> 으로 켜고, 실행기도 같은 STATS_TOKEN 으로 켜면 3초마다 읽는다 (없으면 칸이 안 보임)
  let srvStats = null; const statsToken = o.statsToken || process.env.STATS_TOKEN || '';
  const statsApi = new (require('../bots/api.js').Api)(base);
  const pollStats = async () => { if (!statsToken) return; const r = await statsApi.adminStats(statsToken); srvStats = r.ok ? r.data : { error: r.status === 404 ? '게임 서버가 v179 보다 예전' : r.status === 401 ? 'STATS_TOKEN 이 서버와 다름' : `읽기 실패 ${r.status}` }; };
  const statsTimer = setInterval(() => pollStats().catch(() => {}), 3000); statsTimer.unref(); pollStats().catch(() => {});
  const snap = () => ({ ...metrics.snapshot(), srv: srvStats, auto: auto.info(),
    accounts: all.map(a => ({ username: a.username, nickname: a.nickname, persona: a.persona || '', online: used.has(a.username), restUntil: resting.get(a.username) || 0 })),
    orders: Object.fromEntries(Object.entries(Orders.load()).map(([u, o]) => [u, { ...o, label: B.orderLabel(o) }])),
    personas: Object.fromEntries(Object.entries(require('../sim/brain.js').PERSONAS).map(([k, v]) => [k, { label: v.label, icon: v.icon, desc: v.desc }])), server: base, planner: { waiting: planner.waiting, running: planner.running }, freeAccounts: freeAccounts().length, scenariosList: SCENARIOS.map(s => ({ id: s.id, title: s.title, expect: s.expect })) });
  const tick = setInterval(() => { const d = 'data: ' + JSON.stringify(snap()) + '\n\n'; for (const c of clients) c.write(d); }, 1000);
  const body = req => new Promise(r => { let s = ''; req.on('data', c => { s += c; }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch (_) { r({}); } }); });
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    try {
      if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(html); }
      if (u.pathname === '/api/state') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(snap())); }
      if (u.pathname === '/api/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); clients.add(res); req.on('close', () => clients.delete(res)); return; }
      if (u.pathname.startsWith('/thumb/')) { const b = metrics.thumbs.get(decodeURIComponent(u.pathname.slice(7))); if (!b) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(Buffer.from(b, 'base64')); }
      if (req.method === 'POST' && u.pathname === '/api/control') {
        const b = await body(req), n = Math.max(1, Math.min(50, +b.n || 1));
        const names = Array.isArray(b.names) && b.names.length ? b.names.map(String) : null;
        if (b.cmd === 'add') add(b.kind === 'browser' ? 'browser' : 'socket', names ? names.length : n, names).catch(e => metrics.event('실행기', 'error', e.message));
        else if (b.cmd === 'remove') await remove(n, names);
        else if (b.cmd === 'auto') auto.set(b);
        else if (b.cmd === 'persona' && require('../sim/brain.js').PERSONAS[b.persona]) {   // 성격 바꾸기 (실행 중인 봇도 다음 행동부터)
          for (const u of names || []) { const a = all.find(x => x.username === u); if (!a) continue; a.persona = b.persona; Accounts.setPersona(u, b.persona);
            const run = [...bots.values()].find(x => x.account.username === u); if (run) { run.bot.persona = b.persona; metrics.event(run.bot.name, 'persona', `성격 → ${require('../sim/brain.js').PERSONAS[b.persona].label}`); } }
        }
        else if (b.cmd === 'order') giveOrder(names || [], b.order || {});
        else if (b.cmd === 'manual') await setManual(names || [], !!b.on);
        else if (b.cmd === 'pause') pause(true); else if (b.cmd === 'resume') pause(false);
        else if (b.cmd === 'stop') await stopAll();
        res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
      }
      if (req.method === 'POST' && u.pathname === '/api/scenario') {
        const b = await body(req), ids = b.id === 'all' ? SCENARIOS.map(s => s.id) : [b.id];
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true}');
        for (const id of ids) { const r = await runScenario(id, scenarioCtx()); log(`시나리오 ${r.title}: ${r.skip ? '건너뜀' : r.pass ? '통과' : '실패'}`); }
        return;
      }
      res.writeHead(404); res.end();
    } catch (e) { res.writeHead(500); res.end(e.message); }
  });
  const port = o.port === undefined ? 3100 : +o.port;
  await new Promise(r => server.listen(port, r));
  log(`대시보드: http://localhost:${server.address().port}   게임 서버: ${base}   계정 ${all.length}개`);
  if (o.auto) auto.set({ on: true, min: o.autoMin ?? 3, max: o.autoMax ?? 8, period: o.autoPeriod, kind: o.browser && !o.socket ? 'browser' : 'socket' });
  else if (+o.socket) await add('socket', +o.socket);
  if (+o.browser) await add('browser', +o.browser);
  return {
    metrics, planner, bots, add, remove, stopAll, giveOrder, setManual, port: server.address().port, scenario: id => runScenario(id, scenarioCtx()),
    auto,
    async close() { auto.stop(); clearInterval(tick); await stopAll(); for (const c of clients) c.end(); server.close(); planner.close(); if (browser) await browser.close().catch(() => {}); },
  };
}

module.exports = { startRunner };

if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  startRunner(o).then(r => {
    const bye = async () => { console.log('\n정리 중…'); await r.close(); process.exit(0); };
    process.on('SIGINT', bye); process.on('SIGTERM', bye);
  }).catch(e => { console.error('오류:', e.message); process.exit(1); });
}
