'use strict';
// econ_rl.js 결과 보고서 (HTML 한 장): 성격별 최종 골드 비교 막대 · 학습 곡선 · 학습형이 고른 행동
// 큰 수를 읽기 쉽게: 1234 → 1,234 · 5.2만 · 3.1억 · 7.4조 · 그 이상은 10^n
function kfmt(x) {
  x = Math.round(x); const a = Math.abs(x);
  if (a < 1e4) return x.toLocaleString('ko-KR');
  for (const [v, u] of [[1e16, '경'], [1e12, '조'], [1e8, '억'], [1e4, '만']]) if (a >= v && a < v * 1e4) return (x / v).toFixed(1).replace(/\.0$/, '') + u;
  return '10^' + Math.log10(a).toFixed(1);
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function bars(rows) {                                                 // 로그 눈금 (골드가 곱으로 불어나서 일반 눈금으로는 비교가 안 됨)
  const W = 720, rowH = 34, L = 130, R = 96, H = rows.length * rowH + 30, lg = v => Math.log10(Math.max(1, v));
  const max = Math.max(...rows.map(([, , r]) => lg(r.p90))) + 0.3, X = v => L + (lg(v) / max) * (W - L - R);
  const grid = []; for (let e = 0; e <= max; e += Math.max(1, Math.ceil(max / 8))) grid.push(`<line class="grid" x1="${X(10 ** e)}" x2="${X(10 ** e)}" y1="4" y2="${H - 22}"/><text class="tick" x="${X(10 ** e)}" y="${H - 6}" text-anchor="middle">${kfmt(10 ** e)}</text>`);
  const b = rows.map(([id, name, r], i) => {
    const y = 8 + i * rowH, best = i === 0;
    return `<g><text class="lab" x="${L - 8}" y="${y + 17}" text-anchor="end">${esc(name)}</text>`
      + `<line class="rng" x1="${X(r.p10)}" x2="${X(r.p90)}" y1="${y + 12}" y2="${y + 12}"/>`
      + `<rect class="bar${best ? ' best' : ''}" x="${L}" y="${y + 4}" width="${Math.max(2, X(r.median) - L)}" height="16" rx="4"><title>${esc(name)}: 중앙값 ${kfmt(r.median)} · 기하평균 ${kfmt(r.geo)} · 하위10% ${kfmt(r.p10)} · 상위10% ${kfmt(r.p90)} · 파산 ${(r.bust * 100).toFixed(0)}%</title></rect>`
      + `<text class="val" x="${Math.max(X(r.median), X(r.p90)) + 6}" y="${y + 17}">${kfmt(r.median)}</text></g>`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="성격별 최종 골드 (로그 눈금)">${grid.join('')}${b}</svg>`;
}
function curve(pts) {
  const W = 720, H = 220, L = 52, R = 16, T = 12, B = 30;
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), xM = Math.max(1, ...xs), yM = Math.max(...ys) * 1.1 || 1;
  const X = x => L + (x / xM) * (W - L - R), Y = y => T + (1 - y / yM) * (H - T - B);
  let g = ''; for (let i = 0; i <= 4; i++) { const v = yM * i / 4; g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text class="tick" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${kfmt(10 ** v)}</text>`; }
  g += `<text class="tick" x="${L}" y="${H - 8}">0</text><text class="tick" x="${W - R}" y="${H - 8}" text-anchor="end">${xM}판 학습</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="학습 곡선">${g}<polyline class="ln" points="${pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}"/></svg>`;
}
function report({ rows, curve: cv, T, episodes, use, at, odds }) {
  const A = require('./econ_rl.js').ACTIONS, tot = use.reduce((a, b) => a + b, 0) || 1;
  const top = use.map((n, i) => [n, A[i].label]).filter(x => x[0]).sort((a, b) => b[0] - a[0]).slice(0, 10);
  const tbl = rows.map(([, n, r]) => `<tr><td>${esc(n)}</td><td>${kfmt(r.median)}</td><td>${kfmt(r.geo)}</td><td>${kfmt(r.p10)}</td><td>${kfmt(r.p90)}</td><td>${r.packs.toFixed(1)}</td><td>${(r.bust * 100).toFixed(0)}%</td></tr>`).join('');
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>돈 버는 전략 강화학습</title><style>
:root{--surface:#fff;--text:#1f1f1f;--muted:#6b6b6b;--grid:#e6e6e6;--s1:#257de0;--s2:#9db8d9}
@media (prefers-color-scheme:dark){:root{--surface:#191919;--text:#efefef;--muted:#9c9c9c;--grid:#2e2e2e;--s1:#338ced;--s2:#3c5674}}
body{margin:0;background:var(--surface);color:var(--text);font:14px/1.5 system-ui,"Malgun Gothic",sans-serif}main{max-width:900px;margin:0 auto;padding:24px}
h1{font-size:21px;margin:0 0 4px}h2{font-size:15px;margin:26px 0 8px}.sub{color:var(--muted)}svg{width:100%;height:auto;overflow:visible}
.grid{stroke:var(--grid)}.tick{fill:var(--muted);font-size:11px}.lab{fill:var(--text);font-size:12.5px}.val{fill:var(--text);font-size:12px}
.bar{fill:var(--s2)}.bar.best{fill:var(--s1)}.rng{stroke:var(--muted);stroke-width:1.5}.ln{fill:none;stroke:var(--s1);stroke-width:2}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:5px 8px;border-bottom:1px solid var(--grid);text-align:right}th:first-child,td:first-child{text-align:left}th{color:var(--muted);font-weight:500}
li{margin:2px 0}</style></head><body><main>
<h1>돈 버는 전략 강화학습</h1>
<p class="sub">새 계정(골드 ${100})에서 ${T}판 동안 무엇을 할지 고르는 문제. Q러닝 ${episodes}판 학습 · 각 전략 3000번 시험 평균 · ${odds ? '실제로 잰 승률표 사용' : '⚠ 대략적인 승률 사용'} · ${esc(at)}</p>
<h2>${T}판 뒤 보유 골드 — 로그 눈금 (막대 = 중앙값, 가는 선 = 하위 10% ~ 상위 10%)</h2>${bars(rows)}
<table><thead><tr><th>전략</th><th>중앙값</th><th>기하평균</th><th>하위 10%</th><th>상위 10%</th><th>깐 팩</th><th>파산(10골드 미만)</th></tr></thead><tbody>${tbl}</tbody></table>
<h2>학습형이 고른 행동</h2><ol>${top.map(([n, l]) => `<li>${esc(l)} — ${(n / tot * 100).toFixed(1)}%</li>`).join('')}</ol>
<h2>학습 곡선 (학습 중 최종 골드의 평균 자릿수, 탐색 포함)</h2>${curve(cv)}
<h2>⚠ 게임 밸런스 메모</h2><p>학습 봇은 중급2를 약 80~90% 이기므로 배팅 150% 의 기대 수익이 한 판에 +100% 를 넘습니다. 배팅 한도가 '보유 골드 100%' 라서 골드가 곱으로 불어나 120판 만에 천문학적인 숫자가 됩니다. 사람 유저에게는 이렇게까지 유리하지 않겠지만, 봇이 경제를 망가뜨리지 않게 하려면 <b>배팅 한도(예: 한 판 최대 금액)</b>나 <b>하루 배팅 횟수 제한</b>을 서버에 두는 것을 권합니다.</p>
<p class="sub">빠른 환경은 미리 잰 승률표로 결과를 뽑습니다. 실제 판과 차이가 있을 수 있으니, 학습형 봇을 실제 서버에서 돌려 결과를 비교하세요.</p>
</main></body></html>`;
}
module.exports = { report, kfmt };
