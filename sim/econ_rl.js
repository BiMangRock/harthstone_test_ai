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
//  v2 (4e) 환경에 더한 것 — 서버 progress.js 와 같은 규칙:
//   · 일일 퀘스트: DAY_GAMES 판마다 하루. 하루 3개(11종 중), 모험 퀘스트는 봇이 못 하니 하루 1번 바꾸기로 바꾼다.
//     판마다 주문·하수인·공격·얼굴 피해·영웅 능력·5코 이상 수는 실제로 잰 평균(덱 강도에 따라 사이 값), 승리·유저 대전·특성 상대 승리는 실제 결과로 센다.
//   · 특성 도감: 배팅에서 이긴 판의 특성(실제 뽑기 규칙 R.rollBetCheats)마다 처음이면 CODEX_GOLD 골드.
//   · 가루: 팩에서 나온 3장째부터는 분해 → 가루 (실제 팩 규칙으로 잰 누적 가루 표). 가루 DUST_EQ 를 팩 1개 몫으로 쳐서 덱 강도에 더한다
//     (가루로는 원하는 카드를 골라 만들지만, 팩 강도 곡선도 경제 시뮬레이션의 제작을 조금 품고 있어서 보수적으로 '같은 등급 섞임의 제작비'로 잡음).
//   · 상태에 '유저 대전 퀘스트 남음' · '특성 상대 승리 퀘스트 남음' · '도감 채운 정도'를 더했다 → 그 퀘스트가 있을 때 유저 대전·배팅을 더 고를 수 있다.
//   · 튜토리얼 보상(1,000골드 · 카드)은 봇이 튜토리얼을 하지 않아 넣지 않았다.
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
const pvpWin = s => OT.pvpWin(s);                                     // 유저 대전: 상대(다른 봇) 평균 강도 0.78 기준 + 실제 결과 보정 (odds_table.js)

// ---- 상태 칸
const GOLD_B = [0, 100];
const bucket = (x, edges) => { let i = 0; while (i + 1 < edges.length && x >= edges[i + 1]) i++; return i; };
const SB = [0.64, 0.68, 0.72, 0.77, 0.83], NSB = SB.length + 1;
const sBucket = s => { let i = 0; while (i < SB.length && s >= SB[i]) i++; return i; };
const poolB = p => (p < 80 ? 0 : p < 160 ? 1 : 2);
const tB = (left, T) => (left > T * 2 / 3 ? 0 : left > T / 3 ? 1 : 2);
const NS_V1 = GOLD_B.length * NSB * 3 * 3;
const stateIdV1 = (st, T) => ((bucket(st.gold, GOLD_B) * NSB + sBucket(st.s)) * 3 + poolB(st.pool)) * 3 + tB(T - st.t, T);
// v2: + 유저 대전 퀘스트 남음(2) × 특성 상대 승리 퀘스트 남음(2) × 도감(3칸: 15개 미만 / 35개 미만 / 그 이상)
const codexB = n => (n < 15 ? 0 : n < 35 ? 1 : 2);
const NS = NS_V1 * 12;
const stateId = (st, T) => ((stateIdV1(st, T) * 2 + (st.qPvp ? 1 : 0)) * 2 + (st.qCheat ? 1 : 0)) * 3 + codexB(st.codexN || 0);

// ---- 퀘스트 · 도감 · 가루 (4e)
const DAY_GAMES = 30;                    // 봇 하나가 하루에 두는 판 수 (가정)
const DUST_EQ = 500;                     // 가루 500 = 팩 1개 몫의 덱 강도 (팩 1개 카드를 같은 등급으로 제작하는 값)
// 판마다 퀘스트 기록 평균: 학습 봇 + 추천 덱 / 가치표 덱, 상대 중급2, 150판씩 (12/1 측정). 덱 강도 s 로 사이 값
const QSTATS = { lo: { s: 0.23, spells: 3.35, minions: 9.27, attacks: 10.12, face: 21.13, powers: 3.95, big: 2.85 },
                 hi: { s: 0.90, spells: 7.93, minions: 5.80, attacks: 12.65, face: 39.95, powers: 2.05, big: 2.42 } };
const qstat = (k, s) => { const a = QSTATS.lo, b = QSTATS.hi, x = Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s))); return a[k] + (b[k] - a[k]) * x; };
// 팩 k개를 깠을 때 누적 가루 (스타터 컬렉션에서, 실제 팩 규칙으로 300번 평균) — 처음 쓸 때 한 번 계산
let DUST_T = null;
function dustTable(K = 100) {
  if (DUST_T) return DUST_T;
  const B = require('./brain.js'), D = require('./deck_rules.js'), runs = 200, acc = new Float64Array(K + 1);
  for (let r = 0; r < runs; r++) { const rng = mulberry32(5000 + r), c = B.starterCollection(rng); let p = { sinceEpic: 0, sinceLegend: 0 }, tot = 0;
    for (let k = 1; k <= K; k++) { const x = R.rollPack(rng, p); p = x.pity; for (const cd of x.cards) { c.add(cd.name, 1); if (c.count(cd.name) > D.COPIES && R.craftable(D.card(cd.name))) { tot += R.PROGRESS.DISENCHANT[cd.rarity]; c.add(cd.name, -1); } } acc[k] += tot; } }
  DUST_T = Array.from(acc, v => v / runs); return DUST_T;
}
const QDEF = Object.fromEntries(R.PROGRESS.QUESTS.map(q => [q.id, q]));
function newDay(st, rng) {
  const ids = R.PROGRESS.QUESTS.map(q => q.id), pick = [];
  while (pick.length < Math.min(R.PROGRESS.PER_DAY, ids.length)) { const id = ids[Math.floor(rng() * ids.length)]; if (!pick.includes(id)) pick.push(id); }
  const i = pick.indexOf('adv1');                                     // 봇은 모험 모드를 안 함 → 하루 1번 바꾸기
  if (i >= 0 && R.PROGRESS.REROLLS > 0) { const rest = ids.filter(x => !pick.includes(x)); pick[i] = rest[Math.floor(rng() * rest.length)]; }
  st.quests = pick.map(id => ({ id, prog: 0, done: false })); syncQ(st);
}
const syncQ = st => { st.qPvp = st.quests.some(q => q.id === 'pvp1' && !q.done); st.qCheat = st.quests.some(q => q.id === 'cheat2' && !q.done); };
// 한 판 끝: 퀘스트 진행 → 받은 골드
function questsAfterGame(st, stats) {
  let gold = 0;
  for (const q of st.quests) { if (q.done) continue; const d = QDEF[q.id]; q.prog += stats[d.stat] || 0; if (q.prog >= d.goal) { q.done = true; gold += d.gold; } }
  syncQ(st); return gold;
}
const effStrength = st => strengthOf(st.packs + (st.dust || 0) / DUST_EQ, st.base);

function legal(st, a) {
  const A = ACTIONS[a];
  if (A.kind === 'pack') return st.gold >= R.SHOP.PACK_PRICE && st.packT !== st.t && st.packs < 60;   // 판 사이에 팩은 1개까지 (총 60개)
  if (A.kind === 'bet') return Math.floor(st.gold * A.frac) >= 1;
  return true;
}
// 한 걸음. 반환: 골드 변화. st.v1 이면 예전 환경(퀘스트·도감·가루 없음)
function step(st, a, rng) {
  const A = ACTIONS[a], g0 = st.gold;
  if (A.kind === 'pack') {
    st.gold -= R.SHOP.PACK_PRICE; st.packs++; st.packT = st.t;
    if (!st.v1) { const T = dustTable(); st.dust = (st.dust || 0) + (T[Math.min(st.packs, T.length - 1)] - T[Math.min(st.packs - 1, T.length - 1)]); }
    st.s = st.v1 ? strengthOf(st.packs, st.base) : effStrength(st);
  } else {
    let res = 0, cheats = [];
    if (A.kind === 'pvp') { res = rng() < pvpWin(st.s) ? 1 : 0; if (res) st.gold += R.PVP.WIN_GOLD; }
    else if (A.kind === 'ai') {
      res = rng() < OT.winProb(st.s, 'mid', 0) ? 1 : 0;
      if (res) { st.gold += Math.round(R.clampPool(st.pool)); st.pool = R.clampPool(st.pool * R.ECON.POOL_UP); } else st.pool = R.clampPool(st.pool * R.ECON.POOL_DOWN);
    } else {
      const bet = Math.max(1, Math.floor(st.gold * A.frac));
      let n;
      if (st.v1) n = A.ai === 'hard' ? R.hardCheatCount(A.tier) : R.cheatCount(A.tier);
      else { cheats = R.rollBetCheats(A.tier, A.ai, rng).list.map(c => c.id); n = cheats.length; }
      res = rng() < OT.winProb(st.s, A.ai, n) ? 1 : 0;
      st.gold -= bet; st.gold += R.betPayout(bet, A.tier, res);
    }
    if (!st.v1) {
      const s = st.s, stats = { games: 1, wins: res, pvp: A.kind === 'pvp' ? 1 : 0, cheatWins: res && cheats.length ? 1 : 0 };
      for (const k of ['spells', 'minions', 'attacks', 'face', 'powers', 'big']) stats[k] = qstat(k, s);
      st.gold += questsAfterGame(st, stats);
      if (res) for (const id of cheats) if (!st.codex.has(id)) { st.codex.add(id); st.gold += R.PROGRESS.CODEX_GOLD; }   // 특성 도감
      st.codexN = st.codex.size;
    }
    st.t++;                                                           // 팩 구매는 판 수를 쓰지 않는다 (그래도 한 행동)
    if (!st.v1 && st.t % DAY_GAMES === 0) newDay(st, rng);
  }
  st.acts++;
  return st.gold - g0;
}
function newState(base = 0.70, { v1 = false, rng = Math.random } = {}) {
  const st = { base, gold: R.ECON.START_GOLD, s: strengthOf(0, base), packs: 0, pool: R.ECON.POOL_START, t: 0, acts: 0, dust: 0, codex: new Set(), codexN: 0, quests: [], v1 };
  if (!v1) newDay(st, rng);
  return st;
}

// ---- Q러닝
// init: 이어서 배울 표 (같은 v2 표 → 그대로, 예전 v1 표 → 퀘스트·도감 칸 12개에 똑같이 복사). eps0: 처음 탐색 비율
function train({ episodes = 200000, T = 120, alpha0 = 0.05, gamma = 1, seed = 1, init = null, eps0 = 0.4, log = () => {} } = {}) {
  const rng = mulberry32(seed), Q = new Float64Array(NS * ACTIONS.length), A = ACTIONS.length;
  if (init && init.Q) {
    if (init.v === 2 && init.Q.length === Q.length) Q.set(init.Q);
    else if (init.Q.length === NS_V1 * A) for (let s1 = 0; s1 < NS_V1; s1++) for (let k = 0; k < 12; k++) for (let a = 0; a < A; a++) Q[(s1 * 12 + k) * A + a] = init.Q[s1 * A + a];
  }
  const G = x => Math.log(x + 10);                                    // 성장률 보상 (골드 0 근처에서 -무한대가 되지 않게 +10)
  const curve = [];
  let avg = 0;
  for (let ep = 0; ep < episodes; ep++) {
    const eps = Math.max(0.01, eps0 * (1 - ep / (episodes * 0.7))), alpha = alpha0 * Math.max(0.1, 1 - ep / episodes);   // 탐색·학습률을 점점 줄임
    const st = newState(0.60 + 0.15 * rng(), { rng });                // 덱을 다시 짠 직후 강도는 봇마다 다르다 (60~75%)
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
function evaluate(policy, { runs = 3000, T = 120, seed = 99, v1 = false } = {}) {
  const rng = mulberry32(seed), golds = [], use = new Array(ACTIONS.length).fill(0); let packs = 0, bust = 0, codex = 0, dust = 0;
  for (let k = 0; k < runs; k++) {
    const st = newState(0.70, { v1, rng });
    while (st.t < T && st.acts < T * 3) { let a = policy(st, rng); if (a < 0 || !legal(st, a)) a = 1; use[a]++; step(st, a, rng); }
    golds.push(st.gold); packs += st.packs; codex += st.codexN || 0; dust += st.dust || 0; if (st.gold < 10) bust++;
  }
  golds.sort((a, b) => a - b);
  const mean = golds.reduce((a, b) => a + b, 0) / runs, geo = Math.exp(golds.reduce((a, g) => a + Math.log(g + 1), 0) / runs) - 1;
  return { mean, geo, median: golds[runs >> 1], p10: golds[Math.floor(runs * 0.1)], p90: golds[Math.floor(runs * 0.9)], packs: packs / runs, codex: codex / runs, dust: dust / runs, bust: bust / runs, use };
}
// 실제 봇에서 쓰기: 저장된 Q 로 행동 고르기 (bots 가 부름)
let QC = null;
function loadQ() { if (QC) return QC; if (!fs.existsSync(FILE)) return null; const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); QC = { ...j, Q: Float64Array.from(j.Q) }; return QC; }
const resetQ = () => { QC = null; };
// st: { gold, s, pool, t, packs, acts, qPvp, qCheat, codexN }. 예전(v1) 표면 퀘스트·도감 칸 없이 고른다
function choose(st, T = 120) {
  const q = loadQ(); if (!q) return null;
  const id = q.v === 2 ? stateId(st, q.T) : stateIdV1(st, q.T);
  let a = -1; for (let b = 0; b < ACTIONS.length; b++) if (legal(st, b) && (a < 0 || q.Q[id * ACTIONS.length + b] > q.Q[id * ACTIONS.length + a])) a = b;
  return a < 0 ? null : ACTIONS[a];
}

module.exports = { ACTIONS, strengthOf, pvpWin, newState, step, legal, stateId, stateIdV1, train, evaluate, personaPolicy, greedy, choose, loadQ, resetQ, dustTable, QSTATS, DAY_GAMES, DUST_EQ, FILE };

if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const episodes = +(o.episodes || 200000), T = +(o.steps || 120), t0 = Date.now();
  if (!OT.load()) console.log('⚠ data\\odds_table.json 이 없어 대략적인 승률을 씁니다 (node sim\\odds_table.js 로 먼저 재면 정확해짐)');
  console.log(`Q러닝 ${episodes}판 × ${T}행동 · 상태 ${NS}칸 · 행동 ${ACTIONS.length}개`);
  // 이어서 배우기: 이미 표가 있으면 거기서 시작 (--fresh 면 처음부터). 12/1 측정: 예전 표를 이어받지 않고 20만 판만 배우면 칸이 12배라 덜 배워서 예전보다 못했다
  const init = !o.fresh && fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : null;
  if (init) console.log(`이어서 배움: ${init.v === 2 ? '지금 표' : '예전 표(퀘스트·도감 없음)를 새 칸에 복사'} (처음부터 하려면 --fresh)`);
  const { Q, curve } = train({ episodes, T, init, eps0: init ? +(o.eps || 0.15) : 0.4, alpha0: +(o.alpha || 0.05), log: (ep, avg) => process.stdout.write(`\r  ${ep}/${episodes}  평균 최종 골드 ${avg.toFixed(0)}   `) });
  console.log(`\n학습 ${((Date.now() - t0) / 1000).toFixed(1)}초`);
  // 채택: 지금 쓰는 표와 같은 판(같은 시드)으로 새 환경에서 겨뤄서 중앙값·하위10%가 모두 나을 때만 바꾼다 (--force 면 무조건)
  const fromFile = j => { const q = Float64Array.from(j.Q); return st => { const id = j.v === 2 ? stateId(st, j.T) : stateIdV1(st, j.T); let a = -1; for (let b = 0; b < ACTIONS.length; b++) if (legal(st, b) && (a < 0 || q[id * ACTIONS.length + b] > q[id * ACTIONS.length + a])) a = b; return a; }; };
  const mine = evaluate(greedy(Q, T), { T, seed: 777 });
  const cur = init ? evaluate(fromFile(init), { T, seed: 777 }) : null;
  const L = x => Math.log10(x + 1).toFixed(1);
  const better = !cur || o.force || (mine.median > cur.median && mine.p10 >= cur.p10);
  if (cur) console.log(`\n지금 표 vs 새로 배운 표 (같은 판 3000번, 퀘스트·도감·가루 포함): 중앙값 10^${L(cur.median)} vs 10^${L(mine.median)} · 하위10% 10^${L(cur.p10)} vs 10^${L(mine.p10)} → ${better ? '새 표로 바꿈' : '지금 표 유지 (새 표가 더 낫지 않음)'}`);
  if (better) { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify({ v: 2, at: new Date().toISOString(), T, episodes, dayGames: DAY_GAMES, actions: ACTIONS, Q: Array.from(Q, x => +x.toFixed(4)) })); }
  const use0 = better ? greedy(Q, T) : fromFile(init);
  const rows = [['learner', '🧠 학습형', evaluate(use0, { T })]];
  const PS = require('./brain.js').PERSONAS;
  for (const pid of ['collector', 'saver', 'gambler', 'grinder', 'explorer']) rows.push([pid, `${PS[pid].icon} ${PS[pid].label}`, evaluate(personaPolicy(pid), { T })]);
  rows.push(['pvp', '유저 대전만', evaluate(() => 0, { T })], ['ai', '일반 AI 대전만', evaluate(() => 1, { T })]);
  const K = require('./econ_report.js').kfmt;
  console.log(`\n${T}판 뒤 골드 (3000번, 퀘스트·도감·가루 포함)  중앙값      기하평균     하위10%     상위10%   팩   도감  파산`);
  for (const [, name, r] of rows) console.log(`  ${name.padEnd(12)} ${K(r.median).padStart(10)} ${K(r.geo).padStart(11)} ${K(r.p10).padStart(10)} ${K(r.p90).padStart(10)} ${r.packs.toFixed(1).padStart(5)} ${r.codex.toFixed(1).padStart(5)} ${(r.bust * 100).toFixed(0).padStart(4)}%`);
  const use = rows[0][2].use, tot = use.reduce((a, b) => a + b, 0);
  console.log('\n학습형이 고른 행동:'); use.map((n, i) => [n, ACTIONS[i].label]).filter(x => x[0]).sort((a, b) => b[0] - a[0]).slice(0, 8).forEach(([n, l]) => console.log(`  ${(n / tot * 100).toFixed(1).padStart(5)}%  ${l}`));
  const html = require('./econ_report.js').report({ rows, curve, T, episodes, use, at: new Date().toISOString(), odds: !!OT.load() });
  fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true }); fs.writeFileSync(path.join(ROOT, 'out', 'econ_rl.html'), html);
  console.log(better ? '\n저장: ' + FILE + ' · 보고서 out\\econ_rl.html' : '\n표는 그대로 · 보고서 out\\econ_rl.html');
}
