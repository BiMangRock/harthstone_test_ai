'use strict';
// 봇 계정 관리. 계정 목록은 bots\accounts.json (비밀번호가 들어 있으니 공유·커밋하지 말 것).
//
//   node bots\accounts.js create 8 [--server=http://localhost:3000] [--prefix=aibot]
//       진짜 회원가입으로 새 계정을 만든다 → 골드 100 · 스타터 카드 · 추천 덱에서 시작 (경제 데모용).
//       ⚠ 서버는 IP당 1시간에 가입 10번까지만 받는다. 더 필요하면 아래 samples 를 쓰거나 1시간 뒤에 다시.
//   node bots\accounts.js samples 50
//       서버 폴더에서 먼저  node server\seed-samples.js 50 11111111 1000  을 실행해 둔 sample1~50 계정을 등록한다.
//       (모든 카드 2장씩 · 골드 1000 → 경제보다는 동시 접속 부하용)
//   node bots\accounts.js import <파일>    (게임 서버 v179)
//       서버 폴더에서  npm run make-bots -- 20  으로 만든 봇 계정 파일(아이디·닉네임·비밀번호)을 목록에 넣는다.
//       가입 제한 없이 만들고, 서버 순위표에 봇(🤖)으로 표시된다. 골드 100 · 스타터 카드에서 시작 (fresh 와 같음)
//   node bots\accounts.js create 8 --admin=<개발자 아이디>:<비밀번호>   (게임 서버 v179)
//       개발자 계정으로 서버의 POST /api/admin/bots 를 불러 만든다 (가입 제한 없음 · 봇 표시). 환경변수 BOT_ADMIN 으로도 된다
//   node bots\accounts.js list
//   node bots\accounts.js check [--server=...]      로그인되는지 확인
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Api } = require('./api.js');
const { makeNick } = require('./names.js');

const FILE = process.env.BOT_ACCOUNTS || path.join(__dirname, 'accounts.json');
const load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : []);
const save = list => fs.writeFileSync(FILE, JSON.stringify(list, null, 1), 'utf8');

async function create(base, n, prefix = 'aibot', log = console.log) {
  const list = load(); let made = 0, clash = 0;
  let i = 1; const taken = new Set(list.map(a => a.username.toLowerCase()));
  const nickTaken = new Set(list.map(a => (a.nickname || '').toLowerCase()));          // 내 목록 + 서버가 '이미 있음'이라고 한 닉네임
  const MAX_CLASH = 30;                                                                 // 연달아 이만큼 겹치면 멈춤 (끝없이 다시 시도하지 않게)
  while (made < n) {
    const username = `${prefix}${String(i).padStart(2, '0')}`; i++;
    if (taken.has(username)) continue;
    const nickname = makeNick(null, nickTaken);
    const password = crypto.randomBytes(9).toString('base64url');
    const api = new Api(base);
    const r = await api.signup(username, nickname, password);
    if (r.status === 201) { list.push({ username, nickname, password, kind: 'fresh', created: new Date().toISOString() }); save(list); nickTaken.add(nickname.toLowerCase()); made++; clash = 0; log(`  + ${username} (${nickname})`); continue; }
    if (r.status === 409) {
      nickTaken.add(nickname.toLowerCase()); taken.add(username);                       // 아이디·닉네임 중 무엇이 겹쳤든 둘 다 다음 것으로
      if (++clash >= MAX_CLASH) { log(`  ✋ 아이디·닉네임이 서버에서 ${MAX_CLASH}번 연달아 겹쳐 멈춤 (${made}개 만듦). --prefix 로 다른 아이디 앞글자를 써 보세요.`); break; }
      log(`  · ${username} 또는 ${nickname} 이(가) 서버에 이미 있음 → 다음 이름으로`); continue;
    }
    if (r.status === 429) { log(`  ✋ 서버 가입 제한(IP당 1시간 10번)에 걸림. ${made}개 만듦. 1시간 뒤 다시 하거나 samples 를 쓰세요.`); break; }
    log(`  ✗ ${username}: ${r.status || ''} ${r.data.error || ''}`); if (!made) process.exitCode = 1; break;
  }
  return made;
}
// 게임 서버 v179: 개발자 계정으로 봇 계정 만들기 (가입 제한 없음 · 서버에 봇으로 표시)
async function createAdmin(base, n, admin, prefix = 'aibot', log = console.log) {
  const [au, ...rest] = String(admin).split(':'), ap = rest.join(':');
  const api = new Api(base); const lg = await api.login(au, ap);
  if (!lg.ok) { log(`  ✗ 개발자 로그인 실패 (${lg.status}) ${lg.data.error || ''}`); return 0; }
  const list = load(), nickTaken = new Set(list.map(a => (a.nickname || '').toLowerCase()));
  const nicks = []; for (let i = 0; i < n; i++) { const k = makeNick(null, nickTaken); nickTaken.add(k.toLowerCase()); nicks.push(k); }
  const r = await api.adminBots(n, prefix, nicks);
  if (!r.ok) { log(`  ✗ 봇 계정 만들기 실패 (${r.status}) ${r.data.error || ''}${r.status === 404 ? ' — 게임 서버가 v179 보다 예전' : r.status === 403 ? ' — 개발자 계정이 아님 (server\\make-admin.js)' : ''}`); return 0; }
  for (const a of r.data.accounts) { list.push({ username: a.username, nickname: a.nickname, password: a.password, kind: 'fresh', created: new Date().toISOString() }); log(`  + ${a.username} (${a.nickname})`); }
  save(list); return r.data.accounts.length;
}
// 게임 서버 v179: npm run make-bots 로 만든 파일 가져오기
function importFile(file) {
  const got = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(got)) throw new Error('계정 배열이 아님');
  const list = load(), have = new Set(list.map(a => a.username.toLowerCase())); let n = 0;
  for (const a of got) { if (!a || !a.username || !a.password || have.has(String(a.username).toLowerCase())) continue; list.push({ username: a.username, nickname: a.nickname || a.username, password: a.password, kind: 'fresh', created: new Date().toISOString() }); n++; }
  save(list); return n;
}
function addSamples(n, password = '11111111') {
  const list = load(), have = new Set(list.map(a => a.username));
  for (let i = 1; i <= n; i++) { const u = 'sample' + i; if (!have.has(u)) list.push({ username: u, nickname: u, password, kind: 'sample' }); }
  save(list); return list.filter(a => a.kind === 'sample').length;
}
async function check(base, log = console.log) {
  let ok = 0; const list = load();
  for (const a of list) { const api = new Api(base); const r = await api.login(a.username, a.password); log(`  ${r.ok ? '✓' : '✗'} ${a.username} ${r.ok ? '' : r.status + ' ' + (r.data.error || '')}`); if (r.ok) ok++; }
  return ok;
}
// 목록에서 빼기 (서버 계정은 그대로 남는다. 다시 쓰려면 accounts.json 에 다시 넣어야 함)
function remove(usernames) { const set = new Set(usernames); const l = load(), keep = l.filter(a => !set.has(a.username)); save(keep); return l.length - keep.length; }
function setPersona(username, persona) { const l = load(); const a = l.find(x => x.username === username); if (a) { a.persona = persona; save(l); } }
// 실행기가 쓸 계정 고르기: kind 우선순위대로 n 개
function pick(n, prefer = ['fresh', 'sample']) {
  const list = load(); const out = [];
  for (const k of prefer) for (const a of list) if (a.kind === k && out.length < n && !out.includes(a)) out.push(a);
  return out;
}

module.exports = { load, save, create, createAdmin, importFile, addSamples, check, pick, setPersona, remove, FILE };

if (require.main === module) {
  const argv = process.argv.slice(2), pos = argv.filter(a => !a.startsWith('--'));
  const o = Object.fromEntries(argv.filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const base = o.server || process.env.GAME_SERVER || 'http://localhost:3000';
  (async () => {
    const cmd = pos[0];
    if (cmd === 'create') { const admin = o.admin || process.env.BOT_ADMIN; const n = admin ? await createAdmin(base, +(pos[1] || 4), admin, o.prefix || 'aibot') : await create(base, +(pos[1] || 4), o.prefix || 'aibot'); console.log(`새 계정 ${n}개 → ${FILE}`); if (!n) process.exitCode = 1; }
    else if (cmd === 'import') { if (!pos[1]) throw new Error('파일을 알려 주세요: node bots\\accounts.js import <파일>'); console.log(`가져온 계정 ${importFile(pos[1])}개 → ${FILE}`); }
    else if (cmd === 'remove') { console.log(`목록에서 ${remove(pos.slice(1))}개 뺌 (서버 계정은 그대로)`); }
    else if (cmd === 'samples') { console.log(`sample 계정 ${addSamples(+(pos[1] || 20), o.password)}개 등록 (서버에서 seed-samples.js 를 먼저 실행해야 로그인됩니다)`); }
    else if (cmd === 'check') { const n = await check(base); console.log(`로그인 성공 ${n}개`); if (!n) process.exitCode = 1; }
    else { const l = load(); console.log(`${l.length}개 (${FILE})`); const { loadBotState } = require('./socket_bot.js');
      l.forEach(a => { const s = loadBotState(a.username) || {}; const t = s.stats || {}; console.log(`  ${a.kind.padEnd(6)} ${a.username} ${a.nickname || ''} ${a.persona || ''}${t.games ? ` · ${t.games}판 ${t.wins}승 · 골드 ${t.gold} · 카드 ${t.cards}` : ''}`); }); }
  })().catch(e => { console.error('오류:', e.message); process.exit(1); });
}
