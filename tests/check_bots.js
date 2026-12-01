'use strict';
// 3·4단계 검증: 가짜 서버(tests\mock_server.js)를 띄우고 → 계정 만들기 → 소켓 봇 4명이 실제처럼 몇 판씩 놀게 하고 → 동시성 시나리오 전부 실행.
// 실제 서버가 아니라 가짜 서버로 하는 시험이다. 시연 전에는 실제 서버로 다시 확인할 것.
// 사용: node tests\check_bots.js [봇 수=4] [봇당 판 수=3]
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
process.env.BOT_ACCOUNTS = path.join(os.tmpdir(), `card_bots_accounts_${process.pid}.json`);
process.env.BOT_STATE_DIR = path.join(os.tmpdir(), `card_bots_state_${process.pid}`);   // 실제 bots\state 를 건드리지 않게
process.env.BOT_ORDERS = path.join(os.tmpdir(), `card_bots_orders_${process.pid}.json`);
process.env.META_DECKS = path.join(os.tmpdir(), `card_bots_meta_${process.pid}.json`);
process.env.GAME_LOG = path.join(os.tmpdir(), `card_bots_gamelog_${process.pid}.jsonl`);
process.env.CALIBRATION = path.join(os.tmpdir(), `card_bots_calib_${process.pid}.json`);
const { createMock } = require('./mock_server.js');
const Accounts = require('../bots/accounts.js');
const { startRunner } = require('../demo/runner.js');
const { sleep } = require('../bots/local_game.js');

let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };
const nBots = +(process.argv[2] || 4), games = +(process.argv[3] || 3);

(async () => {
  const mock = createMock({ signupLimit: 12 }); const port = await mock.listen(0), base = `http://127.0.0.1:${port}`;
  console.log(`가짜 서버 ${base}`);
  console.log('1) 계정 만들기 (가입 제한 12번으로 설정)');
  const made = await Accounts.create(base, 14, 'aibot', () => {});
  ok(made === 12, `가입 ${made}개 · 13번째부터 429 로 멈춤`);
  for (const u of mock.users.values()) u.wallet.gold = 600;                        // 시나리오용 골드 (실제 서버에서는 개발자 골드 도구로)

  // 지시: 1·2번 봇 = 유저 대전만 계속, 3번 = 팩 2개 사고 원래대로, 4번 = 중급2 배팅 한 번
  const Orders = require('../bots/orders.js'), B = require('../sim/brain.js'), accs = Accounts.load();
  const plan = [{ type: 'pvp', mode: 'keep' }, { type: 'pvp', mode: 'keep' }, { type: 'packs', n: 2, mode: 'once' }, { type: 'bet', ai: 'mid', mode: 'once' }];
  plan.slice(0, nBots).forEach((o, i) => Orders.set(accs[i].username, B.normOrder(o)));
  console.log(`2) 소켓 봇 ${nBots}명 × ${games}판 (빠른 속도) · 지시: ${plan.slice(0, nBots).map(o => B.orderLabel(B.normOrder(o))).join(' / ')}`);
  const t0 = Date.now();
  const run = await startRunner({ server: base, socket: nBots, speed: 'fast', budget: 'light', quiet: true, port: 0, games, queueTimeout: 15, stagger: 150, personas: 'learner,gambler,collector,saver', workers: 2 });
  const bots = [...run.bots.values()].map(b => b.bot);
  while (bots.some(b => b.running && b.st && b.st.games < games) && Date.now() - t0 < 8 * 60 * 1000) await sleep(1000);
  const s = run.metrics.snapshot();
  console.log(`   ${((Date.now() - t0) / 1000).toFixed(0)}초 · 요청 ${s.totals.req} · 409 ${s.totals.s409} · 오류 ${s.totals.err} · 판 pvp ${s.games.pvp} / ai ${s.games.ai} / bet ${s.games.bet} · 팩 ${s.econ.packs}`);
  for (const b of bots) console.log(`   ${b.name} (${b.persona}) ${b.st.games}판 ${b.st.wins}승 · 골드 ${b.st.gold} · 카드 ${b.st.collection.size()} · 팩 ${b.st.packs} · 상태 ${b.state}`);
  ok(bots.every(b => b.st.games >= games), '모든 봇이 정해진 판 수를 끝냄');
  ok(!bots.some(b => b.state === 'error'), '오류로 멈춘 봇 없음');
  ok(s.games.pvp > 0, `유저 대전이 실제로 진행됨 (${s.games.pvp}판)`);
  ok(s.totals.s5xx === 0, '서버 오류·연결 실패 0');
  const srvGold = bots.map(b => [...mock.users.values()].find(u => u.username === b.account.username).wallet.gold);
  ok(bots.every((b, i) => b.st.gold === srvGold[i]), '봇이 아는 골드 = 서버 골드 (' + srvGold.join(', ') + ')');
  const kinds = b => new Set(b.st.log.filter(l => ['pvp', 'ai', 'bet'].includes(l.kind) && /승|패|무/.test(l.text)).map(l => l.kind));
  if (nBots >= 2) ok(bots.slice(0, 2).every(b => [...kinds(b)].every(k => k === 'pvp') && Orders.get(b.account.username)), `유저 대전 지시(계속): 유저 대전만 하고 지시가 남음 (${bots.slice(0, 2).map(b => [...kinds(b)].join(',')).join(' / ')})`);
  if (nBots >= 3) ok(bots[2].st.packs >= 2 && !Orders.get(bots[2].account.username) && bots[2].st.log.some(l => l.kind === 'order'), `팩 2개 지시(한 번): 팩 ${bots[2].st.packs}개 · 끝나고 자동으로`);
  if (nBots >= 4) ok(kinds(bots[3]).has('bet') && !Orders.get(bots[3].account.username), `배팅 지시(한 번): 배팅 후 자동으로 (${[...kinds(bots[3])].join(',')})`);
  ok(s.feed.some(e => e.kind === 'order' && /지시 이어서/.test(e.text)), '사건 기록에 📣 지시가 남음');
  const metaN = Object.keys(require('../sim/meta.js').load()).length; ok(metaN === nBots, `봇 덱이 메타 덱으로 기록됨 (${metaN}개)`);
  const logged = require('../bots/gamelog.js').load(); ok(logged.length === s.games.pvp + s.games.ai + s.games.bet, `둔 판이 모두 기록됨 (${logged.length}판, 덱 강도 아는 판 ${logged.filter(x => Number.isFinite(x.s)).length})`);
  const hpNotes = s.feed.filter(e => e.kind === 'deck' && /영웅 능력/.test(e.text)); ok(hpNotes.length > 0, `덱을 짜면 영웅 능력도 고름 (${hpNotes.length}번, 예: ${hpNotes[0] && hpNotes[0].text})`);
  const feed = s.feed.filter(e => ['shop', 'deck', 'bet', 'order'].includes(e.kind)).slice(-10);
  feed.forEach(e => console.log(`     [${e.who}] ${e.kind}: ${e.text}`));
  await run.stopAll();

  for (const u of mock.users.values()) u.wallet.gold = 600;                        // 봇이 쓴 골드를 다시 채움
  console.log('3) 동시성 시나리오 (봇이 안 쓰는 계정으로)');
  for (const sc of require('../demo/scenarios.js').SCENARIOS) {
    const r = await run.scenario(sc.id);
    ok(r.pass && !r.skip, `${r.title}: ${r.lines.join(' / ')}`);
  }
  await run.close(); mock.close(); fs.rmSync(process.env.BOT_ACCOUNTS, { force: true }); fs.rmSync(process.env.BOT_STATE_DIR, { recursive: true, force: true }); fs.rmSync(process.env.BOT_ORDERS, { force: true }); fs.rmSync(process.env.META_DECKS, { force: true }); fs.rmSync(process.env.GAME_LOG, { force: true }); fs.rmSync(process.env.CALIBRATION, { force: true });
  console.log(fail ? `\n실패 ${fail}개` : '\n모두 통과');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('오류:', e.stack || e.message); process.exit(1); });
