'use strict';
// 계산 담당 (봇 여러 명이 하나를 같이 쓴다): 덱 최적화 · 배팅 승률표.
// 무거운 계산이라 줄을 세워 한 번에 maxJobs 개씩만 돌린다 (봇 100명이 동시에 최적화해도 CPU 가 터지지 않게).
// budget: 'light'(봇이 많을 때) | 'full'
const { Pool } = require('../sim/parallel.js');
const { Gauntlet } = require('../sim/gauntlet.js');
const Opt = require('../sim/deck_opt.js');
const BetA = require('../sim/bet_advisor.js');
const D = require('../sim/deck_rules.js');
const { gameSeed } = require('../sim/rng.js');

const BUDGETS = {
  light: { opt: { rounds: 2, candidates: 4, explore: 1, screenPairs: 16, confirmPairs: 60, zAccept: 1.3 }, oddsGames: 30, jump: 60 },
  full:  { opt: {}, oddsGames: 80, jump: 160 },
};

class Planner {
  constructor({ pilot = 'rl_dqn_best', ai = 'rule2', workers, budget = 'light', maxJobs = 1 } = {}) {
    this.pilot = pilot; this.ai = ai; this.b = BUDGETS[budget] || BUDGETS.light;
    this.pool = new Pool(workers);
    this.screen = new Gauntlet('fast', { pilot, pool: this.pool }); this.confirm = new Gauntlet('default', { pilot, pool: this.pool });
    this.maxJobs = maxJobs; this.running = 0; this.q = []; this.seq = 0; this.oddsCache = new Map();
  }
  _enqueue(fn) {
    return new Promise((res, rej) => { this.q.push({ fn, res, rej }); this._pump(); });
  }
  _pump() {
    while (this.running < this.maxJobs && this.q.length) {
      const j = this.q.shift(); this.running++;
      j.fn().then(j.res, j.rej).finally(() => { this.running--; this._pump(); });
    }
  }
  get waiting() { return this.q.length; }
  // 반환 { deck, changed, gain, notes[] }
  optimize(deck, collection, extra = {}) {
    return this._enqueue(async () => {
      const notes = []; let start = deck; const s = ++this.seq;
      const vd = Opt.valueDeck(collection);
      if (vd && D.deckKey(vd) !== D.deckKey(deck)) {
        const c = await this.confirm.compare(vd, deck, this.b.jump, { seed: gameSeed(9001, s) });
        if (c.z >= (this.b.opt.zAccept || 1.64)) { start = vd; notes.push(`가치표 덱으로 교체 (+${(c.diff * 100).toFixed(1)}%p)`); }
      }
      const lim = this.b === BUDGETS.light ? { ...extra, ...this.b.opt } : { ...this.b.opt, ...extra };   // light: 봇이 많을 때라 예산이 성격 설정보다 우선
      const r = await Opt.optimize(start, { collection, pilot: this.pilot, screen: this.screen, confirm: this.confirm, seed: s * 7 + 3, ...lim });
      const acc = r.history.filter(h => h.accepted).map(h => `${h.best.out}→${h.best.in}`);
      if (acc.length) notes.push(`덱 수정 ${acc.join(', ')} (+${(r.gain * 100).toFixed(1)}%p)`);
      return { deck: r.deck, changed: D.deckKey(r.deck) !== D.deckKey(deck), gain: r.gain, notes };
    });
  }
  odds(deck) {
    const k = D.deckKey(deck);
    if (this.oddsCache.has(k)) return Promise.resolve(this.oddsCache.get(k));
    return this._enqueue(async () => {
      const o = await BetA.estimateOdds(this.pool, { pilot: this.pilot, deck, ai: this.ai, games: this.b.oddsGames });
      this.oddsCache.set(k, o); return o;
    });
  }
  close() { this.pool.close(); }
}
module.exports = { Planner, BUDGETS };
