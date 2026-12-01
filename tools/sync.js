'use strict';
// 파일 가져오기 (sync_from_ai.bat · sync_from_server.bat 과 같은 일. 제어판 UI 가 이걸 부른다)
//   node tools\sync.js ai <card_rl2 폴더> [모델 폴더 ...]      엔진·봇 코드·번호표·모델(best.json)
//   node tools\sync.js server <card_duel_server2 폴더>         경제 규칙 파일 (shop·progress·economy·pvp)
// 원본 폴더는 읽기만 한다.
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');

function copy(src, dst) { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.copyFileSync(src, dst); console.log('  복사', path.relative(ROOT, dst)); }

function fromAi(ai, models) {
  if (!fs.existsSync(path.join(ai, 'game', 'engine', 'engine.js'))) throw new Error('학습 폴더가 아닙니다 (game\\engine\\engine.js 없음): ' + ai);
  for (const f of ['engine.js', 'cards.js', 'cheats.js']) copy(path.join(ai, 'game', 'engine', f), path.join(ROOT, 'core', 'game', 'engine', f));
  for (const f of ['engine_current.js', 'rl_bot.js', 'features3.js', 'card_registry.json', 'card_aliases.json']) copy(path.join(ai, 'game', f), path.join(ROOT, 'core', 'game', f));
  for (const f of ['cheat_util.js', 'play_util.js']) copy(path.join(ai, 'train', f), path.join(ROOT, 'core', 'train', f));
  const list = models.length ? models : ['dqn', 'dqn_cheat'];
  for (const m of list) {
    const src = path.join(ai, 'models', m, 'best.json');
    if (!fs.existsSync(src)) { console.log(`  ✗ 모델 없음: ${m}`); continue; }
    copy(src, path.join(ROOT, 'models', m, 'best.json')); console.log(`    → 봇 이름 rl_${m}_best`);
  }
  console.log('완료. 모델과 번호표는 함께 가져왔습니다.');
}
function fromServer(srv) {
  const js = path.join(srv, 'public', 'js');
  if (!fs.existsSync(path.join(js, 'shop.js'))) throw new Error('게임 서버 폴더가 아닙니다 (public\\js\\shop.js 없음): ' + srv);
  for (const f of ['shop.js', 'progress.js', 'economy.js', 'pvp.js']) {
    if (fs.existsSync(path.join(js, f))) copy(path.join(js, f), path.join(ROOT, 'core', 'server_js', f)); else console.log('  없음', f);
  }
  console.log('완료. 팩 확률·제작 비용·배당·보상이 서버와 같아집니다.');
}

const [kind, dir, ...rest] = process.argv.slice(2);
try {
  if (!dir) throw new Error('폴더 경로를 지정하세요');
  if (kind === 'ai') fromAi(path.resolve(dir), rest); else if (kind === 'server') fromServer(path.resolve(dir)); else throw new Error('ai 또는 server');
} catch (e) { console.error('오류:', e.message); process.exit(1); }
