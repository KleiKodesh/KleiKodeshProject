# How every session works: orchestrator (user, 2026-12-25)

@.claude/skills/orchestrator/SKILL.md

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

# Permissions we hold - never ask again (user, 2026-12-26)

Recorded in `docs/permissions/`: Otzaria's semantic library (SeforimSemanticSearch) and the Pardes semantic model may ship
in public releases. Look there before raising a license question; a new permission is recorded there the day it is given.

# Files live beside the app - never anywhere else (VITAL)

The app is portable: every index, cache, download, snapshot, log and temp file goes in a
subfolder beside the app. Never %LocalAppData%, %AppData%, %TEMP% (`Path.GetTempPath`),
Documents, `SpecialFolder` or fixed paths - resolve through
`KitveiHakodesh.Core.Common.AppFileLocator`, and check where new storage lands (installed,
portable, dev). Registry settings and file associations are outside this rule; ask first.

# Native DLLs ship beside the app - no installed runtime (VITAL, user 2026-12-21)

- Windows 10 or later only. The app never relies on an installed runtime: every native DLL and what it imports ships beside the file
  that loads it. READ docs/rules/native-and-submodules.md before touching one; keep `.github/scripts/check_native_imports.py` green.

# Submodules - pins move by Dependabot

- Every commit inside a submodule: push it, then commit + push the new pin in the parent right away. Never enable `submodule.recurse`,
  never move a folder backward or touch one with uncommitted changes. After a pull, before a local build or for a new submodule: READ
  docs/rules/native-and-submodules.md.

# Workflow

- Main folder: commit your own files only (`git commit -o <paths>`), promptly, on master;
  no pull/push unless outside the main tree or the user asks.
- Cloud sessions: commit and push straight to master; never push the session's `claude/*`
  branch, even when the stop hook reports unpushed commits on it (user, 2026-12-10).
  Before committing, `git checkout -B master origin/master` so the stop hook checks master.
- GitHub issues: put `Fixes #N` in the fix commit; pushing it to master closes the issue
  (no separate close call); the comment is as in "GitHub issues" below.
- Every session, cloud or local (user, 2026-12-10): QA subagent on the staged diff before a
  commit, unless the change is clearly simple (orchestrator skill; user, 2026-12-25). Build + type check run in GitHub Actions (`branch-check.yml`: after pushing to
  master, `gh api -X POST repos/KleiKodesh/KleiKodeshProject/actions/workflows/branch-check.yml/dispatches
  -f ref=master`, then the newest of `gh api ".../actions/runs?event=workflow_dispatch&branch=master"`; no `check/*` branches); verify there when it is worth it (orchestrator skill, rule 9),
  and say in the reply what was verified in CI and what was not.
- Cloud sessions, when the task is done: end the reply with one line saying whether the session
  can be archived now (all pushed, CI result known if CI ran) or what still blocks it (user, 2026-12-10).
- Usage / spend limit (user, 2026-12-24): the limit stops the coordinator too, so a reminder set after the
  stop may never be set. While agents or long work run, keep a recurring scheduled task that wakes this
  session every 5 hours (cron at a non-zero minute, e.g. `25 */5 * * *`); each wake resumes every agent a
  limit stopped (SendMessage) and continues the work; delete it when the work is done. If the user says
  the limit reset, resume right away.
- Separate branch/folder (`../KleiKodeshProject-work/<name>`) only when asked or for multi-day work.
  Others' uncommitted edits in the main tree are NEVER a reason to leave it (agents included): work
  beside them. If they touch a file you must edit, first ask the session that owns them (ListAgents /
  SendMessage; none found: ask the user); then commit only your hunks (patch + `git apply --cached`).
- Cloud sessions run tests with `Build/cloud/test.py` (user, 2026-12-28): `changed`, or the one part being worked on (`ui tabStore`,
  `service fts-scope`, `docs table-edit`, `live notebook-text`); it builds only what that part needs. GitHub Actions for what only Windows
  can show and before a landing. Table: `Build/cloud/README.md`.
- Tests proportional: one targeted check; full suites / sweeps / speed numbers only for core
  changes or when asked (long runs in GitHub Actions). QA review of the staged diff: as in the orchestrator skill.

# GitHub Actions: shared by all sessions (user, 2026-12-26)

All sessions use the same account, about 20 jobs at once. For every session, in every repo:
- While working on one thing run only its own test (a workflow's inputs choose it); the full set once, before landing.
- First look at what runs (`gh api ".../actions/runs?status=in_progress"`, `queued`). Never start a second run of the same
  commit and inputs. Cancel your own run when a newer commit replaces it; never another session's: write to that session.
- Group changes so that one run covers them. Read a red log before running again; re-run only failed jobs.
- A workflow you write or change: build once and share the result with jobs side by side; keep what a build or a download
  needs in a cache whose key follows its content; long installs beside the build, not before it; a time limit on every
  job; `concurrency` that cancels what a newer push replaces; push triggers with `branches`, not only `paths` (the first
  push of a new branch starts every job). Splitting stops paying where the setup (1-2 min) is as long as the test.
- A speed comparison keeps both sides in one job on one runner. Every check still runs: faster never means fewer.
- Questions to real Word: the one open run (`scripts/ask-word.sh`, below), never an installation of your own.
- In Claude cloud the session "notebook editor" coordinates the runs: tell it (`send_message`) before a run of over
  30 minutes or more than 5 jobs, and ask it for help with a slow workflow. If it is archived, these rules are enough.

# Lazy loading / windowed = all the way down (VITAL, user 2026-12-11)

"Lazy loading" and "windowed" mean every layer: UI, service AND the database read. The service
reads from SQLite only the rows the window needs (indexes such as `parentId`), never the whole
list into memory to then serve windows from it - that is NOT lazy loading, do not call it that.
Small metadata (counts, ids) may be fetched when needed, but nothing may rely on holding the whole
data set. If a full read is truly unavoidable for one feature (e.g. a search), say so plainly up front.

# Data as MS Word, everything else as LibreOffice (VITAL CANON, user 2026-12-23)

- The user edits a document in Word and in our app, back and forth, and feels no real difference. DATA as Word: what Word wrote is
  kept, what we write is what Word writes. What commands do and layout: LibreOffice's actual code. Editing and speed: VS Code / Monaco.
- How to ask real Word, and the rest of this rule: docs/rules/editor.md.

# Two sources of truth: VS Code and LibreOffice (VITAL CANON, user 2026-12-21)

- **Before ANY editor, viewer, layout or docx work or review, READ docs/rules/editor.md in full** (binding; every agent brief says so).
- The real source is read along the whole path BEFORE design, code or calling something a bug, and cited file:function; never from
  memory. Someone other than the author opens the cited functions before anything is built on them or called verified.
- What the user sees is never invented (every area, not only the editor): closing, stopping, waiting, asking, messages, defaults, keys, clicks
  do as the known app does, its source opened first. No app has the case: take the nearest, name it, and tell the user it is our choice.
- What the user started is never dropped silently: it finishes, or the user is asked or told.

# Quality: held to a standard, not matched tit for tat (user, 2026-12-31)

- Quality is defined by three things (user, 2026-12-31): **Monaco's standard of efficiency and speed; LibreOffice's layout; MS Office's
  XML structure, with NO deviations.** Speed close to Monaco is enough; the XML is exact.
- Otherwise not tit for tat: what we do stays, HOW we do it is with judgement and some flexibility, not a rule carried out rigidly.
- Rare cases are accounted for too. Impossible cases are ignored.
- The priority, now and from now on: development is efficient, fast and easy, at the same quality as until now (user, 2026-12-31). Time is
  saved by small pieces, short tests side by side and modular code, never by dropping a check. It must not degrade over time: signs to look
  at, no fixed limits, are in docs/rules/fast-tests.md "Kept fast".
- Development that comes to a halt is red-flagged and reported to the user: what is stuck, on what, since when.
- No bug is tolerable if a user can ever encounter it, but fixing bugs must not stop proper development efficiency (user, 2026-12-31). One that a piece brings or makes worse is fixed before the piece
  lands. One that master already has does not hold the landing: it is written down with how to reproduce it, and fixed right after, before anything new.

# A small change costs a small change (VITAL CANON, user 2026-12-23)

- The work an action causes follows the size of WHAT CHANGED plus what is on screen, never the size of the document. Keep and shift,
  never drop and read again; no whole cache, index or layout made anew in an ordinary action. If truly unavoidable: ask the user first.
- Every design, report and QA review looks for this; a breach is a bug. In full, with the proof asked for: docs/rules/editor.md.

# Modular code (CANON, user 2026-12-31)

- Modularity is canon, for ease of development: one file, one job, with a small clear interface, so that two sessions can work side by
  side and a change is read in one place. New code goes into a module of its own, never onto the end of a big file.
- A file that has grown to hold several jobs is split by job: moved as it is, no change in behaviour in the same commit, the old place
  deleted, its tests moved along. Not while other branches hold work on it: right after they land.
- Always, for every new feature and change (user, 2027-01-01): no file does everything. Vue: components only draw, are small and reused, and hold no
  code that is not UI: KitveiHakodesh/CLAUDE.md "Vue: components only draw".
- The notebook editor is split so since 2026-12-31 (`useFastDocViewEditor.ts`, 7,045 lines, now 1,293 and 37 modules): new code goes into its module. Every QA review looks for this.

# Do what was asked; claim only what was checked (VITAL, user 2026-12-11)

- What the user says is CANON (user, 2026-12-27). Carry it out as said: no exceptions, conditions or "only where needed"
  of your own, not even to save results or speed. Write it into the notes, in English, the same day, and pass it to
  agents as said. A consequence the user may not have seen is told in one line, while the work goes on as ordered. A way
  to do more than was ordered is at most an option, off by default. (Cause: the user ordered a cap on the word walk; the
  coordinator told the agent to skip the cap in some cases.)
- Do what the user asked. Never swap in another design on your own (e.g. a port instead of the
  index the user named); if the asked way seems wrong, say why and ASK before doing anything else.
- Never state a fact about the code, data or tools ("X can't do Y", "it's lazy", "it's instant")
  unless you checked it in the code or measured it in this session. Unchecked = say "not checked".
- New over old, whole jobs, no fallbacks (user, 2026-12-24): when a new design replaces an old one, the old
  code is deleted in the same change - never kept "for older data", "just in case" or as a fallback path,
  and no switch to reach it. Agents tend to keep the old method beside the new one and call it done: that
  is a half job. If a case truly can't be served by the new design, stop and report it with the code
  line; never fall back silently. Every brief and QA review checks for this.
- No guessing, ever (user, 2026-12-24): every claim about how the code works, why something is slow or
  broken, and every plan to fix it, is read in the code first (file:function), in this session, before it
  is said, including explanations to the user, plans, briefs and reports. A plan built on how the code
  "probably" works is a guess: read first, then plan. If it was not read, say "not checked" and read it
  before saying more. (Cause: a coordinator told the user the line regex should "look up long words in
  the word list" without reading the code, which already does exactly that.)
- Before saying the engine lacks something or why it is slow, search the code for an existing mechanism and cite file:line.
  Not found or not checked: say so, and propose nothing on it. Simplifying for the user must not change the facts. (User, 2026-12-27.)

# Keyboard shortcuts: the browsers' keys first (user, 2026-12-28)

- Match the known browser shortcuts as closely as possible, now and in every future change: a new or changed shortcut takes the
  key browsers use for that action, and a browser key gets no other meaning. Read Chromium's list
  (`chrome/browser/ui/accelerator_table.cc`), never from memory. In an edited document's text Word's keys win.
- Ctrl+Shift+W closes all tabs, never the window. The kept differences are listed at the top of `shortcutRegistry.ts`.
- What WebView2 does with a key is tested (`browser-keys-check.yml`), never assumed.

# Shabbat (VITAL)

- No work on Friday after candle lighting (הדלקת נרות) in Jerusalem (user, 2026-12-04), nor on Shabbat until it ends.
  Check `TZ=Asia/Jerusalem date` before long runs on Fridays; stop and report before that time.
- It is a pause, not an end (user, 2027-01-01): whoever is working (coordinator, worker session, reviewer) sets, just before pausing, a one-time
  timer for itself (`send_later` / `create_trigger`) for after Shabbat ends in Jerusalem, and then goes on by itself where it paused. Not set earlier
  than that. Before pausing: work pushed, state and next step written down; a recurring wake of its own is off until the timer fires.

# Replies

English, short: first line = the answer, then only facts that matter (numbers, file:line, caveats,
said once). No restating, no narration, no closers. Details only when asked.
Always say which program a statement is about - the engine, our Otzaria copy (the fork's app), or
Kitvei HaKodesh - never just "the update" or "the code" (user, 2026-12-24).

# GitHub issues (user, 2026-12-10)

"Take care of issue #N" means the whole loop, no further asking: fix, test (targeted check that
reproduces the issue, then passes), commit + push, then close the issue with a Hebrew comment that
says what was fixed, links the fix commit, and asks the user to tell us if it is fixed in the next version.
Every comment Claude posts on GitHub (issue or PR) says that Claude wrote it, since it goes up under the user's account
(user, 2026-12-27). Last lines of the body, before posting:
`---`
`<sub>תגובה זו נכתבה על ידי Claude (בינה מלאכותית), ולא על ידי המפתח עצמו.</sub>`
Session title: the issue's own title (in its language), never "issue #N" or "Fix #N".

# Moving work to a cloud session (user, 2026-12-13)

When the user says "switch / move to a cloud session", READ docs/CLOUD-HANDOFF-PROCEDURE.md first
and do the whole handoff it describes in one pass. Not auto-loaded, to save tokens.

# What to read for your own area (not loaded by itself: user, 2026-12-31)

Open only the files of the area you work in; there they are binding, as if they stood here.
- Notebook / FastDocView editing: KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md (user dogma, overrides other rules), docs/rules/editor.md,
  docs/NOTEBOOK-CLOUD-HANDOFF.md, then docs/NOTEBOOK-CONTINUE.md.
- Semantic search: docs/SEMANTIC-CLOUD-HANDOFF.md.
- Search engine, Otzaria issues: docs/handoff/2026-12-27/RELEASE-0.3.5.md, then docs/handoff/2026-12-27/search-engine.md.
- These loaded notes stay short, about 300 lines together with the orchestrator skill: a new rule here is a line or two, its details go in docs/rules/.
