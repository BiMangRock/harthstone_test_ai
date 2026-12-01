'use strict';
// 2단계 검증 (빠른 것만): 팩 확률 · 배팅 수학 · 상점 판단 · 가치표 덱 · 두뇌 · 지시 · 덱 개선(멀리건·영웅 능력·메타·시너지)
process.env.META_DECKS = require('node:path').join(require('node:os').tmpdir(), `meta_${process.pid}.json`);
process.env.GAME_LOG = require('node:path').join(require('node:os').tmpdir(), `gamelog_${process.pid}.jsonl`);
process.env.CALIBRATION = require('node:path').join(require('node:os').tmpdir(), `calib_${process.pid}.json`);
const R = require('../sim/rules.js');
const D = require('../sim/deck_rules.js');
const CV = require('../sim/card_values.js');
const Shop = require('../sim/shop_advisor.js');
const Bet = require('../sim/bet_advisor.js');
const Opt = require('../sim/deck_opt.js');
const B = require('../sim/brain.js');
const { mulberry32 } = require('../sim/rng.js');
const { E } = require('../sim/env.js');

let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };

console.log('1) 팩');
{ const rng = mulberry32(5); let p = { sinceEpic: 0, sinceLegend: 0 }, n = 0, cnt = {}, maxNoEpic = 0, run = 0, guaranteed = true;
  for (let i = 0; i < 3000; i++) { const r = R.rollPack(rng, p); p = r.pity; n += r.cards.length; r.cards.forEach(c => { cnt[c.rarity] = (cnt[c.rarity] || 0) + 1; });
    if (!r.cards.some(c => c.rarity !== '일반')) guaranteed = false;
    run = r.cards.some(c => c.rarity === '특급' || c.rarity === '전설') ? 0 : run + 1; maxNoEpic = Math.max(maxNoEpic, run); }
  ok(n === 15000, '팩당 5장'); ok(guaranteed, '모든 팩에 희귀 이상 1장');
  ok(maxNoEpic < R.SHOP.PITY_EPIC, `특급 천장 (연속 최대 ${maxNoEpic}팩 < ${R.SHOP.PITY_EPIC})`);
  ok(Math.abs(cnt['전설'] / n - 0.015) < 0.01, `전설 비율 ${(cnt['전설'] / n * 100).toFixed(2)}% (기본 1.5% + 천장)`); }

console.log('2) 배팅');
{ const a = Bet.advise({ 150: 0.3, 200: 0.2, 300: 0.1, 400: 0.05, 500: 0.02 }, 1000, { kelly: 0.5 });
  ok(a.bet === 0, `이길 확률이 낮으면 안 건다 (${a.reason})`);
  const b = Bet.advise({ 150: 0.7, 200: 0.6, 300: 0.4, 400: 0.3, 500: 0.2 }, 1000, { kelly: 0.5 });
  const row = b.rows.find(r => r.tier === b.tier);
  ok(b.bet > 0 && row.ev > 0 && b.bet <= 500, `기대값이 양수인 배당에 켈리의 절반 이하로 (${b.reason})`);
  const k = (1.5 * 0.7 - 0.3) / 1.5; ok(Math.abs(b.rows[0].kelly - k) < 1e-9, `켈리 공식 150%·70% = ${(k * 100).toFixed(1)}%`);
  const g = Bet.advise({ 150: 0.3, 200: 0.2, 300: 0.1, 400: 0.05, 500: 0.02 }, 1000, { risk: 0.2 });
  ok(g.gamble && g.bet === 200, `도박꾼은 기대값이 음수여도 risk 만큼 (${g.bet})`); }

console.log('3) 상점');
{ const st = B.newState({ rng: mulberry32(1) });
  const a = Shop.advise({ ...st, gold: 50 }); ok(a.action === 'save', `골드 50 → 모으기 (${a.reason})`);
  const b = Shop.advise({ ...st, gold: 300 }); ok(b.action === 'pack' && b.count === 3, `골드 300 → 팩 3개 (${b.reason})`);
  const s2 = { ...st, gold: 300, reserve: 0 }; s2.collection = st.collection.clone(); s2.collection.add(st.deck[0], 3);
  ok(Shop.advise(s2).action === 'disenchant', '남는 카드가 있으면 먼저 분해');
  const s3 = { ...st, gold: 0, dust: 1600 }; const c = Shop.advise(s3);
  ok(c.action === 'craft' && CV.valueOf(c.card) > Math.min(...st.deck.map(n => CV.valueOf(n))), `가루가 있으면 덱보다 좋은 카드 제작 (${c.reason})`);
  ok(Shop.advise({ ...st, gold: 300 }, { reserve: 400 }).action === 'save', '짠돌이(예비금 400)는 300골드로 안 삼'); }

console.log('4) 덱');
{ const vd = Opt.valueDeck(D.Collection.all()); ok(vd && !D.checkDeck(vd), '가치표 덱이 규칙에 맞음 (30장·2장)');
  const s = D.summary(vd); ok(s.minions >= 16, `하수인 ${s.minions}장 (16 이상)`);
  const st = B.newState({ rng: mulberry32(2) }); const v2 = Opt.valueDeck(st.collection); ok(!v2 || !D.checkDeck(v2, st.collection), '스타터 컬렉션 안에서만');
  const c = Opt.candidates(E.defaultDeckList(), D.Collection.all(), CV.load(), Opt.DEFAULTS, mulberry32(1), new Set());
  ok(c.length >= Opt.DEFAULTS.candidates && c.every(x => E.defaultDeckList().includes(x.out)), `바꿀 후보 ${c.length}개 (뺄 카드는 덱 안에서)`);
  const sw = Opt.swapAt(E.defaultDeckList(), c[0].out, c[0].in); ok(sw.indexOf(c[0].in) === E.defaultDeckList().indexOf(c[0].out), '같은 자리에서 바꿈'); }

console.log('5) 두뇌');
{ const st = B.newState({ rng: mulberry32(3) }); const seen = {};
  for (let i = 0; i < 200; i++) { const a = B.next({ ...st, gold: 0 }, 'gambler', mulberry32(i)); seen[a.type] = (seen[a.type] || 0) + 1; }
  ok(seen.odds > 0, `도박꾼은 배팅 전에 승률표부터 (${JSON.stringify(seen)})`);
  const s2 = { ...st, games: 5, gamesSinceOpt: 5, newCards: 9 }; ok(B.next(s2, 'grinder').type === 'optimize', '새 카드가 쌓이면 덱 최적화'); }

console.log('6) 지시');
{ const st = B.newState({ rng: mulberry32(4) }); st.games = 3; st.gamesSinceOpt = 3;
  ok(B.normOrder({ type: 'auto' }) === null, '자동 = 지시 없음');
  ok(B.normOrder({ type: 'optimize', mode: 'keep' }).mode === 'once', '덱 다시 짜기는 항상 한 번');
  st.order = B.normOrder({ type: 'pvp', mode: 'keep' });
  let a = B.next(st, 'gambler'); ok(a.type === 'pvp' && a.order === st.order.id, '유저 대전 지시 → 도박꾼도 유저 대전');
  ok(B.afterStep(st, a, { played: true }) === null && st.order, '계속 지시는 판이 끝나도 남음');
  st.order = B.normOrder({ type: 'rank', mode: 'keep' }); a = B.next(st, 'collector'); ok(a.type === 'pvp' && a.mode === 'rank', '랭크전 지시 → 랭크전 대기열');
  ok(B.next({ ...st, order: B.normOrder({ type: 'pvp' }) }, 'collector').mode === 'normal', '유저 대전 지시 → 일반전');
  ok(B.rankText({ tier: 1, div: 2, stars: 1 }) === '🥈 실버 2 · ★1' && B.rankText({ tier: 5, legendWins: 3 }) === '👑 전설 · 3승', `랭크 등급 글자 (${B.rankText({ tier: 1, div: 2, stars: 1 })})`);
  st.order = B.normOrder({ type: 'ai', mode: 'once' }); a = B.next(st, 'collector');
  ok(a.type === 'ai' && B.afterStep(st, a, { played: false }) === null && st.order, '한 번 지시: 판이 안 끝났으면 남음');
  const m = B.afterStep(st, a, { played: true }); ok(m && st.order === null, `한 번 지시: 판이 끝나면 자동으로 (${m})`);
  const s2 = { ...st, gold: 250, order: B.normOrder({ type: 'packs', n: 5, mode: 'once' }) };
  a = B.next(s2, 'saver'); ok(a.type === 'shop' && a.advice.action === 'pack' && a.advice.count === 2, `팩 5개 지시 · 골드 250 → 지금 2개 (${a.advice && a.advice.reason})`);
  B.afterStep(s2, a, {}); ok(s2.order.left === 3, '남은 팩 3개'); s2.gold = 0;
  a = B.next(s2, 'saver'); ok(a.type === 'optimize' && a.final, `골드가 없으면 덱 다시 짜기로 마무리 (${a.why})`);
  ok(B.afterStep(s2, a, {}) && !s2.order, '덱을 짜면 지시 끝');
  const odds = { 150: 0.9, 200: 0.85, 300: 0.8, 400: 0.7, 500: 0.5, raw: 0.9, hard: Object.fromEntries(R.HARD_BET_TIERS.map(t => [t, Math.max(0, 0.9 - t / 1000)])) };
  const s3 = { ...st, gold: 1000, odds, oddsKey: D.deckKey(st.deck), order: B.normOrder({ type: 'bet', ai: 'mid' }) };
  a = B.next(s3, 'saver'); ok(a.type === 'bet' && a.ai === 'mid' && a.bet > 0, `배팅 지시 → 짠돌이도 배팅 (${a.reason})`);
  s3.order = B.normOrder({ type: 'bet', ai: 'mid', tier: 500 }); s3.odds = { ...odds, 500: 0.1 };
  a = B.next(s3, 'saver'); ok(a.type === 'bet' && a.tier === 500 && a.bet === 50, `배당 500% 지정 · 기대값 음수 → 골드 5%만 (${a.bet})`);
  s3.order = B.normOrder({ type: 'bet', ai: 'hard', tier: 300 }); a = B.next(s3, 'collector'); ok(a.type === 'bet' && a.ai === 'hard' && a.tier === 300, `상급 300% 지정 (${a.reason})`);
  const s4 = { ...st, odds: null, order: B.normOrder({ type: 'bet' }) }; ok(B.next(s4, 'saver').type === 'odds', '배팅 지시: 승률표부터');
  s4.order = B.normOrder({ type: 'rest', mode: 'once' }); a = B.next(s4, 'grinder'); ok(a.type === 'rest' && a.ms === 60000, '쉬기 (한 번 = 1분)');
  s4.order = B.normOrder({ type: 'money' }); a = B.next(s4, 'saver'); ok(['optimize', 'odds', 'shop', 'ai', 'pvp', 'bet'].includes(a.type), `최적으로 돈 모으기 → 학습형 판단 (${a.type})`);
  ok(B.orderLabel(B.normOrder({ type: 'packs', n: 3, mode: 'once' })) === '🃏 팩 3개 사기 · 한 번', B.orderLabel(B.normOrder({ type: 'packs', n: 3, mode: 'once' }))); }

console.log('7) 덱 개선');
const asyncPart = (async () => {
  const M = require('../sim/mulligan.js'), Meta = require('../sim/meta.js'), G = require('../sim/gauntlet.js'), HP = require('../sim/hero_power.js'), DD = require('../sim/duel_deck.js');
  const hand = [{ id: 1, name: 'a', cost: 1 }, { id: 2, name: 'b', cost: 3 }, { id: 3, name: 'c', cost: 4 }, { id: 4, name: 'd', cost: 6 }, { id: 5, name: '동전', cost: 0 }];
  ok(JSON.stringify(M.choose('basic', hand, [1, 2, 3, 4])) === '[4]', '멀리건 basic: 5코 이상만');
  ok(JSON.stringify(M.choose('curve', hand.slice(0, 4), [1, 2, 3, 4], { first: true })) === '[4]', '멀리건 curve(선공): 1·3·4코 곡선이면 남기고 6코만 바꿈');
  ok(JSON.stringify(M.choose('curve', [hand[1], hand[2], hand[3]], [2, 3, 4], { first: true })) === '[2,3,4]', '멀리건 curve(선공): 2코 이하가 없으면 3코 이상 다 바꿈');
  ok(!M.choose('value', hand, [1, 2, 3, 4, 5]).includes(5), '동전은 안 바꿈');
  ok(M.POLICIES.includes(M.defaultPolicy()), `기본 멀리건: ${M.defaultPolicy()}`);
  const g1 = DD.duel('rule2', 'rule2', 6, { seed: 3, mullA: 'curve', hpA: 'armorUp' }); ok(g1.errors === 0 && g1.win + g1.lose + g1.draws + g1.stalled === 6, '멀리건·영웅 능력 고정으로 판이 돌아감');
  const st = DD.cardStats('rule2', 'rule2', 4, { seed: 1, pairs: true }); const pt = CV.buildPairs(st.pairs, st.tally, st.n);
  ok(Object.keys(st.pairs).length > 1000 && pt.total === Object.keys(st.pairs).length, `두 장 조합 세기 (${pt.total}개 조합)`);
  const deck = E.defaultDeckList(), col = D.Collection.all(), names = col.names().filter(n => !deck.includes(n));
  const fake = { pairs: { [[names[3], names[7]].sort().join('|')]: 0.08 } };
  const c = Opt.candidates(deck, col, CV.load(), { ...Opt.DEFAULTS, pairs: fake }, mulberry32(1), new Set()), pc = c.find(x => x.pair);
  ok(pc && !D.checkDeck(Opt.swapAt(deck, pc.out, pc.in), col), `시너지 큰 두 장 조합 후보 → 규칙에 맞는 덱 (${pc && pc.in.join(' + ')})`);
  Meta.record('u1', { name: '봇A', deck }); Meta.record('u2', { name: '봇B', deck }); Meta.record('u3', { name: '봇C', deck: Opt.swapAt(deck, c[0].out, c[0].in), heroPower: 'fireblast' });
  const mp = Meta.pick({ self: 'u3' }); ok(mp.length === 1 && ['봇A', '봇B'].includes(mp[0].name), `메타 덱: 내 것 빼고 같은 덱은 하나만 (${mp.map(m => m.name)})`);
  const ents = G.withMeta('default', Meta.pick({})); ok(Math.abs(ents.reduce((s, e) => s + e.weight, 0) - 1) < 1e-9 && ents.filter(e => e.deck).length === 2, `평가 상대에 메타 덱 ${ents.filter(e => e.deck).length}개 · 비중 합 1`);
  const scr = new G.Gauntlet('fast', { pilot: 'rule2', workers: 2 });
  const h = await HP.choose(deck, { screen: scr, confirm: scr, games: 4, pairs: 4 }); scr.close();
  ok(h.rows.length === HP.IDS.length && (h.heroPower === 'random' || HP.IDS.includes(h.heroPower)), `영웅 능력 고르기: 13개 다 둬 봄 → ${h.note}`);
  require('node:fs').rmSync(process.env.META_DECKS, { force: true });

  console.log('8) 경제 학습 환경 · 실제 결과 보정');
  const RL = require('../sim/econ_rl.js'), OT = require('../sim/odds_table.js'), GL = require('../bots/gamelog.js'), Cal = require('../sim/calibrate.js'), fs = require('node:fs');
  { const rng = mulberry32(7), st = RL.newState(0.75, { rng });
    ok(st.quests.length === 3 && !st.quests.some(q => q.id === 'adv1'), `하루 퀘스트 3개 · 모험 퀘스트는 바꿈 (${st.quests.map(q => q.id)})`);
    const g0 = st.gold; RL.step(st, 1, rng); RL.step(st, 1, rng); RL.step(st, 1, rng);
    ok(st.quests.some(q => q.done) || st.gold > g0, '판을 두면 퀘스트가 차고 골드를 받음');
    st.gold = 100000; let codexGold = 0; for (let i = 0; i < 30; i++) { const c0 = st.codexN, gg = st.gold; RL.step(st, RL.ACTIONS.findIndex(A => A.kind === 'bet' && A.ai === 'mid' && A.tier === 500 && A.frac === 0.1), rng); if (st.codexN > c0) codexGold++; }
    ok(st.codexN > 0 && codexGold > 0, `배팅에서 이긴 특성은 도감에 (${st.codexN}개)`);
    const s0 = st.s; for (let i = 0; i < 40; i++) { st.packT = -1; RL.step(st, 2, rng); } ok(st.dust > 0 && st.s > s0, `팩 → 가루 ${Math.round(st.dust)} · 덱 강도 ${s0.toFixed(2)} → ${st.s.toFixed(2)}`);
    const v1 = RL.newState(0.75, { v1: true, rng }); RL.step(v1, 1, rng); ok(!v1.quests.length && !v1.codexN, '예전 환경(v1)은 퀘스트·도감 없음'); }
  { const before = OT.winProb(0.8, 'mid', 2), raw = OT.winProbRaw(0.8, 'mid', 2);
    for (let i = 0; i < 200; i++) GL.record({ u: 't', kind: 'bet', ai: 'mid', n: 2, s: 0.8, r: i < 200 * (raw - 0.25) ? 1 : 0 });   // 실제는 예상보다 25%p 낮게
    for (let i = 0; i < 30; i++) GL.record({ u: 't', kind: 'ai', ai: 'mid', n: 0, s: null, r: 1 });                                 // 덱 강도 모르는 판은 안 씀
    const c = Cal.update(), after = OT.winProb(0.8, 'mid', 2);
    ok(c.mid['2'].games === 200 && c.mid['2'].bias < 0, `보정: 중급2 치트 2개 예상 ${(raw * 100).toFixed(0)}% · 실제 ${(c.mid['2'].real * 100).toFixed(0)}% → bias ${c.mid['2'].bias}`);
    ok(after < before - 0.1 && after > raw - 0.3, `보정 뒤 승률 ${(before * 100).toFixed(0)}% → ${(after * 100).toFixed(0)}%`);
    ok(Math.abs(OT.winProb(0.8, 'mid', 4) - OT.winProbRaw(0.8, 'mid', 4)) > 0.01, '판이 없는 칸은 같은 상대 전체 보정을 씀');
    ok(OT.strengthFromRaw(OT.winProbRaw(0.8, 'mid', 0)) === 0.8, '덱 강도 추정은 보정 전 표 기준');
    fs.rmSync(process.env.GAME_LOG, { force: true }); fs.rmSync(process.env.CALIBRATION, { force: true }); OT.resetCal(); }
})();

asyncPart.catch(e => { console.log('  실패 ' + e.stack); fail++; }).then(() => {
  console.log(fail ? `\n실패 ${fail}개` : '\n모두 통과');
  process.exit(fail ? 1 : 0);
});
