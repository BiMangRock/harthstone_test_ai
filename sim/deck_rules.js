'use strict';
// 덱 규칙 검사 + 컬렉션(가진 카드) 관리 + 컬렉션 안에서 무작위 덱 만들기.
// 주의: 엔진 newGame 은 규칙에 어긋난 덱을 받으면 오류 없이 '기본 덱'으로 바꿔 버린다.
//       그래서 여기서 먼저 검사하고, 틀리면 바로 오류를 낸다 (엉뚱한 덱을 평가하지 않게).
const { E } = require('./env.js');

const { CONFIG, CARD_POOL, GEN_POOL } = E;
const DECK_SIZE = CONFIG.DECK_SIZE, COPIES = CONFIG.COPIES;
const BY_NAME = new Map(CARD_POOL.map(c => [c.name, c]));
const card = name => BY_NAME.get(name);

// 무작위 덱 곡선: 엔진 buildRandomDeck 과 같은 값 (엔진 안에서 export 되지 않아 여기 적어 둠)
const AI_CURVE = { 1: 5, 2: 7, 3: 6, 4: 5, 5: 3, 6: 2, 7: 2 };
const AI_DECK_RULE = { minMinions: 16, minCheap: 18, cheapCost: 4, tries: 10 };

// 오류 문구 또는 null
function checkDeck(deck, collection = null) {
  const err = E.validateDeckList(deck);
  if (err) return err;
  if (collection) {
    const need = countOf(deck);
    for (const [n, k] of need) if (collection.count(n) < k) return `가진 카드가 모자랍니다: ${n} (${collection.count(n)}/${k})`;
  }
  return null;
}
function assertDeck(deck, collection = null, label = '덱') {
  const err = checkDeck(deck, collection);
  if (err) throw new Error(`${label}: ${err}`);
  return deck;
}

function countOf(deck) { const m = new Map(); for (const n of deck) m.set(n, (m.get(n) || 0) + 1); return m; }
const deckKey = deck => [...deck].sort().join('|');

function summary(deck) {
  const cards = deck.map(card), curve = {};
  for (const c of cards) { const k = Math.min(7, c.cost); curve[k] = (curve[k] || 0) + 1; }
  const minions = cards.filter(c => c.type === 'minion').length;
  const avgCost = cards.reduce((s, c) => s + c.cost, 0) / cards.length;
  return { minions, spells: cards.length - minions, avgCost: +avgCost.toFixed(2), curve };
}

// ---------------------------------------------------------------- 컬렉션
// 카드 이름 → 가진 장수. 같은 카드를 COPIES 장 넘게 가질 수 있지만 덱에는 COPIES 장까지만.
class Collection {
  constructor(entries = []) { this.m = new Map(); for (const [n, k] of entries) this.add(n, k); }
  static fromDeck(deck) { const c = new Collection(); for (const n of deck) c.add(n); return c; }
  static all(pool = GEN_POOL) { return new Collection(pool.map(c => [c.name, COPIES])); }
  static fromJSON(o) { return new Collection(Object.entries(o)); }
  toJSON() { return Object.fromEntries(this.m); }
  clone() { return new Collection(this.m); }
  add(name, k = 1) {
    if (!BY_NAME.has(name)) throw new Error('존재하지 않는 카드: ' + name);
    this.m.set(name, (this.m.get(name) || 0) + k); return this;
  }
  count(name) { return this.m.get(name) || 0; }
  usable(name) { return Math.min(COPIES, this.count(name)); }   // 덱에 넣을 수 있는 장수
  names() { return [...this.m.keys()].filter(n => this.m.get(n) > 0); }
  usableTotal() { let s = 0; for (const n of this.names()) s += this.usable(n); return s; }
  size() { let s = 0; for (const k of this.m.values()) s += k; return s; }
}

// ---------------------------------------------------------------- 컬렉션 안에서 무작위 덱
// 엔진 buildRandomDeck 과 같은 방식(마나 곡선을 조금 흔들어 코스트별로 뽑고, 하수인·저코스트 최소 수 확인).
// 컬렉션이 모든 카드를 2장씩 가지면 엔진 무작위 덱과 같은 분포가 된다.
function randomDeck(rng, collection = null) {
  const pool = collection
    ? GEN_POOL.filter(c => collection.usable(c.name) > 0).concat(
        CARD_POOL.filter(c => !GEN_POOL.includes(c) && collection.usable(c.name) > 0))   // 보상 전용 카드도 가지고 있으면 사용
    : GEN_POOL;
  const cap = c => (collection ? collection.usable(c.name) : COPIES);
  const total = pool.reduce((s, c) => s + cap(c), 0);
  if (total < DECK_SIZE) throw new Error(`덱을 만들 카드가 모자랍니다 (${total}/${DECK_SIZE}장)`);
  const costs = [...new Set(pool.map(c => c.cost))].sort((a, b) => a - b);
  let best = null;
  for (let t = 0; t < AI_DECK_RULE.tries; t++) {
    const curve = { ...AI_CURVE };
    for (let i = 0; i < 3; i++) {
      const a = costs[Math.floor(rng() * costs.length)], b = costs[Math.floor(rng() * costs.length)];
      if ((curve[a] || 0) > 1) { curve[a]--; curve[b] = (curve[b] || 0) + 1; }
    }
    const deck = [], used = {};
    const take = c => { deck.push(c.name); used[c.name] = (used[c.name] || 0) + 1; };
    const free = c => (used[c.name] || 0) < cap(c);
    for (const cost of costs) {
      for (let need = curve[cost] || 0; need > 0; need--) {
        const p = pool.filter(c => c.cost === cost && free(c));
        if (!p.length) break;
        take(p[Math.floor(rng() * p.length)]);
      }
    }
    while (deck.length < DECK_SIZE) {
      const p = pool.filter(free);
      if (!p.length) break;
      take(p[Math.floor(rng() * p.length)]);
    }
    best = deck;
    const s = summary(deck);
    if (deck.length === DECK_SIZE && s.minions >= AI_DECK_RULE.minMinions &&
        deck.filter(n => card(n).cost <= AI_DECK_RULE.cheapCost).length >= AI_DECK_RULE.minCheap) break;
  }
  return assertDeck(best, collection, '무작위 덱');
}

module.exports = { DECK_SIZE, COPIES, card, checkDeck, assertDeck, countOf, deckKey, summary, Collection, randomDeck };
