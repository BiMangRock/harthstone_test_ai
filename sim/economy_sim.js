'use strict';
// 경제 시뮬레이터: 서버 없이, 봇 여러 명이 새 계정(골드 100 · 스타터 카드 · 추천 덱)에서 시작해
//   판을 하고 → 골드를 벌고 → 팩을 까고/분해하고/제작하고 → 덱을 다시 짜고 → 배팅도 하는 과정을 돌린다.
//   봇의 판단은 실제 서버 봇과 같은 sim\brain.js. 판은 진짜 엔진으로 둔다.
//
// '덱이 좋아졌나'는 기준 시험으로 잰다: 일정 판마다 그 봇의 덱을 같은 상대·같은 시드로 bench 판 → 기준 승률 곡선.
//
// 사용: node sim\economy_sim.js [--bots=5] [--games=60] [--bench=100] [--benchEvery=15] [--fast] [--seed=1]
//   --personas=collector,saver,gambler,grinder,explorer   (기본: 이 순서로 돌아가며)
//   --fast : 덱 최적화·승률표를 가볍게 (시험용)
// 결과: out\economy_<시각>.json · out\economy_<시각>.html (차트·구매 기록)
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./env.js');
const { Pool } = require('./parallel.js');
const { Gauntlet } = require('./gauntlet.js');
const { mulberry32, gameSeed } = require('./rng.js');
const B = require('./brain.js');
const R = require('./rules.js');
const D = require('./deck_rules.js');
const Opt = require('./deck_opt.js');
const BetA = require('./bet_advisor.js');

const PILOT = 'rl_dqn_best', AI = 'rule2';

async function run(o) {
  const nBots = +(o.bots || 5), totalGames = +(o.games || 60), seed = +(o.seed || 1), fast = !!o.fast;
  const benchN = +(o.bench || (fast ? 60 : 120)), benchEvery = +(o.benchEvery || 15);
  const personas = (o.personas ? String(o.personas).split(',') : B.PERSONA_IDS);
  const rng = mulberry32(seed);
  const pool = new Pool(o.workers ? +o.workers : undefined);
  const screen = new Gauntlet('fast', { pilot: PILOT, pool }), confirm = new Gauntlet('default', { pilot: PILOT, pool });
  const bench = new Gauntlet('default', { pilot: PILOT, pool });
  const optBudget = fast ? { rounds: 1, candidates: 3, explore: 1, screenPairs: 12, confirmPairs: 40, zAccept: 1.3 } : {};
  const log = o.quiet ? () => {} : s => console.log(s);

  const bots = Array.from({ length: nBots }, (_, i) => {
    const persona = personas[i % personas.length];
    const st = B.newState({ rng: mulberry32(seed * 100 + i) });
    return { id: i, name: `${B.PERSONAS[persona].label}${i + 1}`, persona, st, rng: mulberry32(seed * 1000 + i), series: [], events: [], benchAt: -1 };
  });
  const ev = (b, kind, text) => { b.events.push({ g: b.st.games, kind, text, gold: b.st.gold }); log(`  [${b.name}] ${text}`); };
  const doBench = async b => {
    const r = await bench.evaluate(b.st.deck, benchN, { seed: 4242 });           // 모든 봇·모든 시점에 같은 시드 → 덱만 다르다
    b.series.push({ g: b.st.games, rate: r.rate, se: r.se, gold: b.st.gold, dust: b.st.dust, cards: b.st.collection.size(), packs: b.st.packs });
    b.benchAt = b.st.games;
  };
  const t0 = Date.now();
  log(`봇 ${nBots}명 · 각 ${totalGames}판 · 기준 시험 ${benchN}판/${benchEvery}판마다 · 일꾼 ${pool.n}개${fast ? ' · 가볍게' : ''}`);
  await Promise.all(bots.map(doBench));

  let step = 0;
  while (bots.some(b => b.st.games < totalGames)) {
    step++;
    // 1) 각 봇: 판 종류가 나올 때까지 상점·덱 정리 (판 사이의 할 일)
    const plans = [];
    for (const b of bots) {
      if (b.st.games >= totalGames) continue;
      let plan = null;
      for (let k = 0; k < 12 && !plan; k++) {
        const a = B.next(b.st, b.persona, b.rng);
        if (a.type === 'shop') applyShop(b, a.advice, ev);
        else if (a.type === 'optimize') {
          const before = b.st.deck;
          let start = before;
          const vd = Opt.valueDeck(b.st.collection);                          // 가치표 덱으로 크게 한 번 점프해 볼 만한가
          if (vd && D.deckKey(vd) !== D.deckKey(before)) {
            const c = await confirm.compare(vd, before, optBudget.confirmPairs || 160, { seed: gameSeed(seed, b.id * 7919 + b.st.games) });
            if (c.z >= (optBudget.zAccept || 1.64)) { start = vd; ev(b, 'deck', `가치표 덱으로 교체 (+${(c.diff * 100).toFixed(1)}%p, z=${c.z.toFixed(1)})`); }
          }
          const r = await Opt.optimize(start, { collection: b.st.collection, pilot: PILOT, screen, confirm, seed: seed * 31 + b.id * 101 + b.st.games, ...(fast ? { ...(a.opt || {}), ...optBudget } : { ...optBudget, ...(a.opt || {}) }) });   // 가볍게 모드에서는 예산이 성격 설정보다 우선
          const acc = r.history.filter(h => h.accepted).map(h => `${h.best.out}→${h.best.in}`);
          if (acc.length) ev(b, 'deck', `덱 수정 ${acc.join(', ')} (+${(r.gain * 100).toFixed(1)}%p)`);
          B.afterOptimize(b.st, r.deck);
          if (D.deckKey(r.deck) !== D.deckKey(before)) b.st.odds = null;
        } else if (a.type === 'odds') {
          b.st.odds = await BetA.estimateOdds(pool, { pilot: PILOT, deck: b.st.deck, ai: AI, games: fast ? 30 : 80, seed: seed + b.id });
          b.st.oddsKey = D.deckKey(b.st.deck);
        } else plan = a;
      }
      plans.push({ b, plan: plan || { type: 'ai' } });
    }
    // 2) 유저 대전끼리 짝짓기 (짝이 없으면 AI 대전)
    const pvp = plans.filter(p => p.plan.type === 'pvp');
    for (let i = pvp.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pvp[i], pvp[j]] = [pvp[j], pvp[i]]; }
    if (pvp.length % 2) pvp.pop().plan = { type: 'ai' };
    // 3) 이번 걸음의 판을 한꺼번에 (병렬)
    const jobs = [];
    for (let i = 0; i < pvp.length; i += 2) {
      const a = pvp[i], c = pvp[i + 1];
      jobs.push(pool.duel(PILOT, PILOT, 1, { deckA: a.b.st.deck, deckB: c.b.st.deck, seed: gameSeed(seed, step * 1000 + i) }).then(r => {
        const win = r.win ? 1 : r.lose ? 0 : 0.5;
        settle(a.b, 'pvp', win, win === 1 ? R.PVP.WIN_GOLD : 0, `유저 대전 vs ${c.b.name}`, ev);
        settle(c.b, 'pvp', 1 - win, win === 0 ? R.PVP.WIN_GOLD : 0, `유저 대전 vs ${a.b.name}`, ev);
      }));
    }
    for (const p of plans.filter(p => p.plan.type !== 'pvp')) {
      const b = p.b, pl = p.plan, s = gameSeed(seed, step * 1000 + 500 + b.id);
      if (pl.type === 'bet') {
        const hard = pl.ai === 'hard', n = hard ? R.hardCheatCount(pl.tier) : R.cheatCount(pl.tier), base = hard ? PILOT : AI, opp = n ? `${base}+c${n}` : base;
        b.st.gold -= pl.bet;
        jobs.push(pool.duel(PILOT, opp, 1, { deckA: b.st.deck, seed: s }).then(r => {
          const res = r.win ? 1 : r.lose ? 0 : 0.5, pay = R.betPayout(pl.bet, pl.tier, res);
          settle(b, 'bet', res, pay, `${hard ? '상급' : '중급2'} 배팅 ${pl.bet}골드 ${pl.tier}% → ${res === 1 ? '승' : res === 0 ? '패' : '무'} (${pl.reason})`, ev);
        }));
      } else {
        jobs.push(pool.duel(PILOT, AI, 1, { deckA: b.st.deck, seed: s }).then(r => {
          const res = r.win ? 1 : r.lose ? 0 : 0.5, pay = res === 1 ? Math.round(R.clampPool(b.st.pool)) : 0;
          if (res === 1) b.st.pool = R.clampPool(b.st.pool * R.ECON.POOL_UP); else if (res === 0) b.st.pool = R.clampPool(b.st.pool * R.ECON.POOL_DOWN);
          settle(b, 'ai', res, pay, `AI 대전`, ev, true);
        }));
      }
    }
    await Promise.all(jobs);
    for (const b of bots) if (b.st.games - b.benchAt >= benchEvery || (b.st.games >= totalGames && b.benchAt < b.st.games)) await doBench(b);
    if (!o.quiet) process.stdout.write(`걸음 ${step} · ${((Date.now() - t0) / 1000).toFixed(0)}초 · ` + bots.map(b => `${b.name} ${b.st.games}판 ${b.st.gold}G`).join(' | ') + '\n');
  }
  pool.close();
  return { bots: bots.map(b => ({ id: b.id, name: b.name, persona: b.persona, series: b.series, events: b.events,
    final: { gold: b.st.gold, dust: b.st.dust, games: b.st.games, wins: b.st.wins, packs: b.st.packs, crafted: b.st.crafted, cards: b.st.collection.size(), deck: b.st.deck } })),
    cfg: { nBots, totalGames, benchN, benchEvery, seed, fast, pilot: PILOT, ai: AI }, sec: (Date.now() - t0) / 1000, rules: R.fromServer };
}

function settle(b, kind, res, gold, text, ev, quiet) {
  B.afterGame(b.st, kind, res, gold);
  if (!quiet || res === 1) b.events.push({ g: b.st.games, kind, text: `${text} → ${res === 1 ? '승' : res === 0 ? '패' : '무'}${gold ? ` +${gold}G` : ''}`, gold: b.st.gold });
}
function applyShop(b, adv, ev) {
  const st = b.st;
  if (adv.action === 'disenchant') {
    for (const x of adv.analysis.extras) { st.collection.m.set(x.name, D.COPIES); st.dust += x.dust; }
    ev(b, 'shop', adv.reason);
  } else if (adv.action === 'craft') {
    const c = D.card(adv.card); st.dust -= R.PROGRESS.CRAFT[c.rarity]; B.gotCards(st, [adv.card]); st.crafted++;
    ev(b, 'shop', adv.reason);
  } else if (adv.action === 'pack') {
    const got = [];
    for (let i = 0; i < adv.count; i++) { const r = R.rollPack(b.rng, st.pity); st.pity = r.pity; got.push(...r.cards); }
    st.gold -= R.SHOP.PACK_PRICE * adv.count; st.packs += adv.count;
    const fresh = got.filter(c => st.collection.count(c.name) < D.COPIES);
    B.gotCards(st, got.map(c => c.name));
    const best = got.filter(c => c.rarity === '전설' || c.rarity === '특급').map(c => `${c.rarity} ${c.name}`);
    ev(b, 'shop', `${adv.reason} → 새 카드 ${fresh.length}장${best.length ? ` (${best.join(', ')})` : ''}`);
  }
}

// ---------------------------------------------------------------- HTML 보고서
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#8a5cf5', '#7a7a7a'];
const SERIES_DARK = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9b74f7', '#9c9c9c'];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function niceStep(span) { const raw = span / 5, k = Math.pow(10, Math.floor(Math.log10(raw || 1))); for (const m of [1, 2, 2.5, 5, 10]) if (m * k >= raw) return m * k; return 10 * k; }
function lineChart(id, title, unit, bots, pick, { yMin, yMax, fmt }) {
  const W = 720, H = 300, L = 52, Rr = 110, T = 26, Bm = 34;
  const xs = bots.flatMap(b => b.series.map(p => p.g)), xMax = Math.max(1, ...xs);
  const vals = bots.flatMap(b => b.series.map(pick));
  let lo = yMin ?? Math.min(...vals), hi = yMax ?? Math.max(...vals);
  const step = niceStep(hi - lo || 1); lo = Math.floor(lo / step) * step; hi = Math.max(lo + step, Math.ceil(hi / step) * step);
  const X = g => L + (g / xMax) * (W - L - Rr), Y = v => T + (1 - (v - lo) / (hi - lo)) * (H - T - Bm);
  const grid = [];
  for (let v = lo; v <= hi + 1e-9; v += step) grid.push(`<line x1="${L}" x2="${W - Rr}" y1="${Y(v)}" y2="${Y(v)}" class="grid"/><text x="${L - 6}" y="${Y(v) + 4}" class="tick" text-anchor="end">${fmt(v)}</text>`);
  for (let i = 0; i <= 4; i++) { const g = Math.round(xMax * i / 4); grid.push(`<text x="${X(g)}" y="${H - Bm + 18}" class="tick" text-anchor="middle">${g}</text>`); }
  // 끝 이름표: 겹치면 위아래로 벌린다 (최소 14px)
  const ends = bots.map((b, i) => { const p = b.series[b.series.length - 1]; return p ? { i, x: X(p.g), y: Y(pick(p)), name: b.name } : null; }).filter(Boolean).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 14) ends[k].y = ends[k - 1].y + 14;
  const labels = ends.map(e => `<text x="${e.x + 8}" y="${e.y + 4}" class="dl">${esc(e.name)}</text>`).join('');
  const lines = bots.map((b, i) => {
    const pts = b.series.map(p => [X(p.g), Y(pick(p)), p]);
    return `<g class="s s${i}"><polyline points="${pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ')}" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`
      + pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4" class="pt"/><circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="11" class="hit"><title>${esc(b.name)} · ${p[2].g}판: ${fmt(pick(p[2]))}</title></circle>`).join('') + '</g>';
  }).join('');
  return `<figure class="chart"><figcaption>${esc(title)}</figcaption><svg id="${id}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${grid.join('')}<text x="${(L + W - Rr) / 2}" y="${H - 4}" class="axis" text-anchor="middle">판 수</text><text x="${L - 6}" y="12" class="axis" text-anchor="end">${esc(unit)}</text>${lines}${labels}</svg></figure>`;
}

function report(res) {
  const bots = res.bots;
  const css = bots.map((b, i) => `.s${i} polyline{stroke:var(--c${i})} .s${i} .pt{fill:var(--c${i});stroke:var(--surface);stroke-width:2} .sw${i}{background:var(--c${i})}`).join('\n');
  const vars = (arr) => arr.map((c, i) => `--c${i}:${c};`).join('');
  const legend = bots.map((b, i) => `<span class="lg"><i class="sw sw${i}"></i>${esc(b.name)}</span>`).join('');
  const rows = bots.map((b, i) => {
    const s0 = b.series[0], s1 = b.series[b.series.length - 1], f = b.final;
    return `<tr><td><i class="sw sw${i}"></i>${esc(b.name)}</td><td>${(s0.rate * 100).toFixed(1)}%</td><td><b>${(s1.rate * 100).toFixed(1)}%</b></td><td>${((s1.rate - s0.rate) * 100 >= 0 ? '+' : '')}${((s1.rate - s0.rate) * 100).toFixed(1)}%p</td><td>${f.games}</td><td>${(f.wins / Math.max(1, f.games) * 100).toFixed(0)}%</td><td>${f.gold}</td><td>${f.packs}</td><td>${f.crafted}</td><td>${f.cards}</td></tr>`;
  }).join('');
  const logs = bots.map((b, i) => `<details><summary><i class="sw sw${i}"></i>${esc(b.name)} — 결정 기록 ${b.events.length}개</summary><ol>${b.events.filter(e => e.kind !== 'ai').slice(-60).map(e => `<li><span class="g">${e.g}판 · ${e.gold}G</span> ${esc(e.text)}</li>`).join('')}</ol></details>`).join('');
  const table = bots.map(b => b.series.map(p => `<tr><td>${esc(b.name)}</td><td>${p.g}</td><td>${(p.rate * 100).toFixed(1)}%</td><td>±${(p.se * 196).toFixed(1)}</td><td>${p.gold}</td><td>${p.cards}</td></tr>`).join('')).join('');
  const c = res.cfg;
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>경제 시뮬레이션</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{--surface:#ffffff;--text:#1f1f1f;--muted:#6b6b6b;--grid:#e6e6e6;${vars(SERIES)}}
@media (prefers-color-scheme:dark){:root{--surface:#191919;--text:#efefef;--muted:#9c9c9c;--grid:#2e2e2e;${vars(SERIES_DARK)}}}
body{margin:0;background:var(--surface);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Malgun Gothic",sans-serif}
main{max-width:980px;margin:0 auto;padding:24px}h1{font-size:22px;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 20px}
.chart{margin:0 0 28px}.chart figcaption{font-weight:600;margin-bottom:6px}svg{width:100%;height:auto;overflow:visible}
.grid{stroke:var(--grid);stroke-width:1}.tick,.axis{fill:var(--muted);font-size:11px}.dl{fill:var(--text);font-size:12px}
.hit{fill:transparent;cursor:default}.s .hit:hover+*{}.s:hover polyline{stroke-width:3}
${css}
.legend{display:flex;flex-wrap:wrap;gap:14px;margin:0 0 10px}.lg{display:inline-flex;align-items:center;gap:6px;color:var(--text)}
.sw{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:6px;vertical-align:middle}
table{border-collapse:collapse;width:100%;margin:8px 0 24px;font-size:13px}th,td{text-align:right;padding:6px 8px;border-bottom:1px solid var(--grid)}th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:500}
details{margin:6px 0}summary{cursor:pointer}ol{font-size:13px;color:var(--text)}.g{color:var(--muted);font-variant-numeric:tabular-nums}
</style></head><body><main>
<h1>경제 시뮬레이션: 카드를 모으면 덱이 강해지나</h1>
<p class="sub">봇 ${c.nBots}명 · 각 ${c.totalGames}판 · 새 계정(골드 100, 스타터 카드, 추천 덱)에서 시작 · 덱을 두는 봇 ${esc(c.pilot)} · ${res.sec.toFixed(0)}초.
기준 승률 = 같은 상대 묶음·같은 시드로 ${c.benchN}판 (덱만 다름) · ±는 95% 오차.</p>
<div class="legend">${legend}</div>
${lineChart('bench', '기준 승률 (덱의 실력, 무작위 덱 상대들)', '승률', bots, p => p.rate, { yMin: 0, yMax: 1, fmt: v => (v * 100).toFixed(0) + '%' })}
${lineChart('gold', '보유 골드', '골드', bots, p => p.gold, { yMin: 0, fmt: v => Math.round(v) })}
<h2>요약</h2>
<table><thead><tr><th>봇</th><th>시작 기준 승률</th><th>마지막</th><th>변화</th><th>판</th><th>실전 승률</th><th>골드</th><th>팩</th><th>제작</th><th>카드</th></tr></thead><tbody>${rows}</tbody></table>
<h2>결정 기록 (상점·덱·배팅·유저 대전)</h2>${logs}
<details><summary>기준 시험 표 (차트의 숫자)</summary><table><thead><tr><th>봇</th><th>판</th><th>기준 승률</th><th>오차</th><th>골드</th><th>카드</th></tr></thead><tbody>${table}</tbody></table></details>
</main></body></html>`;
}

module.exports = { run, report };

if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  run(o).then(res => {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13), dir = path.join(ROOT, 'out');
    fs.mkdirSync(dir, { recursive: true });
    const jf = path.join(dir, `economy_${stamp}.json`), hf = path.join(dir, `economy_${stamp}.html`);
    fs.writeFileSync(jf, JSON.stringify(res, null, 1)); fs.writeFileSync(hf, report(res));
    console.log(`\n저장: ${hf}`);
    for (const b of res.bots) { const a = b.series[0], z = b.series[b.series.length - 1]; console.log(`  ${b.name}: 기준 승률 ${(a.rate * 100).toFixed(1)}% → ${(z.rate * 100).toFixed(1)}% · 골드 ${b.final.gold} · 팩 ${b.final.packs} · 카드 ${b.final.cards}`); }
  }).catch(e => { console.error('오류:', e.stack || e.message); process.exit(1); });
}
