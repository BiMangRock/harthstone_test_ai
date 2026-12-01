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
// 멀리건: sim\mulligan.js 의 기본 방식 (data\mulligan.json 에서 시뮬레이션으로 고른 것, 없으면 curve)
function chooseMulligan(hand, startIds, ctx = {}) {
  const M = require('../sim/mulligan.js');
  return M.choose(ctx.policy || M.defaultPolicy(), hand, startIds, ctx);
}
// 퀘스트 기록 (ui.js QStats 와 같은 항목)
function newStats() { return { games: 1, wins: 0, spells: 0, minions: 0, attacks: 0, face: 0, powers: 0, big: 0, pvp: 0, adv: 0, cheatWins: 0 }; }
function countAction(st, view, a) {
  if (a.type === 'PLAY_CARD') { const c = view.me.hand.find(x => x.id === a.cardId); if (c) { if (c.type === 'spell') { if (!(c.effect && c.effect.type === 'mana')) st.spells++; } else st.minions++; if ((c.cost || 0) >= 5) st.big++; } }
  else if (a.type === 'ATTACK') st.attacks++; else if (a.type === 'HERO_POWER') st.powers++;
}
function countEvents(st, events, oppSeat) { for (const ev of events || []) if (ev.type === 'damage' && ev.target && ev.target.kind === 'hero' && ev.target.seat === oppSeat && ev.amount > 0) st.face += ev.amount; }

// heroPower: 내 영웅 능력 id (없거나 'random' 이면 판마다 무작위 — 화면의 HeroPowerPref 와 같음)
async function playLocal({ pilot = 'rl_dqn_best', ai = 'rule2', deck, mods = {}, cheatIds = [], speed = 'human', onAction, stop, heroPower } = {}) {
  const P = getBot(pilot).bot, A = getBot(ai).bot, st = newStats();
  const myHp = E.HERO_POWERS[heroPower] ? heroPower : E.randomHeroPower();
  let s = E.newGame(Math.random, { mods: [{}, mods], decks: [deck, E.buildRandomDeck()], heroPowers: [myHp, E.randomHeroPower()] });
  const start = s.seats[0].startIds || [];
  if (start.length) { const ids = chooseMulligan(s.seats[0].hand, start, { first: s.first === 0 }); if (ids.length) E.mulliganHand(s, 0, ids); else s.seats[0].startIds = []; await sleep(think(speed, { legal: [] })); }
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

// ---------------------------------------------------------------- 안전한 판단
// 학습 봇이 서버의 화면(view)을 읽다가 오류를 내면(서버 엔진이 더 새것이라 모르는 카드·효과가 있을 때 등)
// 턴을 넘기지 않고: 규칙 봇(rule2) → 낼 수 있는 행동 중 하나 → 그래도 없으면 턴 종료.
// onErr(단계, 오류) 로 알린다 (대시보드 · out\pvp_errors.log).
function safeDecide(pilot, view, onErr) {
  const legal = view.legal || [];
  const ok = a => a && typeof a.type === 'string' && (a.type === 'END_TURN' || legal.some(l => l.type === a.type && l.cardId === a.cardId && l.attackerId === a.attackerId && l.index === a.index && JSON.stringify(l.target || null) === JSON.stringify(a.target || null)));
  try { const a = pilot.decide(view); if (ok(a)) return { a, by: 'pilot' }; if (onErr) onErr('pilot', new Error('합법 목록에 없는 행동: ' + JSON.stringify(a))); }
  catch (e) { if (onErr) onErr('pilot', e); }
  try { const a = getBot('rule2').bot.decide(view); if (ok(a)) return { a, by: 'rule2' }; }
  catch (e) { if (onErr) onErr('rule2', e); }
  const pick = legal.find(l => l.type === 'CHOOSE' || l.type === 'TARGET') || legal.find(l => l.type === 'PLAY_CARD') || legal.find(l => l.type === 'ATTACK' || l.type === 'HERO_ATTACK');
  return { a: pick || { type: 'END_TURN' }, by: pick ? 'first-legal' : 'end' };
}
module.exports.safeDecide = safeDecide;
