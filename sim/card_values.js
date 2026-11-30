'use strict';
// 카드 가치표: "이 카드가 덱에 들어 있으면 승률이 평균보다 몇 %p 높은가".
//  - 양쪽 무작위 덱으로 RL 봇끼리 많이 둬 보고, 카드마다 그 카드가 든 덱의 승률을 센다.
//  - 판 수가 적은 카드는 평균 쪽으로 당긴다 (축소 추정: 가상의 K판을 평균 승률로 더함) → 우연히 높게 나온 카드를 믿지 않게.
//  - 덱 최적화(어떤 카드를 넣고 뺄지 후보 고르기)와 상점 판단(팩·제작 기대값)이 이 표를 쓴다.
//  - 최종 판단은 항상 실제 대결(쌍 비교)로 한다. 이 표는 '후보를 고르는 눈'일 뿐.
// 사용: node sim\card_values.js [--games=6000] [--pilot=rl_dqn_best] [--out=data\card_values.json]
const fs = require('node:fs');
const path = require('node:path');
const { E, ROOT } = require('./env.js');
const R = require('./rules.js');

const FILE = path.join(ROOT, 'data', 'card_values.json');
const SHRINK_K = 60;   // 가상의 평균 판 수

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

let cache = null;
function load(file = FILE) {
  if (cache) return cache;
  if (!fs.existsSync(file)) { cache = { base: 0.5, games: 0, values: {} }; return cache; }
  cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  return cache;
}
// 카드 가치 (표에 없으면 0)
const valueOf = (name, t = load()) => (t.values[name] ? t.values[name].v : 0);

module.exports = { load, valueOf, build, FILE };

if (require.main === module) {
  const { Pool } = require('./parallel.js');
  const argv = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const games = +(argv.games || 6000), pilot = argv.pilot || 'rl_dqn_best', out = argv.out || FILE;
  (async () => {
    const pool = new Pool(argv.workers ? +argv.workers : undefined), t0 = Date.now();
    console.log(`${pilot} 끼리 무작위 덱 ${games}판 (일꾼 ${pool.n}개) — 판마다 덱 2개를 센다`);
    let last = 0;
    const st = await pool.cardStats(pilot, pilot, games, { seed: +(argv.seed || 777) }, (d, n) => {
      const now = Date.now(); if (now - last > 3000 || d === n) { last = now; const s = (now - t0) / 1000; process.stdout.write(`\r  ${d}/${n}판  ${s.toFixed(0)}초  남은 시간 약 ${(s / d * (n - d)).toFixed(0)}초   `); }
    });
    pool.close();
    const t = build(st.tally, st.n);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(t, null, 1), 'utf8');
    const rows = Object.entries(t.values).filter(([, x]) => x.games >= 30).sort((a, b) => b[1].v - a[1].v);
    console.log(`\n\n저장: ${out}  (기준 승률 ${(t.base * 100).toFixed(1)}%, ${st.n}판, ${((Date.now() - t0) / 1000).toFixed(0)}초)`);
    const fmt = ([n, x]) => `  ${(x.v * 100).toFixed(1).padStart(5)}%p  ${String(x.games).padStart(4)}판  ${x.cost}코 ${x.rarity || ''} ${n}`;
    console.log('가치 높은 카드 10:'); rows.slice(0, 10).forEach(r => console.log(fmt(r)));
    console.log('가치 낮은 카드 10:'); rows.slice(-10).forEach(r => console.log(fmt(r)));
  })().catch(e => { console.error('오류:', e.message); process.exit(1); });
}
