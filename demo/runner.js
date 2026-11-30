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

async function startRunner(o = {}) {
  const base = (o.server || process.env.GAME_SERVER || 'http://localhost:3000').replace(/\/$/, '');
  const metrics = new Metrics();
  const planner = new Planner({ budget: o.budget || 'light', workers: o.workers ? +o.workers : Math.max(1, os.cpus().length - 2) });
  const personas = o.personas ? String(o.personas).split(',') : PERSONA_IDS;
  const all = Accounts.load(), used = new Set(), bots = new Map();
  let browser = null, pIdx = 0;
  const log = o.quiet ? () => {} : s => console.log(s);

  const freeAccounts = () => all.filter(a => !used.has(a.username));
  const take = n => { const l = freeAccounts().slice(0, n); l.forEach(a => used.add(a.username)); return l; };
  async function getBrowser() {
    if (browser) return browser;
    browser = await require('../bots/browser_bot.js').launchBrowser({ headed: !!o.headed });
    return browser;
  }
  async function add(kind, n = 1) {
    const accs = take(n); if (accs.length < n) log(`계정이 모자랍니다 (${accs.length}/${n}) → node bots\\accounts.js create`);
    for (const acc of accs) {
      const persona = personas[pIdx++ % personas.length];
      const common = { base, account: acc, persona, metrics, planner, speed: o.speed || 'human', maxGames: o.games ? +o.games : Infinity, queueTimeoutMs: o.queueTimeout ? +o.queueTimeout * 1000 : 90000 };
      let bot;
      if (kind === 'browser') { const { BrowserBot } = require('../bots/browser_bot.js'); bot = new BrowserBot({ ...common, browser: await getBrowser(), headed: !!o.headed }); }
      else bot = new SocketBot(common);
      bots.set(bot.name, { bot, kind, account: acc });
      const name = bot.name; bot.start().finally(() => { const b = bots.get(name); if (b && !b.bot.running) metrics.bot(name, { state: 'stopped' }); });
      log(`+ ${kind} 봇 ${bot.name} (${persona})`);
      await new Promise(r => setTimeout(r, o.stagger ? +o.stagger : 1200));          // 한꺼번에 몰리지 않게 조금씩
    }
  }
  async function remove(n = 1) {
    const list = [...bots.values()].slice(-n);
    for (const b of list) { await b.bot.stop(); bots.delete(b.bot.name); used.delete(b.account.username); metrics.dropBot(b.bot.name); log(`- 봇 ${b.bot.name}`); }
  }
  const pause = on => { for (const b of bots.values()) b.bot.paused = on; };
  async function stopAll() { await Promise.all([...bots.values()].map(b => b.bot.stop())); for (const b of bots.values()) used.delete(b.account.username); bots.clear(); log('전체 정지'); }
  let rot = 0;   // 시나리오마다 다른 계정을 쓰도록 돌려 가며 (골드를 쓴 계정이 다음 시나리오에 또 걸리지 않게)
  const scenarioCtx = () => ({ base, metrics, free: () => freeAccounts().length, stormSize: +(o.storm || 8),
    accounts: n => { const f = freeAccounts(); if (!f.length) return []; const out = []; for (let i = 0; i < Math.min(n, f.length); i++) out.push(f[(rot + i) % f.length]); rot += n; return out; } });

  // ---------- 대시보드 서버 ----------
  const html = fs.readFileSync(path.join(__dirname, 'dashboard.html'), 'utf8');
  const clients = new Set();
  const snap = () => ({ ...metrics.snapshot(), server: base, planner: { waiting: planner.waiting, running: planner.running }, freeAccounts: freeAccounts().length, scenariosList: SCENARIOS.map(s => ({ id: s.id, title: s.title, expect: s.expect })) });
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
        if (b.cmd === 'add') add(b.kind === 'browser' ? 'browser' : 'socket', n).catch(e => metrics.event('실행기', 'error', e.message));
        else if (b.cmd === 'remove') await remove(n);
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
  if (+o.socket) await add('socket', +o.socket);
  if (+o.browser) await add('browser', +o.browser);
  return {
    metrics, planner, bots, add, remove, stopAll, port: server.address().port, scenario: id => runScenario(id, scenarioCtx()),
    async close() { clearInterval(tick); await stopAll(); for (const c of clients) c.end(); server.close(); planner.close(); if (browser) await browser.close().catch(() => {}); },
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
