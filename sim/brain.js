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

// ---- 지시 (제어판에서 봇마다 내리는 명령). state.order = { id, type, mode:'once'|'keep', n, ai, tier }
//  once = 한 번 하고 자동으로 돌아감 / keep = 다른 지시를 받을 때까지 계속
const ORDERS = {
  auto:     { icon: '🔄', label: '자동 (성격대로)',   desc: '성격에 따라 알아서' },
  pvp:      { icon: '⚔️', label: '유저 대전하기',     desc: '유저 대전 일반전만' },
  rank:     { icon: '🏆', label: '랭크전하기',        desc: '유저 대전 랭크전만 (실제 유저 순위에 들어감)' },
  ai:       { icon: '🤖', label: 'AI 대전하기',       desc: '일반 AI 대전(중급2)만' },
  bet:      { icon: '🎲', label: '배팅하기',          desc: '배당·금액은 봇이 계산 (배당 직접 지정 가능)' },
  money:    { icon: '🧠', label: '최적으로 돈 모으기', desc: '🧠 학습형 전략으로 (성격은 그대로)' },
  packs:    { icon: '🃏', label: '팩 사기',           desc: '지금 골드로 N개 사고 덱 다시 짜기' },
  optimize: { icon: '🛠️', label: '덱 다시 짜기',      desc: '바로 덱 최적화', onceOnly: true },
  rest:     { icon: '💤', label: '쉬기',              desc: '접속은 유지, 아무것도 안 함' },
};
const REST_ONCE_MS = 60000, REST_STEP_MS = 15000;
// 입력을 검사해서 정리된 지시 (auto 는 null = 지시 없음)
function normOrder(o) {
  if (!o || !ORDERS[o.type] || o.type === 'auto') return null;
  const out = { id: o.id || Date.now() + Math.floor(Math.random() * 1000), type: o.type, mode: o.mode === 'once' || ORDERS[o.type].onceOnly ? 'once' : 'keep', at: o.at || new Date().toISOString() };
  if (o.type === 'packs') out.n = Math.max(1, Math.min(50, Math.floor(+o.n) || 1));
  if (o.type === 'bet') {
    out.ai = o.ai === 'hard' ? 'hard' : 'mid';
    const tiers = out.ai === 'hard' ? R.HARD_BET_TIERS : R.ECON.BET_TIERS;
    if (tiers.includes(+o.tier)) out.tier = +o.tier;
  }
  if (o.type === 'packs' && o.mode !== 'keep') out.left = out.n;
  return out;
}
function orderLabel(o) {
  if (!o) return '';
  const d = ORDERS[o.type]; if (!d) return '';
  let s = `${d.icon} ${d.label}`;
  if (o.type === 'packs') s = `${d.icon} 팩 ${o.n}개 사기`;
  if (o.type === 'bet') s += ` (${o.ai === 'hard' ? '상급' : '중급2'}${o.tier ? ` ${o.tier}%` : ''})`;
  return s + (d.onceOnly ? '' : o.mode === 'once' ? ' · 한 번' : ' · 계속');
}
// 지시가 있으면 그 지시에 맞는 행동. 행동에 order(지시 id)를 붙여 둔다 → 끝났는지 afterStep 이 본다
function orderNext(state, persona, rng) {
  const o = state.order, tag = a => (a ? { ...a, order: o.id } : a);
  if (o.type === 'pvp') return tag({ type: 'pvp', mode: 'normal', why: '📣 지시: 유저 대전 (일반전)' });
  if (o.type === 'rank') return tag({ type: 'pvp', mode: 'rank', why: '📣 지시: 랭크전' });
  if (o.type === 'ai') return tag({ type: 'ai', why: '📣 지시: AI 대전' });
  if (o.type === 'optimize') return tag({ type: 'optimize', opt: (PERSONAS[persona] || {}).opt || {}, force: true });
  if (o.type === 'rest') return tag({ type: 'rest', ms: o.mode === 'once' ? REST_ONCE_MS : REST_STEP_MS });
  if (o.type === 'money') return tag(nextAuto(state, 'learner', rng));
  if (o.type === 'bet') {
    if (!state.odds || state.oddsKey !== D.deckKey(state.deck)) return tag({ type: 'odds' });
    // 지시 범위(중급2/상급, 배당)만 남긴 승률표로 계산. 기대값이 음수여도 '배팅하라'는 지시라 골드 5% 소액으로 건다
    const src = state.odds, odds = {};
    if (o.ai === 'mid') { for (const t of R.ECON.BET_TIERS) if (!o.tier || o.tier === t) odds[t] = src[t]; }
    else if (src.hard) { odds.hard = {}; for (const t of R.HARD_BET_TIERS) if (!o.tier || o.tier === t) odds.hard[t] = src.hard[t]; }
    const P = PERSONAS[persona] || PERSONAS.collector;
    const any = Object.values(o.ai === 'hard' ? odds.hard || {} : odds).some(Number.isFinite);
    if (!any) return tag({ type: 'ai', why: '📣 배팅 지시: 이 배당의 승률을 아직 모름 → AI 대전' });
    const b = Bet.advise(odds, state.gold, { ...P.bet, hard: o.ai === 'hard', risk: Math.max(0.05, P.bet.risk || 0) });
    if (!b.bet) return tag({ type: 'ai', why: `📣 배팅 지시: ${b.reason} → AI 대전으로 골드 벌기` });
    if (b.gamble && state.gold < 50) return tag({ type: 'ai', why: `📣 배팅 지시: 기대값이 음수인데 골드가 ${state.gold}뿐 → AI 대전으로 먼저 벌기` });
    return tag({ type: 'bet', bet: b.bet, tier: b.tier, ai: b.ai || o.ai, reason: `📣 지시 배팅 · ${b.reason}` });
  }
  if (o.type === 'packs') {
    const price = R.SHOP.PACK_PRICE, can = Math.floor(state.gold / price);
    const adv = Shop.advise(state, (PERSONAS[persona] || PERSONAS.collector).shop);
    if (adv.action === 'disenchant') return tag({ type: 'shop', advice: adv });        // 남는 카드는 먼저 가루로 (덱 짜기 전에)
    if (o.mode === 'once') {
      if (o.left > 0 && can > 0) {
        const count = Math.min(o.left, can, R.SHOP.MAX_BUY, 5);
        return tag({ type: 'shop', packs: count, advice: { action: 'pack', count, reason: `📣 지시: 팩 ${count}개 (남은 ${o.left - count}개)` } });
      }
      const why = o.left > 0 ? `골드가 모자라 ${o.n - o.left}개만 삼` : `팩 ${o.n}개 다 삼`;
      return tag({ type: 'optimize', opt: {}, force: true, final: true, why: `📣 ${why} → 덱 다시 짜기` });
    }
    if (can > 0) { const count = Math.min(o.n, can, R.SHOP.MAX_BUY); return tag({ type: 'shop', advice: { action: 'pack', count, reason: `📣 지시(계속): 팩 ${count}개` } }); }
    const P = PERSONAS[persona] || PERSONAS.collector;                                 // 골드가 없으면 판으로 벌고, 새 카드가 쌓이면 덱 짜기
    if (state.games > 0 && (state.newCards >= P.optNewCards || state.gamesSinceOpt >= P.optEvery) && state.gamesSinceOpt >= 2) return tag({ type: 'optimize', opt: P.opt || {} });
    return tag({ type: 'ai', why: `📣 팩 살 골드 모으기 (${state.gold}/${price})` });
  }
  return null;
}
// 행동을 하고 난 뒤 (실제 봇이 부른다). played = 이번 행동에서 판이 끝났는가. 지시가 끝났으면 알림 문구를 돌려준다
function afterStep(state, action, { played = false } = {}) {
  const o = state.order;
  if (!o || !action || action.order !== o.id) return null;
  if (o.type === 'packs' && action.packs) o.left = Math.max(0, o.left - action.packs);
  if (o.mode !== 'once') return null;
  let done = false;
  if (['pvp', 'rank', 'ai', 'bet'].includes(o.type)) done = played;
  else if (o.type === 'money') done = played || action.type === 'shop';
  else if (o.type === 'optimize') done = action.type === 'optimize';
  else if (o.type === 'packs') done = !!action.final;
  else if (o.type === 'rest') done = action.type === 'rest';
  if (!done) return null;
  state.order = null;
  return `📣 지시 끝: ${orderLabel(o)} → 🔄 자동으로 돌아감`;
}

// 다음 할 일
function next(state, persona, rng = Math.random) {
  if (state.order) { const a = orderNext(state, persona, rng); if (a) return a; }
  return nextAuto(state, persona, rng);
}
function nextAuto(state, persona, rng = Math.random) {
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
  const s = deckStrength(state) ?? 0.8;                                                   // 덱 강도 = 중급2(치트 없음) 승률을 승률표에 거꾸로 맞춘 값
  const pool = (state.wallet && Number.isFinite(state.wallet.pool)) ? state.wallet.pool : state.pool;
  if (s < 0.6) return { type: Math.random() < 0.5 ? 'ai' : 'pvp', why: `덱이 아직 약함 (${(s * 100).toFixed(0)}%) → 배팅 안 함` };   // 학습 범위 밖: 위험한 배팅 금지
  const q = state.quests || [], open = id => q.some(x => x.id === id && !x.done);                  // 서버의 오늘 퀘스트 · 특성 도감 (학습 표 v2 가 씀)
  const A = RL.choose({ gold: state.gold, s, pool, t: 0, packs: state.packs, acts: 0, qPvp: open('pvp1'), qCheat: open('cheat2'), codexN: state.codexN || 0 });
  if (!A) return null;
  const why = `🧠 학습형 판단: ${A.label} (골드 ${state.gold} · 덱 강도 ${(s * 100).toFixed(0)}%)`;
  if (A.kind === 'pack') return { type: 'shop', advice: { action: 'pack', count: 1, reason: why, analysis: adv.analysis } };
  if (A.kind === 'bet') { const bet = Math.max(1, Math.floor(state.gold * A.frac)); return { type: 'bet', bet, tier: A.tier, ai: A.ai, reason: why }; }
  return { type: A.kind, why };
}

// 지금 덱의 강도 s (승률표 눈금). 이 덱으로 잰 배팅 승률표(odds)가 있을 때만 안다. 실제 결과 기록(4f)에도 쓴다
function deckStrength(state) {
  if (!state.odds || state.oddsKey !== D.deckKey(state.deck)) return null;
  return require('./odds_table.js').strengthFromRaw(state.odds.raw ?? state.odds[150]);
}
// 랭크전 등급 글자 (서버 rank.js 와 같은 등급표): 🥈 실버 2 · ★1 / 👑 전설 · 12승
const RANK_TIERS = ['브론즈', '실버', '골드', '플래티넘', '다이아', '전설'], RANK_ICONS = ['🥉', '🥈', '🥇', '💠', '💎', '👑'];
function rankText(r) {
  if (!r || !Number.isFinite(r.tier)) return '';
  if (r.tier >= 5) return `👑 전설 · ${r.legendWins || 0}승${r.place ? ` · ${r.place}위` : ''}`;
  return `${RANK_ICONS[r.tier]} ${RANK_TIERS[r.tier]} ${r.div} · ★${r.stars || 0}`;
}
// 서버 progress 응답 → 오늘 퀘스트 · 도감 수
function takeProgress(state, p) {
  if (!p) return;
  if (p.quests && Array.isArray(p.quests.list)) state.quests = p.quests.list.map(x => ({ id: x.id, done: !!x.done }));
  if (p.codex && p.codex.got) state.codexN = Object.keys(p.codex.got).length;
}

// ---- 결과를 상태에 반영 (시뮬레이터·실제 봇 공통) ----
function afterGame(state, kind, result, goldDelta) {
  state.games++; state.gamesSinceOpt++; if (result === 1) state.wins++;
  state.gold += goldDelta;
}
function gotCards(state, names) {
  for (const n of names) { const had = state.collection.count(n); state.collection.add(n, 1); if (had < D.COPIES) state.newCards++; }
}
function afterOptimize(state, deck, heroPower) { state.deck = deck; state.newCards = 0; state.gamesSinceOpt = 0; state.everOptimized = true; if (heroPower) state.heroPower = heroPower; }

module.exports = { rankText, deckStrength, takeProgress, PERSONAS, PERSONA_IDS, ORDERS, normOrder, orderLabel, afterStep, starterCollection, newState, next, nextAuto, note, afterGame, gotCards, afterOptimize };
