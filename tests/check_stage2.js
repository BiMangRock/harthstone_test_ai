'use strict';
// 2단계 검증 (빠른 것만): 팩 확률 · 배팅 수학 · 상점 판단 · 가치표 덱 · 두뇌
const R = require('../sim/rules.js');
const D = require('../sim/deck_rules.js');
const CV = require('../sim/card_values.js');
const Shop = require('../sim/shop_advisor.js');
const Bet = require('../sim/bet_advisor.js');
const Opt = require('../sim/deck_opt.js');
const B = require('../sim/brain.js');
const { mulberry32 } = require('../sim/rng.js');
const { E } = require('../sim/env.js');

let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };

console.log('1) 팩');
{ const rng = mulberry32(5); let p = { sinceEpic: 0, sinceLegend: 0 }, n = 0, cnt = {}, maxNoEpic = 0, run = 0, guaranteed = true;
  for (let i = 0; i < 3000; i++) { const r = R.rollPack(rng, p); p = r.pity; n += r.cards.length; r.cards.forEach(c => { cnt[c.rarity] = (cnt[c.rarity] || 0) + 1; });
    if (!r.cards.some(c => c.rarity !== '일반')) guaranteed = false;
    run = r.cards.some(c => c.rarity === '특급' || c.rarity === '전설') ? 0 : run + 1; maxNoEpic = Math.max(maxNoEpic, run); }
  ok(n === 15000, '팩당 5장'); ok(guaranteed, '모든 팩에 희귀 이상 1장');
  ok(maxNoEpic < R.SHOP.PITY_EPIC, `특급 천장 (연속 최대 ${maxNoEpic}팩 < ${R.SHOP.PITY_EPIC})`);
  ok(Math.abs(cnt['전설'] / n - 0.015) < 0.01, `전설 비율 ${(cnt['전설'] / n * 100).toFixed(2)}% (기본 1.5% + 천장)`); }

console.log('2) 배팅');
{ const a = Bet.advise({ 150: 0.3, 200: 0.2, 300: 0.1, 400: 0.05, 500: 0.02 }, 1000, { kelly: 0.5 });
  ok(a.bet === 0, `이길 확률이 낮으면 안 건다 (${a.reason})`);
  const b = Bet.advise({ 150: 0.7, 200: 0.6, 300: 0.4, 400: 0.3, 500: 0.2 }, 1000, { kelly: 0.5 });
  const row = b.rows.find(r => r.tier === b.tier);
  ok(b.bet > 0 && row.ev > 0 && b.bet <= 500, `기대값이 양수인 배당에 켈리의 절반 이하로 (${b.reason})`);
  const k = (1.5 * 0.7 - 0.3) / 1.5; ok(Math.abs(b.rows[0].kelly - k) < 1e-9, `켈리 공식 150%·70% = ${(k * 100).toFixed(1)}%`);
  const g = Bet.advise({ 150: 0.3, 200: 0.2, 300: 0.1, 400: 0.05, 500: 0.02 }, 1000, { risk: 0.2 });
  ok(g.gamble && g.bet === 200, `도박꾼은 기대값이 음수여도 risk 만큼 (${g.bet})`); }

console.log('3) 상점');
{ const st = B.newState({ rng: mulberry32(1) });
  const a = Shop.advise({ ...st, gold: 50 }); ok(a.action === 'save', `골드 50 → 모으기 (${a.reason})`);
  const b = Shop.advise({ ...st, gold: 300 }); ok(b.action === 'pack' && b.count === 3, `골드 300 → 팩 3개 (${b.reason})`);
  const s2 = { ...st, gold: 300, reserve: 0 }; s2.collection = st.collection.clone(); s2.collection.add(st.deck[0], 3);
  ok(Shop.advise(s2).action === 'disenchant', '남는 카드가 있으면 먼저 분해');
  const s3 = { ...st, gold: 0, dust: 1600 }; const c = Shop.advise(s3);
  ok(c.action === 'craft' && CV.valueOf(c.card) > Math.min(...st.deck.map(n => CV.valueOf(n))), `가루가 있으면 덱보다 좋은 카드 제작 (${c.reason})`);
  ok(Shop.advise({ ...st, gold: 300 }, { reserve: 400 }).action === 'save', '짠돌이(예비금 400)는 300골드로 안 삼'); }

console.log('4) 덱');
{ const vd = Opt.valueDeck(D.Collection.all()); ok(vd && !D.checkDeck(vd), '가치표 덱이 규칙에 맞음 (30장·2장)');
  const s = D.summary(vd); ok(s.minions >= 16, `하수인 ${s.minions}장 (16 이상)`);
  const st = B.newState({ rng: mulberry32(2) }); const v2 = Opt.valueDeck(st.collection); ok(!v2 || !D.checkDeck(v2, st.collection), '스타터 컬렉션 안에서만');
  const c = Opt.candidates(E.defaultDeckList(), D.Collection.all(), CV.load(), Opt.DEFAULTS, mulberry32(1), new Set());
  ok(c.length >= Opt.DEFAULTS.candidates && c.every(x => E.defaultDeckList().includes(x.out)), `바꿀 후보 ${c.length}개 (뺄 카드는 덱 안에서)`);
  const sw = Opt.swapAt(E.defaultDeckList(), c[0].out, c[0].in); ok(sw.indexOf(c[0].in) === E.defaultDeckList().indexOf(c[0].out), '같은 자리에서 바꿈'); }

console.log('5) 두뇌');
{ const st = B.newState({ rng: mulberry32(3) }); const seen = {};
  for (let i = 0; i < 200; i++) { const a = B.next({ ...st, gold: 0 }, 'gambler', mulberry32(i)); seen[a.type] = (seen[a.type] || 0) + 1; }
  ok(seen.odds > 0, `도박꾼은 배팅 전에 승률표부터 (${JSON.stringify(seen)})`);
  const s2 = { ...st, games: 5, gamesSinceOpt: 5, newCards: 9 }; ok(B.next(s2, 'grinder').type === 'optimize', '새 카드가 쌓이면 덱 최적화'); }

console.log(fail ? `\n실패 ${fail}개` : '\n모두 통과');
process.exit(fail ? 1 : 0);
