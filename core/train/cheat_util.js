'use strict';
// 치트 상대 도우미 (env_server.js · eval_vs.js 공용)
// 상대 이름 뒤에 '+c<개수>' 를 붙이면 치트 상대가 된다. 예) rule2+c2, rule2+c5, rl_dqn_best+c3
// 치트 표는 game\engine\cheats.js (= 서버 public\js\cheats.js 복사본, tools\sync_engine.bat 이 같이 복사)를 그대로 쓴다.
// 게임의 배팅 모드와 같다: 2개 = 배당 300% 후보, 3개 = 400% 후보, 5개 = 500% 후보 (4개는 500% 후보에서 4개).
// 판마다 후보를 섞어 새로 뽑으므로 매 판 치트 조합이 달라진다. 같은 group(마나·할인·드로우)은 하나만.
const path = require('node:path');
const CH = require(path.join(__dirname, '..', 'game', 'engine', 'cheats.js'));

const tierOf = n => (n <= 1 ? 200 : n === 2 ? 300 : n === 3 ? 400 : 500);

function parseOpp(name) {
  const m = /^(.+)\+c(\d+)$/.exec(String(name));
  return m ? { base: m[1], cheats: Math.max(0, Math.min(9, +m[2])) } : { base: String(name), cheats: 0 };
}

function rollCheatMods(count, rng = Math.random) {
  const pool = CH.cheatCandidates(tierOf(count));
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const mods = {}, used = new Set(), ids = [];
  for (const c of pool) {
    if (ids.length >= count) break;
    if (c.group && used.has(c.group)) continue;
    if (c.group) used.add(c.group);
    mods[c.id] = c.value; ids.push(c.id);
  }
  return { mods, ids };
}

module.exports = { parseOpp, rollCheatMods, tierOf };
