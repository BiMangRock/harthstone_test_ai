'use strict';
// 메타 덱: 봇들이 지금 실제로 쓰는 덱 (data\meta_decks.json). 봇이 덱을 서버에 저장할 때마다 적는다.
// 덱 최적화의 '확인' 상대 묶음에 이 덱들을 넣는다 → 다른 봇들이 쓰는 덱에 강한 덱으로 자란다 (메타가 생긴다).
//   { 아이디: { name(닉네임), deck[30], heroPower, at } }
const fs = require('node:fs');
const path = require('node:path');
const FILE = process.env.META_DECKS || path.join(__dirname, '..', 'data', 'meta_decks.json');

function load() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (_) { return {}; } }
function record(username, { name, deck, heroPower } = {}) {
  if (!username || !Array.isArray(deck) || deck.length !== 30) return;
  const all = load(), prev = all[username];
  if (prev && prev.deck.join('|') === deck.join('|') && (prev.heroPower || '') === (heroPower || '')) return;
  all[username] = { name: name || username, deck: deck.slice(), heroPower: heroPower || '', at: Date.now() };
  try { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(all, null, 1)); } catch (_) {}
}
// 평가에 쓸 메타 덱: 최근 maxAgeH 시간 안에 저장된 덱, 같은 덱은 하나만, 내 덱(exclude)·내 계정(self) 빼고 최신 limit 개
function pick({ exclude = null, self = null, limit = 4, maxAgeH = 24 } = {}) {
  const key = d => [...d].sort().join('|'), ex = exclude ? key(exclude) : null, seen = new Set(), out = [];
  const list = Object.entries(load()).filter(([u, m]) => u !== self && Date.now() - m.at < maxAgeH * 3600e3).sort((a, b) => b[1].at - a[1].at);
  for (const [, m] of list) { const k = key(m.deck); if (k === ex || seen.has(k)) continue; seen.add(k); out.push(m); if (out.length >= limit) break; }
  return out;
}
module.exports = { load, record, pick, FILE };
