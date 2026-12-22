# Semantic search: cloud handoff (2026-12-21)

Goal (user): semantic search finished, live in the app, ready for the next release, everything verified and
tested in GitHub Actions; the user expects a FINISHED product, not a list of open items. Any half job is
finished, never reported as done. Earlier tasks (engine drop-in, catalog parity, our Otzaria copy's live tests,
release readiness) are DONE; this file lists what is left.

## Repos
- App: KleiKodesh/KleiKodeshProject (this repo). Engine = submodule
  `KitveiHakodesh/CSharpBackend/SeforimLibrarySearchEngine` = **Otzaria/SeforimSearchEngine** (moved and renamed;
  the old KleiKodesh/SeforimLibrarySearchEngine address redirects). Attach it with push access.
- Engine layout (909fc41, the user's design, binding): `engine/` = Rust engine only (hebrew-fts, seforim-engine,
  test-support, user-docs, submodules tantivy + SeforimSemanticSearch); `bindings/` = the C wrapper API
  (`bindings/c/engine-ffi`, `bindings/c/semantic-ffi`) + the C# and Dart APIs (`bindings/csharp`, `bindings/dart`);
  `otzaria/lib` (Otzaria's code for the engine: Dart seforim_search_sqlite + otzaria-compat) and `otzaria/demo`;
  `kitveihakodesh/lib` (SeforimSearch.SeforimDb) and `kitveihakodesh/demo` (SeforimSearch.Demo). The demos double
  as each side's test project. Folder names are plain and language-agnostic (`lib`, `demo`); the user rejected
  `code`, `src`, `library` and project-named folders. MORE RESTRUCTURING IS COMING from the user: ask what, do it
  fast, push each step to engine master right away so the user sees it live in the repo (speed over waiting on CI).
  `semantic/` = the OLD semantic code, kept until the C# port below is proven, then deleted. Read the engine's README, CLAUDE.md, CONTRIBUTING.md.
- SeforimSemanticSearch (Otzaria/SeforimSemanticSearch) = the FUTURE semantic library for Otzaria and
  KitveiHakodesh; submodule `engine/SeforimSemanticSearch`, integrated opt-in in `engine/semantic-ffi`
  (5a63a01); self-sufficient, never edited by us.
- Our copy of the Otzaria app: KleiKodesh/otzaria, branch `dev` (say "our Otzaria copy", not "the fork").
  It stays on engine 58de2e5 until the user decides it moves to SeforimSemanticSearch.
- Private backup KleiKodesh/temp-backup-engine: the paused audit's unfinished patch (task 7).

## User decisions (binding)
- Engine repo stays clean: only full-text search + the current FAISS semantic engine (SeforimSemanticSearch).
  Our OLD semantic code (engine `semantic/`) is PORTED TO C# in the app, in its own project
  `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Semantic` (nothing semantic mixed into other Core files beyond
  call sites). Do NOT delete the old code from the engine until the port is proven and the app switched.
- Semantic never pollutes the core: in the engine it lives in its own folders, behind an opt-in feature; the
  core builds and tests with it off.
- Folder rule for every contributor and agent (engine CONTRIBUTING.md): app-specific work only in its app's folder.
- Engine README stays short, in SeforimSemanticSearch's README style; the commit that finishes a roadmap item
  flips its mark; details go in engine `docs/`.
- Chunk keys: their own store file beside the app (AppFileLocator), never inside the full-text index; no forced
  full-text rebuild.
- Never copy Otzaria's code: read it only to verify behaviour. `otzariaCompat` stays off.
- SeforimSemanticSearch's LICENSE is personal-use ("All rights reserved"; no use in distributed libraries/apps
  without written permission). It stays OFF by default and never in a release until the user confirms
  permission (question asked, not yet answered).
- Zayit pack location stays in the library's own folder (user's 2026-12-08 decision); offer "beside the app"
  to the user as an option in the final report.

## Reminders for the user (raise when semantic work finishes)
- A lock so Otzaria and KitveiHakodesh can use the same semantic data at the same time.
- How KitveiHakodesh uses ONNX Runtime: Microsoft.ML.OnnxRuntime.Managed 1.28.0 + our own win-x64
  `onnxruntime.dll` (onnxruntime-native.yml), committed at KitveiHakodesh.Core/OnnxRuntime and shipped at
  `<app>\KitveiHakodeshService\onnxruntime.dll` (installed and portable, read from build files; not checked in a
  built package); never shared with Otzaria's copy.
- Move our tantivy fork (KleiKodesh/tantivy, the engine's tantivy submodule) to the Otzaria org, then update
  the engine's .gitmodules and references.
- Our Otzaria copy: Android release signing needs its keystore secret; its model download can stall for minutes.
- When our Otzaria copy should switch to SeforimSemanticSearch.

## How to work: you are the orchestrator
The user asked for this explicitly: it overrides the general limits on subagent count and worktrees.
- You coordinate; subagents do the work, each with a full brief, in parallel where independent, each in its OWN
  worktree. Before every commit: rebase onto origin/master and check `git diff --cached --stat origin/master`
  shows only its files (a stale tree once reverted others' commits; restored in 5aa87d004).
- A SEPARATE verifier subagent checks each result in the repos and GitHub itself; gaps go back to the worker.
- Workers decide themselves; they report to you only at the end or for a decision that changes a user-made
  design. You decide; ask the user only true user decisions. True blockers: note in one line and keep going.
- Commit and push periodically: each finished, reviewed piece goes to master right away.
- Report to the user in short notices only; finished, verified results.

## State at the cloud handoff (2026-12-21, ~22:45 Jerusalem) - do these first
- Engine restructure pushed as 909fc41 (QA: no broken paths; CI not checked). Follow-ups: `bindings/dart/README.md:8`
  still lists `seforim_search_sqlite/` under bindings/dart (now otzaria/lib); the app may reference old engine paths
  (engine/bindings/..., kitveihakodesh/csharp/...): grep and fix them when the app pin moves (our Otzaria copy stays
  on 58de2e5: leave it). Check engine CI (ci.yml, native-windows) on 909fc41 and fix what fails.
- Task 2 (resolver) is on app master as 5efdb09a1 (WIP branch deleted) but NOT verified: run a verifier (line by line
  vs Rust: Repeats budget, MovedPlaces/FairPlaces, CompleteWindowSpans, BalancedContextText, DaasCleaner, penalty
  defaults, moved-text pass order book-id vs Rust index order, row-alone notes) and read the "resolver parity:" lines
  of the otzaria meivin/daas/merged jobs (Semantic search check runs 50886024246 / 50885990980, running at handoff).
  `IChunkKeyLibrary.RowsOfBook` must become a real windowed seforim.db read in the app (Part 5).
  Branch check 50886037260 failed only in vitest (task 8, not ours).
- Task 3 (install): branch `wip/semantic-port-install-2` (2beb1722f, on 31c3c0a3d). Builds locally; Writer.cs,
  Compact.cs, Verify.cs, per-OS disk-full check, Unix flock, parity harness (oxv-ref install_parity.rs +
  OxvInstallParityCheck.cs) written. NOTHING run, no QA. Left: QA; add the semantic-search-check.yml job (synthetic
  chain per codec f32/i8vec/rot; real chain otzaria-vectors-a31f7627 v43 base from release
  vectors-qa491-windows-v43-20261212161059 + v43-v44 delta from vectors-qa491-windows-delta-v44-20261218123905;
  cross-process lock both ways expecting busy; disk-full on a small diskpart VHD expecting no_space); iterate until
  identical; rebase; push master; delete wip/semantic-port-install and -2.
- Task 6 (combined search): engine branch `wip/combined-search-2` (324baa4, on 3154465), NOT rebased onto 909fc41
  (conflicts: AGENTS.md, CLAUDE.md, the ABI line in bindings/c/engine-ffi/src/lib.rs; new files must move to
  bindings/c/semantic-ffi/src/combined.rs, bindings/csharp/.../Semantic/CombinedSearch.cs,
  bindings/dart/.../sss/combined.dart; ci.yml paths). Local: Rust lib tests 5/5, C# semantic tests pass, check_sync ok
  at ABI 67 (all three bumped; the app has no own expected value). Left: rebase, dart test + dart analyze, QA, push
  engine master, CI on 3 OSes, README item still flipped, delete wip/combined-search and -2.

## Tasks, in order (state 2026-12-21)
1. Done on master: Query/ (parity job `query-parity`), Pardes/ (`pardes-knn-parity`), Otzaria/ vector set
   reader + scan (e0e562117, oxv parity), ChunkKeys/ chunker + store (6b12eb678, 5991b5542, b72e0903a; confirm
   its parity job is green).
2. Part 3(c), Otzaria resolver + search. WIP branch `wip/semantic-port-resolver` (0f4bec0ec, on b72e0903a;
   unbuilt, unreviewed): OtzariaLineSearch.cs, SemanticSearchCheck/ResolverParityCheck.cs, workflow edits.
   Port `semantic/otzaria-semantic/src/semantic.rs`, `semantic_resolver.rs`, `semantic_moves` (read at engine
   a0979552) - only what the app calls (FtsLib/Index/FtsSeforimIndex.cs:55-160: SemanticSearch(K, Books) ->
   NeedRows, AddVectorRows, VectorsLibraryChanged, VectorsInfoJson, VectorsDirInfo; SemanticSearcher.cs); on
   ChunkKeyStore + seforim.db (windowed), not the full-text index. Parity in the otzaria meivin/daas/merged
   jobs, Rust vs C# in the same run. Finish, review, push to master, delete the branch.
3. Part 4, install / compact / verify. WIP branch `wip/semantic-port-install` (31c3c0a3d, on b72e0903a;
   unbuilt, unreviewed): SerdeJson.cs, SetFiles.cs, Install.cs, 2 lines in Oxv.cs. Next: add PackageReferences
   ZstdSharp.Port 0.8.8 + System.IO.Hashing 10.x to KitveiHakodesh.Semantic.csproj and build; write Writer.cs
   (writer.rs), Compact.cs (compact.rs), Verify.cs (scrub / dir_info / retire); parity: extend
   SemanticSearchCheck/oxv-ref with install/compact/verify modes + a job (synthetic base+delta for every codec +
   the real v43->v44 chain; mask set.json created_at; compare error kind tags, not messages). Untested points:
   FileStream.Lock vs Rust's lock, the disk-full HResult check. Review, push to master, delete the branch.
4. Part 5: switch the app to the C# paths (Query, Pardes, Otzaria, ChunkKeys); remove EVERY app use of
   SeforimSearch.Engine semantic APIs (incl. BookChunkKeys in the full-text index build); the app builds
   against an engine without semantic exports; then drop the Rust side of the parity jobs (keep C#-only
   regression checks); all semantic checks green (semantic-search-check, branch-check SEMANTIC-PACK, selftests).
5. Engine: delete `semantic/` and every old semantic part of the bindings (ABI bump in SE_ABI_VERSION + Dart
   seforimAbiVersion + C# NativeAbi.Expected, check_sync, notices, README roadmap item flipped, CLAUDE.md);
   then move the app's engine pin (only to an engine master commit with green native-windows).
6. Engine step C, combined search. WIP branch `wip/combined-search` in the engine (3154465, on 5a63a01;
   unbuilt, unreviewed): engine/semantic-ffi/src/combined.rs, C# CombinedSearch.cs, Dart sss/combined.dart,
   tests, ci.yml, ABI files, README/CLAUDE/AGENTS. One API that runs a query through full-text AND
   SeforimSemanticSearch and returns one list ranked by both (fusion with weights as options; filters/paging
   on both; dedupe by book+line; each hit says which side found it); behind the opt-in feature; C ABI + C# +
   Dart + tests + CI on three OSes; ABI bump; README item flipped. Not wired into the apps. Finish, review,
   push to engine master, delete the branch.
7. Resume the user-case audit on top of the port (redo from the backup patch in KleiKodesh/temp-backup-engine
   and JOURNEYS.md; workflow semantic-search-journeys.yml): new user; Otzaria / Pardes / Zayit installed,
   uninstalled and switched between in every order, while open and closed; interrupted download + restart; two
   windows; read-only, Hebrew, space and long paths; low disk; offline; search after the library is deleted
   (bug E). Each case a leg that drives it as the user does and passes; every bug fixed with its test.
8. Known: branch-check fails on another session's vitest mock (`isVstoEnvironment`): leave it to its owner;
   no NEW failures.

## Rules (from the user and local memory; the cloud can't read local memory)
- Claim only what was checked; unchecked = say "not checked".
- No disk caches without asking. Lazy / windowed = every layer including the DB read; never whole sets in memory.
- Files only beside the app via AppFileLocator; never %AppData% / %LocalAppData% / %TEMP%.
- Never a Divine Name in test text.
- Long runs only in GitHub Actions; read logs with gh and filter them. Speed comparisons in the same CI run.
- QA review (code-review skill or a QA subagent, default model) on each staged diff before EVERY commit.
- Commit body ends with `User-facing: new|improved|fixed - <Area>: <sentence>` + `User-facing-he: <Hebrew>`,
  or `User-facing: none`. Never any Co-Authored-By / AI attribution line (app, engine and our Otzaria copy).
- Every engine C ABI change bumps SE_ABI_VERSION + Dart seforimAbiVersion + C# NativeAbi.Expected together;
  regenerate THIRD-PARTY-NOTICES.md when deps change; README current in the same commit.
- Editor / viewport work (not expected here): VS Code dogma, KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md.
- Branches: push to master only in this repo and the engine (never a `claude/*` branch). The WIP branches above
  were saved at the handoff stop: never push to them; check one out locally, finish it, push the result to
  master, then delete the remote WIP branch. Before committing, `git checkout -B master origin/master` (so the
  stop hook checks master). Our Otzaria copy on `dev`. Submodule pins move only to
  engine master commits whose native-windows run is green.
- Shabbat: no work Friday after 15:45 Jerusalem time until Shabbat ends.
- Work continuously and never get stuck: if a step fails or can't be done, say so in one line, fix or re-run
  (name the workflow and inputs), and continue. Don't wait idle on CI.
- Replies in English, short notices. End each report with one line: whether the session can be archived now,
  or what still blocks it.
