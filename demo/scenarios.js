'use strict';
// 동시성 시나리오: 서버가 꼬일 만한 상황을 일부러 만들고, 서버가 맞게 처리했는지 판정한다.
// 각 시나리오는 실행 중인 봇과 겹치지 않는 계정을 쓴다 (ctx.accounts(n)). 결과: { id, title, pass, skip, lines[] }
const { Api } = require('../bots/api.js');
const { sleep } = require('../bots/local_game.js');

const sumCol = c => Object.values(c || {}).reduce((a, b) => a + b, 0);
async function session(ctx, acc) {
  const a = new Api(ctx.base, { metrics: ctx.metrics, name: '시나리오' }); const r = await a.login(acc.username, acc.password);
  if (!r.ok) throw new Error(`${acc.username} 로그인 실패 ${r.status}`);
  await clearPvp(a); await a.save(); return a;
}
// 계정에 남아 있는 대기열·판 정리 (봇을 판 도중에 멈췄을 때 등)
async function clearPvp(a) {
  const st = (await a.pvpStatus()).data.state;
  if (st === 'queue') await a.cancelQueue();
  if (st !== 'match') return;
  let last = null; await a.openWs(m => { if (m.t === 'match') last = m; });
  await until(() => last, 3000);
  if (last && !last.result) await a.action(last.matchId, last.seq, { type: 'SURRENDER' });
  await sleep(300); a.closeWs();
}
const until = async (f, ms, step = 50) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(step); } return false; };

const SCENARIOS = [
  {
    id: 'pack-race', title: '같은 계정 두 기기에서 동시에 팩 구매',
    expect: '한쪽만 성공(200), 다른 쪽은 409 · 골드는 정확히 한 팩 값만 빠짐 · 카드는 5장만 늘어남',
    async run(ctx, L) {
      const [acc] = ctx.accounts(1); const A = await session(ctx, acc), B2 = await session(ctx, acc);
      const s0 = (await A.save()).data, price = 100;
      if (s0.wallet.gold < price) return { skip: true, lines: [`골드 ${s0.wallet.gold} < ${price} — 골드가 있는 계정이 필요`] };
      B2.rev = A.rev;
      const [r1, r2] = await Promise.all([A.openPacks(1), B2.openPacks(1)]);
      const codes = [r1.status, r2.status].sort();
      const s1 = (await A.save()).data;
      L(`응답: ${r1.status} / ${r2.status}`); L(`골드 ${s0.wallet.gold} → ${s1.wallet.gold} · 카드 ${sumCol(s0.collection)} → ${sumCol(s1.collection)}`);
      return { pass: codes[0] === 200 && codes[1] === 409 && s1.wallet.gold === s0.wallet.gold - price + ((r1.data.refund || 0) + (r2.data.refund || 0)) && sumCol(s1.collection) - sumCol(s0.collection) <= 5 };
    },
  },
  {
    id: 'double-click', title: '같은 요청 재전송 (더블클릭)',
    expect: '같은 rev 로 두 번 보내면 두 번째는 409 · 두 번 사지지 않음',
    async run(ctx, L) {
      const [acc] = ctx.accounts(1); const A = await session(ctx, acc); const s0 = A.wallet;
      if (s0.gold < 100) return { skip: true, lines: [`골드 ${s0.gold} < 100`] };
      const rev = A.rev, r1 = await A.openPacks(1); A.rev = rev; const r2 = await A.openPacks(1);
      const s1 = (await A.save()).data.wallet;
      L(`응답: ${r1.status} → ${r2.status}`); L(`골드 ${s0.gold} → ${s1.gold}`);
      return { pass: r1.status === 200 && r2.status === 409 && s1.gold === s0.gold - 100 + (r1.data.refund || 0) };
    },
  },
  {
    id: 'wallet-race', title: '두 기기가 같은 AI 판을 동시에 정산 (게임 서버 v179)',
    expect: '한쪽만 정산(200), 다른 쪽은 409 · 배팅금은 한 번만 돌아옴 · 화면이 보낸 골드(PUT /wallet)는 무시',
    async run(ctx, L) {
      const [acc] = ctx.accounts(1); const A = await session(ctx, acc), B2 = await session(ctx, acc);
      const g0 = A.wallet.gold;
      if (g0 < 1) return { skip: true, lines: [`골드 ${g0} < 1`] };
      const st = await A.aiStart({ difficulty: 'normal2', mode: 'bet', bet: 1, tier: 150 });
      if (st.status === 404) return { skip: true, lines: ['게임 서버가 v179 보다 예전 (판 번호 없음)'] };
      const [r1, r2] = await Promise.all([A.aiFinish(st.data.id, 'draw'), B2.aiFinish(st.data.id, 'draw')]);   // 무승부 = 건 금액 환불
      const put = await A.put('/api/wallet', { gold: 999999, rev: A.rev });
      const s1 = (await A.save()).data.wallet;
      L(`정산 응답: ${r1.status} / ${r2.status} · 골드 ${g0} → ${s1.gold} · PUT /wallet 999999 → ${put.data.wallet && put.data.wallet.gold}`);
      return { pass: [r1.status, r2.status].sort().join() === '200,409' && s1.gold === g0 && put.data.wallet && put.data.wallet.gold === g0 };
    },
  },
  {
    id: 'queue-storm', title: '매칭 폭주: 여러 명이 같은 순간에 대기열 입장',
    expect: '모두 정확히 한 판에만 들어감 · 판마다 딱 2명 · 서로 다른 좌석 · 대기열에 둘 이상 남지 않음 (실행 중인 봇과 짝지어져도 됨)',
    async run(ctx, L) {
      const n = Math.max(2, Math.min(ctx.stormSize || 8, ctx.free()));
      const accs = ctx.accounts(n - (n % 2)); if (accs.length < 2) return { skip: true, lines: ['남는 계정이 2개 이상 필요'] };
      const us = await Promise.all(accs.map(async acc => { const a = await session(ctx, acc); a.msgs = []; await a.openWs(m => { a.msgs.push(m); if (m.t === 'match') a.last = m; }); return a; }));
      await sleep(300);
      const t0 = Date.now(); const q = await Promise.all(us.map(a => a.queue('normal')));
      L(`${us.length}명 동시 입장: ${q.filter(r => r.ok).length}명 접수`);
      await until(() => us.filter(a => !(a.last && a.last.matchId)).length <= 1, 15000);   // 한 명은 남을 수 있다 (실행 중인 봇과 짝지어지면 홀수가 됨)
      await sleep(500);
      const ms = Date.now() - t0, names = new Set(accs.map(a => a.nickname || a.username));
      const byMatch = {}; us.forEach((a, i) => { if (a.last) (byMatch[a.last.matchId] = byMatch[a.last.matchId] || []).push(i); });
      const ids = us.map(a => new Set(a.msgs.filter(m => m.t === 'match').map(m => m.matchId)));
      const oneEach = ids.every(s => s.size <= 1), unmatched = us.filter(a => !(a.last && a.last.matchId)).length;
      const inner = Object.values(byMatch).filter(l => l.length === 2), withBot = Object.values(byMatch).filter(l => l.length === 1);
      const mutual = inner.every(l => us[l[0]].last.seat !== us[l[1]].last.seat);
      const botOk = withBot.every(l => !names.has(us[l[0]].last.opp.name));                       // 혼자인 판의 상대는 시나리오 밖(실행 중인 봇)
      L(`매칭 ${us.length - unmatched}/${us.length}명 (${ms}ms) · 시나리오끼리 ${inner.length}판 · 실행 중인 봇과 ${withBot.length}판 · 한 사람 한 판 ${oneEach ? 'OK' : '✗'} · 좌석 ${mutual ? 'OK' : '✗'} · 대기열에 남은 사람 ${unmatched}명`);
      await Promise.all(us.map(a => a.last ? a.action(a.last.matchId, a.last.seq, { type: 'SURRENDER' }) : a.cancelQueue()));
      await sleep(500); us.forEach(a => a.closeWs());
      return { pass: oneEach && mutual && botOk && unmatched <= 1 };
    },
  },
  {
    id: 'reconnect', title: '대전 중 연결 끊김 → 다시 접속 · 낡은 화면에서 보낸 행동',
    expect: '다시 붙으면 같은 판을 이어서 받음 · 상대에게 끊김/복귀 알림 · 낡은 seq 행동은 409',
    async run(ctx, L) {
      const accs = ctx.accounts(2); if (accs.length < 2) return { skip: true, lines: ['남는 계정이 2개 필요'] };
      const [A, Bb] = await Promise.all(accs.map(async acc => { const a = await session(ctx, acc); a.msgs = []; await a.openWs(m => { a.msgs.push(m); if (m.t === 'match') a.last = m; }); return a; }));
      await sleep(200); await A.queue(); await Bb.queue();
      if (!(await until(() => A.last && Bb.last, 10000))) return { pass: false, lines: ['매칭 실패'] };
      const mid = A.last.matchId;
      await Promise.all([A.mulligan(mid, []), Bb.mulligan(mid, [])]);
      await until(() => A.last.phase === 'play' && Bb.last.phase === 'play', 10000);
      A.closeWs(); A.last = null;
      const off = await until(() => Bb.msgs.some(m => m.t === 'presence' && m.oppOnline === false), 5000);
      await sleep(1000);
      await A.openWs(m => { A.msgs.push(m); if (m.t === 'match') A.last = m; });
      const back = await until(() => A.last && A.last.matchId === mid && A.last.phase === 'play', 5000);
      const on = await until(() => Bb.msgs.some(m => m.t === 'presence' && m.oppOnline === true), 5000);
      L(`끊김 알림 ${off ? 'OK' : '✗'} · 같은 판 이어받기 ${back ? 'OK' : '✗'} · 복귀 알림 ${on ? 'OK' : '✗'}`);
      const p = A.last.turnSeat === A.last.seat ? A : Bb;
      const stale = await p.action(mid, p.last.seq + 7, { type: 'END_TURN' });
      L(`낡은 seq 행동 → ${stale.status}`);
      await A.action(mid, A.last.seq, { type: 'SURRENDER' }); await sleep(400); A.closeWs(); Bb.closeWs();
      return { pass: off && back && on && stale.status === 409 };
    },
  },
  {
    id: 'tab-limit', title: '한 계정으로 탭 5개 (실시간 연결 4개 제한)',
    expect: '5번째가 열리면 가장 오래된 연결이 replaced 를 받고 닫힘 · 새 연결은 모두 받아 줌',
    async run(ctx, L) {
      const [acc] = ctx.accounts(1); const A = await session(ctx, acc);
      const got = []; const socks = [];
      for (let i = 0; i < 5; i++) { const k = i; socks.push(await A.openWs(m => { if (m.t === 'replaced') got.push(k); })); await sleep(150); }
      await until(() => got.length > 0, 3000);
      L(`replaced 받은 연결: ${got.map(k => k + 1 + '번').join(', ') || '없음'}`);
      socks.forEach(s => { try { s.close(); } catch (_) {} });
      return { pass: got.length === 1 && got[0] === 0 };
    },
  },
];

async function runScenario(id, ctx) {
  const sc = SCENARIOS.find(s => s.id === id); if (!sc) throw new Error('없는 시나리오: ' + id);
  const lines = [], L = s => lines.push(s), t0 = Date.now();
  let r; try { r = await sc.run(ctx, L); } catch (e) { r = { pass: false }; L('오류: ' + e.message); }
  const out = { id, title: sc.title, expect: sc.expect, pass: !!r.pass, skip: !!r.skip, lines: [...lines, ...(r.lines || [])], ms: Date.now() - t0 };
  if (ctx.metrics) ctx.metrics.scenario(out);
  return out;
}

module.exports = { SCENARIOS, runScenario };
