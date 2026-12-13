# Commits

Every commit body ends with one line per change the user will notice:

`User-facing: new|improved|fixed - <Area>: <one plain sentence>`
`User-facing-he: <the same sentence in Hebrew>`

- Area = a name from `.github/scripts/release-glossary.txt`.
- Plain words a non-programmer notices, written like a release note (Gemini copies it as is).
  Hebrew line: the author's own wording, like a note a yeshiva student reads (Gemini fixes only
  grammar and glossary terms).
- Internal-only work (refactor, CI, build, tests, docs): `User-facing: none`.

# Dictionary.db and expansion-routed.db

The ONE working copy of each is committed here (edit in place). Built by their own repos,
cloned as gitignored siblings when needed: KleiKodesh/KitveiHakodeshDictionary (public),
KleiKodesh/SearchExpansion (private); their builds write over the copies here.

# Files live beside the app - never anywhere else (VITAL)

The app is portable: every index, cache, download, snapshot, log and temp file goes in a
subfolder beside the app. Never %LocalAppData%, %AppData%, %TEMP% (`Path.GetTempPath`),
Documents, `SpecialFolder` or fixed paths - resolve through
`KitveiHakodesh.Core.Common.AppFileLocator`, and check where new storage lands (installed,
portable, dev). Registry settings and file associations are outside this rule; ask first.

# Submodules - pins move by Dependabot

- Every repo holding submodules has `.github/dependabot.yml` (gitsubmodule, daily) and
  `.github/workflows/dependabot-auto-merge.yml` (today: this repo, FastDocView). New submodule:
  add both to its parent repo if missing (copy from here), recursively.
- Every commit inside a submodule: push it, then commit + push the new pin in the parent right away.
- Never enable `submodule.recurse`. After every pull and before a local build, run
  `git submodule status`; a `+` folder that is clean and behind its pin
  (`git merge-base --is-ancestor HEAD <pin>`) gets `git -C <path> merge --ff-only <pin>`.
  Never move a folder backward or touch one with uncommitted changes; report those.

# Workflow

- Main folder: commit your own files only (`git commit -o <paths>`), promptly, on master;
  no pull/push unless outside the main tree or the user asks.
- Cloud sessions: commit and push straight to master; never push the session's `claude/*`
  branch, even when the stop hook reports unpushed commits on it (user, 2026-12-10).
  Before committing, `git checkout -B master origin/master` so the stop hook checks master.
- GitHub issues: put `Fixes #N` in the fix commit; pushing it to master closes the issue
  (no separate close call); the comment is as in "GitHub issues" below.
- Every session, cloud or local (user, 2026-12-10): QA subagent on the staged diff before every
  commit, no exceptions. Build + type check run in GitHub Actions (`branch-check.yml`: after pushing to
  master, `gh api -X POST repos/KleiKodesh/KleiKodeshProject/actions/workflows/branch-check.yml/dispatches
  -f ref=master`, then the newest of `gh api ".../actions/runs?event=workflow_dispatch&branch=master"`; no `check/*` branches); verify there whenever possible,
  and say in the reply what was verified in CI and what was not.
- Cloud sessions, when the task is done: end the reply with one line saying whether the session
  can be archived now (all pushed, CI result known if CI ran) or what still blocks it (user, 2026-12-10).
- Separate branch/folder (`../KleiKodeshProject-work/<name>`) only when asked or for multi-day work.
  Others' uncommitted edits in the main tree are NEVER a reason to leave it (agents included): work
  beside them. If they touch a file you must edit, first ask the session that owns them (ListAgents /
  SendMessage; none found: ask the user); then commit only your hunks (patch + `git apply --cached`).
- Tests proportional: one targeted check; full suites / sweeps / speed numbers only for core
  changes or when asked (long runs in GitHub Actions). QA review of the staged diff before each commit.

# Lazy loading / windowed = all the way down (VITAL, user 2026-12-11)

"Lazy loading" and "windowed" mean every layer: UI, service AND the database read. The service
reads from SQLite only the rows the window needs (indexes such as `parentId`), never the whole
list into memory to then serve windows from it - that is NOT lazy loading, do not call it that.
Small metadata (counts, ids) may be fetched when needed, but nothing may rely on holding the whole
data set. If a full read is truly unavoidable for one feature (e.g. a search), say so plainly up front.

# Do what was asked; claim only what was checked (VITAL, user 2026-12-11)

- Do what the user asked. Never swap in another design on your own (e.g. a port instead of the
  index the user named); if the asked way seems wrong, say why and ASK before doing anything else.
- Never state a fact about the code, data or tools ("X can't do Y", "it's lazy", "it's instant")
  unless you checked it in the code or measured it in this session. Unchecked = say "not checked".
- (user, 2026-12-13) Notes, docs, comments, commit messages, handoffs, subagent reports and memory are unverified
  until checked (read the code path, run it, measure it); never pass them on as fact.

# Shabbat (VITAL)

- No work on Friday after candle lighting (הדלקת נרות) in Jerusalem (user, 2026-12-04), nor on Shabbat until it ends.
  Check `TZ=Asia/Jerusalem date` before long runs on Fridays; stop and report before that time.

# Replies

- **Replies: full information, few words** (user, 2026-11-30: "I can't read a megillah for
  each response"). First line = the answer. Then only the facts that matter, as short bullets
  or a small table; numbers, file:line and caveats kept, said once. No restating the question,
  no background the user knows, no narration of steps. More detail only when asked.
- **"Short chat style"** (user, 2026-12-10): when the user asks for it, answer like a chat:
  a few short sentences, each on its own line, no headings, no long bullet lists. Answer only
  what was asked; the details come in follow-up questions. Keep it until the user says otherwise.

# GitHub issues (user, 2026-12-10)

"Take care of issue #N" means the whole loop, no further asking: fix, test (targeted check that
reproduces the issue, then passes), commit + push, then close the issue with a Hebrew comment that
says what was fixed, links the fix commit, and asks the user to tell us if it is fixed in the next version.
Session title: the issue's own title (in its language), never "issue #N" or "Fix #N".

# Notebook editor (FastDocView editing)

Before ANY notebook / FastDocView editing work, follow this brief (user dogma, overrides other rules):
@KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md
@docs/NOTEBOOK-LOCAL-HANDOFF.md

# Moving work to a cloud session (user, 2026-12-13)

When the user says "switch / move to a cloud session", do the WHOLE handoff in one pass, no asking per step:
1. Stop own subagents: each commits (WIP branch if it doesn't build), pushes, and writes "Status / next step".
2. Push everything (master, submodule masters, work branches); dispatch branch-check.yml.
3. Write the handoff as a FILE in the repo the cloud session works in (e.g. `docs/<TOPIC>-HANDOFF.md`), never
   only in chat, and import it with an `@path` line in that repo's ROOT CLAUDE.md (reloaded after every
   summary). It must hold, besides the task steps:
   - everything the user stressed in the conversation, plus the rules from local memory the cloud can't read:
     claim only what was checked; no caches; windowed all the way down; never a Divine Name in test text;
     VS Code dogma for editor/viewport work (KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md); long runs only in
     GitHub Actions; QA subagent (default model) on each diff; exact commit-line format
     (`User-facing: ...` + `User-facing-he: ...`, or `User-facing: none`);
   - branch/pin rules that MATCH this file: cloud sessions push to master only (never a `claude/*` branch in
     this repo); submodule pins move only to commits on the submodule's master. A PR flow that needs
     otherwise must be explicitly approved by the user and say so in the handoff;
   - work continuously, test live in GitHub Actions, and never get stuck: if a step fails or can't be done,
     say so in one line, fix or re-run (state which workflow/inputs), and continue;
   - end each report with the archive line.
4. Clean up the PC: own worktrees/scratchpads; others' folders only after asking their sessions.
5. Give the user one message: a short launch prompt ("confirm the handoff file is loaded by quoting its key
   rules, then do its tasks in order") and the steps (claude.ai/code -> repo -> branch -> environment with
   github.com network access -> paste -> check the first answer quotes the rules). Tell them a cloud session
   cannot message a local session back: its replies are read at claude.ai/code; don't accept its
   "reach your other sessions" card while the user has no trusted devices.
Before handing over, review the handoff against this list yourself; it must need no fixes.
