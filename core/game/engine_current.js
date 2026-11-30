'use strict';
// 학습·평가가 공통으로 쓰는 엔진. game\engine\engine.js + cards.js 는 서버(card_duel_server\public\js)에서 복사한 것.
// 서버 엔진이 바뀌면 tools\sync_engine.bat 로 다시 복사하고 node tools\update_registry.js 를 실행한다.
const path = require('node:path');
module.exports = require(path.join(__dirname, 'engine', 'engine.js'));
