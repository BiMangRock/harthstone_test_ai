'use strict';
// AI 대전 · 배팅 한 판 (브라우저 화면이 하는 것과 같다: 판은 내 쪽에서 엔진으로 진행, 결과 골드는 지갑 저장으로 서버에 보냄).
//  - 내 좌석 0: 학습 봇(pilot) + 내 덱 / AI 좌석 1: rule2(중급2) + 무작위 덱 + (배팅이면) 치트
//  - 행동 사이에 사람처럼 생각하는 시간을 둔다 (speed)
//  - 반환: { result: 1|0|0.5, stats(퀘스트용), beaten(이긴 치트 id), turns }
const { E, getBot } = require('../sim/env.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const SPEEDS = { human: [700, 2200, 450], fast: [60, 180, 40], instant: [0, 0, 0] };   // [내 생각 최소, 최대, AI 한 수]

function think(speed, view, rng = Math.random) {
  const [lo, hi] = SPEEDS[speed] || SPEEDS.human;
  if (!hi) return 0;
  const busy = (view.legal || []).length > 6 ? 1.4 : 1;                        // 할 수 있는 게 많으면 조금 더 고민
  return Math.round((lo + (hi - lo) * rng() * rng()) * busy);
}
// 멀리건: 시작 손패에서 비용 5 이상(동전 제외)을 바꾼다
function chooseMulligan(hand, startIds) {
  return hand.filter(c => startIds.includes(c.id) && (c.cost || 0) >= 5 && !/동전/.test(c.name || '')).map(c => c.id);
}
// 퀘스트 기록 (ui.js QStats 와 같은 항목)
function newStats() { return { games: 1, wins: 0, spells: 0, minions: 0, attacks: 0, face: 0, powers: 0, big: 0, pvp: 0, adv: 0, cheatWins: 0 }; }
function countAction(st, view, a) {
  if (a.type === 'PLAY_CARD') { const c = view.me.hand.find(x => x.id === a.cardId); if (c) { if (c.type === 'spell') { if (!(c.effect && c.effect.type === 'mana')) st.spells++; } else st.minions++; if ((c.cost || 0) >= 5) st.big++; } }
  else if (a.type === 'ATTACK') st.attacks++; else if (a.type === 'HERO_POWER') st.powers++;
}
function countEvents(st, events, oppSeat) { for (const ev of events || []) if (ev.type === 'damage' && ev.target && ev.target.kind === 'hero' && ev.target.seat === oppSeat && ev.amount > 0) st.face += ev.amount; }

async function playLocal({ pilot = 'rl_dqn_best', ai = 'rule2', deck, mods = {}, cheatIds = [], speed = 'human', onAction, stop } = {}) {
  const P = getBot(pilot).bot, A = getBot(ai).bot, st = newStats();
  let s = E.newGame(Math.random, { mods: [{}, mods], decks: [deck, E.buildRandomDeck()], heroPowers: [E.randomHeroPower(), E.randomHeroPower()] });
  const start = s.seats[0].startIds || [];
  if (start.length) { const ids = chooseMulligan(s.seats[0].hand, start); if (ids.length) E.mulliganHand(s, 0, ids); await sleep(think(speed, { legal: [] })); }
  let steps = 0;
  while (!s.over && s.turnNo <= 200 && steps++ < 3000) {
    if (stop && stop()) return null;
    const seat = s.turn, view = E.viewFor(s, seat);
    let a;
    if (seat === 0) { await sleep(think(speed, view)); a = P.decide(view); countAction(st, view, a); }
    else { await sleep((SPEEDS[speed] || SPEEDS.human)[2]); a = A.decide(view); }
    let r = E.apply(s, a, seat);
    if (!r.ok) { r = E.apply(s, { type: 'END_TURN' }, seat); if (!r.ok) break; }
    if (seat === 0) countEvents(st, r.events, 1);
    s = r.state; if (onAction) onAction(seat, a, s);
  }
  const result = !s.over ? 0.5 : s.winner === null ? 0.5 : s.winner === 0 ? 1 : 0;
  st.wins = result === 1 ? 1 : 0; st.cheatWins = result === 1 && cheatIds.length ? 1 : 0;
  return { result, stats: st, beaten: result === 1 ? cheatIds.slice() : [], turns: s.turnNo };
}

module.exports = { playLocal, chooseMulligan, think, newStats, countAction, countEvents, SPEEDS, sleep };
