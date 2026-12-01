'use strict';
// 브라우저 봇 입력 차단 검사: 진짜 마우스·키보드는 무시하고, 봇의 가상 마우스만 통한다. 「내가 조작」이면 반대.
//  '진짜 마우스'는 봇이 쓰지 않는 별도 통로(CDP)로 다른 좌표에 보낸 입력으로 흉내 낸다 (페이지 입장에서는 진짜 입력과 같음).
//  게임 서버 없이 됩니다. 필요: playwright + 크롬.   사용: node tests\check_gate.js
const { BrowserBot, GATE_JS, launchBrowser } = require('../bots/browser_bot.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fail = 0; const ok = (c, m) => { console.log((c ? '  통과 ' : '  실패 ') + m); if (!c) fail++; };
(async () => {
  const browser = await launchBrowser({ headed: false });
  const bot = new BrowserBot({ base: 'http://x', account: { username: 'u', nickname: '테스트봇' }, browser, speed: 'human', thumbs: false });
  bot.running = true;
  bot.ctx = await browser.newContext({ viewport: { width: 1000, height: 600 } });
  await bot.ctx.addInitScript(GATE_JS);
  bot.page = await bot.ctx.newPage();
  // 게임처럼: 마지막 mousemove 위치를 기억했다가 mouseup 때 그 위치의 버튼을 누른다 (드래그 처리)
  const HTML = (`<body style="margin:0"><button id=A style="position:absolute;left:100px;top:100px;width:150px;height:80px">A</button>
    <button id=B style="position:absolute;left:600px;top:400px;width:150px;height:80px">B</button><input id=I style="position:absolute;left:100px;top:300px">
    <script>window.c={A:0,B:0,dragB:0};A.onclick=()=>c.A++;B.onclick=()=>c.B++;let last=[0,0];addEventListener('mousemove',e=>last=[e.clientX,e.clientY]);
    addEventListener('mouseup',()=>{const el=document.elementFromPoint(...last);if(el&&el.id==='B')c.dragB++;});</script></body>`);
  await bot.ctx.route('http://test.local/**', r => r.fulfill({ contentType: 'text/html', body: HTML }));
  await bot.page.goto('http://test.local/');
  await sleep(200);
  bot.page.on('load', () => bot.applyGate());
  const cdp = await bot.ctx.newCDPSession(bot.page);
  const ev = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
  const real = { move: (x, y) => ev('mouseMoved', x, y), down: () => ev('mousePressed', 670, 440), up: () => ev('mouseReleased', 670, 440) };   // 같은 CDP 경로지만 봇이 allow 하지 않은 좌표 = 진짜 마우스와 같음
  await real.move(670, 440); await real.down(); await real.up();
  let c = await bot.page.evaluate('c'); ok(c.B === 0 && c.dragB === 0, `진짜 마우스 클릭(B) 무시 ${JSON.stringify(c)}`);
  // 봇이 A 로 움직이는 동안 진짜 마우스가 B 위에서 계속 움직임
  let stop = false; const jitter = (async () => { while (!stop) { await real.move(660 + Math.random() * 20, 430 + Math.random() * 20).catch(() => {}); await sleep(5); } })();
  const okA = await bot.click('#A'); stop = true; await jitter;
  c = await bot.page.evaluate('c'); ok(okA && c.A === 1 && c.B === 0 && c.dragB === 0, `봇 클릭(A)은 되고, 동시에 움직인 진짜 마우스는 무시 ${JSON.stringify(c)}`);
  const blocked = await bot.page.evaluate('__botGate.blocked'); ok(blocked > 0, `막은 입력 ${blocked}개`);
  // 키보드
  await bot.page.focus('#I'); await bot.page.keyboard.type('real'); let v = await bot.page.inputValue('#I'); ok(v === '', `진짜 키보드 무시 ("${v}")`);
  await bot.click('#I'); await bot.typeText('bot123', 5); v = await bot.page.inputValue('#I'); ok(v === 'bot123', `봇 타자는 됨 ("${v}")`);
  ok(await bot.page.evaluate(() => document.getElementById('__botBadge').textContent.includes('무시됨')), '표시: 봇이 조작 중 · 마우스 입력 무시됨');
  // 내가 조작
  await bot.setManual(true);
  await real.move(670, 440); await real.down(); await real.up(); c = await bot.page.evaluate('c'); ok(c.B === 1, `「내가 조작」이면 진짜 클릭이 됨 ${JSON.stringify(c)}`);
  ok(await bot.page.evaluate(() => document.getElementById('__botBadge').textContent.includes('직접 조작')), '표시: 직접 조작 중');
  let moved = false; const p = bot.moveTo(120, 120).then(() => { moved = true; }); await sleep(800); ok(!moved, '직접 조작 중에는 봇이 마우스를 안 움직임');
  await bot.setManual(false); await p; ok(moved, '끄면 봇이 이어서 움직임');
  await real.move(670, 440); await real.down(); await real.up(); c = await bot.page.evaluate('c'); ok(c.B === 1, '다시 차단됨');
  await bot.page.reload(); await sleep(200); await bot.setManual(true); await bot.page.reload(); await sleep(300);
  ok(await bot.page.evaluate(() => __botGate.manual), '새로 고침해도 직접 조작 상태 유지');
  await browser.close();
  console.log(fail ? `실패 ${fail}` : '모두 통과'); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
