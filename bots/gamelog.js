'use strict';
// 봇이 실제로 둔 판 기록 (data\game_log.jsonl, 한 줄에 한 판) → sim\calibrate.js 가 승률표를 보정한다 (4f).
//   { t, u(아이디), kind: 'pvp'|'ai'|'bet', ai: 'mid'|'hard', n(상대 치트 수), s(그때 덱 강도, 모르면 null), hp(영웅 능력), r(1 승 / 0 패 / 0.5 무) }
// 판이 CAL_EVERY 개 쌓일 때마다 보정을 다시 계산한다 (가벼움). 돈 버는 전략(econ_q.json)은 제어판에서 다시 학습해야 반영된다.
const fs = require('node:fs');
const path = require('node:path');
const FILE = process.env.GAME_LOG || path.join(__dirname, '..', 'data', 'game_log.jsonl');
const CAL_EVERY = 100;
let since = 0;
function record(rec) {
  if (!rec || !['pvp', 'ai', 'bet'].includes(rec.kind) || ![0, 0.5, 1].includes(rec.r)) return;
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.appendFileSync(FILE, JSON.stringify({ t: Date.now(), ...rec }) + '\n'); } catch (_) { return; }
  if (++since >= CAL_EVERY) { since = 0; try { require('../sim/calibrate.js').update(); } catch (_) {} }
}
function load(limit = 20000) {
  let txt = ''; try { txt = fs.readFileSync(FILE, 'utf8'); } catch (_) { return []; }
  const out = []; for (const l of txt.split('\n').slice(-limit)) { if (!l.trim()) continue; try { out.push(JSON.parse(l)); } catch (_) {} }
  return out;
}
module.exports = { record, load, FILE };
