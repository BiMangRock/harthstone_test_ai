'use strict';
// 봇의 두뇌 (입출력 없음). 경제 시뮬레이터(sim\economy_sim.js)와 실제 서버 봇(bots\)이 같이 쓴다.
//   → 시뮬레이션에서 본 행동이 실제 봇의 행동과 같다.
//
// 상태(state): { gold, dust, collection(Collection), deck(이름 30개), pity, games, wins, newCards, gamesSinceOpt, log[] }
// next(state) → 다음에 할 일 하나:
//   {type:'optimize'}                 덱 다시 짜기 (새 카드가 쌓였거나 일정 판 수마다)
//   {type:'shop', advice}             분해 / 제작 / 팩 구매
//   {type:'pvp'} | {type:'ai'} | {type:'bet', bet, tier}   한 판
const D = require('./deck_rules.js');
const R = require('./rules.js');
const Shop = require('./shop_advisor.js');
const Bet = require('./bet_advisor.js');

// 성격. weights = 판 종류 비율 (pvp 유저 대전 / ai 일반 AI 대전 / bet 배팅)
const PERSONAS = {
  collector: { icon: '🃏', desc: '골드가 생기면 바로 팩', label: '수집가', weights: { pvp: 0.5, ai: 0.4, bet: 0.1 }, shop: { reserve: 0, packLove: 1.6, maxPacksPerVisit: 5 }, bet: { kelly: 0.4 }, optEvery: 8, optNewCards: 4 },
  saver:     { icon: '💰', desc: '예비금을 남기고 배팅 안 함', label: '짠돌이', weights: { pvp: 0.5, ai: 0.5, bet: 0.0 }, shop: { reserve: 400, packLove: 0.7, maxPacksPerVisit: 2 }, bet: { kelly: 0.25 }, optEvery: 12, optNewCards: 5 },
  gambler:   { icon: '🎲', desc: '배팅 위주, 기대값이 낮아도 검', label: '도박꾼', weights: { pvp: 0.15, ai: 0.15, bet: 0.7 }, shop: { reserve: 100, packLove: 1.0, maxPacksPerVisit: 3 }, bet: { kelly: 1.0, risk: 0.3, maxFrac: 0.6 }, optEvery: 15, optNewCards: 6 },
  grinder:   { icon: '⚔️', desc: '유저 대전 위주, 덱을 자주 다시 짬', label: '승부사', weights: { pvp: 0.7, ai: 0.2, bet: 0.1 }, shop: { reserve: 100, packLove: 1.2, maxPacksPerVisit: 5 }, bet: { kelly: 0.5 }, optEvery: 5, optNewCards: 2, opt: { rounds: 8 } },
  explorer:  { icon: '🧭', desc: '새 카드를 많이 시도', label: '탐험가', weights: { pvp: 0.4, ai: 0.4, bet: 0.2 }, shop: { reserve: 0, packLove: 1.3, maxPacksPerVisit: 3 }, bet: { kelly: 0.5 }, optEvery: 8, optNewCards: 3, opt: { explore: 4 } },
  learner:   { icon: '🧠', desc: '강화학습으로 배운 돈 버는 전략 (sim\\econ_rl.js)', label: '학습형', weights: { pvp: 0.4, ai: 0.4, bet: 0.2 }, shop: { reserve: 0, packLove: 1.0, maxPacksPerVisit: 1 }, bet: { kelly: 0.5 }, optEvery: 8, optNewCards: 3, learned: true },
};
const PERSONA_IDS = Object.keys(PERSONAS);

// 새 계정 스타터 (서버 collection.js v140: 추천 덱 카드 + 일반 카드 절반 1장씩)
function starterCollection(rng) {
  const deck = require('./env.js').E.defaultDeckList();
  const c = D.Collection.fromDeck(deck);
  const commons = R.POOLS['일반'].filter(x => !deck.includes(x.name));
  for (let i = commons.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [commons[i], commons[j]] = [commons[j], commons[i]]; }
  commons.slice(0, Math.round(R.POOLS['일반'].length * 0.5)).forEach(x => c.add(x.name, 1));
  return c;
}

function newState({ rng, gold = R.ECON.START_GOLD, collection, deck } = {}) {
  const col = collection || starterCollection(rng);
  return { gold, dust: 0, pool: R.ECON.POOL_START, collection: col, deck: deck || require('./env.js').E.defaultDeckList(),
    pity: { sinceEpic: 0, sinceLegend: 0 }, games: 0, wins: 0, newCards: 0, gamesSinceOpt: 0, packs: 0, crafted: 0, odds: null, oddsKey: '', log: [] };
}

function note(state, kind, text, extra) { state.log.push({ t: Date.now(), g: state.games, kind, text, ...(extra || {}) }); if (state.log.length > 300) state.log.shift(); }

// 다음 할 일
function next(state, persona, rng = Math.random) {
  const P = PERSONAS[persona] || PERSONAS.collector;
  if (state.games > 0 && (state.newCards >= P.optNewCards || state.gamesSinceOpt >= P.optEvery) && state.gamesSinceOpt >= 2) return { type: 'optimize', opt: P.opt || {} };
  const adv = Shop.advise(state, P.shop);
  if (P.learned) { const a = learnedNext(state, adv); if (a) return a; }                // 학습형: 팩·판 종류·배팅을 Q표로
  if (adv.action !== 'save') return { type: 'shop', advice: adv };
  const w = P.weights, x = rng() * (w.pvp + w.ai + w.bet);
  if (x < w.pvp) return { type: 'pvp' };
  if (x < w.pvp + w.ai) return { type: 'ai' };
  if (!state.odds || state.oddsKey !== D.deckKey(state.deck)) return { type: 'odds' };   // 배팅 전에 이 덱의 승률표가 필요
  const b = Bet.advise(state.odds, state.gold, P.bet);
  if (!b.bet) return { type: 'ai', why: b.reason };
  return { type: 'bet', bet: b.bet, tier: b.tier, ai: b.ai || 'mid', reason: b.reason };
}

// ---- 학습형: sim\econ_rl.js 가 배운 Q표로 고른다. 분해·제작(가루)·덱 최적화는 다른 성격과 같고, 골드 쓰는 일만 Q표가 정한다
function learnedNext(state, adv) {
  const RL = require('./econ_rl.js'), OT = require('./odds_table.js');
  if (!RL.loadQ()) return null;                                                            // 아직 학습 전이면 보통 성격처럼
  if (adv.action === 'disenchant' || adv.action === 'craft') return { type: 'shop', advice: adv };
  if (!state.everOptimized) return { type: 'optimize', opt: {} };                         // 학습한 환경은 '덱을 다시 짠 뒤'라서, 먼저 덱부터
  if (!state.odds || state.oddsKey !== D.deckKey(state.deck)) return { type: 'odds' };     // 덱 강도를 알아야 한다
  // 덱 강도 = 중급2(치트 없음) 승률을 승률표에 거꾸로 맞춘 값
  let s = 0.8, best = 9; for (let x = 0.2; x <= 0.95; x += 0.01) { const d = Math.abs(OT.winProb(x, 'mid', 0) - (state.odds.raw ?? state.odds[150])); if (d < best) { best = d; s = x; } }
  const pool = (state.wallet && Number.isFinite(state.wallet.pool)) ? state.wallet.pool : state.pool;
  if (s < 0.6) return { type: Math.random() < 0.5 ? 'ai' : 'pvp', why: `덱이 아직 약함 (${(s * 100).toFixed(0)}%) → 배팅 안 함` };   // 학습 범위 밖: 위험한 배팅 금지
  const A = RL.choose({ gold: state.gold, s, pool, t: 0, packs: state.packs, acts: 0 });
  if (!A) return null;
  const why = `🧠 학습형 판단: ${A.label} (골드 ${state.gold} · 덱 강도 ${(s * 100).toFixed(0)}%)`;
  if (A.kind === 'pack') return { type: 'shop', advice: { action: 'pack', count: 1, reason: why, analysis: adv.analysis } };
  if (A.kind === 'bet') { const bet = Math.max(1, Math.floor(state.gold * A.frac)); return { type: 'bet', bet, tier: A.tier, ai: A.ai, reason: why }; }
  return { type: A.kind, why };
}

// ---- 결과를 상태에 반영 (시뮬레이터·실제 봇 공통) ----
function afterGame(state, kind, result, goldDelta) {
  state.games++; state.gamesSinceOpt++; if (result === 1) state.wins++;
  state.gold += goldDelta;
}
function gotCards(state, names) {
  for (const n of names) { const had = state.collection.count(n); state.collection.add(n, 1); if (had < D.COPIES) state.newCards++; }
}
function afterOptimize(state, deck) { state.deck = deck; state.newCards = 0; state.gamesSinceOpt = 0; state.everOptimized = true; }

module.exports = { PERSONAS, PERSONA_IDS, starterCollection, newState, next, note, afterGame, gotCards, afterOptimize };
