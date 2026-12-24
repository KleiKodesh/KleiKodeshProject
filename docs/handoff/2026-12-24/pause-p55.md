p55 paused 2026-12-24 ~22:30 UTC. Everything is pushed; no uncommitted work of mine (pause-p55.patch only holds the SeforimSemanticSearch checkout drift, which is not mine).
Pushed (engine master): 91fe3de5, e82aa955, 8457fc48, 319f3b5c, cb79aed9, c0c50001, eed53649, bc832219, 942e423a, b5bf32b9; tantivy fcc4c96b, da413170, 1d7dbf37. push-checks and native-windows are green on b5bf32b9.
Next: read full-library-correctness 51662577536 (FtsLib parity) to settle item 25 (wildcard / % quote-free default vs FtsLib); then the final report. Items left: 44, 45, 51, 72, 41; 35 partial; 63 deliberate.
Worktree /home/user/wt-p55: branch master shares its ref with another worktree, which moved it to d91e74ae, so the index shows other work's inverse as staged. Do not commit from it before `git checkout -B master origin/master` (or `git reset --hard origin/master`).
Target dir /home/user/tgt-p55 kept (delete at the end).
