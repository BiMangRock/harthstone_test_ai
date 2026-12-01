'use strict';
// 멀리건: 시작 손패에서 어떤 카드를 바꿀지.
//   basic : 비용 5 이상을 바꾼다 (예전 방식)
//   curve : 마나 곡선을 본다. 1~2코는 남기고, 3코는 2코 이하가 있거나 후공이면 남기고,
//           4코는 2·3코가 다 있을 때 한 장만, 5코 이상은 바꾼다. 같은 3코 이상이 겹치면 한 장만 남긴다.
//   value : curve + 카드 가치표(data\card_values.json)로 약한 카드는 싸도 바꾸고, 아주 좋은 4코는 2코가 있으면 남긴다
//   none  : 안 바꾼다
// 새 방식은 시뮬레이션에서 기준(basic)보다 확실히 좋을 때만 기본이 된다.
// 어떤 방식이 좋은지는 실제로 둬 보고 정한다:  node sim\mulligan.js [--pairs=400] [--gauntlet=default|fast] [--policies=curve,value]  → data\mulligan.json (기본 방식)
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'data', 'mulligan.json');
const POLICIES = ['none', 'basic', 'curve', 'value'];
const FALLBACK = 'basic';   // data\mulligan.json 이 없을 때 = 예전 방식 (curve 는 재 보니 추천 덱에서 오히려 -1.9%p)

const isCoin = c => /동전/.test((c && c.name) || '');
const costOf = c => (c && Number.isFinite(c.cost) ? c.cost : 0);

// hand: 손패 카드들 ({id, name, cost, type}) · startIds: 바꿀 수 있는 카드 id · ctx: { first(선공 여부), values }
// 반환: 바꿀 카드 id 배열
function choose(policy, hand, startIds, ctx = {}) {
  const start = new Set(startIds || []);
  const cand = (hand || []).filter(c => start.has(c.id) && !isCoin(c));
  if (!cand.length || policy === 'none') return [];
  if (policy === 'basic') return cand.filter(c => costOf(c) >= 5).map(c => c.id);
  const second = ctx.first === false || (hand || []).some(isCoin);
  const vals = policy === 'value' ? (ctx.values || require('./card_values.js').load()) : null;
  const v = c => (vals && vals.values[c.name] ? vals.values[c.name].v : 0);
  const keep = new Set();
  const low = cand.filter(c => costOf(c) <= 2 && !(vals && v(c) < -0.02));
  low.forEach(c => keep.add(c.id));
  const hasTwo = low.length > 0;
  const threes = cand.filter(c => costOf(c) === 3 && !(vals && v(c) < -0.02)).sort((a, b) => v(b) - v(a));
  if (threes.length && (hasTwo || second)) { keep.add(threes[0].id); if (second && hasTwo && threes[1] && threes[1].name !== threes[0].name) keep.add(threes[1].id); }
  const hasThree = threes.some(c => keep.has(c.id));
  const fours = cand.filter(c => costOf(c) === 4).sort((a, b) => v(b) - v(a));
  if (fours.length && hasTwo && (hasThree || second || (vals && v(fours[0]) > 0.03))) keep.add(fours[0].id);
  return cand.filter(c => !keep.has(c.id)).map(c => c.id);
}

let cache;
function defaultPolicy() {
  if (cache !== undefined) return cache;
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); cache = POLICIES.includes(j.policy) ? j.policy : FALLBACK; } catch (_) { cache = FALLBACK; }
  return cache;
}

module.exports = { choose, defaultPolicy, POLICIES, FILE, FALLBACK };

// ---- 어떤 방식이 좋은지 실제로 재기: 같은 판(같은 시드)에서 방식만 바꿔 쌍 비교
if (require.main === module) {
  const o = Object.fromEntries(process.argv.slice(2).filter(a => a.startsWith('--')).map(a => { const [k, v] = a.slice(2).split('='); return [k, v ?? true]; }));
  const pairs = +(o.pairs || 400), base = o.base || 'basic';
  const { Gauntlet } = require('./gauntlet.js'), { E } = require('./env.js'), Opt = require('./deck_opt.js'), D = require('./deck_rules.js');
  (async () => {
    const g = new Gauntlet(o.gauntlet || 'default'), t0 = Date.now();
    const vd = Opt.valueDeck(D.Collection.all());
    const decks = [['추천 덱', E.defaultDeckList()], ...(vd ? [['가치표 덱', vd]] : [])];
    console.log(`멀리건 방식 비교: 기준 ${base} · 덱 ${decks.length}개 × ${pairs}쌍 · 상대 묶음 ${o.gauntlet || 'default'} (일꾼 ${g.pool.n}개)`);
    const res = {};
    const list = o.policies ? String(o.policies).split(',').filter(p => POLICIES.includes(p)) : POLICIES;
    for (const pol of list.filter(p => p !== base)) {
      let sd = 0, sv = 0; const per = [];
      for (const [name, deck] of decks) {
        const c = await g.compare(deck, deck, pairs, { seed: 4242, mullX: pol, mullY: base });
        per.push({ deck: name, diff: c.diff, se: c.se, z: c.z }); sd += c.diff; sv += c.se * c.se;
        console.log(`  ${pol.padEnd(5)} vs ${base} · ${name}: ${(c.diff * 100).toFixed(1)}%p ± ${(c.se * 196).toFixed(1)} (z=${c.z.toFixed(2)})`);
      }
      const diff = sd / decks.length, se = Math.sqrt(sv) / decks.length;
      res[pol] = { diff, se, z: se > 0 ? diff / se : 0, per };
    }
    g.close();
    // 채택: 기준보다 확실히 좋은(z ≥ 1.64) 방식 중 가장 좋은 것. 없으면 기준 그대로
    const best = Object.entries(res).filter(([, r]) => r.z >= 1.64).sort((a, b) => b[1].diff - a[1].diff)[0];
    const policy = best ? best[0] : base;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ policy, base, pairs, at: new Date().toISOString(), results: res }, null, 1));
    console.log(`\n기본 멀리건 → ${policy}${best ? ` (${base} 보다 +${(best[1].diff * 100).toFixed(1)}%p)` : ' (확실히 더 좋은 방식이 없어 그대로)'} · ${((Date.now() - t0) / 1000).toFixed(0)}초 · 저장 ${FILE}`);
  })().catch(e => { console.error('오류:', e.message); process.exit(1); });
}
