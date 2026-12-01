'use strict';
// 게임 경제 규칙 (상점·제작·보상·배팅). 서버와 같은 값을 써야 한다.
//  - core\server_js\ 에 서버의 public\js\shop.js · progress.js · economy.js · pvp.js 복사본이 있으면 그것을 쓴다
//    (sync_from_server.bat 이 복사). 없으면 아래 기본값(2026-11 서버 기준)을 쓴다.
//  - 팩 개봉은 서버의 rollPack 과 같은 규칙: 5장, 등급 확률, 희귀 이상 1장 보장, 특급 10팩·전설 30팩 천장.
//    v134 부터 중복 환급은 없고 남는 카드는 컬렉션에 쌓인다 → 분해해서 가루로.
const fs = require('node:fs');
const path = require('node:path');
const { E, CORE } = require('./env.js');

const SJ = path.join(CORE, 'server_js');
const tryReq = f => { const p = path.join(SJ, f); try { return fs.existsSync(p) ? require(p) : null; } catch (e) { return null; } };
const shopJs = tryReq('shop.js'), progJs = tryReq('progress.js'), econJs = tryReq('economy.js'), pvpJs = tryReq('pvp.js');

const SHOP = (shopJs && shopJs.SHOP) || {
  PACK_PRICE: 100, PACK_SIZE: 5, MAX_BUY: 10,
  RATES: { '일반': 700, '희귀': 220, '특급': 65, '전설': 15 },
  GUARANTEE_MIN: '희귀', PITY_EPIC: 10, PITY_LEGEND: 30, DUP_CAP: 2,
};
const PROGRESS_DEFAULT = {                                             // 서버 public\js\progress.js (2026-12 기준)
  CRAFT: { '일반': 40, '희귀': 100, '특급': 400, '전설': 1600 },
  DISENCHANT: { '일반': 10, '희귀': 40, '특급': 200, '전설': 800 },
  PER_DAY: 3, REROLLS: 1, MAX_GAMES_PER_DAY: 0, CODEX_GOLD: 100,
  QUESTS: [
    { id: 'win2', stat: 'wins', goal: 2, gold: 60 }, { id: 'play3', stat: 'games', goal: 3, gold: 40 }, { id: 'spell10', stat: 'spells', goal: 10, gold: 50 },
    { id: 'minion15', stat: 'minions', goal: 15, gold: 50 }, { id: 'attack20', stat: 'attacks', goal: 20, gold: 50 }, { id: 'face40', stat: 'face', goal: 40, gold: 50 },
    { id: 'power8', stat: 'powers', goal: 8, gold: 40 }, { id: 'big6', stat: 'big', goal: 6, gold: 50 }, { id: 'pvp1', stat: 'pvp', goal: 1, gold: 60 },
    { id: 'adv1', stat: 'adv', goal: 1, gold: 50 }, { id: 'cheat2', stat: 'cheatWins', goal: 2, gold: 70 },
  ],
};
const PROGRESS = { ...PROGRESS_DEFAULT, ...((progJs && progJs.PROGRESS) || {}) };
const ECON = (econJs && econJs.ECON) || {
  START_GOLD: 100, EASY_WIN: 10, POOL_START: 100, POOL_MIN: 20, POOL_MAX: 300, POOL_UP: 1.05, POOL_DOWN: 0.95,
  BET_MAX_RATIO: 1.0, BET_TIERS: [150, 200, 300, 400, 500], BET_DEFAULT: 150, RESET_HOUR: 5,
};
// v177 상급(학습 AI): 배당 100%~2000%, 100%마다 치트 1개
const HARD_BET_TIERS = ECON.HARD_BET_TIERS || Array.from({ length: 20 }, (_, i) => (i + 1) * 100);
const hardCheatCount = tier => Math.round(tier / 100);
const PVP = (pvpJs && pvpJs.PVP) || { WIN_GOLD: 50, TURN_MS: 60000, MULLIGAN_MS: 30000 };
const RARITIES = ['일반', '희귀', '특급', '전설'];
const CH = require(path.join(CORE, 'game', 'engine', 'cheats.js'));
const CHEAT_TIERS = CH.CHEAT_TIERS || { 150: { count: 0 }, 200: { count: 1 }, 300: { count: 2 }, 400: { count: 3 }, 500: { count: 5 } };
const cheatCount = tier => (CHEAT_TIERS[tier] ? CHEAT_TIERS[tier].count : 0);

const shopCardOk = c => (!c.scope || c.scope === 'normal') && !c.unlock && !c.custom;
const craftable = shopCardOk;
const POOLS = {}; RARITIES.forEach(r => { POOLS[r] = E.CARD_POOL.filter(c => c.rarity === r && shopCardOk(c)); });

// rng() → [0,1)
function pickRarity(rng, minR) {
  const list = RARITIES.slice(minR ? RARITIES.indexOf(minR) : 0), tot = list.reduce((s, r) => s + SHOP.RATES[r], 0);
  let x = Math.floor(rng() * tot);
  for (const r of list) { if (x < SHOP.RATES[r]) return r; x -= SHOP.RATES[r]; }
  return list[list.length - 1];
}
// 팩 1개. pity = {sinceEpic, sinceLegend}. 반환 {cards:[{name,rarity}], pity}
function rollPack(rng, pity) {
  if (shopJs && shopJs.rollPack) {                                    // 서버 코드가 있으면 그대로 (rng(n) → 정수)
    const owned = {}, r = shopJs.rollPack(E.CARD_POOL, owned, pity, n => Math.floor(rng() * n));
    return { cards: r.cards.map(c => ({ name: c.name, rarity: c.rarity })), pity: r.pity };
  }
  const rs = []; for (let i = 0; i < SHOP.PACK_SIZE; i++) rs.push(pickRarity(rng));
  const gi = RARITIES.indexOf(SHOP.GUARANTEE_MIN);
  if (!rs.some(r => RARITIES.indexOf(r) >= gi)) rs[rs.length - 1] = pickRarity(rng, SHOP.GUARANTEE_MIN);
  const low = () => rs.indexOf(rs.reduce((a, b) => (RARITIES.indexOf(b) < RARITIES.indexOf(a) ? b : a)));
  let hit = 0;
  if (pity.sinceLegend + 1 >= SHOP.PITY_LEGEND && !rs.includes('전설')) { rs[low()] = '전설'; hit = 1; }
  if (pity.sinceEpic + 1 >= SHOP.PITY_EPIC && !rs.some(r => r === '특급' || r === '전설')) { rs[low()] = '특급'; hit = 1; }
  const cards = rs.map(r => { const p = POOLS[r]; const c = p[Math.floor(rng() * p.length)]; return { name: c.name, rarity: r }; });
  const epic = rs.some(r => r === '특급' || r === '전설'), leg = rs.includes('전설');
  return { cards, pityHit: hit, pity: { sinceEpic: epic ? 0 : pity.sinceEpic + 1, sinceLegend: leg ? 0 : pity.sinceLegend + 1 } };
}

// 일반 AI 대전 보상 풀
const clampPool = x => Math.min(ECON.POOL_MAX, Math.max(ECON.POOL_MIN, x));
// 배팅 정산 (economy.js settle 과 같음). 반환: 받는 골드(건 금액 포함)
function betPayout(bet, pct, result) { return result === 1 ? bet + Math.round(bet * pct / 100) : result === 0.5 ? bet : 0; }

// 배팅 치트 뽑기: ai 'mid' → 중급 배당표, 'hard' → 상급(치트 = 배당/100개). → { mods, list:[{id,name}] }
function rollBetCheats(tier, ai = 'mid', rng = Math.random) {
  if (ai !== 'hard') return CH.rollCheats(tier, rng);
  const { rollCheatMods } = require(path.join(CORE, 'train', 'cheat_util.js'));
  const r = rollCheatMods(hardCheatCount(tier), rng), byId = new Map(CH.CHEATS.map(c => [c.id, c]));
  return { mods: r.mods, list: r.ids.map(id => ({ id, name: (byId.get(id) || {}).name || id })) };
}
module.exports = { rollBetCheats, HARD_BET_TIERS, hardCheatCount, SHOP, PROGRESS, ECON, PVP, RARITIES, CHEAT_TIERS, cheatCount, rollCheats: CH.rollCheats, shopCardOk, craftable, POOLS, rollPack, clampPool, betPayout,
  fromServer: { shop: !!shopJs, progress: !!progJs, economy: !!econJs, pvp: !!pvpJs } };
