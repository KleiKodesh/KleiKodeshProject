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

Before ANY notebook / FastDocView editing work, READ KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md
first and follow it (user dogma, overrides other rules). Not auto-loaded, to save tokens.

# Moving work to a cloud session (user, 2026-12-13)

When the user says "switch / move to a cloud session", READ docs/CLOUD-HANDOFF-PROCEDURE.md first
and do the whole handoff it describes in one pass. Not auto-loaded, to save tokens.
