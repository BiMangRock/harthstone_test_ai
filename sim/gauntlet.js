'use strict';
// 평가 상대 묶음 (gauntlet). 덱 하나를 여러 상대와 비율대로 붙여 '종합 승률'을 낸다.
// 한 상대만 보고 덱을 고르면 그 상대에게만 강한 덱이 나오므로 항상 여러 상대를 섞는다.
//
// 항목: { opp: '봇 이름(+c치트수)', deck: null(판마다 무작위 덱) | 이름 배열(고정 덱), hp: 상대 영웅 능력(없으면 무작위), weight, label }
// 판 수는 weight 비율로 나눈다. 항목마다 시드가 달라서 서로 다른 판이 된다.
const { Pool } = require('./parallel.js');
const { pct, fmtCI } = require('./duel_deck.js');
const { gameSeed } = require('./rng.js');

const PILOT = 'rl_dqn_best';
// 한글은 터미널에서 두 칸이라 padEnd 로는 줄이 안 맞는다
const width = t => [...String(t)].reduce((w, ch) => w + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7a3\uff00-\uffef]/.test(ch) ? 2 : 1), 0);
const padW = (t, n) => String(t) + ' '.repeat(Math.max(0, n - width(t)));   // 덱을 실제로 둘 봇

// 기본 상대 묶음. 다른 봇들이 실제로 쓰는 덱(메타 덱)은 withMeta() 로 덧붙인다 (sim\meta.js).
const PRESETS = {
  default: [
    { label: 'DQN·무작위덱',     opp: 'rl_dqn_best',       deck: null, weight: 0.35 },
    { label: 'DQN치트·무작위덱', opp: 'rl_dqn_cheat_best', deck: null, weight: 0.15 },
    { label: '규칙봇·무작위덱',  opp: 'rule2',             deck: null, weight: 0.30 },
    { label: '규칙봇+치트2',     opp: 'rule2+c2',          deck: null, weight: 0.20 },
  ],
  // 빠른 1차 걸러내기용 (규칙봇은 RL 봇보다 몇 배 빠르다)
  fast: [
    { label: '규칙봇·무작위덱', opp: 'rule2',    deck: null, weight: 0.7 },
    { label: '규칙봇+치트2',    opp: 'rule2+c2', deck: null, weight: 0.3 },
  ],
};

// 큰 나머지 방식으로 판 수 배분 (합이 정확히 games)
function allocate(entries, games) {
  const tw = entries.reduce((s, e) => s + e.weight, 0);
  const raw = entries.map(e => (games * e.weight) / tw), out = raw.map(Math.floor);
  let left = games - out.reduce((a, b) => a + b, 0);
  raw.map((r, i) => [r - out[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0) { out[i]++; left--; } });
  return out;
}
const entrySeed = (seed, i) => gameSeed(seed ^ 0x5bd1e995, i);

class Gauntlet {
  constructor(entries = 'default', { pilot = PILOT, workers, pool } = {}) {
    this.entries = typeof entries === 'string' ? PRESETS[entries] : entries;
    if (!this.entries) throw new Error('없는 상대 묶음: ' + entries);
    this.pilot = pilot;
    this.pool = pool || new Pool(workers); this.ownPool = !pool;
  }
  close() { if (this.ownPool) this.pool.close(); }

  // 덱 하나의 종합 승률. 반환: { rate, se, ci:[하한,상한], per:[항목별] }
  // extra: { hpA, mullA } 처럼 내 쪽 설정을 그대로 넘긴다
  async evaluate(deck, games, { seed = 1, ...extra } = {}) {
    const alloc = allocate(this.entries, games);
    const per = await Promise.all(this.entries.map((e, i) => alloc[i] ? this.pool.duel(this.pilot, e.opp, alloc[i], { ...extra, deckA: deck, deckB: e.deck, hpB: e.hp, seed: entrySeed(seed, i) }) : null));
    return combine(this.entries, per, p => p.rate, p => { const n = p.win + p.lose + p.draws; return n ? Math.sqrt(p.rate * (1 - p.rate) / n) : NaN; });
  }

  // 두 덱 쌍 비교 (같은 판에서 X 와 Y). 반환: { diff, se, z, rateX, rateY, per }  diff>0 이면 X 가 좋음
  //  extra: { hpX, hpY, mullX, mullY, hpA, mullA } — 같은 덱으로 영웅 능력·멀리건만 바꿔 비교할 때도 쓴다
  async compare(deckX, deckY, games, { seed = 1, ...extra } = {}) {
    const alloc = allocate(this.entries, games);
    const per = await Promise.all(this.entries.map((e, i) => alloc[i] ? this.pool.paired(this.pilot, e.opp, deckX, deckY, alloc[i], { ...extra, deckB: e.deck, hpB: e.hp, seed: entrySeed(seed, i) }) : null));
    const c = combine(this.entries, per, p => p.diff, p => p.se);
    const tw = this.entries.reduce((s, e, i) => s + (per[i] && per[i].n ? e.weight : 0), 0);
    const wavg = f => this.entries.reduce((s, e, i) => s + (per[i] && per[i].n ? e.weight * f(per[i]) : 0), 0) / tw;
    return { diff: c.rate, se: c.se, z: c.se > 0 ? c.rate / c.se : 0, rateX: wavg(p => p.rateX), rateY: wavg(p => p.rateY), per: c.per };
  }
}

// 항목별 값을 weight 로 가중평균. se 는 √Σ(w²·se²)
function combine(entries, per, val, se) {
  let tw = 0, s = 0, v = 0;
  const rows = entries.map((e, i) => {
    const p = per[i]; if (!p) return null;
    const x = val(p), sx = se(p); if (!Number.isFinite(x)) return { ...e, result: p };
    tw += e.weight; s += e.weight * x; v += e.weight * e.weight * (sx * sx);
    return { label: e.label, opp: e.opp, weight: e.weight, value: x, se: sx, result: p };
  }).filter(Boolean);
  const rate = s / tw, sev = Math.sqrt(v) / tw;
  return { rate, se: sev, ci: [rate - 1.96 * sev, rate + 1.96 * sev], per: rows };
}

function report(ev, title = '') {
  const lines = [];
  if (title) lines.push(title);
  lines.push(`  종합 승률 ${pct(ev.rate)}  (95% ${fmtCI(ev.ci)})`);
  for (const r of ev.per) {
    const p = r.result, n = p.win + p.lose + p.draws;
    lines.push(`    ${padW(r.label || r.opp, 18)} ${pct(r.value).padStart(6)}  ${String(n).padStart(4)}판  ${fmtCI(p.ci)}${p.stalled ? `  멈춤 ${p.stalled}` : ''}${p.errors ? `  오류 ${p.errors} ${p.errorInfo[0]}` : ''}`);
  }
  return lines.join('\n');
}
function reportCompare(c, nameX = 'X', nameY = 'Y') {
  const lines = [`  ${nameX} ${pct(c.rateX)}  vs  ${nameY} ${pct(c.rateY)}   차이 ${(c.diff * 100).toFixed(1)}%p ± ${(c.se * 196).toFixed(1)}  (z=${c.z.toFixed(2)}${Math.abs(c.z) >= 2 ? ', 의미 있음' : ', 아직 구분 안 됨'})`];
  for (const r of c.per) lines.push(`    ${padW(r.label || r.opp, 18)} 차이 ${(r.value * 100).toFixed(1).padStart(5)}%p ± ${(r.se * 196).toFixed(1)}  (${r.result.n}쌍)`);
  return lines.join('\n');
}

// 기본 묶음에 메타 덱(다른 봇들이 지금 쓰는 덱)을 덧붙인 항목. share = 메타 덱 전체가 차지할 비중
function withMeta(base, metaDecks, { share = 0.3, pilot = PILOT } = {}) {
  const b = typeof base === 'string' ? PRESETS[base] : base;
  if (!metaDecks || !metaDecks.length) return b;
  const tw = b.reduce((s, e) => s + e.weight, 0);
  return [...b.map(e => ({ ...e, weight: e.weight / tw * (1 - share) })),
    ...metaDecks.map(m => ({ label: `메타·${m.name}`.slice(0, 16), opp: pilot, deck: m.deck, hp: m.heroPower || undefined, weight: share / metaDecks.length }))];
}

module.exports = { Gauntlet, PRESETS, PILOT, allocate, report, reportCompare, withMeta };
