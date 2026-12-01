'use strict';
// 덱을 정해서 대결시키는 곳 (학습 폴더의 train\play_util.js 를 바탕으로 새로 작성. 원본은 그대로 둔다).
// 원본과 같은 점: 좌석을 판마다 번갈아 앉힘, 무작위 영웅 능력, 치트 상대, 행동 수 상한 넘으면 '멈춤'.
// 추가된 점:
//   - 덱 지정: 이름 배열(고정 덱) / 함수 rng=>덱 / null(엔진 무작위 덱)
//   - 시드: 판 g 는 gameSeed(seed, g) 로 돌린다 → 같은 시드면 완전히 같은 판
//   - 영웅 능력·치트·상대 덱·게임 진행에 서로 다른 난수 줄기를 쓴다
//     → 내 덱만 바꿔도 나머지(상대 덱, 영웅 능력, 치트, 선공)는 그대로 → 두 덱을 공정하게 쌍 비교할 수 있다
const { E, getBot, rollCheatMods } = require('./env.js');
const { mulberry32, gameSeed } = require('./rng.js');
const { assertDeck } = require('./deck_rules.js');

const MAX_TURNS = 200, MAX_STEPS = 3000;

function resolveDeck(spec, rng, label) {
  if (spec == null) return E.buildRandomDeck(rng);
  const d = typeof spec === 'function' ? spec(rng) : spec;
  return assertDeck(d, null, label);
}

// 한 판. A 기준 결과: 1 승 / 0 패 / 0.5 무 / null 멈춤·오류
// opts: { deckA, deckB, aSeat(0|1), heroPower:'random'|'none', hpA, hpB(영웅 능력 id 고정, 없으면 무작위), mullA, mullB(멀리건 방식, 없으면 안 함) }
function playGame(Aspec, Bspec, seed, opts = {}) {
  const A = typeof Aspec === 'string' ? getBot(Aspec) : Aspec;
  const B = typeof Bspec === 'string' ? getBot(Bspec) : Bspec;
  const aSeat = opts.aSeat ?? 0, bSeat = 1 - aSeat;
  const r = k => mulberry32((seed ^ Math.imul(k, 0x27D4EB2F)) >>> 0);   // 줄기 k 별 난수
  const rHp = r(1), rCheat = r(2), rDeckB = r(3), rDeckA = r(4), rGame = r(5);

  let hp = opts.heroPower === 'none' ? null : [E.randomHeroPower(rHp), E.randomHeroPower(rHp)];   // 무작위는 늘 뽑아 둔다 → 고정해도 다른 난수 줄기는 그대로
  if (hp && (opts.hpA || opts.hpB)) { hp = hp.slice(); if (E.HERO_POWERS[opts.hpA]) hp[aSeat] = opts.hpA; if (E.HERO_POWERS[opts.hpB]) hp[bSeat] = opts.hpB; }
  let mods;
  if (A.cheats || B.cheats) {
    mods = [{}, {}];
    if (B.cheats) mods[bSeat] = rollCheatMods(B.cheats, rCheat).mods;
    if (A.cheats) mods[aSeat] = rollCheatMods(A.cheats, rCheat).mods;
  }
  const deckB = resolveDeck(opts.deckB, rDeckB, '상대 덱');
  const deckA = resolveDeck(opts.deckA, rDeckA, '내 덱');
  const decks = []; decks[aSeat] = deckA; decks[bSeat] = deckB;

  let s = E.newGame(rGame, { decks, heroPowers: hp, mods });
  for (const [seat, pol] of [[aSeat, opts.mullA], [bSeat, opts.mullB]]) {             // 멀리건 (sim\mulligan.js)
    if (!pol || pol === 'none') continue;
    const P = s.seats[seat], ids = require('./mulligan.js').choose(pol, P.hand, P.startIds || [], { first: s.first === seat });
    if (ids.length) E.mulliganHand(s, seat, ids); else P.startIds = [];
  }
  let steps = 0;
  while (!s.over && s.turnNo <= MAX_TURNS) {
    if (++steps > MAX_STEPS) break;
    const bot = s.turn === aSeat ? A.bot : B.bot;
    let a;
    try { a = bot.decide(E.viewFor(s, s.turn)); } catch (e) { return { result: null, error: '오류: ' + e.message }; }
    const res = E.apply(s, a, s.turn);
    if (!res.ok) return { result: null, error: '잘못된 행동: ' + JSON.stringify(a) + ' ' + res.error };
    s = res.state;
  }
  if (!s.over) return { result: null, error: null, stalled: true, turns: s.turnNo };
  const result = s.winner === null ? 0.5 : s.winner === aSeat ? 1 : 0;
  return { result, turns: s.turnNo, first: s.first === aSeat };
}

// 여러 판. 반환: { games, win, lose, draws, stalled, errors, rate, ci, avgTurns, errorInfo }
// opts: { deckA, deckB, seed, from(시작 판 번호), heroPower }
function duel(Aspec, Bspec, games, opts = {}) {
  const A = typeof Aspec === 'string' ? getBot(Aspec) : Aspec;
  const B = typeof Bspec === 'string' ? getBot(Bspec) : Bspec;
  const seed = opts.seed ?? 12345, from = opts.from || 0;
  const st = { games, win: 0, lose: 0, draws: 0, stalled: 0, errors: 0, turns: 0, errorInfo: [] };
  for (let g = from; g < from + games; g++) {
    const r = playGame(A, B, gameSeed(seed, g), { ...opts, aSeat: g % 2 });
    if (r.result === null) { if (r.stalled) st.stalled++; else { st.errors++; if (st.errorInfo.length < 3) st.errorInfo.push(r.error); } continue; }
    st.turns += r.turns;
    if (r.result === 1) st.win++; else if (r.result === 0) st.lose++; else st.draws++;
  }
  const n = st.win + st.lose + st.draws;
  st.rate = n ? (st.win + st.draws / 2) / n : NaN;
  st.ci = wilson(st.win + st.draws / 2, n);
  st.avgTurns = n ? st.turns / n : NaN;
  return st;
}

// 두 덱 쌍 비교: 같은 판(같은 시드)에서 덱 X 와 덱 Y 를 각각 둬 보고 결과 차이를 본다.
// 판마다 상대 덱·영웅 능력·치트·선공이 같으므로, 그냥 따로 잰 승률 차이보다 오차가 훨씬 작다.
// 반환: { n, rateX, rateY, diff, se, z }   diff>0 이면 X 가 더 좋음. |z|>2 면 대략 95% 확신.
// 중요: 엔진은 덱 배열 '순서'대로 놓고 섞는다. 그래서 카드를 바꿀 때 같은 자리(같은 인덱스)에서 바꾸면
//       나머지 카드는 똑같은 순서로 뽑혀 판이 거의 같게 흘러간다 → 한 장 차이 비교에서 판 수 약 1/3 로 같은 정확도.
//       완전히 다른 두 덱끼리는 효과가 거의 없다 (덱 최적화는 한두 장씩 바꾸므로 이 경우가 대부분).
function comparePaired(pilot, opp, deckX, deckY, games, opts = {}) {
  const P = typeof pilot === 'string' ? getBot(pilot) : pilot;
  const O = typeof opp === 'string' ? getBot(opp) : opp;
  const seed = opts.seed ?? 12345, from = opts.from || 0;
  let n = 0, sx = 0, sy = 0, sd = 0, sd2 = 0;
  for (let g = from; g < from + games; g++) {
    const gs = gameSeed(seed, g), base = { ...opts, aSeat: g % 2 };
    // hpX/hpY, mullX/mullY: 같은 덱으로 영웅 능력·멀리건만 바꿔 비교할 때
    const x = playGame(P, O, gs, { ...base, deckA: deckX, hpA: opts.hpX ?? opts.hpA, mullA: opts.mullX ?? opts.mullA }).result;
    const y = playGame(P, O, gs, { ...base, deckA: deckY, hpA: opts.hpY ?? opts.hpA, mullA: opts.mullY ?? opts.mullA }).result;
    if (x === null || y === null) continue;
    n++; sx += x; sy += y; const d = x - y; sd += d; sd2 += d * d;
  }
  return pairedStats({ n, sx, sy, sd, sd2 });
}

// 카드 가치표용: 양쪽 무작위 덱으로 두고, 카드마다 [그 카드가 든 덱의 판 수, 승 수] 를 센다 (양쪽 덱 모두 센다).
// opts.pairs 면 두 장 조합도 센다 (시너지 표): pairs: { 'a|b': [판, 승] }  (a < b)
// 반환: { n, tally: { 카드: [판, 승] }, pairs? }
function cardStats(Aspec, Bspec, games, opts = {}) {
  const A = typeof Aspec === 'string' ? getBot(Aspec) : Aspec;
  const B = typeof Bspec === 'string' ? getBot(Bspec) : Bspec;
  const seed = opts.seed ?? 777, from = opts.from || 0, tally = {}, pairs = opts.pairs ? {} : null;
  const add = (deck, r) => {
    const u = [...new Set(deck)].sort();
    for (const n of u) { const t = tally[n] || (tally[n] = [0, 0]); t[0]++; t[1] += r; }
    if (pairs) for (let i = 0; i < u.length; i++) for (let j = i + 1; j < u.length; j++) { const k = u[i] + '|' + u[j], t = pairs[k] || (pairs[k] = [0, 0]); t[0]++; t[1] += r; }
  };
  let n = 0;
  for (let g = from; g < from + games; g++) {
    const gs = gameSeed(seed, g), rd = mulberry32((gs ^ 0x51ED270B) >>> 0);
    const dA = E.buildRandomDeck(rd), dB = E.buildRandomDeck(rd);
    const r = playGame(A, B, gs, { ...opts, deckA: dA, deckB: dB, aSeat: g % 2 }).result;
    if (r === null) continue;
    n++; add(dA, r); if (opts.both !== false) add(dB, 1 - r);
  }
  return pairs ? { n, tally, pairs } : { n, tally };
}

// raw = { n, sx, sy, sd, sd2 } (여러 조각을 더한 뒤 계산할 수 있게 원자료도 같이 돌려준다)
function pairedStats(raw) {
  const { n, sx, sy, sd, sd2 } = raw;
  if (!n) return { n: 0, rateX: NaN, rateY: NaN, diff: NaN, se: NaN, z: NaN, raw };
  const mean = sd / n, v = n > 1 ? (sd2 - n * mean * mean) / (n - 1) : 0, se = Math.sqrt(Math.max(v, 0) / n);
  return { n, rateX: sx / n, rateY: sy / n, diff: mean, se, z: se > 0 ? mean / se : (mean ? Infinity * Math.sign(mean) : 0), raw };
}
function mergeDuel(parts) {
  const st = { games: 0, win: 0, lose: 0, draws: 0, stalled: 0, errors: 0, turns: 0, errorInfo: [] };
  for (const p of parts) { for (const k of ['games', 'win', 'lose', 'draws', 'stalled', 'errors', 'turns']) st[k] += p[k]; st.errorInfo.push(...p.errorInfo); }
  st.errorInfo = st.errorInfo.slice(0, 3);
  const n = st.win + st.lose + st.draws;
  st.rate = n ? (st.win + st.draws / 2) / n : NaN; st.ci = wilson(st.win + st.draws / 2, n); st.avgTurns = n ? st.turns / n : NaN;
  return st;
}
function mergePaired(parts) {
  const raw = { n: 0, sx: 0, sy: 0, sd: 0, sd2: 0 };
  for (const p of parts) for (const k in raw) raw[k] += p.raw[k];
  return pairedStats(raw);
}

// 윌슨 95% 신뢰구간 [하한, 상한]
function wilson(w, n) {
  if (!n) return [NaN, NaN];
  const z = 1.96, p = w / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, r = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / d;
  return [m - r, m + r];
}
const pct = x => (x * 100).toFixed(1) + '%';
const fmtCI = ci => `${pct(ci[0])}–${pct(ci[1])}`;

module.exports = { playGame, duel, comparePaired, cardStats, pairedStats, mergeDuel, mergePaired, wilson, pct, fmtCI };
