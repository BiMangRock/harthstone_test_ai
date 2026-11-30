'use strict';
// 학습된 v3 모델(JSON)을 읽어 E.BotPlayers 에 'rl_<폴더>' / 'rl_<폴더>_best' 봇으로 등록한다.
//   models\<폴더>\model.json (최신) / best.json (평가 최고)
// 모델 종류 두 가지 (JSON 의 "kind"):
//   deep   : 신경망 Q / 정책 (DQN, Deep SARSA, PPO)  — train\common.py 의 QNet3 와 같은 계산
//   linear : 선형 함수 근사 Q (몬테카를로, SARSA, Q-러닝) — train\common.py 의 LinearQ 와 같은 계산
// 사용: const { register } = require('./rl_bot.js'); register(E);
const fs = require('node:fs');
const path = require('node:path');
const { makeFeaturizer, expandLegal } = require('./features3.js');

function linear(x, W, b, outDim, inDim) {
  const y = new Float64Array(outDim);
  for (let o = 0; o < outDim; o++) {
    let s = b ? b[o] : 0; const base = o * inDim;
    for (let i = 0; i < inDim; i++) s += W[base + i] * x[i];
    y[o] = s;
  }
  return y;
}
const relu = a => { for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0; return a; };

// ---------------------------------------------------------------- 신경망 (QNet3)
function deepScorer(j) {
  const T = j.tensors, m = j.meta;
  const { D, S, A, Q, H, NE, EE } = j.dims;
  const F = m.F, G = m.G, nT = m.nTypes, nK = m.nTk, nP = m.nPos;
  const AIN = nT + nK + nP + 4 * D;
  function encodeEnt(nm, ef, x, off) {
    const inp = new Float64Array(F + NE + EE);
    for (let i = 0; i < F; i++) inp[i] = x[off + i];
    const a = T['name_emb.weight'], b = T['eff_emb.weight'];
    for (let i = 0; i < NE; i++) inp[F + i] = a[nm * NE + i];
    for (let i = 0; i < EE; i++) inp[F + NE + i] = b[ef * EE + i];
    const h = relu(linear(inp, T['ent1.weight'], T['ent1.bias'], D, F + NE + EE));
    return relu(linear(h, T['ent2.weight'], T['ent2.bias'], D, D));
  }
  return function scores(o) {
    const n = o.nm.length, enc = [];
    for (let i = 0; i < n; i++) enc.push(encodeEnt(o.nm[i], o.ef[i], o.x, i * F));
    const pools = [new Float64Array(D), new Float64Array(D), new Float64Array(D)];
    for (let i = 0; i < n; i++) { const g = o.grp[i]; if (g >= 0 && g < 3) for (let d = 0; d < D; d++) pools[g][d] += enc[i][d] / 5; }
    const sin = new Float64Array(G + 3 * D);
    for (let i = 0; i < G; i++) sin[i] = o.g[i];
    for (let g = 0; g < 3; g++) for (let d = 0; d < D; d++) sin[G + g * D + d] = pools[g][d];
    const s = relu(linear(relu(linear(sin, T['st1.weight'], T['st1.bias'], H, G + 3 * D)), T['st2.weight'], T['st2.bias'], S, H));
    const out = [];
    for (let k = 0; k < o.at.length; k++) {
      const ain = new Float64Array(AIN);
      ain[o.at[k]] = 1; ain[nT + o.tk[k]] = 1; ain[nT + nK + o.pos[k]] = 1;
      const base = nT + nK + nP;
      const put = (idx, slot) => { if (idx >= 0) for (let d = 0; d < D; d++) ain[base + slot * D + d] = enc[idx][d]; };
      put(o.src[k], 0); put(o.tgt[k], 1); put(o.lft[k], 2); put(o.rgt[k], 3);
      const a = relu(linear(ain, T['act1.weight'], T['act1.bias'], A, AIN));
      const qin = new Float64Array(S + A); qin.set(s, 0); qin.set(a, S);
      const q = relu(linear(qin, T['q1.weight'], T['q1.bias'], Q, S + A));
      out.push(linear(q, T['q2.weight'], T['q2.bias'], 1, Q)[0]);
    }
    return out;
  };
}

// ---------------------------------------------------------------- 선형 (LinearQ) — common.py 의 LinearQ.phi 와 같은 순서
const SMALL_IDX = [0, 16, 2, 3, 27, 12, 25];   // 전역 특징 중 상호작용에 쓰는 7칸 (+ 상수 1)
function linearScorer(j) {
  const T = j.tensors, m = j.meta;
  const F = m.F, F0 = m.F0, G = m.G, nT = m.nTypes, nK = m.nTk, nP = m.nPos;
  const DS = G + 3 * F0 + 1, DSS = SMALL_IDX.length + 1;
  const wA = T['wA'], wB = T['wB'], wC = T['wC'], wD = T['wD'], wE = T['wE'], wG = T['wG'], wH = T['wH'];
  const eS = T['emb_src.weight'], eT = T['emb_tgt.weight'], eE = T['emb_eff.weight'];
  const bias = T['bias'][0];
  return function scores(o) {
    const n = o.nm.length;
    // 상태 벡터: [g | 손패 평균 | 내 전장 평균 | 상대 전장 평균 | 1]
    const sv = new Float64Array(DS);
    for (let i = 0; i < G; i++) sv[i] = o.g[i];
    const cnt = [0, 0, 0];
    for (let i = 0; i < n; i++) { const g = o.grp[i]; if (g >= 0 && g < 3) { cnt[g]++; for (let f = 0; f < F0; f++) sv[G + g * F0 + f] += o.x[i * F + f]; } }
    for (let g = 0; g < 3; g++) if (cnt[g]) for (let f = 0; f < F0; f++) sv[G + g * F0 + f] /= cnt[g];
    sv[DS - 1] = 1;
    const ss = new Float64Array(DSS); ss[0] = 1; SMALL_IDX.forEach((gi, k) => { ss[k + 1] = o.g[gi]; });
    const out = [];
    for (let k = 0; k < o.at.length; k++) {
      let q = bias;
      const at = o.at[k], tk = o.tk[k], ps = o.pos[k], s = o.src[k], t = o.tgt[k], l = o.lft[k], r = o.rgt[k];
      for (let i = 0; i < DS; i++) q += wA[at * DS + i] * sv[i];                                  // A: 행동종류 ⊗ 상태
      for (let i = 0; i < DSS; i++) q += wB[tk * DSS + i] * ss[i];                                // B: 대상종류 ⊗ 상태(작은)
      if (s >= 0) for (let f = 0; f < F; f++) { const v = o.x[s * F + f]; if (v) for (let i = 0; i < DSS; i++) q += wC[f * DSS + i] * v * ss[i]; }   // C: 출처 ⊗ 상태(작은)
      if (t >= 0) for (let f = 0; f < F; f++) { const v = o.x[t * F + f]; if (v) for (let i = 0; i < DSS; i++) q += wD[f * DSS + i] * v * ss[i]; }   // D: 대상 ⊗ 상태(작은)
      // E: 자리 ⊗ [1, 왼쪽 개체, 오른쪽 개체]
      const DE = 1 + 2 * F0;
      q += wE[ps * DE];
      if (l >= 0) for (let f = 0; f < F0; f++) q += wE[ps * DE + 1 + f] * o.x[l * F + f];
      if (r >= 0) for (let f = 0; f < F0; f++) q += wE[ps * DE + 1 + F0 + f] * o.x[r * F + f];
      // G/H: 행동종류 ⊗ 출처/대상 기본 특징
      if (s >= 0) for (let f = 0; f < F0; f++) q += wG[at * F0 + f] * o.x[s * F + f];
      if (t >= 0) for (let f = 0; f < F0; f++) q += wH[at * F0 + f] * o.x[t * F + f];
      // 카드 이름/효과 임베딩 ⊗ 상태(작은)
      const nmS = s >= 0 ? o.nm[s] : 0, nmT = t >= 0 ? o.nm[t] : 0, efS = s >= 0 ? o.ef[s] : 0;
      for (let i = 0; i < DSS; i++) q += (s >= 0 ? eS[nmS * DSS + i] + eE[efS * DSS + i] : 0) * ss[i] + (t >= 0 ? eT[nmT * DSS + i] : 0) * ss[i];
      out.push(q);
    }
    return out;
  };
}

function loadNet(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const kind = j.kind || 'deep';
  return { scores: kind === 'linear' ? linearScorer(j) : deepScorer(j), meta: j.meta, info: j.info || {}, kind };
}

let FZ = null;
function featurizer(E) { if (!FZ) FZ = makeFeaturizer(E); return FZ; }

function makeBot(E, file) {
  const net = loadNet(file);
  const fz = featurizer(E);
  const why = fz.compat(net.meta);
  if (why) throw new Error(why);
  return {
    decide(view) {
      if (!view.legal || !view.legal.length) return { type: 'END_TURN' };
      const legal = expandLegal(view, net.meta.usePos !== false);
      const q = net.scores(fz.encodeDense(view, legal));
      let best = 0;
      for (let i = 1; i < q.length; i++) if (q[i] > q[best]) best = i;
      return legal[best];
    },
    net,
  };
}

// models\<폴더>\model.json / best.json → 'rl_<폴더>' / 'rl_<폴더>_best'
function register(E, modelsDir, { only = null } = {}) {
  modelsDir = modelsDir || process.env.MODELS_DIR || path.join(__dirname, '..', 'models');
  const loaded = [], skipped = [];
  let dirs = [];
  try { dirs = fs.readdirSync(modelsDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort(); } catch (e) { /* 없음 */ }
  for (const d of dirs) {
    for (const [suffix, file] of [['', 'model.json'], ['_best', 'best.json']]) {
      const name = 'rl_' + d + suffix;
      if (only && !only.includes(name)) continue;
      const f = path.join(modelsDir, d, file);
      if (!fs.existsSync(f)) continue;
      try { E.BotPlayers[name] = makeBot(E, f); loaded.push(name); }
      catch (err) { skipped.push([name, err.message]); }
    }
  }
  if (skipped.length && !process.env.RL_QUIET) {
    console.error(`RL 봇 ${skipped.length}개는 현재 번호표와 맞지 않아 건너뜀: ${skipped.map(x => x[0]).join(', ')}\n  이유 예: ${skipped[0][1]}`);
  }
  return loaded;
}

module.exports = { register, makeBot, loadNet, SMALL_IDX };
