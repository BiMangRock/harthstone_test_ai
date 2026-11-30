'use strict';
// 두 봇 대결 루프 (게임과 같은 JS 엔진). 판마다 양쪽 랜덤 덱 + 무작위 영웅 능력(게임의 AI 대전과 같은 방식).
// 좌석은 판마다 번갈아 앉혀 선·후공 차이를 상쇄한다. 한 판 행동 수 상한을 넘으면 '멈춤'으로 센다.
// 반환: { games, win, lose, draws, stalled, errors, stallInfo }  (win/lose 는 봇 A 기준)
// cheatsB: B 쪽 치트 개수 (0 = 없음). 판마다 새로 뽑아 B 좌석에만 준다 (train\cheat_util.js)
function duel(E, A, B, games, { maxTurns = 200, maxSteps = 3000, heroPower = 'random', rng = Math.random, cheatsB = 0 } = {}) {
  const st = { games, win: 0, lose: 0, draws: 0, stalled: 0, errors: 0, stallInfo: [] };
  for (let g = 0; g < games; g++) {
    const aSeat = g % 2;
    const hp = heroPower === 'none' ? null : [E.randomHeroPower(rng), E.randomHeroPower(rng)];
    let mods;
    if (cheatsB > 0) { mods = [{}, {}]; mods[1 - aSeat] = require('./cheat_util.js').rollCheatMods(cheatsB, rng).mods; }
    let s = E.newGame(rng, { decks: [E.buildRandomDeck(rng), E.buildRandomDeck(rng)], heroPowers: hp, mods });
    let steps = 0, bad = false;
    while (!s.over && s.turnNo <= maxTurns) {
      if (++steps > maxSteps) break;
      const bot = s.turn === aSeat ? A : B;
      let a;
      try { a = bot.decide(E.viewFor(s, s.turn)); } catch (e) { st.errors++; bad = true; if (st.stallInfo.length < 2) st.stallInfo.push('오류: ' + e.message); break; }
      const r = E.apply(s, a, s.turn);
      if (!r.ok) { st.errors++; bad = true; if (st.stallInfo.length < 2) st.stallInfo.push('잘못된 행동: ' + JSON.stringify(a) + ' ' + r.error); break; }
      s = r.state;
    }
    if (bad) continue;
    if (s.over) { if (s.winner === null) st.draws++; else if (s.winner === aSeat) st.win++; else st.lose++; }
    else st.stalled++;
  }
  return st;
}
const ci = (w, n) => { if (!n) return '-'; const z = 1.96, p = w / n, d = 1 + z * z / n, m = (p + z * z / (2 * n)) / d, r = z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n) / d; return `${((m - r) * 100).toFixed(1)}–${((m + r) * 100).toFixed(1)}%`; };
module.exports = { duel, ci };
