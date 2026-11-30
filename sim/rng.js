'use strict';
// 시드 난수. 같은 시드 → 같은 판 (엔진과 봇은 newGame 에 준 rng 만 쓰므로 완전히 재현된다).

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 기준 시드 + 판 번호 → 판마다 독립된 시드. 두 덱을 같은 판 번호로 돌리면 상대 덱·영웅 능력·치트·선공이 같아진다.
function gameSeed(base, g) {
  let h = (base ^ Math.imul(g + 1, 0x9E3779B1)) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x85EBCA6B); h = Math.imul(h ^ (h >>> 13), 0xC2B2AE35);
  return (h ^ (h >>> 16)) >>> 0;
}

module.exports = { mulberry32, gameSeed };
