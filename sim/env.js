'use strict';
// 엔진과 봇을 한 번만 읽어서 나눠 쓰는 곳.
//   core\   : 학습 폴더(card_rl2)에서 복사한 파일. 직접 고치지 말 것 (sync_from_ai.bat 로 덮어씀)
//   models\ : 쓸 모델의 best.json 만. models\dqn\best.json → 봇 이름 'rl_dqn_best'
// 봇 이름 뒤에 '+c<개수>' 를 붙이면 치트 상대 (예: 'rule2+c3'). 치트는 판마다 새로 뽑는다.
process.env.RL_QUIET = process.env.RL_QUIET || '1';
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CORE = path.join(ROOT, 'core');
const MODELS_DIR = process.env.MODELS_DIR || path.join(ROOT, 'models');

const E = require(path.join(CORE, 'game', 'engine_current.js'));
const { register } = require(path.join(CORE, 'game', 'rl_bot.js'));
const { parseOpp, rollCheatMods } = require(path.join(CORE, 'train', 'cheat_util.js'));

const rlBots = register(E, MODELS_DIR);

// '이름' 또는 '이름+c3' → { name, bot, cheats }. 없는 봇이면 바로 오류.
function getBot(spec) {
  const m = /^(.+)\+c(\d+)$/.exec(String(spec));                 // 치트 20개까지 (상급 배팅 2000%). core 의 parseOpp 는 9개에서 자른다
  const { base, cheats } = m ? { base: m[1], cheats: Math.min(20, +m[2]) } : parseOpp(spec);
  const bot = E.BotPlayers[base];
  if (!bot) throw new Error(`봇이 없습니다: ${base}  (있는 봇: ${Object.keys(E.BotPlayers).join(', ')})`);
  return { name: spec, base, bot, cheats };
}

module.exports = { E, ROOT, CORE, MODELS_DIR, rlBots, getBot, rollCheatMods };
