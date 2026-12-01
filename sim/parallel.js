'use strict';
// 대결을 CPU 여러 개로 나눠 돌린다 (worker_threads).
// 판 번호 구간(from ~ from+games)으로 쪼개므로, 일꾼 수와 상관없이 결과가 항상 같다.
// 사용:
//   const pool = new Pool(4);
//   const st  = await pool.duel('rl_dqn_best', 'rule2', 400, { deckA, seed });
//   const cmp = await pool.paired('rl_dqn_best', 'rule2', deckX, deckY, 400, { seed });
//   pool.close();
// 일꾼 수: 인자 → 환경변수 SIM_WORKERS → (CPU 수 - 1)
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, parentPort } = require('node:worker_threads');

if (!isMainThread) {
  const D = require('./duel_deck.js');
  parentPort.on('message', ({ id, kind, args }) => {
    try {
      const out = kind === 'duel' ? D.duel(...args) : kind === 'cards' ? D.cardStats(...args) : D.comparePaired(...args);
      parentPort.postMessage({ id, out });
    } catch (e) { parentPort.postMessage({ id, err: e.message }); }
  });
  return;
}

const D = require('./duel_deck.js');
const CHUNK = 20;   // 한 조각 판 수 (작을수록 일꾼들이 고르게 바쁨)

class Pool {
  constructor(n) {
    this.n = Math.max(1, n || +process.env.SIM_WORKERS || Math.max(1, os.cpus().length - 1));
    this.workers = []; this.idle = []; this.queue = []; this.wait = new Map(); this.seq = 0;
    for (let i = 0; i < this.n; i++) {
      const w = new Worker(__filename);
      w.on('message', ({ id, out, err }) => {
        const p = this.wait.get(id); this.wait.delete(id);
        err ? p.reject(new Error(err)) : p.resolve(out);
        this.idle.push(w); this._pump();
      });
      w.on('error', e => { for (const p of this.wait.values()) p.reject(e); this.wait.clear(); });
      this.workers.push(w); this.idle.push(w);
    }
  }
  _run(kind, args) {
    return new Promise((resolve, reject) => { this.queue.push({ id: ++this.seq, kind, args, resolve, reject }); this._pump(); });
  }
  _pump() {
    while (this.idle.length && this.queue.length) {
      const w = this.idle.pop(), j = this.queue.shift();
      this.wait.set(j.id, j); w.postMessage({ id: j.id, kind: j.kind, args: j.args });
    }
  }
  _split(games, opts) {
    const from = opts.from || 0, parts = [];
    for (let g = 0; g < games; g += CHUNK) parts.push({ ...opts, from: from + g, n: Math.min(CHUNK, games - g) });
    return parts;
  }
  // 봇은 이름(문자열)으로, 덱은 이름 배열 또는 null 로 넘긴다 (함수는 일꾼에게 못 보냄)
  async duel(A, B, games, opts = {}) {
    const parts = await Promise.all(this._split(games, opts).map(o => this._run('duel', [A, B, o.n, o])));
    return D.mergeDuel(parts);
  }
  async paired(pilot, opp, deckX, deckY, games, opts = {}) {
    const parts = await Promise.all(this._split(games, opts).map(o => this._run('paired', [pilot, opp, deckX, deckY, o.n, o])));
    return D.mergePaired(parts);
  }
  async cardStats(A, B, games, opts = {}, onPart) {
    let done = 0;
    const parts = await Promise.all(this._split(games, opts).map(o => this._run('cards', [A, B, o.n, o]).then(p => { done += o.n; if (onPart) onPart(done, games); return p; })));
    const tally = {}, pairs = opts.pairs ? {} : null; let n = 0;
    const acc = (dst, src) => { for (const [k, [g, w]] of Object.entries(src)) { const t = dst[k] || (dst[k] = [0, 0]); t[0] += g; t[1] += w; } };
    for (const p of parts) { n += p.n; acc(tally, p.tally); if (pairs && p.pairs) acc(pairs, p.pairs); }
    return pairs ? { n, tally, pairs } : { n, tally };
  }
  close() { for (const w of this.workers) w.terminate(); }
}

module.exports = { Pool };
