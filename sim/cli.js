'use strict';
// 1단계 도구 모음 (card_bots 폴더에서 실행)
//   node sim\cli.js bots                                 쓸 수 있는 봇 목록
//   node sim\cli.js deck [--seed=7] [--out=decks\a.json] 무작위 덱 하나 만들기 (--collection=파일 이면 가진 카드 안에서)
//   node sim\cli.js eval <덱> [--games=400]              덱 하나의 종합 승률 (상대 묶음 기준)
//   node sim\cli.js compare <덱X> <덱Y> [--games=400]    두 덱 쌍 비교
// 덱 자리에는: 파일 경로(.json: 이름 배열 또는 {cards:[...]}) / default(엔진 추천 덱) / random:<시드>
// 공통 옵션: --gauntlet=default|fast  --pilot=rl_dqn_best  --seed=1  --workers=N
const fs = require('node:fs');
const path = require('node:path');
const { E, rlBots } = require('./env.js');
const { mulberry32 } = require('./rng.js');
const R = require('./deck_rules.js');
const { Gauntlet, PILOT, report, reportCompare } = require('./gauntlet.js');

const argv = process.argv.slice(2);
const opt = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
const pos = argv.filter(a => !a.startsWith('--'));
const cmd = pos.shift();

function loadCollection(file) { return file ? R.Collection.fromJSON(JSON.parse(fs.readFileSync(file, 'utf8'))) : null; }
function loadDeck(spec) {
  if (!spec) throw new Error('덱을 지정하세요 (파일 / default / random:<시드>)');
  if (spec === 'default') return { name: '추천 덱', cards: R.assertDeck(E.defaultDeckList()) };
  if (spec.startsWith('random')) { const s = +(spec.split(':')[1] || 1); return { name: `무작위 덱#${s}`, cards: R.randomDeck(mulberry32(s)) }; }
  const j = JSON.parse(fs.readFileSync(spec, 'utf8'));
  const cards = Array.isArray(j) ? j : j.cards;
  return { name: (!Array.isArray(j) && j.name) || path.basename(spec, '.json'), cards: R.assertDeck(cards, null, spec) };
}
function showDeck(d) {
  const s = R.summary(d.cards), cnt = R.countOf(d.cards);
  const list = [...cnt].sort((a, b) => R.card(a[0]).cost - R.card(b[0]).cost).map(([n, k]) => `${R.card(n).cost} ${n}${k > 1 ? ' ×' + k : ''}`);
  console.log(`[${d.name}] 하수인 ${s.minions} · 주문 ${s.spells} · 평균 비용 ${s.avgCost} · 곡선 ${JSON.stringify(s.curve)}`);
  console.log('  ' + list.join(', '));
}
const sec = t0 => ((Date.now() - t0) / 1000).toFixed(1) + '초';

(async () => {
  const games = +(opt.games || 400), seed = +(opt.seed || 1);
  const mk = () => new Gauntlet(opt.gauntlet || 'default', { pilot: opt.pilot || PILOT, workers: opt.workers ? +opt.workers : undefined });

  if (cmd === 'bots') {
    console.log('RL 봇:', rlBots.join(', ') || '(없음 — models 폴더 확인)');
    console.log('규칙 봇:', Object.keys(E.BotPlayers).filter(n => !rlBots.includes(n)).join(', '));
    console.log('치트 상대: 이름 뒤에 +c2 ~ +c5 (예: rule2+c3)');
  } else if (cmd === 'deck') {
    const d = { name: `무작위 덱#${seed}`, cards: R.randomDeck(mulberry32(seed), loadCollection(opt.collection)) };
    showDeck(d);
    if (opt.out) { fs.mkdirSync(path.dirname(opt.out), { recursive: true }); fs.writeFileSync(opt.out, JSON.stringify(d, null, 1), 'utf8'); console.log('저장:', opt.out); }
  } else if (cmd === 'eval') {
    const d = loadDeck(pos[0]); showDeck(d);
    const g = mk(), t0 = Date.now();
    console.log(`\n${g.pilot} 가 이 덱으로 ${games}판 (일꾼 ${g.pool.n}개)`);
    const ev = await g.evaluate(d.cards, games, { seed });
    console.log(report(ev) + `\n  (${sec(t0)})`); g.close();
  } else if (cmd === 'compare') {
    const x = loadDeck(pos[0]), y = loadDeck(pos[1]); showDeck(x); showDeck(y);
    const g = mk(), t0 = Date.now();
    console.log(`\n${g.pilot} 로 두 덱 쌍 비교 ${games}쌍 (= ${games * 2}판, 일꾼 ${g.pool.n}개)`);
    const c = await g.compare(x.cards, y.cards, games, { seed });
    console.log(reportCompare(c, x.name, y.name) + `\n  (${sec(t0)})`); g.close();
  } else {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 8).map(l => l.replace(/^\/\/ ?/, '')).join('\n'));
  }
})().catch(e => { console.error('오류:', e.message); process.exit(1); });
