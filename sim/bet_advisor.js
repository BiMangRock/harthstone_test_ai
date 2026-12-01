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
// odds: { 150: p, ... }  (중급2 배당)  +  odds.hard = { 100: p, ..., 2000: p } (상급 배당, 있으면)
// 반환: { bet, tier, ai: 'mid'|'hard', reason, rows }
function advise(odds, gold, persona = {}) {
  const P = { ...PERSONA_DEFAULT, ...persona };
  const row = (t, p, ai) => {
    if (!Number.isFinite(p)) return null;
    const b = t / 100, ev = p * b - (1 - p), f = (b * p - (1 - p)) / b;
    return { tier: t, ai, p, b, ev, kelly: f, cheats: ai === 'hard' ? R.hardCheatCount(t) : R.cheatCount(t), growth: f > 0 ? p * Math.log(1 + f * P.kelly * b) + (1 - p) * Math.log(1 - f * P.kelly) : -Infinity };
  };
  const rows = [...R.ECON.BET_TIERS.map(t => row(t, odds[t], 'mid')), ...(odds.hard && P.hard !== false ? R.HARD_BET_TIERS.map(t => row(t, odds.hard[t], 'hard')) : [])].filter(Boolean);
  const who = r => (r.ai === 'hard' ? '상급' : '중급2');
  const maxBet = Math.floor(gold * R.ECON.BET_MAX_RATIO);
  if (maxBet < 1) return { bet: 0, reason: '골드 없음', rows };
  let best = rows.filter(r => r.kelly > 0).sort((a, b) => b.growth - a.growth)[0];
  if (!best && P.risk > 0) {                                            // 도박꾼: EV 가 음수여도 risk 만큼 건다 (기대값이 가장 덜 나쁜 배당)
    best = [...rows].sort((a, b) => b.ev - a.ev)[0];
    const amt = Math.max(1, Math.min(maxBet, Math.floor(gold * Math.min(P.maxFrac, P.risk))));
    return { bet: amt, tier: best.tier, ai: best.ai, rows, gamble: true, reason: `도박: ${who(best)} 배당 ${best.tier}% (치트 ${best.cheats}) 승률 ${pct(best.p)} · 기대값 ${(best.ev * 100).toFixed(0)}% · ${amt}골드` };
  }
  if (!best) return { bet: 0, rows, reason: `배팅 안 함: 이길 확률이 배당에 비해 낮음 (` + rows.filter(r => r.ai === 'mid').map(r => `${r.tier}%:${pct(r.p)}`).join(' ') + ')' };
  const frac = Math.min(P.maxFrac, best.kelly * P.kelly);
  const amt = Math.max(Math.min(P.minBet, maxBet), Math.min(maxBet, Math.floor(gold * frac)));
  return { bet: amt, tier: best.tier, ai: best.ai, rows, reason: `${who(best)} 배당 ${best.tier}% (치트 ${best.cheats}) 승률 ${pct(best.p)} · 기대값 +${(best.ev * 100).toFixed(0)}% · 켈리 ${(best.kelly * 100).toFixed(0)}%×${P.kelly} → ${amt}골드` };
}

const wilsonLo = (st, z = 1) => { const m = st.win + st.lose + st.draws, p = st.rate; if (!m) return 0; const d = 1 + z * z / m; return Math.max(0, ((p + z * z / (2 * m)) - z * Math.sqrt(p * (1 - p) / m + z * z / (4 * m * m))) / d); };
// 내 봇 + 내 덱으로 중급2(rule2)+치트, 상급(rl_dqn_best)+치트 상대 승률. pool: parallel.Pool
//  p 는 '보수적인' 값: 윌슨 하한(z=1). 판 수가 적으면 운 좋게 높게 나온 승률을 믿고 크게 걸지 않게.
//  상급은 치트 1·4·10개만 재고 나머지는 이어서 채운다 (11~20개는 승률표 모양으로 줄여 감)
async function estimateOdds(pool, { pilot = 'rl_dqn_best', deck, ai = 'rule2', games = 120, seed = 99, z = 1, hard = true, hpA } = {}) {
  const out = {};
  const jobs = R.ECON.BET_TIERS.map(async t => {
    const n = R.cheatCount(t), opp = n ? `${ai}+c${n}` : ai;
    const st = await pool.duel(pilot, opp, games, { deckA: deck, hpA, seed: seed + t });
    out[t] = wilsonLo(st, z); if (t === R.ECON.BET_TIERS[0]) out.raw = st.rate;      // raw: 덱 강도 추정용 (보정 안 한 승률)
  });
  const H = {};
  if (hard) for (const n of [1, 4, 10]) jobs.push(pool.duel(pilot, `rl_dqn_best+c${n}`, games, { deckA: deck, hpA, seed: seed + 5000 + n }).then(st => { H[n] = wilsonLo(st, z); }));
  await Promise.all(jobs);
  if (hard) {
    const OT = require('./odds_table.js'), shape = n => OT.winProb(0.6, 'hard', n);
    const pts = [[1, H[1]], [4, H[4]], [10, H[10]]];
    out.hard = {};
    for (const t of R.HARD_BET_TIERS) {
      const n = R.hardCheatCount(t);
      let p;
      if (n <= 1) p = H[1]; else if (n <= 10) { const i = n <= 4 ? 0 : 1, [a, b] = [pts[i], pts[i + 1]]; p = a[1] + (b[1] - a[1]) * (n - a[0]) / (b[0] - a[0]); }
      else p = H[10] * shape(n) / Math.max(1e-3, shape(10));
      out.hard[t] = Math.max(0, Math.min(p, out.hard[t - 100] ?? 1));      // 치트가 늘수록 승률은 늘지 않게
    }
  }
  return out;
}

module.exports = { advise, estimateOdds, PERSONA_DEFAULT };
