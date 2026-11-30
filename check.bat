@echo off
rem ===== Self-checks =====
rem   stage 1: reproducibility, parallel = single, original duel, paired comparison
rem   stage 2: packs, bet math, shop advice, value deck, brain
rem   bots   : mock server + 4 socket bots + all concurrency scenarios (takes several minutes)
node tests\check_stage1.js 120 || exit /b 1
node tests\check_stage2.js || exit /b 1
node tests\check_bots.js 4 3
