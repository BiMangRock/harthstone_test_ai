@echo off
rem ===== Offline economy simulation (no server needed) =====
rem 5 bots start as new accounts (100 gold, starter cards, recommended deck), play, earn gold,
rem open packs / craft / re-optimize decks / bet, and the report shows whether the deck really gets stronger.
rem Usage: economy.bat [games per bot]      (default 60; result: out\economy_*.html)
setlocal
set "G=%~1" & if "%G%"=="" set "G=60"
node sim\economy_sim.js --bots=5 --games=%G% --bench=120 --benchEvery=15
endlocal
