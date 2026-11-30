'use strict';
// 배팅 판단: 배당(150~500%)과 금액을 정한다.
//  - 배당 X% 를 고르면 AI 가 치트 N개를 받는다 (cheats.js CHEAT_TIERS). 이기면 건 금액 × X% 를 더 받고, 지면 건 금액을 잃는다.
//  - 배당마다 "내 덱·내 봇으로 그 치트 상대에게 이길 확률 p" 를 시뮬레이션으로 잰다 (estimateOdds).
//  - 기대값  EV = p·b − (1−p)   (b = X/100, 건 금액 1 기준)
//  - 켈리 비율 f* = (b·p − (1−p)) / b  → 장기적으로 돈이 가장 빨리 느는 배팅 비율. 성격(kelly)만큼 줄여서 건다.
//  - EV 가 양수인 배당이 없으면 배팅하지 않는다 (도박꾼 성격은 risk 만큼 무시하고 건다).
const R = require('./rules.js');
const { pct } = require('./duel_deck.js');

const PERSONA_DEFAULT = { kelly: 0.5, risk: 0, minBet: 10, maxFrac: 0.5 };

// odds: { 150: p, 200: p, ... }  gold: 보유 골드
function advise(odds, gold, persona = {}) {
  const P = { ...PERSONA_DEFAULT, ...persona };
  const rows = R.ECON.BET_TIERS.map(t => {
    const p = odds[t], b = t / 100;
    if (!Number.isFinite(p)) return null;
    const ev = p * b - (1 - p), f = (b * p - (1 - p)) / b;
    return { tier: t, p, b, ev, kelly: f, cheats: R.cheatCount(t), growth: f > 0 ? p * Math.log(1 + f * P.kelly * b) + (1 - p) * Math.log(1 - f * P.kelly) : -Infinity };
  }).filter(Boolean);
  const maxBet = Math.floor(gold * R.ECON.BET_MAX_RATIO);
  if (maxBet < 1) return { bet: 0, reason: '골드 없음', rows };
  let best = rows.filter(r => r.kelly > 0).sort((a, b) => b.growth - a.growth)[0];
  if (!best && P.risk > 0) {                                            // 도박꾼: EV 가 음수여도 risk 만큼 건다
    best = [...rows].sort((a, b) => b.ev - a.ev)[0];
    const amt = Math.max(1, Math.min(maxBet, Math.floor(gold * Math.min(P.maxFrac, P.risk))));
    return { bet: amt, tier: best.tier, rows, gamble: true, reason: `도박: 배당 ${best.tier}% (치트 ${best.cheats}) 승률 ${pct(best.p)} · 기대값 ${(best.ev * 100).toFixed(0)}% · ${amt}골드` };
  }
  if (!best) return { bet: 0, rows, reason: `배팅 안 함: 이길 확률이 배당에 비해 낮음 (` + rows.map(r => `${r.tier}%:${pct(r.p)}`).join(' ') + ')' };
  const frac = Math.min(P.maxFrac, best.kelly * P.kelly);
  const amt = Math.max(Math.min(P.minBet, maxBet), Math.min(maxBet, Math.floor(gold * frac)));
  return { bet: amt, tier: best.tier, rows, reason: `배당 ${best.tier}% (치트 ${best.cheats}) 승률 ${pct(best.p)} · 기대값 +${(best.ev * 100).toFixed(0)}% · 켈리 ${(best.kelly * 100).toFixed(0)}%×${P.kelly} → ${amt}골드` };
}

// 내 봇 + 내 덱으로 AI(rule2 등) + 치트 N개 상대 승률. pool: parallel.Pool. 반환 { 150:p, 200:p, ... }
//  p 는 '보수적인' 값: 윌슨 하한(z=1, 대략 84% 한쪽). 판 수가 적으면 운 좋게 높게 나온 승률을 믿고 크게 걸지 않게.
async function estimateOdds(pool, { pilot = 'rl_dqn_best', deck, ai = 'rule2', games = 120, seed = 99, z = 1 } = {}) {
  const out = {};
  await Promise.all(R.ECON.BET_TIERS.map(async t => {
    const n = R.cheatCount(t), opp = n ? `${ai}+c${n}` : ai;
    const st = await pool.duel(pilot, opp, games, { deckA: deck, seed: seed + t });
    const m = st.win + st.lose + st.draws, p = st.rate, d = 1 + z * z / m;
    out[t] = m ? Math.max(0, ((p + z * z / (2 * m)) - z * Math.sqrt(p * (1 - p) / m + z * z / (4 * m * m))) / d) : 0;
  }));
  return out;
}

module.exports = { advise, estimateOdds, PERSONA_DEFAULT };
