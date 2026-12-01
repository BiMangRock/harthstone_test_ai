'use strict';
// 측정: 요청별 응답 시간(p50·p95)·상태 코드, 열린 웹소켓 수, 봇 상태, 사건 기록. 대시보드가 1초마다 snapshot() 을 받아 간다.
class Metrics {
  constructor() {
    this.t0 = Date.now(); this.reqs = new Map(); this.bots = new Map(); this.feed = []; this.wsOpen = 0; this.wsMsgs = 0;
    this.totals = { req: 0, err: 0, s409: 0, s429: 0, s5xx: 0 }; this.recent = []; this.thumbs = new Map(); this.scenarios = [];
    this.games = { pvp: 0, ai: 0, bet: 0, wins: 0 }; this.econ = { packs: 0, crafted: 0, goldWon: 0, goldBet: 0 };
  }
  request(key, status, ms, who) {
    let r = this.reqs.get(key); if (!r) this.reqs.set(key, r = { n: 0, err: 0, lat: [], codes: {} });
    r.n++; r.codes[status] = (r.codes[status] || 0) + 1; r.lat.push(ms); if (r.lat.length > 500) r.lat.shift();
    const bad = !(status >= 200 && status < 300) && status !== 409;            // 409(충돌 감지)는 서버가 맞게 막은 것
    if (bad) r.err++;
    this.totals.req++; if (bad) this.totals.err++; if (status === 409) this.totals.s409++; if (status === 429) this.totals.s429++; if (status >= 500 || status === 0) this.totals.s5xx++;
    this.recent.push({ t: Date.now(), ms, bad }); if (this.recent.length > 4000) this.recent.splice(0, 1000);
  }
  ws(d) { this.wsOpen += d; }
  wsMsg() { this.wsMsgs++; }
  bot(name, patch) { const b = this.bots.get(name) || { name }; Object.assign(b, patch, { at: Date.now() }); this.bots.set(name, b); }
  dropBot(name) { this.bots.delete(name); this.thumbs.delete(name); }
  event(who, kind, text) { this.feed.push({ t: Date.now(), who, kind, text }); if (this.feed.length > 400) this.feed.shift(); }
  game(kind, won) { this.games[kind] = (this.games[kind] || 0) + 1; if (won) this.games.wins++; }
  thumb(name, jpgBase64) { this.thumbs.set(name, jpgBase64); }
  scenario(r) { this.scenarios.unshift({ ...r, t: Date.now() }); this.scenarios = this.scenarios.slice(0, 30); }
  static pct(a, p) { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; }
  snapshot() {
    const now = Date.now(), last = this.recent.filter(r => now - r.t < 10000);
    const endpoints = [...this.reqs].map(([k, r]) => ({ key: k, n: r.n, err: r.err, p50: +Metrics.pct(r.lat, 0.5).toFixed(0), p95: +Metrics.pct(r.lat, 0.95).toFixed(0), codes: r.codes })).sort((a, b) => b.n - a.n);
    const bots = [...this.bots.values()];
    return {
      up: Math.round((now - this.t0) / 1000), totals: this.totals, wsOpen: this.wsOpen, wsMsgs: this.wsMsgs,
      rps: +(last.length / 10).toFixed(1), p50: +Metrics.pct(last.map(r => r.ms), 0.5).toFixed(0), p95: +Metrics.pct(last.map(r => r.ms), 0.95).toFixed(0), errRate: last.length ? +(last.filter(r => r.bad).length / last.length).toFixed(3) : 0,
      online: bots.filter(b => b.state && !['stopped', 'error', 'resting'].includes(b.state)).length, inMatch: bots.filter(b => b.state === 'pvp' || b.state === 'ai' || b.state === 'bet').length,
      games: this.games, econ: this.econ, endpoints: endpoints.slice(0, 20), bots, feed: this.feed.slice(-80), scenarios: this.scenarios, thumbs: [...this.thumbs.keys()],
    };
  }
}
module.exports = { Metrics };
