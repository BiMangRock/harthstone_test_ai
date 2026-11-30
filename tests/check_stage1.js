'use strict';
// 1단계 검증 (card_bots 폴더에서: node tests\check_stage1.js)
//  1) 같은 시드 → 같은 결과   2) 일꾼 1개와 2개 결과 같음   3) 같은 덱끼리 쌍 비교하면 차이 정확히 0
//  4) 원본 train\play_util.js duel 과 무작위 덱 승률이 비슷함   5) 쌍 비교 오차가 따로 잰 것보다 작음
const path = require('node:path');
const { E, getBot } = require('../sim/env.js');
const D = require('../sim/duel_deck.js');
const { Pool } = require('../sim/parallel.js');
const R = require('../sim/deck_rules.js');
const { mulberry32 } = require('../sim/rng.js');
let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };
const N = +(process.argv[2] || 200);

(async () => {
  const deckX = E.defaultDeckList(), deckY = R.randomDeck(mulberry32(7));
  console.log('1) 재현성');
  const a = D.duel('rl_dqn_best', 'rule2+c2', 30, { deckA: deckX, seed: 9 }), b = D.duel('rl_dqn_best', 'rule2+c2', 30, { deckA: deckX, seed: 9 });
  ok(a.win === b.win && a.lose === b.lose && a.turns === b.turns, `같은 시드 두 번: ${a.win}-${a.lose} / ${b.win}-${b.lose}`);

  console.log('2) 병렬 결과 = 단일 결과');
  const p1 = new Pool(1), p2 = new Pool(2);
  const [s1, s2] = await Promise.all([p1.duel('rl_dqn_best', 'rule2', 60, { deckA: deckY, seed: 3 }), p2.duel('rl_dqn_best', 'rule2', 60, { deckA: deckY, seed: 3 })]);
  const s0 = D.duel('rl_dqn_best', 'rule2', 60, { deckA: deckY, seed: 3 });
  ok(s0.win === s1.win && s1.win === s2.win && s0.turns === s2.turns, `단일 ${s0.win}-${s0.lose}, 일꾼1 ${s1.win}-${s1.lose}, 일꾼2 ${s2.win}-${s2.lose}`);

  console.log('3) 같은 덱 쌍 비교');
  const same = await p2.paired('rl_dqn_best', 'rule2', deckX, [...deckX], 40, { seed: 5 });
  ok(same.diff === 0 && same.n === 40, `차이 ${same.diff}, ${same.n}쌍 (같은 덱 복사본 → 완전히 같은 판이어야 함)`);

  console.log(`4) 원본 duel 과 비교 (무작위 덱, ${N}판씩)`);
  const { duel: origDuel, ci } = require(path.join(__dirname, '..', 'core', 'train', 'play_util.js'));
  let t0 = Date.now();
  const o = origDuel(E, E.BotPlayers.rl_dqn_best, E.BotPlayers.rule2, N);
  const tOrig = Date.now() - t0; t0 = Date.now();
  const m = await p2.duel('rl_dqn_best', 'rule2', N, { seed: 11 });
  const tNew = Date.now() - t0;
  const ro = o.win / (o.win + o.lose), diff = Math.abs(ro - m.rate), se = Math.sqrt(ro * (1 - ro) / N + m.rate * (1 - m.rate) / N);
  ok(diff < 2.5 * se, `원본 ${D.pct(ro)} (${ci(o.win, o.win + o.lose)}) / 새것 ${D.pct(m.rate)} (${D.fmtCI(m.ci)})  차이 ${(diff * 100).toFixed(1)}%p`);
  console.log(`     속도: 원본 ${(tOrig / N).toFixed(0)}ms/판 (일꾼 없음), 새것 ${(tNew / N).toFixed(0)}ms/판 (일꾼 2개)`);

  console.log(`5) 쌍 비교 vs 따로 재기 (추천 덱 vs 무작위덱#7, 상대 rule2, ${N}쌍)`);
  const c = await p2.paired('rl_dqn_best', 'rule2', deckX, deckY, N, { seed: 21 });
  const sx = await p2.duel('rl_dqn_best', 'rule2', N, { deckA: deckX, seed: 31 }), sy = await p2.duel('rl_dqn_best', 'rule2', N, { deckA: deckY, seed: 41 });
  const seUn = Math.sqrt(sx.rate * (1 - sx.rate) / N + sy.rate * (1 - sy.rate) / N);
  console.log(`     쌍 비교: 차이 ${(c.diff * 100).toFixed(1)}%p ± ${(c.se * 196).toFixed(1)}   따로 재기: 차이 ${((sx.rate - sy.rate) * 100).toFixed(1)}%p ± ${(seUn * 196).toFixed(1)}`);
  ok(c.se < seUn, `쌍 비교 오차가 ${(seUn / c.se).toFixed(2)}배 작음 → 같은 정확도에 판 수 약 ${((seUn / c.se) ** 2).toFixed(1)}분의 1`);

  console.log(`6) 한 장만 같은 자리에서 바꾼 덱 (덱 최적화에서 실제로 쓰는 경우, ${N}쌍)`);
  const yi = deckY.findIndex(n => R.card(n).cost === 3), alt = E.GEN_POOL.find(c => c.cost === 3 && !deckY.includes(c.name)).name;
  const deckY1 = [...deckY]; deckY1[yi] = alt;
  const c1 = await p2.paired('rl_dqn_best', 'rule2', deckY1, deckY, N, { seed: 21 });
  const se1 = Math.sqrt(c1.rateX * (1 - c1.rateX) / N + c1.rateY * (1 - c1.rateY) / N);
  console.log(`     ${deckY[yi]} → ${alt}:  차이 ${(c1.diff * 100).toFixed(1)}%p ± ${(c1.se * 196).toFixed(1)}   (따로 쟀다면 ± ${(se1 * 196).toFixed(1)})`);
  ok(c1.se < se1 / 1.3, `오차가 ${(se1 / c1.se).toFixed(1)}배 작음 → 같은 정확도에 판 수 약 ${((se1 / c1.se) ** 2).toFixed(0)}분의 1`);

  p1.close(); p2.close();
  console.log(fail ? `\n실패 ${fail}개` : '\n모두 통과');
  process.exit(fail ? 1 : 0);
})();
