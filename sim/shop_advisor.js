'use strict';
// 상점 판단: 골드·가루로 무엇을 할지 정한다 → 'disenchant'(남는 카드 분해) / 'craft'(카드 제작) / 'pack'(팩 구매) / 'save'(모으기)
//
// 카드 한 장의 이득 = max(0, 그 카드 가치 − 지금 덱에서 가장 약한 카드 가치)   (가치는 card_values 표, 승률 %p)
//   이미 2장 가진 카드가 또 나오면 → 분해 가루 × (가루 1당 얻을 수 있는 최고 이득)
// 팩 점수 = 5장 × (등급 확률로 가중한, 그 등급 카드들의 평균 이득)  ← 비교용 점수 (실제 승률 상승은 이보다 작다: 덱에 들어가는 건 몇 장뿐)
// 제작 = 지금 가루로 만들 수 있는 카드 중 이득이 가장 큰 카드
// 이 값은 '추정'이다. 실제로 덱이 좋아졌는지는 덱 최적화의 쌍 비교가 확인한다.
const R = require('./rules.js');
const D = require('./deck_rules.js');
const CV = require('./card_values.js');

const PERSONA_DEFAULT = { reserve: 0, minPackGainPer100: 0.001, minCraftGain: 0.003, maxPacksPerVisit: 5, packLove: 1 };

function analyze(state, values = CV.load()) {
  const { collection, deck } = state;
  const v = n => CV.valueOf(n, values);
  const inDeck = D.countOf(deck);
  const worst = Math.min(...[...inDeck.keys()].map(v));
  const gainOf = name => {
    const have = collection.count(name);
    if (have >= R.SHOP.DUP_CAP) return 0;
    if ((inDeck.get(name) || 0) >= Math.min(have + 1, R.SHOP.DUP_CAP)) return 0;
    return Math.max(0, v(name) - worst);
  };
  // 가루 1당 최고 이득 (만들 수 있는 카드 중)
  let perDust = 0, bestCraftAny = null;
  for (const r of R.RARITIES) for (const c of R.POOLS[r]) {
    const g = gainOf(c.name), cost = R.PROGRESS.CRAFT[r];
    if (g > 0 && g / cost > perDust) { perDust = g / cost; bestCraftAny = { name: c.name, rarity: r, gain: g, cost }; }
  }
  const slot = {};
  let slotEV = 0; const tot = R.RARITIES.reduce((s, r) => s + R.SHOP.RATES[r], 0);
  for (const r of R.RARITIES) {
    const pool = R.POOLS[r]; if (!pool.length) continue;
    const avg = pool.reduce((s, c) => s + (collection.count(c.name) >= R.SHOP.DUP_CAP ? R.PROGRESS.DISENCHANT[r] * perDust : gainOf(c.name)), 0) / pool.length;
    slot[r] = avg; slotEV += (R.SHOP.RATES[r] / tot) * avg;
  }
  const packEV = slotEV * R.SHOP.PACK_SIZE;
  let craft = null;
  for (const r of R.RARITIES) for (const c of R.POOLS[r]) {
    const cost = R.PROGRESS.CRAFT[r], g = gainOf(c.name);
    if (cost <= (state.dust || 0) && g > 0 && (!craft || g > craft.gain)) craft = { name: c.name, rarity: r, gain: g, cost };
  }
  const extras = collection.names().filter(n => collection.count(n) > R.SHOP.DUP_CAP && R.craftable(D.card(n)))
    .map(n => ({ name: n, n: collection.count(n) - R.SHOP.DUP_CAP, dust: (collection.count(n) - R.SHOP.DUP_CAP) * R.PROGRESS.DISENCHANT[D.card(n).rarity] }));
  return { worst, perDust, packEV, packEVper100: packEV / R.SHOP.PACK_PRICE * 100, slot, craft, bestCraftAny, extras };
}

// state: { gold, dust, collection, deck }   persona: PERSONA_DEFAULT 참고
function advise(state, persona = {}, values) {
  const p = { ...PERSONA_DEFAULT, ...persona };
  const a = analyze(state, values);
  const pct = x => (x * 100).toFixed(2) + '%p';
  if (a.extras.length) {
    const dust = a.extras.reduce((s, x) => s + x.dust, 0);
    return { action: 'disenchant', dust, analysis: a, reason: `남는 카드 ${a.extras.length}종 분해 → 가루 +${dust}` };
  }
  if (a.craft && a.craft.gain >= p.minCraftGain)
    return { action: 'craft', card: a.craft.name, analysis: a, reason: `가루 ${a.craft.cost}로 「${a.craft.name}」 제작 (예상 +${pct(a.craft.gain)})` };
  const price = R.SHOP.PACK_PRICE, spendable = state.gold - p.reserve;
  const ev = a.packEVper100 * p.packLove;
  if (spendable >= price && ev >= p.minPackGainPer100) {
    const count = Math.max(1, Math.min(p.maxPacksPerVisit, R.SHOP.MAX_BUY, Math.floor(spendable / price)));
    return { action: 'pack', count, analysis: a, reason: `팩 ${count}개 (팩 점수 ${(a.packEV * 100).toFixed(1)}, 예비금 ${p.reserve} 남김)` };
  }
  const why = spendable < price ? `골드 부족 (${state.gold} / 필요 ${price + p.reserve})` : `팩 점수가 낮음 (${(a.packEV * 100).toFixed(1)})`;
  return { action: 'save', analysis: a, reason: `모으기: ${why}` + (a.bestCraftAny ? ` · 다음 제작 목표 「${a.bestCraftAny.name}」 가루 ${a.bestCraftAny.cost}` : '') };
}

module.exports = { analyze, advise, PERSONA_DEFAULT };
