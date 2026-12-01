'use strict';
// 실제 결과로 승률표 보정 (4f).
//  봇이 둔 판(data\game_log.jsonl)마다 '그때 덱 강도 s 로 승률표가 예상한 승률'과 '실제 결과'를 비교한다.
//  칸(중급2 치트 n개 / 상급 치트 n개 / 유저 대전)마다 로짓 차이 bias 를 최대우도로 구하고, 판 수가 적으면 0 쪽으로 당긴다 (가상의 K판).
//  결과: data\calibration.json → sim\odds_table.js 의 winProb·pvpWin 이 쓴다 (배팅 판단 · 학습형 · 돈 버는 전략 학습 환경).
//  ⚠ AI 대전·배팅은 서버가 아니라 봇 쪽 엔진으로 두는 판이라(서버 README), 여기서 고치는 것은 주로 승률표를 잴 때의 잡음(점마다 50판)과
//    덱 강도 추정의 어긋남이다. 유저 대전(pvp)은 서버가 판정하는 진짜 결과다.
// 사용: node sim\calibrate.js
const fs = require('node:fs');
const OT = require('./odds_table.js');
const Log = require('../bots/gamelog.js');
const K = 40, MIN = 10;

function fitBias(rows) {                          // rows: [[예상 로짓, 결과]] → 로짓에 더할 b (뉴턴법)
  let b = 0;
  for (let it = 0; it < 30; it++) {
    let g = 0, h = 0;
    for (const [l, r] of rows) { const p = OT.sig(l + b); g += r - p; h += p * (1 - p); }
    if (h < 1e-9) break; const d = g / h; b += Math.max(-2, Math.min(2, d)); if (Math.abs(d) < 1e-6) break;
  }
  return Math.max(-3, Math.min(3, b));
}
function compute(recs = Log.load()) {
  const L = p => OT.logit(Math.min(0.995, Math.max(0.005, p)));
  const groups = {};
  for (const x of recs) {
    if (!Number.isFinite(x.s)) continue;
    const key = x.kind === 'pvp' ? 'pvp' : x.ai === 'hard' ? 'hard' : 'mid', n = x.kind === 'pvp' ? 'all' : String(x.kind === 'ai' ? 0 : x.n || 0);
    const pred = key === 'pvp' ? OT.pvpWinRaw(x.s) : OT.winProbRaw(x.s, key, +n);
    const g = (groups[key] = groups[key] || {}); (g[n] = g[n] || []).push([L(pred), x.r, pred]);
  }
  const out = { at: new Date().toISOString(), games: recs.length, used: 0, K };
  for (const [key, byN] of Object.entries(groups)) {
    out[key] = {}; const all = [];
    for (const [n, rows] of Object.entries(byN)) {
      all.push(...rows); out.used += rows.length; if (rows.length < MIN) continue;
      const b = fitBias(rows) * rows.length / (rows.length + K);
      out[key][n] = { bias: +b.toFixed(3), games: rows.length, pred: +(rows.reduce((a, r) => a + r[2], 0) / rows.length).toFixed(3), real: +(rows.reduce((a, r) => a + r[1], 0) / rows.length).toFixed(3) };
    }
    if (all.length >= MIN && key !== 'pvp') out[key]._all = { bias: +(fitBias(all) * all.length / (all.length + K)).toFixed(3), games: all.length };
  }
  return out;
}
function update() { const c = compute(); fs.writeFileSync(OT.CAL_FILE, JSON.stringify(c, null, 1)); OT.resetCal(); return c; }
module.exports = { compute, update, fitBias };

if (require.main === module) {
  const c = update();
  console.log(`기록 ${c.games}판 중 덱 강도를 아는 ${c.used}판으로 보정 → ${OT.CAL_FILE}`);
  const name = { mid: '중급2', hard: '상급', pvp: '유저 대전' };
  for (const key of ['mid', 'hard', 'pvp']) {
    if (!c[key]) continue;
    for (const [n, v] of Object.entries(c[key])) if (n !== '_all') console.log(`  ${name[key]}${key === 'pvp' ? '' : ` 치트 ${n}개`}: ${v.games}판 · 예상 ${(v.pred * 100).toFixed(0)}% · 실제 ${(v.real * 100).toFixed(0)}% → 보정 ${v.bias > 0 ? '+' : ''}${v.bias}`);
  }
  if (!c.used) console.log('  아직 덱 강도를 아는 판이 없습니다. 봇이 배팅 승률표를 잰 뒤(배팅·학습형) 둔 판부터 쌓입니다.');
}
