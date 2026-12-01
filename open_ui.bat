@echo off
rem ===== Control panel (web UI) =====
rem Double-click this once. A browser opens at http://127.0.0.1:3099  (same as http://localhost:3099)
rem Every other step (setup, demo, add/remove bots, simulation, checks) is a button on that page.
rem Keep this window open while using the panel; closing it stops the panel and its running jobs.
cd /d "%~dp0"
where node >nul 2>nul || ( echo Node.js is not installed. Install it from https://nodejs.org & pause & exit /b 1 )
node control\server.js
echo.
echo The control panel stopped. If there is an error above, send it to the developer.
pause
