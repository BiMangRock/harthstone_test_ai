'use strict';
// 덱 최적화: 가진 카드(컬렉션) 안에서 한 장씩 바꿔 보며 승률을 올린다 (언덕 오르기).
//
// 한 라운드:
//   1) 후보 만들기: 덱에서 가치가 낮은 카드(뺄 후보) × 컬렉션에서 가치가 높은 카드(넣을 후보) 조합을
//      카드 가치표 + 시너지 표(같이 든 카드와 얼마나 잘 맞나)로 점수 매겨 상위 몇 개 + 탐험용 무작위 몇 개
//      + 두 장을 한꺼번에 바꾸는 조합 후보 몇 개. (표는 '후보를 고르는 눈'일 뿐, 채택은 실제 대결로)
//   2) 걸러내기: 후보마다 "바꾼 덱 vs 지금 덱"을 빠른 상대 묶음으로 쌍 비교 (모든 후보가 같은 시드 → 공정 비교)
//   3) 확인: 가장 좋아 보인 후보 하나만 새 시드 + 기본 상대 묶음으로 다시 쌍 비교.
//      z 가 기준(기본 1.64 ≈ 95% 한쪽 검정) 이상일 때만 채택 → 걸러내기에서 운 좋게 1등 한 후보를 믿지 않는다.
//   카드는 '같은 자리'에서 바꾼다 (엔진이 덱 순서대로 섞으므로 나머지 카드가 같은 순서로 뽑혀 쌍 비교가 정확해진다).
//
// 사용 (명령줄): node sim\deck_opt.js [덱=default] [--collection=all|파일] [--rounds=6] [--out=decks\opt.json]
const fs = require('node:fs');
const path = require('node:path');
const { E } = require('./env.js');
const R = require('./deck_rules.js');
const CV = require('./card_values.js');
const { Gauntlet } = require('./gauntlet.js');
const { mulberry32, gameSeed } = require('./rng.js');

const DEFAULTS = {
  rounds: 6,            // 최대 라운드
  candidates: 6,        // 가치표로 고르는 후보 수
  explore: 2,           // 무작위 후보 수
  screenPairs: 40,      // 걸러내기: 후보당 쌍 수
  confirmPairs: 160,    // 확인: 쌍 수
  zAccept: 1.64,        // 채택 기준
  patience: 2,          // 연속으로 이만큼 채택 못 하면 멈춤
  kOut: 6, kIn: 10,
  synergy: 1,           // 시너지 표(data\card_pairs.json) 반영 비율 (0 = 안 씀)
  pairCands: 2,         // 두 장을 한꺼번에 바꾸는 후보 수 (같이 써야 좋은 카드 조합)
};

// 한 장 또는 여러 장을 같은 자리에서 바꾼다. out·in 은 이름 또는 이름 배열 (카드 이름에 '+' 가 들어 있어 문자열로 잇지 않는다)
const parts = x => (Array.isArray(x) ? x : [x]);
const tkey = (o, i) => parts(o).join('\u0001') + '>' + parts(i).join('\u0001');
const label = x => parts(x).join(' + ');
const swapAt = (deck, out, inn) => { const d = [...deck], O = parts(out), I = parts(inn); O.forEach((o, k) => { const i = d.indexOf(o); d[i] = I[k]; }); return d; };

function candidates(deck, collection, values, opt, rng, tabu) {
  const cnt = R.countOf(deck), v = n => CV.valueOf(n, values);
  const pt = opt.synergy ? (opt.pairs || CV.loadPairs()) : { pairs: {} }, useSyn = opt.synergy && Object.keys(pt.pairs).length;
  // 시너지: 카드 c 가 덱(빼는 카드 제외)과 얼마나 잘 맞는가
  const uniq = [...cnt.keys()], fit = (c, without = []) => (useSyn ? uniq.reduce((s, d) => s + (without.includes(d) ? 0 : CV.synergyOf(c, d, pt) * cnt.get(d)), 0) * opt.synergy : 0);
  const outs = [...cnt.keys()].sort((a, b) => (v(a) + fit(a, [a])) - (v(b) + fit(b, [b]))).slice(0, opt.kOut);
  const ins = collection.names().filter(n => collection.usable(n) > (cnt.get(n) || 0) && R.card(n))
    .sort((a, b) => (v(b) + fit(b)) - (v(a) + fit(a))).slice(0, opt.kIn);
  const list = [];
  for (const o of outs) for (const i of ins) {
    if (o === i || tabu.has(tkey(o, i))) continue;
    const co = R.card(o).cost, ci = R.card(i).cost;
    list.push({ out: o, in: i, score: v(i) - v(o) + fit(i, [o]) - fit(o, [o]) - 0.002 * Math.abs(co - ci) });   // 비용이 비슷하면 곡선이 덜 흔들린다
  }
  list.sort((a, b) => b.score - a.score);
  const picked = list.slice(0, opt.candidates);
  // 두 장 한꺼번에: 시너지가 큰 조합(둘 다 덱에 없음)을 가장 약한 두 장 자리에. 한 장씩은 약해 보여 언덕 오르기로는 못 찾는 조합
  if (useSyn && opt.pairCands) {
    const free = n => collection.usable(n) > (cnt.get(n) || 0) && R.card(n) && !cnt.has(n);
    const combos = Object.entries(pt.pairs).filter(([, s]) => s > 0).map(([k, s]) => [k.split('|'), s]).filter(([[a, b]]) => free(a) && free(b))
      .map(([[a, b], s]) => ({ a, b, score: s * opt.synergy + v(a) + v(b) + fit(a) + fit(b) })).sort((x, y) => y.score - x.score);
    const [o1, o2] = outs;
    for (const c of combos) {
      if (picked.filter(p => p.pair).length >= opt.pairCands || !o1 || !o2) break;
      if (tabu.has(tkey([o1, o2], [c.a, c.b]))) continue;
      picked.push({ out: [o1, o2], in: [c.a, c.b], pair: true, score: c.score - v(o1) - v(o2) - fit(o1, [o1, o2]) - fit(o2, [o1, o2]) });
    }
  }
  const rest = list.slice(opt.candidates);
  for (let k = 0; k < opt.explore && rest.length; k++) picked.push({ ...rest.splice(Math.floor(rng() * rest.length), 1)[0], explore: true });
  // 무작위 탐험 후보: 가치표 밖의 카드도 가끔 시도 (가치표가 틀렸을 수 있으므로)
  const allIns = collection.names().filter(n => collection.usable(n) > (cnt.get(n) || 0) && R.card(n));
  if (allIns.length && opt.explore) {
    const o = outs[Math.floor(rng() * outs.length)], i = allIns[Math.floor(rng() * allIns.length)];
    if (o !== i && !tabu.has(tkey(o, i)) && !picked.some(p => p.out === o && p.in === i)) picked.push({ out: o, in: i, score: v(i) - v(o), explore: true });
  }
  return picked;
}

// opts: { collection, values, pilot, screen(Gauntlet), confirm(Gauntlet), seed, log(fn), hpA(영웅 능력), mullA(멀리건), ...DEFAULTS }
async function optimize(startDeck, opts = {}) {
  const opt = { ...DEFAULTS, ...opts };
  const collection = opt.collection || R.Collection.all();
  const values = opt.values || CV.load();
  R.assertDeck(startDeck, collection, '시작 덱');
  const own = !opts.screen;
  const screen = opts.screen || new Gauntlet('fast', { pilot: opt.pilot });
  const confirm = opts.confirm || new Gauntlet('default', { pilot: opt.pilot, pool: screen.pool });
  const log = opt.log || (() => {});
  const rng = mulberry32((opt.seed ?? 1) ^ 0xA5A5);
  const tabu = new Set(), history = [];
  const play = { ...(opt.hpA && opt.hpA !== 'random' ? { hpA: opt.hpA } : {}), ...(opt.mullA ? { mullA: opt.mullA } : {}) };   // 봇이 실제로 두는 대로 (영웅 능력·멀리건)
  let deck = [...startDeck], miss = 0, games = 0, gain = 0;
  try {
    for (let round = 1; round <= opt.rounds && miss < opt.patience; round++) {
      const cands = candidates(deck, collection, values, opt, rng, tabu);
      if (!cands.length) { log(`라운드 ${round}: 더 바꿀 후보가 없음`); break; }
      const rs = gameSeed(opt.seed ?? 1, round * 2);
      const scr = await Promise.all(cands.map(c => screen.compare(swapAt(deck, c.out, c.in), deck, opt.screenPairs, { seed: rs, ...play })));
      games += cands.length * opt.screenPairs * 2;
      cands.forEach((c, k) => { c.screen = scr[k]; });
      const best = [...cands].sort((a, b) => b.screen.diff - a.screen.diff)[0];
      log(`라운드 ${round}: 후보 ${cands.length}개 걸러내기 → 최고 ${label(best.out)} → ${label(best.in)}${best.pair ? ' (두 장 조합)' : ''} (${(best.screen.diff * 100).toFixed(1)}%p)`);
      if (!(best.screen.diff > 0)) { miss++; cands.forEach(c => tabu.add(tkey(c.out, c.in))); history.push({ round, tried: cands.length, accepted: false, best: pick(best) }); continue; }
      const cand = swapAt(deck, best.out, best.in);
      const cf = await confirm.compare(cand, deck, opt.confirmPairs, { seed: gameSeed(opt.seed ?? 1, round * 2 + 1), ...play });
      games += opt.confirmPairs * 2;
      const ok = cf.z >= opt.zAccept;
      log(`  확인 ${opt.confirmPairs}쌍: ${(cf.diff * 100).toFixed(1)}%p ± ${(cf.se * 196).toFixed(1)} (z=${cf.z.toFixed(2)}) → ${ok ? '채택' : '보류'}`);
      history.push({ round, tried: cands.length, accepted: ok, best: pick(best), confirm: { diff: cf.diff, se: cf.se, z: cf.z, rateX: cf.rateX, rateY: cf.rateY } });
      if (ok) { deck = cand; miss = 0; gain += cf.diff; tabu.add(tkey(best.in, best.out)); }
      else { miss++; tabu.add(tkey(best.out, best.in)); }
    }
  } finally { if (own) screen.close(); }
  return { deck, history, games, gain, changed: R.deckKey(deck) !== R.deckKey(startDeck) };
}
const pick = c => ({ out: label(c.out), in: label(c.in), score: +c.score.toFixed(4), screen: +(c.screen.diff).toFixed(4), explore: !!c.explore, pair: !!c.pair });

// 가치표만으로 만든 덱 (곡선은 엔진 무작위 덱 규칙과 비슷하게: 하수인 16장 이상, 4코 이하 18장 이상).
// 새 카드를 많이 얻었을 때 '큰 점프' 후보로 쓴다. 채택 여부는 역시 쌍 비교로 정한다.
function valueDeck(collection, values = CV.load()) {
  const v = n => CV.valueOf(n, values);
  const names = collection.names().filter(n => R.card(n)).sort((a, b) => v(b) - v(a));
  const deck = [], used = {}, take = n => { deck.push(n); used[n] = (used[n] || 0) + 1; };
  const free = n => (used[n] || 0) < collection.usable(n);
  const minions = () => deck.filter(n => R.card(n).type === 'minion').length, cheap = () => deck.filter(n => R.card(n).cost <= 4).length;
  for (let pass = 0; pass < 3 && deck.length < R.DECK_SIZE; pass++) {
    for (const n of names) {
      if (deck.length >= R.DECK_SIZE) break;
      const c = R.card(n), left = R.DECK_SIZE - deck.length;
      if (!free(n)) continue;
      if (pass === 0 && c.type !== 'minion' && left <= 16 - minions()) continue;   // 하수인 자리 남겨 두기
      if (pass === 0 && c.cost > 4 && left <= 18 - cheap()) continue;
      while (free(n) && deck.length < R.DECK_SIZE) take(n);
    }
  }
  return R.checkDeck(deck, collection) ? null : deck;
}

module.exports = { optimize, valueDeck, candidates, swapAt, DEFAULTS };

if (require.main === module) {
  const argv = process.argv.slice(2), pos = argv.filter(a => !a.startsWith('--'));
  const o = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const spec = pos[0] || 'default';
  const start = spec === 'default' ? E.defaultDeckList() : spec.startsWith('random') ? R.randomDeck(mulberry32(+(spec.split(':')[1] || 1))) : (j => Array.isArray(j) ? j : j.cards)(JSON.parse(fs.readFileSync(spec, 'utf8')));
  const collection = !o.collection || o.collection === 'all' ? R.Collection.all() : R.Collection.fromJSON(JSON.parse(fs.readFileSync(o.collection, 'utf8')));
  for (const k of ['rounds', 'candidates', 'screenPairs', 'confirmPairs', 'seed']) if (o[k]) o[k] = +o[k];
  const t0 = Date.now();
  console.log(`시작 덱: ${spec}  컬렉션: ${o.collection || 'all'}  가치표: ${CV.load().games}판 기준`);
  optimize(start, { ...o, collection, log: s => console.log(s) }).then(r => {
    console.log(`\n${r.changed ? '덱이 바뀜' : '바뀐 것 없음'} · 확인된 승률 상승 합계 약 ${(r.gain * 100).toFixed(1)}%p · ${r.games}판 · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
    const before = R.countOf(start), after = R.countOf(r.deck);
    for (const n of new Set([...before.keys(), ...after.keys()])) { const d = (after.get(n) || 0) - (before.get(n) || 0); if (d) console.log(`  ${d > 0 ? '+' : ''}${d} ${n}`); }
    if (o.out) { fs.mkdirSync(path.dirname(o.out), { recursive: true }); fs.writeFileSync(o.out, JSON.stringify({ name: '최적화 덱', cards: r.deck, history: r.history }, null, 1)); console.log('저장:', o.out); }
  }).catch(e => { console.error('오류:', e.message); process.exit(1); });
}
