@echo off
rem ===== Copy the economy rule files from the GAME SERVER folder (card_duel_server2) =====
rem   public\js\shop.js progress.js economy.js pvp.js  ->  core\server_js\
rem   sim\rules.js uses these when present (pack rates, pity, craft/dust costs, bet tiers, PvP reward),
rem   so the simulation and the bots follow exactly the same numbers as the live server.
rem   The server folder is only READ.
rem Usage: sync_from_server.bat C:\card_duel_server2
rem NOTE: the ENGINE (engine.js / cards.js / cheats.js) is NOT copied here on purpose:
rem       it must match the trained models' card registry. Update it the normal way:
rem       card_rl2\tools\sync_engine.bat <server>  ->  (retrain if needed)  ->  sync_from_ai.bat <card_rl2>
setlocal
if "%~1"=="" ( echo Usage: sync_from_server.bat ^<card_duel_server2 folder^> & exit /b 1 )
if not exist "%~1\public\js\shop.js" ( echo Not a server folder: %~1 & exit /b 1 )
if not exist core\server_js mkdir core\server_js
for %%F in (shop.js progress.js economy.js pvp.js) do (
  if exist "%~1\public\js\%%F" ( copy /Y "%~1\public\js\%%F" core\server_js\ >nul && echo copied %%F ) else ( echo missing %%F )
)
node -e "console.log('rules from server:', require('./sim/rules.js').fromServer)"
endlocal
