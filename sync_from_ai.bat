@echo off
rem ===== Copy engine, bot code, card registry and models from the training folder (card_rl2) =====
rem The training folder is only READ, never changed.
rem Usage: sync_from_ai.bat C:\card_rl2 [model folders ...]
rem   ex)  sync_from_ai.bat C:\card_rl2 dqn dqn_cheat
rem   No model given -> dqn dqn_cheat. Only best.json is copied (bot name: rl_<folder>_best).
rem NOTE: a model (best.json) and the card registry (card_registry.json) must always be copied together.
setlocal
if "%~1"=="" ( echo Usage: sync_from_ai.bat ^<card_rl2 folder^> [model ...] & exit /b 1 )
set "AI=%~1"
if not exist "%AI%\game\engine\engine.js" ( echo Not a training folder: %AI% & exit /b 1 )
shift

if not exist core\game\engine mkdir core\game\engine
if not exist core\train mkdir core\train
for %%F in (engine.js cards.js cheats.js) do copy /Y "%AI%\game\engine\%%F" core\game\engine\ >nul || exit /b 1
for %%F in (engine_current.js rl_bot.js features3.js card_registry.json card_aliases.json) do copy /Y "%AI%\game\%%F" core\game\ >nul || exit /b 1
for %%F in (cheat_util.js play_util.js) do copy /Y "%AI%\train\%%F" core\train\ >nul || exit /b 1
echo core copied.

set "LIST="
:args
if "%~1"=="" goto done_args
set "LIST=%LIST% %~1"
shift
goto args
:done_args
if "%LIST%"=="" set "LIST=dqn dqn_cheat"
for %%M in (%LIST%) do (
  if not exist "%AI%\models\%%M\best.json" ( echo Model not found: %%M & exit /b 1 )
  if not exist models\%%M mkdir models\%%M
  copy /Y "%AI%\models\%%M\best.json" models\%%M\ >nul || exit /b 1
  echo model copied: %%M  ^(bot rl_%%M_best^)
)
node sim\cli.js bots
endlocal
