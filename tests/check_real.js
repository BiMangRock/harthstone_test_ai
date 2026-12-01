'use strict';
// 실제 게임 서버로 브라우저 봇 검사 (검사 5): 브라우저 봇 1명 + 소켓 봇 1명이 유저 대전을 끝까지 두는지.
//   - 게임 서버가 켜져 있어야 한다. 가짜 서버가 아니라 진짜 화면(index.html · pvpclient.js)으로 확인한다.
//   - 검사용 계정 2개(chkbot01·02)를 처음 한 번 진짜 회원가입으로 만들고 bots\check_accounts.json 에 둔다 (다음부터 그대로 씀).
//     봇 목록(accounts.json) · 봇 기억 · 지시 · 기록은 건드리지 않는다 (모두 임시 폴더).
//   - 확인: 화면이 판 시작을 알아챔 · 판이 끝남(시간 초과로 지지 않음) · 마우스로 둔 비율 · 결과 창 닫고 다음 판으로
// 사용: node tests\check_real.js --server=http://localhost:3000 [--games=1] [--mode=normal|rank]
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const tmp = path.join(os.tmpdir(), `card_bots_real_${process.pid}`);
fs.mkdirSync(tmp, { recursive: true });
process.env.BOT_ACCOUNTS = path.join(__dirname, '..', 'bots', 'check_accounts.json');
for (const [k, f] of [['BOT_STATE_DIR', 'state'], ['BOT_ORDERS', 'orders.json'], ['META_DECKS', 'meta.json'], ['GAME_LOG', 'log.jsonl'], ['CALIBRATION', 'cal.json']]) process.env[k] = path.join(tmp, f);
const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const base = o.server || process.env.GAME_SERVER || 'http://localhost:3000', games = +(o.games || 1), mode = o.mode === 'rank' ? 'rank' : 'pvp';
let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  try { const r = await fetch(base.replace(/\/$/, '') + '/api/health', { signal: AbortSignal.timeout(3000) }); if (!r.ok) throw 0; }
  catch (_) { console.log(`게임 서버(${base})가 꺼져 있습니다. 서버 폴더에서 npm start 로 켠 뒤 다시 하세요.`); process.exit(1); }
  try { require.resolve('playwright'); } catch (_) { console.log('playwright 가 없습니다: 설정 → 브라우저 봇 준비 (npm install playwright)'); process.exit(1); }
  const Accounts = require('../bots/accounts.js');
  if (Accounts.load().length < 2) { console.log('검사용 계정 만들기 (처음 한 번, 진짜 회원가입 2개)'); await Accounts.create(base, 2 - Accounts.load().length, 'chkbot', s => console.log(s)); }
  const accs = Accounts.load().slice(0, 2);
  ok(accs.length === 2, `검사용 계정 2개 (${accs.map(a => a.nickname).join(', ')})`);
  if (accs.length < 2) process.exit(1);
  const Orders = require('../bots/orders.js'), B = require('../sim/brain.js');
  for (const a of accs) Orders.set(a.username, B.normOrder({ type: mode, mode: 'keep' }));
  const { startRunner } = require('../demo/runner.js');
  console.log(`실제 서버 ${base} · 브라우저 봇 ${accs[0].nickname} vs 소켓 봇 ${accs[1].nickname} · ${mode === 'rank' ? '랭크전' : '일반전'} ${games}판`);
  const run = await startRunner({ server: base, socket: 0, browser: 0, speed: 'fast', budget: 'light', quiet: true, port: 0, workers: 2, queueTimeout: 90, accounts: accs.map(a => a.username).join(',') });
  await run.add('browser', 1, [accs[0].username]); await run.add('socket', 1, [accs[1].username]);
  const bb = [...run.bots.values()].find(b => b.kind === 'browser').bot, t0 = Date.now(), limit = (6 + games * 6) * 60 * 1000;
  while (Date.now() - t0 < limit && (bb.st.games - (bb.prevGames || 0)) < games && bb.running) await sleep(2000);
  const s = run.metrics.snapshot(), feed = s.feed.filter(e => e.who === bb.name).map(e => `${e.kind}: ${e.text}`);
  const played = bb.st.games - (bb.prevGames || 0), results = s.feed.filter(e => e.kind === 'pvp' && / (승|패|무)( |$)/.test(e.text));
  ok(played >= games, `브라우저 봇이 유저 대전 ${played}판을 끝냄 (${Math.round((Date.now() - t0) / 1000)}초)`);
  ok(!results.some(e => /timeout/.test(e.text)), '시간 초과로 끝난 판 없음 (봇이 판을 알아채고 둠)');
  ok(!feed.some(f => /대기열에 못 들어감|상대 없음/.test(f)), '대기열 들어가기 · 매칭 정상');
  const total = bb.clicks || 0, fb = bb.fallbacks || 0;
  ok(total > 0 && fb <= Math.max(2, total * 0.1), `마우스 조작 ${total}번 · 직접 호출로 넘어간 것 ${fb}번 (10% 이하)`);
  const board = await fetch(base.replace(/\/$/, '') + '/api/public/ranking?mode=normal&sort=wins').then(r => r.json()).catch(() => ({}));
  if (mode === 'pvp' && board.mode === 'normal') ok((board.rows || []).some(r => r.name === accs[0].nickname), '서버 일반전 순위에 기록됨');   // 서버 v178 이상
  if (mode === 'pvp' && board.mode !== 'normal') console.log('  (서버가 v178 전이라 일반전 순위 확인은 건너뜀)');
  feed.slice(-8).forEach(f => console.log('     ' + f));
  await run.close(); fs.rmSync(tmp, { recursive: true, force: true });
  console.log(fail ? `\n실패 ${fail}개` : '\n모두 통과');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('오류:', e.stack || e.message); process.exit(1); });
