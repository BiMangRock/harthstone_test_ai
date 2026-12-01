'use strict';
// 봇 닉네임: "봇_" + 꾸밈말 + 이름  (예: 봇_친절한금자씨, 봇_졸린두부)
// 서버 규칙: 2~12자, 한글·영문·숫자·밑줄(_)만 (띄어쓰기 불가), 다른 사람 닉네임·아이디와 겹치면 안 됨
const ADJ = ['친절한', '졸린', '용감한', '수상한', '배고픈', '느긋한', '엉뚱한', '까칠한', '해맑은', '소심한', '우아한', '당당한', '말많은', '눈치빠른', '부지런한',
  '게으른', '신난', '심각한', '야무진', '허당', '전설의', '떠돌이', '잠꾸러기', '뚝딱', '번개', '조용한', '시끄러운', '뻔뻔한', '착한', '쿨한'];
const NOUN = ['금자씨', '두부', '고양이', '너구리', '감자', '호떡', '펭귄', '판다', '수달', '다람쥐', '만두', '떡볶이', '도깨비', '마법사', '기사', '해적', '농부', '탐정',
  '요리사', '시인', '곰돌이', '병아리', '거북이', '참새', '여우', '오리', '복어', '문어', '부엉이', '카드꾼'];
const OK = /^[A-Za-z0-9_가-힣]{2,12}$/;

// rng() → [0,1). taken: 이미 쓴 닉네임(소문자 비교). 겹치면 숫자를 붙인다.
function makeNick(rng = Math.random, taken = new Set()) {
  for (let i = 0; i < 400; i++) {
    const a = ADJ[Math.floor(rng() * ADJ.length)], n = NOUN[Math.floor(rng() * NOUN.length)];
    let nick = `봇_${a}${n}`;
    if (i >= 200) nick = nick.slice(0, 10) + String(Math.floor(rng() * 90) + 10);
    if (OK.test(nick) && !taken.has(nick.toLowerCase())) return nick;
  }
  return `봇_${Date.now().toString(36).slice(-6)}`;
}
module.exports = { makeNick, ADJ, NOUN, OK };
