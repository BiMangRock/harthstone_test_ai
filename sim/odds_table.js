'use strict';
// 승률표: 내 봇(rl_dqn_best)이 덱 강도별로 각 상대·치트 수에 몇 % 이기는가.
//  - 중급2(rule2) + 치트 0~5개  → 중급 배팅 150~500%
//  - 상급(rl_dqn_best) + 치트 0~20개 → 상급 배팅 100~2000% (재지 않은 개수는 사이를 이어서 채움)
//  - 덱 강도: 추천 덱(약) · 최적화 덱(중) · 모든 카드 가치표 덱(강) → 기준 승률(gauntlet)도 같이 재서, 다른 덱은 기준 승률로 끼워 맞춘다
// 경제 강화학습(econ_rl.js)과 봇의 배팅 판단이 쓴다.  사용: node sim\odds_table.js [--games=60]
const fs = require('node:fs');
const path = require('node:path');
const { E, ROOT } = require('./env.js');
const R = require('./deck_rules.js');
const Opt = require('./deck_opt.js');
const FILE = path.join(ROOT, 'data', 'odds_table.json');
const MID = [0, 1, 2, 3, 4, 5], HARD = [0, 1, 2, 3, 4, 6, 8, 10, 13, 16, 20];

function interp(pts, x) {                                   // pts: [[x,y]] 정렬됨
  if (x <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const [a, b] = [pts[i - 1], pts[i]]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); }
  return pts[pts.length - 1][1];
}
let cache = null;
// 읽을 때 잡음 정리: 치트가 늘수록 승률이 오르지 않게 (누적 최솟값)
const mono = pts => { let m = 1; return pts.map(([n, p]) => [n, (m = Math.min(m, p))]); };
const load = () => cache || (cache = fs.existsSync(FILE) ? (t => (t.decks.forEach(d => { d.mid = mono(d.mid); d.hard = mono(d.hard); }), t))(JSON.parse(fs.readFileSync(FILE, 'utf8'))) : null);
// 덱 강도(기준 승률 s)에서 상대(ai: 'mid'|'hard') + 치트 n개에 이길 확률
function winProb(s, ai, n, t = load()) {
  if (!t) return ai === 'mid' ? Math.max(0.05, 0.75 - 0.08 * n) : Math.max(0.02, 0.5 - 0.06 * n);
  const rows = t.decks.map(d => [d.strength, interp((ai === 'mid' ? d.mid : d.hard).map(([c, p]) => [c, p]), n)]).sort((a, b) => a[0] - b[0]);
  return Math.min(0.98, Math.max(0.01, interp(rows, s)));
}
module.exports = { load, winProb, FILE, MID, HARD };

if (require.main === module) {
  const { Pool } = require('./parallel.js'); const { Gauntlet } = require('./gauntlet.js');
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const G = +(o.games || 60);
  (async () => {
    const pool = new Pool(o.workers ? +o.workers : undefined), g = new Gauntlet('default', { pool }), t0 = Date.now();
    const opt = fs.existsSync(path.join(ROOT, 'decks', 'opt_test.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'decks', 'opt_test.json'))).cards : null;
    const decks = [['추천 덱', E.defaultDeckList()], ...(opt ? [['최적화 덱', opt]] : []), ['가치표 덱(모든 카드)', Opt.valueDeck(R.Collection.all())]];
    const out = { at: new Date().toISOString(), games: G, decks: [] };
    for (const [name, deck] of decks) {
      const strength = (await g.evaluate(deck, 160, { seed: 4242 })).rate;
      const mid = [], hard = [];
      await Promise.all([...MID.map(async n => mid.push([n, (await pool.duel('rl_dqn_best', n ? `rule2+c${n}` : 'rule2', G, { deckA: deck, seed: 300 + n })).rate])),
        ...HARD.map(async n => hard.push([n, (await pool.duel('rl_dqn_best', n ? `rl_dqn_best+c${n}` : 'rl_dqn_best', G, { deckA: deck, seed: 700 + n })).rate]))]);
      mid.sort((a, b) => a[0] - b[0]); hard.sort((a, b) => a[0] - b[0]);
      out.decks.push({ name, strength, mid, hard });
      console.log(`${name}: 기준 승률 ${(strength * 100).toFixed(1)}%  (${((Date.now() - t0) / 1000).toFixed(0)}초)`);
      console.log('  중급2+치트 ' + mid.map(([n, p]) => `${n}:${(p * 100).toFixed(0)}%`).join(' '));
      console.log('  상급+치트  ' + hard.map(([n, p]) => `${n}:${(p * 100).toFixed(0)}%`).join(' '));
    }
    pool.close(); fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(out, null, 1)); console.log('저장:', FILE);
  })().catch(e => { console.error(e); process.exit(1); });
}
