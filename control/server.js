'use strict';
// 제어판 서버: control\ui.html 을 보여 주고, 버튼을 누르면 해당 작업(node 명령)을 대신 실행한다.
//   open_ui.bat (또는 node control\server.js) → http://localhost:3099 이 자동으로 열린다.
// 이 PC 안에서만 접속 가능 (127.0.0.1). 작업은 정해진 목록만 실행하고, 입력값은 숫자·정해진 값·경로만 받는다.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn, exec } = require('node:child_process');
const Orders = require('../bots/orders.js');
const brain = () => require(path.join(ROOT, 'sim', 'brain.js'));

const ROOT = path.join(__dirname, '..');
const PORT = +(process.env.UI_PORT || 3099), DEMO_PORT = 3100;
const CFG_FILE = path.join(__dirname, 'config.json');
const DEFAULT_CFG = { server: 'http://localhost:3000', aiDir: '', serverDir: '', models: 'dqn dqn_cheat' };
const loadCfg = () => { try { return { ...DEFAULT_CFG, ...JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) }; } catch (_) { return { ...DEFAULT_CFG }; } };
const saveCfg = c => fs.writeFileSync(CFG_FILE, JSON.stringify(c, null, 1), 'utf8');

const int = (v, lo, hi, d) => { const n = Math.floor(+v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const pick = (v, list, d) => (list.includes(v) ? v : d);
const url = v => { try { const u = new URL(String(v)); if (!/^https?:$/.test(u.protocol)) throw 0; return u.origin; } catch (_) { throw new Error('게임 서버 주소가 올바르지 않습니다: ' + v); } };
const dir = (v, what) => { const d = String(v || '').trim(); if (!d || !fs.existsSync(d)) throw new Error(`${what} 폴더를 찾을 수 없습니다: ${d || '(비어 있음)'}`); return d; };

// 작업 목록: id → (입력, 설정) => { title, args | npm }
const JOBS = {
  install:     () => ({ title: '필요한 패키지 설치 (npm install)', npm: ['install'] }),
  installPw:   () => ({ title: '브라우저 봇용 playwright 설치', npm: ['install', 'playwright'] }),
  syncAi:      (p, c) => ({ title: '학습 폴더에서 모델·엔진 가져오기', args: ['tools/sync.js', 'ai', dir(c.aiDir, '학습'), ...String(c.models || '').split(/[\s,]+/).filter(m => /^[\w-]+$/.test(m))] }),
  syncServer:  (p, c) => ({ title: '게임 서버에서 경제 규칙 가져오기', args: ['tools/sync.js', 'server', dir(c.serverDir, '게임 서버')] }),
  accCreate:   (p, c) => ({ title: `봇 계정 ${int(p.n, 1, 10, 4)}개 만들기`, args: ['bots/accounts.js', 'create', String(int(p.n, 1, 10, 4)), `--server=${url(c.server)}`] }),
  accSamples:  (p) => ({ title: `sample 계정 ${int(p.n, 1, 200, 20)}개 등록`, args: ['bots/accounts.js', 'samples', String(int(p.n, 1, 200, 20))] }),
  accCheck:    (p, c) => ({ title: '계정 로그인 확인', args: ['bots/accounts.js', 'check', `--server=${url(c.server)}`] }),
  browserCheck:(p, c) => ({ title: '브라우저 봇 화면 확인 (선택자)', args: ['bots/browser_bot.js', '--check', `--server=${url(c.server)}`] }),
  check1:      () => ({ title: '검사 1: 시뮬레이션 기반', args: ['tests/check_stage1.js', '120'] }),
  check2:      () => ({ title: '검사 2: 판단 로직', args: ['tests/check_stage2.js'] }),
  checkBots:   () => ({ title: '검사 3: 가짜 서버로 봇·시나리오', args: ['tests/check_bots.js', '4', '3'] }),
  checkGate:   () => ({ title: '검사 4: 브라우저 봇 입력 차단', args: ['tests/check_gate.js'] }),
  checkReal:   (p, c) => ({ title: '검사 5: 실제 서버로 브라우저 봇 유저 대전', args: ['tests/check_real.js', `--server=${url(c.server)}`, `--mode=${p.mode === 'rank' ? 'rank' : 'normal'}`] }),
  economy:     (p) => ({ title: `경제 시뮬레이션 (봇 ${int(p.bots, 2, 8, 5)}명 × ${int(p.games, 5, 300, 60)}판${p.fast ? ', 가볍게' : ''})`,
                 args: ['sim/economy_sim.js', `--bots=${int(p.bots, 2, 8, 5)}`, `--games=${int(p.games, 5, 300, 60)}`, `--bench=${p.fast ? 60 : 120}`, `--benchEvery=${int(p.every, 3, 50, 15)}`, ...(p.fast ? ['--fast'] : [])] }),
  deckOpt:     (p) => ({ title: `덱 최적화 (추천 덱, ${int(p.rounds, 1, 20, 6)}라운드)`, args: ['sim/deck_opt.js', 'default', `--rounds=${int(p.rounds, 1, 20, 6)}`, '--out=decks/opt_ui.json'] }),
  oddsTable:   (p) => ({ title: `승률표 다시 재기 (치트 수별, ${int(p.games, 20, 400, 60)}판)`, args: ['sim/odds_table.js', `--games=${int(p.games, 20, 400, 60)}`] }),
  calibrate:   () => ({ title: '실제 결과로 승률표 보정', args: ['sim/calibrate.js'] }),
  econRl:      (p) => ({ title: `돈 버는 전략 강화학습 (${int(p.episodes, 1000, 1000000, 200000)}판)`, args: ['sim/econ_rl.js', `--episodes=${int(p.episodes, 1000, 1000000, 200000)}`] }),
  cardValues:  (p) => ({ title: `카드 가치표 + 시너지 표 다시 만들기 (${int(p.games, 500, 100000, 5000)}판)`, args: ['sim/card_values.js', `--games=${int(p.games, 500, 100000, 5000)}`] }),
  mulligan:    (p) => ({ title: `멀리건 방식 비교 (${int(p.pairs, 50, 5000, 400)}쌍)`, args: ['sim/mulligan.js', `--pairs=${int(p.pairs, 50, 5000, 400)}`, '--gauntlet=fast'] }),
  heroPower:   (p) => ({ title: `추천 덱 영웅 능력 비교 (${int(p.games, 10, 1000, 60)}판씩)`, args: ['sim/hero_power.js', 'default', `--games=${int(p.games, 10, 1000, 60)}`] }),
  demo:        (p, c) => {
    const names = (Array.isArray(p.accounts) ? p.accounts : []).filter(u => /^[\w가-힣-]{1,32}$/.test(u));
    const auto = !!p.auto, sock = names.length && !auto ? names.length : int(p.socket, 0, 200, 6);
    return { title: auto ? `자동 운영 (동시 접속 ${int(p.autoMin, 0, 200, 3)}~${int(p.autoMax, 0, 200, 8)}명${names.length ? ` · 봇 ${names.length}명 중에서` : ''})` : `시연 실행 (소켓 ${sock} · 브라우저 ${int(p.browser, 0, 10, 0)}${names.length ? ' · 고른 봇' : ''})`, long: true,
      args: ['demo/runner.js', `--server=${url(c.server)}`, `--socket=${auto ? 0 : sock}`, `--browser=${int(p.browser, 0, 10, 0)}`, ...(names.length ? [`--accounts=${names.join(',')}`] : []),
        ...(auto ? ['--auto', `--autoMin=${int(p.autoMin, 0, 200, 3)}`, `--autoMax=${int(p.autoMax, 0, 200, 8)}`, `--autoPeriod=${int(p.autoPeriod, 60, 7200, 600)}`] : []),
        ...(p.headed ? ['--headed'] : []), `--speed=${pick(p.speed, ['human', 'fast'], 'human')}`, `--budget=${pick(p.budget, ['light', 'full'], 'light')}`, `--port=${DEMO_PORT}`,
        ...(/^\d{3,4}x\d{3,4}$/.test(p.viewport || '') ? [`--viewport=${p.viewport}`] : [])] };
  },
};

const jobs = new Map();   // id → { id, title, state, code, lines[], proc, started, ended }
function run(id, params, cfg) {
  const def = JOBS[id]; if (!def) throw new Error('없는 작업: ' + id);
  const cur = jobs.get(id); if (cur && cur.state === 'running') throw new Error('이미 실행 중입니다: ' + cur.title);
  const d = def(params || {}, cfg);
  const job = { id, title: d.title, state: 'running', code: null, lines: [], started: Date.now(), ended: null, long: !!d.long };
  const add = s => { for (const l of String(s).replace(/\r(?!\n)/g, '\n').split(/\r?\n/)) if (l.trim()) { job.lines.push(l); if (job.lines.length > 600) job.lines.shift(); } };
  const proc = d.npm ? spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', d.npm, { cwd: ROOT, shell: process.platform === 'win32' })
                     : spawn(process.execPath, d.args, { cwd: ROOT, env: { ...process.env, FORCE_COLOR: '0' } });
  job.proc = proc; add(`▶ ${d.npm ? 'npm ' + d.npm.join(' ') : 'node ' + d.args.join(' ')}`);
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', add); proc.stderr.on('data', add);
  proc.on('error', e => { add('실행 실패: ' + e.message); job.state = 'fail'; job.ended = Date.now(); });
  proc.on('close', code => { if (job.state === 'running') job.state = code === 0 ? 'ok' : (job.stopped ? 'stopped' : 'fail'); job.code = code; job.ended = Date.now(); add(`■ 끝 (${job.state}${code != null ? ', 코드 ' + code : ''})`); job.proc = null; });
  jobs.set(id, job);
  return job;
}
function stop(id) { const j = jobs.get(id); if (!j || !j.proc) return false; j.stopped = true; j.proc.kill('SIGINT'); setTimeout(() => { if (j.proc) j.proc.kill(); }, 4000); return true; }

// ---------- 상태 ----------
async function health(server) { try { const r = await fetch(server.replace(/\/$/, '').replace(/^(https?:\/\/)localhost(?=[:/]|$)/i, '$1127.0.0.1') + '/api/health', { signal: AbortSignal.timeout(1500) }); return r.ok; } catch (_) { return false; } }
async function demoState() { try { const r = await fetch(`http://127.0.0.1:${DEMO_PORT}/api/state`, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch (_) { return null; } }
function accounts() {
  let l; try { l = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots', 'accounts.json'), 'utf8')); } catch (_) { return []; }
  const st = u => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'bots', 'state', String(u).replace(/[^\w가-힣-]/g, '_') + '.json'), 'utf8')); } catch (_) { return null; } };
  const orders = Orders.load(); let label = () => ''; try { label = brain().orderLabel; } catch (_) {}
  return l.map(a => { const s = st(a.username), t = (s && s.stats) || {}, o = orders[a.username] || null; return { username: a.username, nickname: a.nickname, kind: a.kind, persona: a.persona || (s && s.persona) || '', games: t.games || 0, wins: t.wins || 0, gold: t.gold, cards: t.cards, at: s && s.at, order: o, orderLabel: o ? label(o) : '' }; });
}
function reports() { const d = path.join(ROOT, 'out'); try { return fs.readdirSync(d).filter(f => f.endsWith('.html')).map(f => ({ f, t: fs.statSync(path.join(d, f)).mtimeMs })).sort((a, b) => b.t - a.t).slice(0, 10); } catch (_) { return []; } }
function ready() {
  const has = p => fs.existsSync(path.join(ROOT, p));
  let pw = false; try { require.resolve('playwright', { paths: [ROOT] }); pw = true; } catch (_) {}
  const models = (() => { try { return fs.readdirSync(path.join(ROOT, 'models')).filter(m => has(`models/${m}/best.json`)); } catch (_) { return []; } })();
  let logN = 0; try { logN = fs.readFileSync(path.join(ROOT, 'data', 'game_log.jsonl'), 'utf8').split('\n').filter(Boolean).length; } catch (_) {}
  return { gameLog: logN, calibrated: has('data/calibration.json'), ws: has('node_modules/ws'), playwright: pw, models, cardValues: has('data/card_values.json'), serverRules: has('core/server_js/shop.js'), oddsTable: has('data/odds_table.json'), econQ: has('data/econ_q.json') };
}
async function state(withLogs) {
  const cfg = loadCfg();
  const [up, demo] = await Promise.all([health(cfg.server), demoState()]);
  let personas = {}, orderTypes = {}, tiers = {}; try { const B = brain(), R = require(path.join(ROOT, 'sim', 'rules.js')); personas = Object.fromEntries(Object.entries(B.PERSONAS).map(([k, v]) => [k, { label: v.label, icon: v.icon, desc: v.desc }])); orderTypes = B.ORDERS; tiers = { mid: R.ECON.BET_TIERS, hard: R.HARD_BET_TIERS }; } catch (_) {}
  return { cfg, serverUp: up, personas, orderTypes, tiers, demo: demo && { auto: demo.auto, accounts: demo.accounts, botStates: Object.fromEntries((demo.bots || []).map(b => [b.name, b.state])),
    botInfo: Object.fromEntries((demo.bots || []).map(b => [b.username || b.name, { name: b.name, state: b.state, kind: b.kind, manual: !!b.manual, order: b.order || '', last: b.last || '', heroPower: b.heroPower || '', rank: b.rank || '' }])), online: demo.online, inMatch: demo.inMatch, bots: demo.bots.length, rps: demo.rps, p95: demo.p95, errRate: demo.errRate, packs: demo.econ.packs, games: demo.games, freeAccounts: demo.freeAccounts, scenarios: demo.scenarios.slice(0, 6) },
    ready: ready(), accounts: accounts(), reports: reports(), demoPort: DEMO_PORT,
    jobs: [...jobs.values()].map(j => ({ id: j.id, title: j.title, state: j.state, started: j.started, ended: j.ended, long: j.long, last: j.lines[j.lines.length - 1] || '', lines: withLogs === j.id ? j.lines : undefined })) };
}

// ---------- HTTP ----------
const body = req => new Promise(r => { let s = ''; req.on('data', c => { s += c; if (s.length > 1e5) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch (_) { r({}); } }); });
const J = (res, code, o) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(o)); };
const handler = async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return J(res, 403, { error: '다른 사이트의 요청은 받지 않습니다' });
  try {
    if (u.pathname === '/') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(path.join(__dirname, 'ui.html'))); }
    if (u.pathname === '/help') { res.writeHead(302, { Location: '/#help' }); return res.end(); }   // 도움말 바로 가기
    if (u.pathname === '/api/state') return J(res, 200, await state(u.searchParams.get('log')));
    if (u.pathname === '/api/config' && req.method === 'POST') { const b = await body(req), c = loadCfg();
      for (const k of Object.keys(DEFAULT_CFG)) if (typeof b[k] === 'string') c[k] = b[k].trim(); saveCfg(c); return J(res, 200, { ok: true, cfg: c }); }
    if (u.pathname === '/api/run' && req.method === 'POST') { const b = await body(req); try { const j = run(b.id, b.params, loadCfg()); return J(res, 200, { ok: true, title: j.title }); } catch (e) { return J(res, 400, { error: e.message }); } }
    if (u.pathname === '/api/stop' && req.method === 'POST') { const b = await body(req); return J(res, 200, { ok: stop(b.id) }); }
    if (u.pathname === '/api/demo' && req.method === 'POST') {                    // 시연 중인 실행기에 버튼 전달 (봇 추가·빼기·정지·시나리오)
      const b = await body(req), isSc = b.cmd === 'scenario';
      const allowed = ['add', 'remove', 'pause', 'resume', 'stop', 'auto', 'persona', 'order', 'manual'];
      if (!isSc && !allowed.includes(b.cmd)) return J(res, 400, { error: '알 수 없는 명령' });
      const names = (Array.isArray(b.names) ? b.names : []).filter(u => /^[\w가-힣-]{1,32}$/.test(u)).slice(0, 200);
      if (b.cmd === 'persona') {                                   // 시연 중이 아니어도 성격은 저장
        if (!/^[a-z]+$/.test(b.persona || '')) return J(res, 400, { error: '잘못된 성격' });
        try { const f = path.join(ROOT, 'bots', 'accounts.json'), l = JSON.parse(fs.readFileSync(f, 'utf8')); l.forEach(a => { if (names.includes(a.username)) a.persona = b.persona; }); fs.writeFileSync(f, JSON.stringify(l, null, 1)); } catch (e) { return J(res, 500, { error: e.message }); }
      }
      let order = null;
      if (b.cmd === 'order') {                                     // 지시: 정해진 값만 받아 정리 → 시연 중이 아니어도 저장 (다음 접속 때 이어서)
        const o = b.order || {}; order = { type: String(o.type || ''), mode: o.mode === 'once' ? 'once' : 'keep', n: int(o.n, 1, 50, 1), ai: o.ai === 'hard' ? 'hard' : 'mid', tier: int(o.tier, 0, 2000, 0) };
        if (!brain().ORDERS[order.type]) return J(res, 400, { error: '알 수 없는 지시' });
        const norm = brain().normOrder(order); for (const u of names) Orders.set(u, norm);
      }
      const payload = isSc ? { id: /^[\w-]+$/.test(b.id || '') ? b.id : 'all' }
        : b.cmd === 'auto' ? { cmd: 'auto', on: !!b.on, min: int(b.min, 0, 200, 3), max: int(b.max, 0, 200, 8), period: int(b.period, 60, 7200, 600) }
        : { cmd: b.cmd, kind: b.kind === 'browser' ? 'browser' : 'socket', n: int(b.n, 1, 50, 1), names, persona: b.persona, order, on: !!b.on };
      try { const r = await fetch(`http://127.0.0.1:${DEMO_PORT}/api/${isSc ? 'scenario' : 'control'}`, { method: 'POST', body: JSON.stringify(payload), signal: AbortSignal.timeout(5000) }); return J(res, r.status, { ok: r.ok }); }
      catch (_) { if (b.cmd === 'persona' || b.cmd === 'order') return J(res, 200, { ok: true, saved: true }); if (b.cmd === 'manual') return J(res, 409, { error: '시연 중인 브라우저 봇만 직접 조작할 수 있습니다' }); return J(res, 409, { error: '시연이 실행 중이 아닙니다. 먼저 「시연 시작」을 누르세요.' }); }
    }
    if (u.pathname === '/api/accounts/remove' && req.method === 'POST') {   // 목록에서 빼기 (서버 계정은 그대로)
      const b = await body(req), names = (Array.isArray(b.names) ? b.names : []).map(String);
      try { const f = path.join(ROOT, 'bots', 'accounts.json'), l = JSON.parse(fs.readFileSync(f, 'utf8')), keep = l.filter(a => !names.includes(a.username)); fs.writeFileSync(f, JSON.stringify(keep, null, 1)); return J(res, 200, { ok: true, removed: l.length - keep.length }); }
      catch (e) { return J(res, 500, { error: e.message }); }
    }
    if (u.pathname.startsWith('/out/')) { const f = path.join(ROOT, 'out', path.basename(decodeURIComponent(u.pathname))); if (!f.endsWith('.html') || !fs.existsSync(f)) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.readFileSync(f)); }
    res.writeHead(404); res.end();
  } catch (e) { J(res, 500, { error: e.message }); }
};
// 이 PC 안에서만: IPv4(127.0.0.1)와 IPv6(::1) 둘 다 연다 (윈도우는 localhost 를 ::1 로 먼저 찾기도 한다)
const server = http.createServer(handler);
server.on('error', e => {
  if (e.code === 'EADDRINUSE') console.error(`\n✗ ${PORT}번 포트를 이미 쓰고 있습니다. 제어판이 이미 켜져 있으면 http://127.0.0.1:${PORT} 을 여세요.\n  다른 프로그램이면 UI_PORT 환경변수로 포트를 바꾸세요 (예: set UI_PORT=3199).`);
  else console.error('\n✗ 제어판을 열지 못했습니다:', e.message);
  process.exit(1);
});
http.createServer(handler).on('error', () => {}).listen(PORT, '::1');
server.listen(PORT, '127.0.0.1', () => {
  const link = `http://127.0.0.1:${PORT}`;
  console.log(`제어판: ${link}  (또는 http://localhost:${PORT})\n이 창을 닫으면 제어판과 실행 중인 작업이 모두 꺼집니다.`);
  if (!process.argv.includes('--no-open')) { const cmd = process.platform === 'win32' ? `start "" "${link}"` : process.platform === 'darwin' ? `open "${link}"` : `xdg-open "${link}"`; exec(cmd, () => {}); }
});
const bye = () => { for (const j of jobs.values()) if (j.proc) j.proc.kill(); process.exit(0); };
process.on('SIGINT', bye); process.on('SIGTERM', bye);
