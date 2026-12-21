# Semantic search: cloud handoff (2026-12-20)

Goal (user): semantic search finished, live in the app, ready for the next release, everything verified and
tested in GitHub Actions; the user expects a FINISHED product, not a list of open items. Any half job is
finished, never reported as done.

## Repos
- App: KleiKodesh/KleiKodeshProject (this repo). Engine = submodule
  `KitveiHakodesh/CSharpBackend/SeforimLibrarySearchEngine` = Otzaria/SeforimSearchEngine (public).
- Otzaria fork: KleiKodesh/otzaria, branch `dev`.
- All semantic engine code lives in the engine's `semantic/` (read `semantic/README.md` and
  `semantic/OTZARIA-DROP-IN.md` first; engine CLAUDE.md has its rules). App side:
  `KitveiHakodesh/CSharpBackend/KitveiHakodesh.Core/SemanticSearch/`.

## User decisions (binding)
- SeforimSemanticSearch (Otzaria/SeforimSemanticSearch, submodule engine/SeforimSemanticSearch) is the future semantic
  library for Otzaria and KitveiHakodesh; self-sufficient, never edited by us. Planned: a lock so both apps can use
  the same semantic data at once - remind the user when semantic work resumes.
- The engine is a drop-in replacement for Otzaria's semantic search: exact same functionality and usage as
  otzaria_search_engine 7.6.1 `SemanticEngineBackend`; generic API; Dart as complete as C#; C# binds only what
  the app uses.
- Never copy Otzaria's code (Otzaria/otzaria-semantic-search, Otzaria/otzaria_search_engine): read it only to
  verify behaviour.
- Two modes: tandem (Otzaria / Pardes / Zayit installed: use their files in place, they download and update)
  and standalone (we download, into a folder beside the app via AppFileLocator, never AppData / Temp). Zayit is
  tandem only; Zayit's library in standalone = the Pardes pack. Otzaria model switching (model + recipe +
  vectors together) from its catalog for known recipe kinds; unknown = "needs app update".
- `otzariaCompat` stays off (the user's note: it slows search).
- Remind the user (open question): how KitveiHakodesh uses ONNX Runtime - which package/version, where its native
  files are installed or shipped (installed, portable, dev), and whether it is shared with Otzaria's copy.
- Remind the user: move our tantivy fork (KleiKodesh/tantivy, the engine's tantivy submodule) to the Otzaria org,
  then update the engine's .gitmodules and references.
- Anything faster on GitHub Actions runs there (setup counted); live tests run in GitHub Actions.

## How to work: you are the orchestrator (user, 2026-12-20)
The user asked for this explicitly for this work: it overrides the general limits on subagent count and on
separate worktrees. Still batch small related jobs into one subagent.
- You coordinate; subagents do the work. Give each task (or independent part) to a subagent with a full brief
  (goal, files, rules above and below, what "done" means). Run independent tasks in parallel (each in its own
  git worktree, rebasing onto master before pushing); keep dependent ones in order (task 6 needs tasks 1-3).
- Every subagent's result is checked by a SEPARATE verifier subagent: it checks the repos and GitHub itself
  (git log/show, tests, `gh run view` of the claimed runs), never trusts the report. Done = implemented
  fully, no stubs, the job's own tests and the CI workflows it touches pass, QA done, pushed, CI green, docs updated.
- Any gap, half job or unverified claim goes BACK to the subagent (or a new one with the full history) with the
  verifier's gap list. Repeat until the verifier passes it. Never report a half job as done.
- While subagents wait on CI they keep working on the next part; nobody waits idle.
- Report to the user only finished, verified results (and true blockers outside your control).

## Tasks, in order
1. Engine, hybrid / nearest (drop-in gaps 2-3, commit d49a06e, ABI 62): QA review of its diff and fix what it
   finds; check `nearest()` facet handling against Otzaria 7.6.1; run `tools/release/check_sync.py`; CI green.
2. Engine + app, catalog parity (Dart lifecycle, gaps 5-6): finish the WIP branches
   `wip/semantic-catalog-parity` (engine edf3bff: Dart `catalog_parity_test.dart` + `semantic/fixtures/`;
   app add3eed40: C# `SemanticCatalogParityCheck` in branch-check). Unfinished, not QA'd: finish, QA, rebase
   onto master, push to master, delete the WIP branches.
3. Engine, coverage / lifecycle (gap 4, fdfbaec, b8f7032, 58de2e5): verify complete vs Otzaria 7.6.1, tests in CI.
4. App, tandem / standalone: verify and finish detection + per-source layout for Otzaria, Pardes, Zayit
   (Zayit's own vectors: see the engine note in commit c1f1c86 for why they are not supported yet; decide whether
   they can be), Otzaria model switching; app selftests (479bffe03) and the weekly live check (04c9078b4) green.
5. Live tests: engine live workflow (a03b6db, 2ae3228) and the app's semantic check green on every leg.
6. Otzaria fork (`dev`, latest 4dea350a7): run 50557591340 was started on it.
   a. Iterate `.github/workflows/semantic_engine_live.yml` until Windows x64, Linux x64 and macOS arm64 are
      green with real semantic + hybrid searches asserted in the RELEASE app. Linux: find why the reveal mark
      never comes (don't just skip it). macOS: confirm the build hook builds a cargo target per architecture.
   b. Clean `flutter analyze` + unit tests.
   c. `build-and-announce.yml` must build the engine from source at the pinned commit (no engine v0.3.0
      release exists): verify with a run that publishes nothing.
   d. Restore the candidate-window-capped note in the fallback reason if Otzaria users see it.
7. App release readiness: move the engine pin to the newest engine master with a green native-windows run,
   dispatch `branch-check.yml`, then `release.yml` with `test: true` (builds everything, publishes nothing);
   fix anything semantic until green.

## Rules (from the user and local memory; the cloud can't read local memory)
- Claim only what was checked; unchecked = say "not checked".
- No disk caches without asking. Lazy / windowed = every layer including the DB read.
- Never a Divine Name in test text.
- Editor / viewport work (not expected here): VS Code dogma, KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md.
- Long runs only in GitHub Actions; read logs with gh and filter them.
- QA subagent (default model) on each staged diff before EVERY commit.
- Commit body ends with `User-facing: new|improved|fixed - <Area>: <sentence>` + `User-facing-he: <Hebrew>`,
  or `User-facing: none`. Never any Co-Authored-By / AI attribution line (engine and fork too).
- Every engine C ABI change bumps SE_ABI_VERSION + Dart seforimAbiVersion + C# NativeAbi.Expected together;
  regenerate THIRD-PARTY-NOTICES.md when deps change; README current in the same commit.
- Branches: push to master only in this repo and the engine (never a `claude/*` branch); the fork on `dev`.
  Submodule pins move only to engine master commits whose native-windows run is green.
- Shabbat: no work Friday after 15:45 Jerusalem time until Shabbat ends.
- Work continuously and never get stuck: if a step fails or can't be done, say so in one line, fix or re-run
  (name the workflow and inputs), and continue. Don't wait idle on CI: work on the next part meanwhile.
- Replies in English, short. End each report with one line: whether the session can be archived now, or
  what still blocks it.
