'use strict';
// 돈 버는 전략 강화학습 — "다음 판에 무엇을 할까"를 Q러닝으로 배운다.
//
// 진짜 판을 수만 번 둘 수는 없으니, 미리 잰 승률표(data\odds_table.json)로 판 결과를 뽑는 '빠른 경제 환경'에서 학습한다.
//  상태: 팩 살 돈 있음(2) × 덱 강도(6칸) × 일반 AI 보상 풀(3칸) × 남은 판(3칸)
//        (성장률로 보면 '얼마를 가졌나'보다 '덱이 얼마나 센가'가 판단을 정한다 → 골드는 팩을 살 수 있는지만 본다)
//  행동: 유저 대전 / 일반 AI 대전 / 팩 1개 / 배팅(중급2·상급 배당 × 건 비율 10·25·50%)
//  보상: 골드 '성장률' = log(골드 뒤/골드 앞). 배팅은 이기면 골드가 곱으로 불어나므로, 평균 대신 성장률을 키우는 것이 맞다
//        (= 켈리 기준. 평균을 키우면 '한 번에 다 걸기'가 되어 대부분 파산). 팩은 골드를 쓰지만 덱 강도를 올려 나중 판의 승률을 올린다 (경제 시뮬레이션에서 잰 크기)
//  한 판(에피소드) = 120번 행동. 끝에 남은 골드가 많을수록 좋다.
// 학습 결과: data\econ_q.json → 성격 '🧠 학습형'(learner) 이 실제 봇에서 쓴다.
// 기존 성격(수집가·짠돌이·도박꾼·승부사·탐험가)을 같은 환경에서 흉내 내어 누가 돈을 더 버는지 비교한다.
//
// 사용: node sim\econ_rl.js [--episodes=60000] [--steps=120]   → data\econ_q.json · out\econ_rl.html
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./env.js');
const R = require('./rules.js');
const OT = require('./odds_table.js');
const { mulberry32 } = require('./rng.js');

const FILE = path.join(ROOT, 'data', 'econ_q.json');
const FRACS = [0.1, 0.25, 0.5, 0.75, 1.0];   // 건 비율 (게임은 보유 골드 100%까지 허용)
const MID_T = [150, 200, 300, 400, 500];
const HARD_T = [100, 200, 300, 500, 1000, 2000];
const ACTIONS = [
  { kind: 'pvp', label: '유저 대전' },
  { kind: 'ai', label: '일반 AI 대전' },
  { kind: 'pack', label: '팩 1개' },
  ...MID_T.flatMap(t => FRACS.map(f => ({ kind: 'bet', ai: 'mid', tier: t, frac: f, label: `중급2 ${t}% · ${f * 100}%` }))),
  ...HARD_T.flatMap(t => FRACS.map(f => ({ kind: 'bet', ai: 'hard', tier: t, frac: f, label: `상급 ${t}% · ${f * 100}%` }))),
];

// ---- 덱 강도 모형 (승률표의 기준 승률 눈금): 스타터 카드로 덱을 다시 짜면 약 0.70, 팩을 깔수록 0.90 쪽으로 (체감)
//      경제 시뮬레이션에서 첫 덱 최적화로 크게 오르고, 팩으로는 조금씩 오르는 모양을 따랐다
const strengthOf = (packs, base = 0.70) => base + (0.90 - base) * (1 - Math.exp(-packs / 10));
const PVP_OPP = 0.78;                                                 // 유저 대전 상대(다른 봇)의 평균 강도
const pvpWin = s => Math.min(0.9, Math.max(0.1, 0.5 + 1.2 * (s - PVP_OPP)));

// ---- 상태 칸
const GOLD_B = [0, 100];
const bucket = (x, edges) => { let i = 0; while (i + 1 < edges.length && x >= edges[i + 1]) i++; return i; };
const SB = [0.64, 0.68, 0.72, 0.77, 0.83], NSB = SB.length + 1;
const sBucket = s => { let i = 0; while (i < SB.length && s >= SB[i]) i++; return i; };
const poolB = p => (p < 80 ? 0 : p < 160 ? 1 : 2);
const tB = (left, T) => (left > T * 2 / 3 ? 0 : left > T / 3 ? 1 : 2);
const NS = GOLD_B.length * NSB * 3 * 3;
const stateId = (st, T) => ((bucket(st.gold, GOLD_B) * NSB + sBucket(st.s)) * 3 + poolB(st.pool)) * 3 + tB(T - st.t, T);

function legal(st, a) {
  const A = ACTIONS[a];
  if (A.kind === 'pack') return st.gold >= R.SHOP.PACK_PRICE && st.packT !== st.t && st.packs < 60;   // 판 사이에 팩은 1개까지 (총 60개)
  if (A.kind === 'bet') return Math.floor(st.gold * A.frac) >= 1;
  return true;
}
// 한 걸음. 반환: 골드 변화
function step(st, a, rng) {
  const A = ACTIONS[a], g0 = st.gold;
  if (A.kind === 'pack') { st.gold -= R.SHOP.PACK_PRICE; st.packs++; st.packT = st.t; st.s = strengthOf(st.packs, st.base); }
  else if (A.kind === 'pvp') { if (rng() < pvpWin(st.s)) st.gold += R.PVP.WIN_GOLD; }
  else if (A.kind === 'ai') {
    const win = rng() < OT.winProb(st.s, 'mid', 0);
    if (win) { st.gold += Math.round(R.clampPool(st.pool)); st.pool = R.clampPool(st.pool * R.ECON.POOL_UP); } else st.pool = R.clampPool(st.pool * R.ECON.POOL_DOWN);
  } else {
    const bet = Math.max(1, Math.floor(st.gold * A.frac)), n = A.ai === 'hard' ? R.hardCheatCount(A.tier) : R.cheatCount(A.tier);
    const p = OT.winProb(st.s, A.ai, n);
    st.gold -= bet; st.gold += R.betPayout(bet, A.tier, rng() < p ? 1 : 0);
  }
  if (A.kind !== 'pack') st.t++;                                       // 팩 구매는 판 수를 쓰지 않는다 (그래도 한 행동)
  st.acts++;
  return st.gold - g0;
}
const newState = (base = 0.70) => ({ base, gold: R.ECON.START_GOLD, s: strengthOf(0, base), packs: 0, pool: R.ECON.POOL_START, t: 0, acts: 0 });

// ---- Q러닝
function train({ episodes = 200000, T = 120, alpha0 = 0.05, gamma = 1, seed = 1, log = () => {} } = {}) {
  const rng = mulberry32(seed), Q = new Float64Array(NS * ACTIONS.length);
  const G = x => Math.log(x + 10);                                    // 성장률 보상 (골드 0 근처에서 -무한대가 되지 않게 +10)
  const curve = [];
  let avg = 0;
  for (let ep = 0; ep < episodes; ep++) {
    const eps = Math.max(0.01, 0.4 * (1 - ep / (episodes * 0.7))), alpha = alpha0 * Math.max(0.1, 1 - ep / episodes);   // 탐색·학습률을 점점 줄임
    const st = newState(0.60 + 0.15 * rng());                         // 덱을 다시 짠 직후 강도는 봇마다 다르다 (60~75%)
    while (st.t < T && st.acts < T * 3) {
      const sId = stateId(st, T), L = ACTIONS.map((_, a) => a).filter(a => legal(st, a));
      let a = L[0];
      if (rng() < eps) a = L[Math.floor(rng() * L.length)]; else for (const b of L) if (Q[sId * ACTIONS.length + b] > Q[sId * ACTIONS.length + a]) a = b;
      const g0 = st.gold; step(st, a, rng); const r = G(st.gold) - G(g0);
      const done = st.t >= T, s2 = stateId(st, T);
      let best = 0; if (!done) { best = -Infinity; for (let b = 0; b < ACTIONS.length; b++) if (legal(st, b)) best = Math.max(best, Q[s2 * ACTIONS.length + b]); if (!Number.isFinite(best)) best = 0; }
      const i = sId * ACTIONS.length + a; Q[i] += alpha * (r + gamma * best - Q[i]);
    }
    avg = avg * 0.999 + Math.log10(st.gold + 1) * 0.001;              // 곡선: 최종 골드의 자릿수(log10) 평균
    if (ep % Math.max(1, Math.floor(episodes / 40)) === 0) { curve.push([ep, avg]); log(ep, avg); }
  }
  return { Q, curve };
}
const greedy = (Q, T) => st => { const sId = stateId(st, T); let a = -1; for (let b = 0; b < ACTIONS.length; b++) if (legal(st, b) && (a < 0 || Q[sId * ACTIONS.length + b] > Q[sId * ACTIONS.length + a])) a = b; return a; };

// ---- 기존 성격 흉내 (같은 환경에서 비교용): 판 종류 비율 + 팩 습관 + 켈리 배팅 (bet_advisor 와 같은 규칙)
function personaPolicy(pid) {
  const P = require('./brain.js').PERSONAS[pid], Bet = require('./bet_advisor.js');
  return (st, rng) => {
    const reserve = P.shop.reserve || 0;
    if (st.gold - reserve >= R.SHOP.PACK_PRICE && rng() < Math.min(0.9, 0.35 * (P.shop.packLove || 1)) && st.packs < 40) return 2;
    const w = P.weights, x = rng() * (w.pvp + w.ai + w.bet);
    if (x < w.pvp) return 0; if (x < w.pvp + w.ai) return 1;
    const odds = {}; for (const t of R.ECON.BET_TIERS) odds[t] = OT.winProb(st.s, 'mid', R.cheatCount(t));
    odds.hard = {}; for (const t of R.HARD_BET_TIERS) odds.hard[t] = OT.winProb(st.s, 'hard', R.hardCheatCount(t));
    const b = Bet.advise(odds, st.gold, P.bet);
    if (!b.bet) return 1;
    const tiers = b.ai === 'hard' ? HARD_T : MID_T, t = tiers.reduce((p, q) => (Math.abs(q - b.tier) < Math.abs(p - b.tier) ? q : p));
    const f = b.bet / Math.max(1, st.gold), fr = FRACS.reduce((p, q) => (Math.abs(q - f) < Math.abs(p - f) ? q : p));
    return ACTIONS.findIndex(A => A.kind === 'bet' && A.ai === b.ai && A.tier === t && A.frac === fr);
  };
}
function evaluate(policy, { runs = 3000, T = 120, seed = 99 } = {}) {
  const rng = mulberry32(seed), golds = [], use = new Array(ACTIONS.length).fill(0); let packs = 0, bust = 0;
  for (let k = 0; k < runs; k++) {
    const st = newState();
    while (st.t < T && st.acts < T * 3) { let a = policy(st, rng); if (a < 0 || !legal(st, a)) a = 1; use[a]++; step(st, a, rng); }
    golds.push(st.gold); packs += st.packs; if (st.gold < 10) bust++;
  }
  golds.sort((a, b) => a - b);
  const mean = golds.reduce((a, b) => a + b, 0) / runs, geo = Math.exp(golds.reduce((a, g) => a + Math.log(g + 1), 0) / runs) - 1;
  return { mean, geo, median: golds[runs >> 1], p10: golds[Math.floor(runs * 0.1)], p90: golds[Math.floor(runs * 0.9)], packs: packs / runs, bust: bust / runs, use };
}
// 실제 봇에서 쓰기: 저장된 Q 로 행동 고르기 (bots 가 부름)
let QC = null;
function loadQ() { if (QC) return QC; if (!fs.existsSync(FILE)) return null; const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); QC = { ...j, Q: Float64Array.from(j.Q) }; return QC; }
function choose(st, T = 120) { const q = loadQ(); if (!q) return null; const a = greedy(q.Q, q.T)(st); return a < 0 ? null : ACTIONS[a]; }

module.exports = { ACTIONS, strengthOf, pvpWin, newState, step, legal, stateId, train, evaluate, personaPolicy, greedy, choose, loadQ, FILE };

if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const episodes = +(o.episodes || 200000), T = +(o.steps || 120), t0 = Date.now();
  if (!OT.load()) console.log('⚠ data\\odds_table.json 이 없어 대략적인 승률을 씁니다 (node sim\\odds_table.js 로 먼저 재면 정확해짐)');
  console.log(`Q러닝 ${episodes}판 × ${T}행동 · 상태 ${NS}칸 · 행동 ${ACTIONS.length}개`);
  const { Q, curve } = train({ episodes, T, log: (ep, avg) => process.stdout.write(`\r  ${ep}/${episodes}  평균 최종 골드 ${avg.toFixed(0)}   `) });
  console.log(`\n학습 ${((Date.now() - t0) / 1000).toFixed(1)}초`);
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify({ at: new Date().toISOString(), T, episodes, actions: ACTIONS, Q: Array.from(Q, x => +x.toFixed(4)) }));
  const rows = [['learner', '🧠 학습형', evaluate(greedy(Q, T), { T })]];
  const PS = require('./brain.js').PERSONAS;
  for (const pid of ['collector', 'saver', 'gambler', 'grinder', 'explorer']) rows.push([pid, `${PS[pid].icon} ${PS[pid].label}`, evaluate(personaPolicy(pid), { T })]);
  rows.push(['pvp', '유저 대전만', evaluate(() => 0, { T })], ['ai', '일반 AI 대전만', evaluate(() => 1, { T })]);
  const K = require('./econ_report.js').kfmt;
  console.log(`\n${T}판 뒤 골드 (3000번)        중앙값      기하평균     하위10%     상위10%   팩   파산`);
  for (const [, name, r] of rows) console.log(`  ${name.padEnd(12)} ${K(r.median).padStart(10)} ${K(r.geo).padStart(11)} ${K(r.p10).padStart(10)} ${K(r.p90).padStart(10)} ${r.packs.toFixed(1).padStart(5)} ${(r.bust * 100).toFixed(0).padStart(4)}%`);
  const use = rows[0][2].use, tot = use.reduce((a, b) => a + b, 0);
  console.log('\n학습형이 고른 행동:'); use.map((n, i) => [n, ACTIONS[i].label]).filter(x => x[0]).sort((a, b) => b[0] - a[0]).slice(0, 8).forEach(([n, l]) => console.log(`  ${(n / tot * 100).toFixed(1).padStart(5)}%  ${l}`));
  const html = require('./econ_report.js').report({ rows, curve, T, episodes, use, at: new Date().toISOString(), odds: !!OT.load() });
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'out', 'econ_rl.html'), html);
  console.log('\n저장:', FILE, '· 보고서 out\\econ_rl.html');
}
