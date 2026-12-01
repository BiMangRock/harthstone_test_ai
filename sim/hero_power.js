'use strict';
// 덱마다 영웅 능력 고르기.
//   1) 걸러내기: 영웅 능력 13개를 모두 같은 판(같은 시드)으로 둬 보고 승률 순위를 낸다 (공통 난수 → 능력끼리 공정 비교)
//   2) 확인: 1등을 지금 쓰는 능력(없으면 '판마다 무작위')과 새 시드로 쌍 비교해서 z ≥ 기준일 때만 바꾼다
// 사용 (명령줄): node sim\hero_power.js [덱=default|파일] [--games=60] [--pairs=200]
const { E } = require('./env.js');

const IDS = E.HERO_POWER_IDS;
const info = id => (id && E.HERO_POWERS[id] ? `${E.HERO_POWERS[id].icon} ${E.HERO_POWERS[id].name}` : '🎲 무작위');

// screen, confirm: Gauntlet. current: 지금 쓰는 능력 id (없으면 'random')
async function choose(deck, { screen, confirm, games = 24, pairs = 60, zAccept = 1.64, seed = 7, current = 'random', mullA, log = () => {} } = {}) {
  const m = mullA ? { mullA } : {};
  const rows = await Promise.all(IDS.map(async id => ({ id, ...(await screen.evaluate(deck, games, { seed, hpA: id, ...m })) })));
  rows.sort((a, b) => b.rate - a.rate);
  log(`영웅 능력 걸러내기 (${games}판씩): ` + rows.slice(0, 4).map(r => `${info(r.id)} ${(r.rate * 100).toFixed(0)}%`).join(' · ') + ' …');
  const best = rows[0];
  const cur = E.HERO_POWERS[current] ? current : 'random';
  if (best.id === cur) return { heroPower: cur, changed: false, rows, note: `영웅 능력 ${info(cur)} 유지 (걸러내기 1등)` };
  const c = await confirm.compare(deck, deck, pairs, { seed: seed * 31 + 5, hpX: best.id, hpY: cur === 'random' ? undefined : cur, ...m });
  const ok = c.z >= zAccept;
  log(`  확인 ${pairs}쌍: ${info(best.id)} vs ${info(cur)} ${(c.diff * 100).toFixed(1)}%p (z=${c.z.toFixed(2)}) → ${ok ? '바꿈' : '유지'}`);
  return { heroPower: ok ? best.id : cur, changed: ok, rows, confirm: { diff: c.diff, se: c.se, z: c.z },
    note: ok ? `영웅 능력 ${info(cur)} → ${info(best.id)} (+${(c.diff * 100).toFixed(1)}%p)` : `영웅 능력 ${info(cur)} 유지 (${info(best.id)} 는 확인에서 ${(c.diff * 100).toFixed(1)}%p)` };
}

module.exports = { choose, info, IDS };

if (require.main === module) {
  const fs = require('node:fs');
  const argv = process.argv.slice(2), pos = argv.filter(a => !a.startsWith('--'));
  const o = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const { Gauntlet } = require('./gauntlet.js');
  const spec = pos[0] || 'default';
  const deck = spec === 'default' ? E.defaultDeckList() : (j => Array.isArray(j) ? j : j.cards)(JSON.parse(fs.readFileSync(spec, 'utf8')));
  (async () => {
    const screen = new Gauntlet('fast'), confirm = new Gauntlet('default', { pool: screen.pool }), t0 = Date.now();
    const r = await choose(deck, { screen, confirm, games: +(o.games || 60), pairs: +(o.pairs || 200), log: s => console.log(s) });
    screen.close();
    console.log('\n영웅 능력별 승률 (걸러내기):'); r.rows.forEach(x => console.log(`  ${(x.rate * 100).toFixed(1).padStart(5)}%  ${info(x.id)}`));
    console.log(`\n→ ${r.note} · ${((Date.now() - t0) / 1000).toFixed(0)}초`);
  })().catch(e => { console.error('오류:', e.message); process.exit(1); });
}
