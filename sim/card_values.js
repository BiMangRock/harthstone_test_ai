'use strict';
// 카드 가치표: "이 카드가 덱에 들어 있으면 승률이 평균보다 몇 %p 높은가".
//  - 양쪽 무작위 덱으로 RL 봇끼리 많이 둬 보고, 카드마다 그 카드가 든 덱의 승률을 센다.
//  - 판 수가 적은 카드는 평균 쪽으로 당긴다 (축소 추정: 가상의 K판을 평균 승률로 더함) → 우연히 높게 나온 카드를 믿지 않게.
//  - 덱 최적화(어떤 카드를 넣고 뺄지 후보 고르기)와 상점 판단(팩·제작 기대값)이 이 표를 쓴다.
//  - 최종 판단은 항상 실제 대결(쌍 비교)로 한다. 이 표는 '후보를 고르는 눈'일 뿐.
// 사용: node sim\card_values.js [--games=6000] [--pilot=rl_dqn_best] [--out=data\card_values.json] [--pairs=0 으로 시너지 표 끄기]
//   두 장 조합(시너지) 표 data\card_pairs.json 도 같은 판으로 같이 만든다. 조합은 판 수가 적어 5만 판 이상 둬야 쓸 만해진다.
const fs = require('node:fs');
const path = require('node:path');
const { E, ROOT } = require('./env.js');
const R = require('./rules.js');

const FILE = path.join(ROOT, 'data', 'card_values.json');
const PAIR_FILE = path.join(ROOT, 'data', 'card_pairs.json');
const SHRINK_K = 60;   // 가상의 평균 판 수
const PAIR_K = 150;    // 두 장 조합: 판 수가 훨씬 적어서 더 세게 당긴다

function build(tally, n) {
  let G = 0, W = 0; for (const [g, w] of Object.values(tally)) { G += g; W += w; }
  const base = G ? W / G : 0.5, values = {};
  for (const c of E.CARD_POOL) {
    const [g, w] = tally[c.name] || [0, 0];
    const shrunk = (w + SHRINK_K * base) / (g + SHRINK_K);
    values[c.name] = { v: +(shrunk - base).toFixed(4), games: g, raw: g ? +(w / g - base).toFixed(4) : null, rarity: c.rarity || null, cost: c.cost };
  }
  return { base: +base.toFixed(4), games: n, shrinkK: SHRINK_K, at: new Date().toISOString(), values };
}

// 두 장 조합(시너지) 표: "둘이 같이 든 덱의 승률 − (기준 + 한 장씩 가치의 합)" 을 축소 추정.
//  양수 = 같이 쓰면 따로 쓸 때보다 좋음. 조합은 4만 개가 넘어 우연히 큰 값이 많이 나온다
//  → 표에는 우연으로 보기 어려운 조합(|z| ≥ Z_KEEP, 4만 개 중 우연히 걸리는 건 50개 남짓)만 남기고, 값은 0 쪽으로 당긴 것을 쓴다.
//  4천 판으로는 거의 남지 않는다 (12/1 측정: 조합당 약 70판). 5만 판 이상을 권장.
const Z_KEEP = 3;
function buildPairs(pairs, tally, n) {
  let G = 0, W = 0; for (const [g, w] of Object.values(tally)) { G += g; W += w; }
  const base = G ? W / G : 0.5, raw = k => { const t = tally[k]; return t && t[0] ? t[1] / t[0] - base : 0; }, out = {};
  for (const [k, [g, w]] of Object.entries(pairs)) {
    if (g < 10) continue;
    const [a, b] = k.split('|'), expect = base + raw(a) + raw(b), d = w / g - expect, se = Math.sqrt(base * (1 - base) / g);
    if (Math.abs(d) / se < Z_KEEP) continue;
    out[k] = +((w - g * expect) / (g + PAIR_K)).toFixed(4);
  }
  return { base: +base.toFixed(4), games: n, shrinkK: PAIR_K, zKeep: Z_KEEP, at: new Date().toISOString(), kept: Object.keys(out).length, total: Object.keys(pairs).length, pairs: out };
}
let pairCache = null;
function loadPairs(file = PAIR_FILE) {
  if (pairCache) return pairCache;
  try { pairCache = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { pairCache = { games: 0, pairs: {} }; }
  return pairCache;
}
// 두 카드의 시너지 (표에 없으면 0)
const synergyOf = (a, b, t = loadPairs()) => (a === b ? 0 : t.pairs[a < b ? a + '|' + b : b + '|' + a] || 0);

let cache = null;
function load(file = FILE) {
  if (cache) return cache;
  if (!fs.existsSync(file)) { cache = { base: 0.5, games: 0, values: {} }; return cache; }
  cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cache;
}
// 카드 가치 (표에 없으면 0)
const valueOf = (name, t = load()) => (t.values[name] ? t.values[name].v : 0);

module.exports = { load, valueOf, build, FILE, buildPairs, loadPairs, synergyOf, PAIR_FILE };

if (require.main === module) {
  const { Pool } = require('./parallel.js');
  const argv = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const games = +(argv.games || 6000), pilot = argv.pilot || 'rl_dqn_best', out = argv.out || FILE;
  (async () => {
    const pool = new Pool(argv.workers ? +argv.workers : undefined), t0 = Date.now();
    console.log(`${pilot} 끼리 무작위 덱 ${games}판 (일꾼 ${pool.n}개) — 판마다 덱 2개를 센다`);
    let last = 0;
    const withPairs = argv.pairs !== '0';
    const st = await pool.cardStats(pilot, pilot, games, { seed: +(argv.seed || 777), pairs: withPairs }, (d, n) => {
      const now = Date.now(); if (now - last > 3000 || d === n) { last = now; const s = (now - t0) / 1000; process.stdout.write(`\r  ${d}/${n}판  ${s.toFixed(0)}초  남은 시간 약 ${(s / d * (n - d)).toFixed(0)}초   `); }
    });
    pool.close();
    const t = build(st.tally, st.n);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(t, null, 1), 'utf8');
    if (withPairs && st.pairs) {
      const pt = buildPairs(st.pairs, st.tally, st.n), pout = argv.pairsOut || PAIR_FILE;
      fs.writeFileSync(pout, JSON.stringify(pt), 'utf8');
      const top = Object.entries(pt.pairs).sort((a, b) => b[1] - a[1]).slice(0, 8);
      console.log(`\n시너지 표 저장: ${pout}  (조합 ${pt.total}개 중 ${pt.kept}개)`); top.forEach(([k, v]) => console.log(`  +${(v * 100).toFixed(1)}%p  ${k.replace('|', ' + ')}`));
    }
    const rows = Object.entries(t.values).filter(([, x]) => x.games >= 30).sort((a, b) => b[1].v - a[1].v);
    console.log(`\n\n저장: ${out}  (기준 승률 ${(t.base * 100).toFixed(1)}%, ${st.n}판, ${((Date.now() - t0) / 1000).toFixed(0)}초)`);
    const fmt = ([n, x]) => `  ${(x.v * 100).toFixed(1).padStart(5)}%p  ${String(x.games).padStart(4)}판  ${x.cost}코 ${x.rarity || ''} ${n}`;
    console.log('가치 높은 카드 10:'); rows.slice(0, 10).forEach(r => console.log(fmt(r)));
    console.log('가치 낮은 카드 10:'); rows.slice(-10).forEach(r => console.log(fmt(r)));
  })().catch(e => { console.error('오류:', e.message); process.exit(1); });
}
