@echo off
rem ===== Demo: socket bots + browser bots + live dashboard =====
rem Usage: start_demo.bat [server] [socket bots] [browser bots]
rem   ex)  start_demo.bat http://localhost:3000 6 2
rem Then open  http://localhost:3100  (dashboard). Ctrl+C to stop (bots in a match surrender and leave).
rem First time: npm install  /  node bots\accounts.js create 8 --server=...  /  (browser bots) npx playwright install chromium
setlocal
set "SRV=%~1" & if "%SRV%"=="" set "SRV=http://localhost:3000"
set "NS=%~2" & if "%NS%"=="" set "NS=6"
set "NB=%~3" & if "%NB%"=="" set "NB=0"
node demo\runner.js --server=%SRV% --socket=%NS% --browser=%NB% --headed --speed=human --budget=light --port=3100
endlocal
