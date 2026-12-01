'use strict';
// 봇별 지시 저장 (bots\orders.json). 제어판·실행기가 같이 쓴다.
//   { 아이디: { id, type, mode, n, ai, tier, at } }   지시가 없으면(자동) 항목이 없다.
// '계속' 지시는 봇을 다시 켜도 이어지고, '한 번' 지시는 끝나면 지워진다.
const fs = require('node:fs');
const path = require('node:path');

const FILE = process.env.BOT_ORDERS || path.join(__dirname, 'orders.json');
function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function save(all) { try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(all, null, 1), 'utf8'); } catch (_) {} }
const get = username => load()[username] || null;
function set(username, order) { const all = load(); if (order) all[username] = order; else delete all[username]; save(all); }

module.exports = { load, save, get, set, FILE };
