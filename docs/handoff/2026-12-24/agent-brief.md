# Common brief for the audit implementation agents (read fully)

Repo: Otzaria/SeforimSearchEngine (push to `master` only; never a claude/* branch). Make your own worktree:
`git -C /home/user/eng-p fetch -q origin master && git -C /home/user/eng-p worktree add /home/user/wt-<yourname> origin/master`
then `cd /home/user/wt-<yourname> && git submodule update --init -q engine/tantivy engine/SeforimSemanticSearch`.
Build/test env: `export OTZARIA_FAISS_DIR=/home/user/eng-p/.faiss/faiss-x86_64-unknown-linux-gnu CARGO_TARGET_DIR=/home/user/engine-rename/target`
(shared target dir: cargo serialises builds; that's fine). Tests: `cargo test -q -p engine-tests --no-default-features --test units -- <filter>`.
Read CONTRIBUTING.md and CLAUDE.md of the repo first and follow them.

Background: an audit + a multi-model debate + a weighted vote decided the work items in
/tmp/claude-0/s/639782301836/scratchpad/ballot.md (V1..V18; all passed). Details and file:line evidence:
audit_review.md and round answers summarised in round2_msg.md (same folder). Implement ONLY your items, exactly as voted.

Rules (maintainer's):
- Workflow: write ALL your code first, then build + test ONCE, commit, `git pull --rebase origin master`, push ONCE, run CI once and
  verify it with gh (push-checks.yml on your commit; plus any workflow your items name). Don't iterate on tiny steps. No review subagents
  (the orchestrator reviews your diff).
- Commits: body ends with `User-facing: none` or `User-facing: new|improved|fixed - <Area>: <sentence>` (engine repo has no glossary
  requirement); NO Co-Authored-By / AI attribution lines. Never amend, never force push.
- C ABI change: bump SE_ABI_VERSION (engine/src/ffi.rs) + Dart seforimAbiVersion (otzaria/lib/native.dart) + C# NativeAbi.Expected together;
  `python3 dev/release/check_sync.py` must pass. If another agent bumped the ABI before you, take current+1 at rebase time.
- Never change the index format. No caches without the maintainer's OK. Lazy/windowed all the way down. No hacks.
- Never a Divine Name in test text. English in code/comments/commits.
- Claim only what you checked/measured; unchecked = "not checked". Long runs/timings only in GitHub Actions.
- Other agents work in parallel on other files; keep hunks in shared files (ffi.rs, options.rs, searcher.rs, docs) small; rebase, don't overwrite.
- Docs (ENGINE-REFERENCE.md, README tables, doc comments) current in the same commit.
- Otzaria fork (only if your items say so): KleiKodesh/otzaria branch `engine-integration` ONLY (clone at /home/user/otz-fork; never push to
  Otzaria/otzaria, never open PRs/issues/comments there).
- Report at the end: commits (sha), what changed per V item, tests run and results, CI run ids + conclusions, what was not checked.
- NEW OVER OLD (maintainer, 2026-12-24): a new design deletes the old code in the same change - no old path kept for
  older data, "just in case" or as a fallback, and no switch to reach it. Can't serve a case with the new design?
  Stop and report it with the code line. Never fall back silently; never a half job.
- FEW PUSHES (maintainer, 2026-12-24): GitHub Actions is saturated (each master push = ~13 push-checks jobs, never
  cancelled). Batch your work: commit locally, push at most once per hour of work (or when done), never a push per
  small fix. Judge CI on the newest master commit that contains your work; don't dispatch extra workflows that an
  upcoming push will run anyway; cancel your own superseded dispatched runs.
