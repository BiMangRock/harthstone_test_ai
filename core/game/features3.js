'use strict';
// 상태/행동 → 숫자 특징 변환 (v3). 학습(train\env_server.js)과 JS 추론(game\rl_bot.js)이 같은 코드를 쓴다.
// v2(card_rl) 와 달라진 점
//  - 행동 종류에 HERO_POWER(영웅 능력) 추가 → 7종
//  - 하수인 자리 선택: 하수인 카드 내기(PLAY_CARD)를 놓을 자리(0..내 하수인 수)마다 따로 펼친다 (expandLegal).
//    행동 특징에 자리 번호와 '놓일 자리의 왼쪽/오른쪽 하수인'을 넣는다 (양옆 효과 학습용).
//  - 개체 특징에 전장 위치·피해 입음·지금 공격 가능 등 추가, 전역 특징에 영웅 능력(나/상대, 사용 여부) 추가
//  - 번호표는 game\card_registry.json (tools\update_registry.js 로 만든다). 번호표에 없는 카드/키워드는 '모름'으로 처리.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ACTION_TYPES = ['END_TURN', 'PLAY_CARD', 'ATTACK', 'CHOOSE', 'TARGET', 'HERO_ATTACK', 'HERO_POWER'];
const TK = { NONE: 0, HERO_ME: 1, HERO_OPP: 2, MINION_ME: 3, MINION_OPP: 4, HAND: 5 };
const N_TK = 6;
const N_POS = 9;          // 0 = 자리 없음, 1..8 = 자리 0..7
const GRP = { HAND: 0, MY_BOARD: 1, OPP_BOARD: 2, OTHER: 3 };
const F0 = 32;            // 개체 기본 특징 수
const G_TOTAL = 128;      // 전역 특징 수 (남는 칸은 0)
const REG_FILE = process.env.CARD_REGISTRY || path.join(__dirname, 'card_registry.json');
const ALIAS_FILE = path.join(__dirname, 'card_aliases.json');

const num = v => (typeof v === 'number' && isFinite(v) ? v : 0);
const r4 = v => Math.round(v * 1e4) / 1e4;

function prefixHash(reg, counts) {
  const j = JSON.stringify([reg.names.slice(0, counts.names), reg.effs.slice(0, counts.effs), reg.kws.slice(0, counts.kws), reg.hps.slice(0, counts.hps)]);
  return crypto.createHash('sha1').update(j).digest('hex').slice(0, 16);
}

// 하수인 카드 내기를 자리별로 펼친 합법 행동 목록. 행동 i 는 이 목록의 i 번째. (pos 가 붙은 행동은 엔진이 그대로 받는다)
function expandLegal(view, usePos = true) {
  const legal = view.legal || [];
  if (!usePos || view.pending) return legal;
  const n = view.me.board.length;
  if (n === 0) return legal;
  const handType = new Map(view.me.hand.map(c => [c.id, c.type]));
  const out = [];
  for (const a of legal) {
    if (a.type === 'PLAY_CARD' && handType.get(a.cardId) === 'minion') {
      for (let p = 0; p <= n; p++) out.push({ ...a, pos: p });
    } else out.push(a);
  }
  return out;
}

function makeFeaturizer(E, { quiet = false } = {}) {
  if (!fs.existsSync(REG_FILE)) throw new Error('번호표가 없습니다: ' + REG_FILE + '  → node tools\\update_registry.js 를 먼저 실행하세요.');
  const reg = JSON.parse(fs.readFileSync(REG_FILE, 'utf8'));
  const caps = reg.caps;
  let aliases = {};
  try { aliases = JSON.parse(fs.readFileSync(ALIAS_FILE, 'utf8')).aliases || {}; } catch (e) { /* 없음 */ }
  const nameId = new Map(reg.names.map((n, i) => [n, i + 1]));
  const effId = new Map(reg.effs.map((t, i) => [t, i + 1]));
  const hpId = new Map(reg.hps.map((t, i) => [t, i + 1]));
  const kws = reg.kws;
  const idOfName = n => nameId.get(aliases[n] || n) || 0;

  // 엔진에 번호표에 없는 카드가 있으면 경고 (학습은 되지만 그 카드는 '모름'으로 보인다)
  const missNames = E.CARD_POOL.filter(c => !aliases[c.name] && !nameId.has(c.name)).map(c => c.name);
  const missHp = (E.HERO_POWER_IDS || []).filter(h => !hpId.has(h));
  if ((missNames.length || missHp.length) && !quiet && !process.env.RL_QUIET) {
    process.stderr.write(`[features3] 경고: 번호표에 없는 카드 ${missNames.length}장 / 영웅 능력 ${missHp.length}개 (${[...missNames, ...missHp].slice(0, 5).join(', ')}) → node tools\\update_registry.js 를 실행하세요.\n`);
  }

  const DEATH = ['deathCopy', 'deathGain', 'deathArmor', 'deathBuffAll', 'deathGrave'];
  const TRIG = ['spellburst', 'spellAura', 'onSpellDraw', 'onSpellFireball', 'endCast', 'endRecast', 'endAttack',
    'endCorpses', 'endScatter', 'endBait', 'endSteal', 'startSpend', 'leechBoost', 'rc', 'runes'];

  // where: 0 손패, 1 내 전장, 2 상대 전장, 3 기타(발견 선택지 등) / idx: 전장 위치 / ctx: {mana}
  function entity(c, where, idx, ctx) {
    const e = c.effect;
    const canAtk = where === 1 && num(c.atk) > 0 && !c.attacked && !c.frozen && !c.cantAttack && !c.stunned && !c.resting && !c.confused
      && (!c.summoned || c.charge || c.rush) ? 1 : 0;
    const x = [
      num(c.cost) / 10, num(c.atk) / 10, num(c.hp) / 10, num(c.maxHp) / 10,
      c.type === 'minion' ? 1 : 0, c.type === 'spell' ? 1 : 0,
      c.shield ? 1 : 0, c.taunt ? 1 : 0, c.charge ? 1 : 0, c.rush ? 1 : 0,
      c.lifesteal ? 1 : 0, c.elusive ? 1 : 0, c.revive ? 1 : 0,
      DEATH.some(k => c[k]) ? 1 : 0, c.onAttackCopy ? 1 : 0, c.twin ? 1 : 0,
      num(c.overload) / 5, num(c.lifeCost) / 5, e ? num(e.value) / 10 : 0,
      c.attacked ? 1 : 0, c.summoned ? 1 : 0, c.frozen ? 1 : 0,
      c.dynCost ? 1 : 0, TRIG.some(k => c[k]) ? 1 : 0,
      // ---- v3 추가 ----
      (where === 1 || where === 2) ? (idx + 1) / 7 : 0,                       // 전장 위치
      num(c.maxHp) > num(c.hp) ? 1 : 0,                                       // 피해 입음
      canAtk,                                                                   // 지금 공격 가능(내 하수인)
      where === 0 && num(c.cost) <= ctx.mana ? 1 : 0,                          // 지금 낼 수 있는 비용(손패)
      c.stealth ? 1 : 0, c.poison ? 1 : 0,
      idOfName(c.name) === 0 ? 1 : 0,                                          // 번호표에 없는 카드(토큰 등)
      0,
    ];
    const kw = [];
    for (let s = 0; s < kws.length; s++) {
      const v = c[kws[s]];
      if (!v) continue;
      kw.push([s, typeof v === 'number' ? Math.max(-1, Math.min(1, v / 5)) : 1]);
    }
    return { nm: idOfName(c.name), ef: (e && effId.get(e.type)) || 0, x, kw };
  }

  function globalVec(view, nLegal) {
    const me = view.me, op = view.opp, p = view.pending;
    const g = [
      me.hp / 30, num(me.armor) / 20, num(me.mana) / 10, num(me.maxMana) / 10,
      me.hand.length / 10, num(me.deckCount) / 30, num(me.heroAtk) / 10, me.heroAttacked ? 1 : 0,
      num(me.fatigue) / 5, num(me.corpses) / 10, num(me.overloadNext) / 5, num(me.locked) / 5,
      me.board.length / 7, (me.grave ? me.grave.length : 0) / 10, me.eclipse ? 1 : 0, num(me.spellTax) / 5,
      op.hp / 30, num(op.armor) / 20, num(op.mana) / 10, num(op.maxMana) / 10,
      num(op.handCount) / 10, num(op.deckCount) / 30, num(op.heroAtk) / 10, num(op.fatigue) / 5,
      num(op.corpses) / 10, op.board.length / 7, op.eclipse ? 1 : 0,
      Math.min(view.turnNo, 60) / 60, view.first === view.seat ? 1 : 0,
      p && p.kind === 'discover' ? 1 : 0, p && p.kind === 'target' ? 1 : 0,
      nLegal / 30,
      p && p.kind === 'choice' ? 1 : 0, p && p.kind === 'pocketDimension' ? 1 : 0, p && p.kind === 'fruit' ? 1 : 0,
      // ---- v3 추가: 기타 상태 ----
      num(me.maxHp) / 30, num(op.maxHp) / 30, num(me.plays) / 5, me.playLimit != null ? 1 : 0,
      me.noSpell ? 1 : 0, me.heroFrozen ? 1 : 0, op.heroFrozen ? 1 : 0, me.hangover ? 1 : 0,
      (me.dormant ? me.dormant.length : 0) / 3, (op.dormant ? op.dormant.length : 0) / 3, num(me.nextMana) / 5,
      me.heroPower && !me.heroPower.used && num(me.mana) >= num(me.heroPower.cost) ? 1 : 0,
      me.heroPower && me.heroPower.used ? 1 : 0, op.heroPower && op.heroPower.used ? 1 : 0,
    ];
    while (g.length < 64) g.push(0);
    // 영웅 능력 종류 (나 / 상대): 번호표 hps 용량만큼 원-핫 → 64 + 2×32 = 128
    const hcap = caps.hps;
    const myH = new Array(hcap).fill(0), opH = new Array(hcap).fill(0);
    const mi = me.heroPower ? (hpId.get(me.heroPower.id) || 0) : 0, oi = op.heroPower ? (hpId.get(op.heroPower.id) || 0) : 0;
    if (mi < hcap) myH[mi] = 1; if (oi < hcap) opH[oi] = 1;
    g.push(...myH, ...opH);
    while (g.length < G_TOTAL) g.push(0);
    return g.slice(0, G_TOTAL).map(r4);
  }

  // view → 관측. 행동 i 는 expandLegal(view)[i] 에 대응한다.
  function encode(view, legal) {
    legal = legal || expandLegal(view);
    const ents = [], grp = [];
    const hand = new Map(), mine = new Map(), theirs = new Map();
    const ctx = { mana: num(view.me.mana) };
    const add = (c, g, where, idx, map) => { if (map && c.id != null) map.set(c.id, ents.length); ents.push(entity(c, where, idx, ctx)); grp.push(g); return ents.length - 1; };
    view.me.hand.forEach((c, i) => add(c, GRP.HAND, 0, i, hand));
    const myIdx = view.me.board.map((c, i) => add(c, GRP.MY_BOARD, 1, i, mine));
    view.opp.board.forEach((c, i) => add(c, GRP.OPP_BOARD, 2, i, theirs));
    const p = view.pending;
    const optIdx = p && p.options ? p.options.map((c, i) => add(c || {}, GRP.OTHER, 3, i, null)) : [];
    const pendCard = p && p.card ? add(p.card, GRP.OTHER, 3, 0, null) : -1;

    const at = [], src = [], tgt = [], tk = [], pos = [], lft = [], rgt = [];
    const seat = view.seat;
    const tgtOf = t => {
      if (!t) return [-1, TK.NONE];
      if (t.kind === 'hero') return [-1, t.seat === seat ? TK.HERO_ME : TK.HERO_OPP];
      if (t.kind === 'minion') {
        if (t.seat === seat) return [mine.has(t.id) ? mine.get(t.id) : -1, TK.MINION_ME];
        return [theirs.has(t.id) ? theirs.get(t.id) : -1, TK.MINION_OPP];
      }
      if (t.kind === 'hand') return [t.seat === seat && hand.has(t.id) ? hand.get(t.id) : -1, TK.HAND];
      return [-1, TK.NONE];
    };
    for (const l of legal) {
      const ti = Math.max(0, ACTION_TYPES.indexOf(l.type));
      let s = -1;
      if (l.type === 'PLAY_CARD') s = hand.has(l.cardId) ? hand.get(l.cardId) : -1;
      else if (l.type === 'ATTACK') s = mine.has(l.attackerId) ? mine.get(l.attackerId) : -1;
      else if (l.type === 'CHOOSE') s = optIdx[l.index] != null ? optIdx[l.index] : -1;
      else if (l.type === 'TARGET') s = pendCard;
      const [t, k] = tgtOf(l.target);
      at.push(ti); src.push(s); tgt.push(t); tk.push(k);
      if (l.pos != null) {
        pos.push(Math.min(N_POS - 1, l.pos + 1));
        lft.push(l.pos > 0 && myIdx[l.pos - 1] != null ? myIdx[l.pos - 1] : -1);
        rgt.push(myIdx[l.pos] != null ? myIdx[l.pos] : -1);
      } else { pos.push(0); lft.push(-1); rgt.push(-1); }
    }
    const x = [], kwi = [], kws_ = [], kwv = [];
    ents.forEach((e, i) => {
      for (const v of e.x) x.push(r4(v));
      for (const [s, v] of e.kw) { kwi.push(i); kws_.push(s); kwv.push(r4(v)); }
    });
    return { g: globalVec(view, legal.length), nm: ents.map(e => e.nm), ef: ents.map(e => e.ef), x, f0: F0, kwi, kws: kws_, kwv, grp, at, src, tgt, tk, pos, lft, rgt };
  }

  const F = F0 + caps.kws;
  function encodeDense(view, legal) {
    const o = encode(view, legal);
    const n = o.nm.length;
    const dense = new Float64Array(n * F);
    for (let i = 0; i < n; i++) for (let j = 0; j < F0; j++) dense[i * F + j] = o.x[i * F0 + j];
    for (let k = 0; k < o.kwi.length; k++) dense[o.kwi[k] * F + F0 + o.kws[k]] = o.kwv[k];
    return { ...o, x: dense };
  }

  const counts = { names: reg.names.length, effs: reg.effs.length, kws: reg.kws.length, hps: reg.hps.length };
  const meta = {
    F, F0, G: G_TOTAL, nameCount: caps.names, effCount: caps.effs, nTypes: ACTION_TYPES.length, nTk: N_TK, nPos: N_POS,
    engine: String(E.VERSION), fmt: 'v3', reg: { ...counts, hash: prefixHash(reg, counts) },
  };

  // 저장된 모델이 이 번호표와 호환되는지 (문제 없으면 null)
  function compat(m) {
    if (m.fmt !== 'v3') return `형식이 다른 모델입니다 (${m.fmt || 'v1'}). 이 폴더(card_rl2)는 v3 모델만 씁니다`;
    for (const k of ['F', 'F0', 'G', 'nameCount', 'effCount', 'nTypes', 'nTk', 'nPos']) {
      if (m[k] !== meta[k]) return `모델의 ${k}(${m[k]})가 현재 설정(${meta[k]})과 다릅니다`;
    }
    const r = m.reg;
    if (!r) return '번호표 정보가 없는 모델입니다';
    if (r.names > counts.names || r.effs > counts.effs || r.kws > counts.kws || r.hps > counts.hps) return '모델이 현재 번호표보다 더 많은 항목을 알고 있습니다 (번호표 파일이 다른 것 같습니다)';
    if (prefixHash(reg, r) !== r.hash) return '번호표 앞부분이 모델이 학습될 때와 다릅니다 (번호표는 뒤에 추가만 해야 합니다)';
    return null;
  }

  return { encode, encodeDense, meta, ACTION_TYPES, compat, registry: reg, expandLegal };
}

module.exports = { makeFeaturizer, expandLegal, ACTION_TYPES, TK, GRP, F0, G_TOTAL, N_POS, prefixHash };
