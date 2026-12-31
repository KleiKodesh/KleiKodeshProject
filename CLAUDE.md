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

- Windows 10 or later only (user, 2026-12-22; the installer refuses older). The app never relies on an
  installed Visual C++ redistributable. The search engine's
  `seforim_search_native.dll` imports `vcruntime140`, `vcruntime140_1`, `msvcp140`, `vcomp140`; they ship
  beside it (service folder, x64), fetched by Core's csproj (`FetchEngineVcRuntime`) from the engine's
  `native-<pinned sha>` release, which copies them from the Visual Studio that built the DLL.
- `onnxruntime.dll` (semantic search, nikud) ships beside it too: Core's `OnnxRuntime\`, our own x64 build
  with the static MSVC runtime (`onnxruntime-native.yml`), so it needs no redistributable. The engine has no ONNX.
- Any new native dependency: ship it beside the file that loads it and keep
  `.github/scripts/check_native_imports.py` green (branch-check.yml, release.yml scan every output).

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

- The goal: the user edits a document in MS Word and in our app, back and forth, and feels no real difference.
- That is a rule about DATA: what Word wrote in the .docx is kept, and what we write is what Word writes and
  expects, saved in the .docx itself (track changes included). Checked in real Word in CI, both ways.
- How to ask real Word (user, 2026-12-26): through its API (COM, the object model VSTO uses). A question about what Word
  does is answered by a script that drives Word, never from memory. Word needs Windows, so in the cloud it runs in GitHub
  Actions, and ONE run with Word stays open for all sessions (FastDocView `word-open.yml`): do not install Word per question.
  Ask from a FastDocView checkout: `scripts/ask-word.sh scripts/<probe>.ps1 [-Name value] [--file doc] [--harness '<mode>']`
  (exit 69 = none is open: it prints the command that opens one; it closes itself after 40 idle minutes). About the
  script's own time plus seconds. Asks and answers are PUBLIC: only test texts. The check of our saved files before a
  landing stays `docx-package-save.yml`. The API types (`Selection.TypeText`), switches the keyboard (`KeyboardBidi`, `KeyboardLatin`),
  edits, formats, reads and saves. `TypeText` is not a real key press; say so when it matters. Keep Word's answers as test
  cases, so that they are checked again on Linux without Word.
- Everything else (what a formatting or document command does, layout, lists, tables, views) goes by
  LibreOffice's actual code, read, never remembered (below).
- VS Code / Monaco stays the model for instant windowed rendering, editing and speed (below).
- Not a difference to fix: commands the user left off the ribbon on purpose because they are elsewhere
  (search and replace, copy and paste, side bar and tab strip buttons).

# Two sources of truth: VS Code and LibreOffice (VITAL CANON, user 2026-12-21)

- Why: LibreOffice is a real, fully featured paged layout editor like Word; VS Code has the windowed
  rendering and fast, efficient editing style we also use. Our editor is the hybrid of the two, and it
  wins only by learning from both, never by reinventing their hard-won solutions.
- Every editor, viewer, layout or docx change, and anything else where VS Code or LibreOffice has an
  answer, is checked against the REAL source, read in full along the whole path, BEFORE design or
  code: VS Code (github.com/microsoft/vscode) for editing, rendering and speed; LibreOffice
  (github.com/LibreOffice/core, sw/...) for pages, layout, docx handling and
  what commands do; what is saved in the file follows Word (above).
  Never from memory or a guess; cite file:function in code comments and reports.
- Written "read" is not proof (user, 2026-12-23): no design, plan or report is accepted, and nothing is built on
  it, until someone other than its author (the coordinator or a QA reviewer) has opened the cited functions in the
  real source and compared them with it line by line. They also look for what was not cited: a rule with no citation, or a function on
  the path left out, is a finding. What differs is fixed or named with its reason; what was
  not opened is listed as "not verified", and nothing is built on that
  part until it is. The user is told "verified" only for what passed this.
- "Bug" is a claim too (user, 2026-12-23: a coordinator called it a bug that pasting a picture deletes the selected text;
  LibreOffice does the same and puts the picture there). Before anyone, the coordinator included, calls editor behaviour a bug,
  gives someone the fix or accepts one, they read the source that decides it: LibreOffice for what a command does to the
  document and for layout, VS Code for editing, rendering and speed, real Word for what is saved. If that source does the
  same, it is not a bug and stays, even if it looks wrong or deletes text.
  Every task, report and QA review about editor behaviour has the line "LibreOffice (or VS Code / Word) does: <what>,
  <file:function>" (for Word: the run that shows it). A worker who gets a task without it looks it up first, and asks the
  coordinator only if the source does not settle it. Agreeing with Word alone does not prove a command or layout: LibreOffice
  is read as well, and a difference is named.
  Not covered: a crash, text lost through our own error, slowness, or a breach of our own written rules. Those are bugs as
  they stand.
- What the user sees is never invented (user, 2026-12-27: a coordinator accepted a reviewer's idea that closing a tab stops a
  running Replace All, without a word to the user; VS Code and LibreOffice both let it finish). Closing, stopping, waiting, asking,
  messages, defaults, what a key or click does: BEFORE it is built or accepted, open the source of the known app and do as it
  does (VS Code for tabs, windows, find, editing; LibreOffice for document commands; Word asked through its API). A reviewer's
  or agent's idea is not a source. No app has the case: take the nearest thing one does, name it, and tell the user it is our choice.
- What the user started is never dropped silently: it finishes, or the user is asked or told.
- Every session follows this unreminded: each subagent brief states it, and each QA review treats a
  citation not actually read in this session as a finding.
- Speed and efficiency in all code: the editor close to VS Code / Monaco in speed, measured side by side
  with Monaco in the same GitHub Actions run, never assumed. It does not have to be exactly as fast: close
  enough is fine (user, 2026-12-31; wins over every older "as fast as Monaco" / "at or under Monaco" in the notes).

# Held to a standard, not matched tit for tat (user, 2026-12-31)

- VS Code / Monaco, LibreOffice and Word are the standard we are held to. We do not have to match them tit for tat.
- Rare cases are accounted for too. Impossible cases are ignored.
- Development that comes to a halt is red-flagged and reported to the user: what is stuck, on what, since when.
- "We can't have bugs" (user, 2026-12-31): every bug found is fixed. One that a piece brings or makes worse is fixed before the piece
  lands. One that master already has does not hold the landing: it is written down with how to reproduce it, and fixed right after, before anything new.
- Do not repeat (2026-12-31): a coordinator held "text beside objects" to within 16 ms a letter of master, and the attempts to get
  there broke the layout in five test documents; and it kept listing commands a few ms over Monaco as bugs.

# A small change costs a small change (VITAL CANON, user 2026-12-23)

- The work an action causes follows the size of WHAT CHANGED plus what is on screen, never the size of the document,
  or of everything after the change. The bug this comes from: Enter threw away every paragraph after the caret and read
  them all again, only because a list number might have changed. They are kept, as VS Code keeps the lines after an added
  one and moves only their number (viewLayer.ts RenderedLinesCollection.onLinesInserted).
- Keep and shift, never drop and read again. What depends on the change (list, note and field numbers, the neighbour's
  spacing and borders) is told exactly: which blocks. "It might have changed" is not a reason to drop the rest.
- Not allowed in an ordinary action: emptying or marking stale a whole cache, reloading all, a loop over all blocks,
  rebuilding or sending again a whole index, laying out again more than the change reached, asking for data that is
  then thrown away, a whole-document walk that a key press waits for. If one is truly unavoidable in an
  ordinary action, ask the user first, and name it in NOTES.md with its reason and measured time.
- Ordinary action = typing, Enter, Backspace, a paste, a format or a table command where the user stands, scrolling, and
  undoing an edit. Commands on the whole document (Find, Replace All, select-all formatting, save) and the first index
  or layout on open may walk it once: windowed, never held whole in memory, what is on screen first, the rest without
  holding up input. They too change, send and lay out again only what they changed.
- Every design and report says for each action what its work is proportional to, beside VS Code's or LibreOffice's.
  Every QA review looks for this and treats a breach as a bug, not a nit.
- Proof, for a change on an edit path (in GitHub Actions): count the blocks read, laid out and drawn by an ordinary
  action on 1,000 and on 50,000 paragraphs; the counts must not grow with the document. What is kept must equal a fresh
  read (random edits).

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

# Notebook editor (FastDocView editing)

Before ANY notebook / FastDocView editing work, READ KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md
first and follow it (user dogma, overrides other rules). Not auto-loaded, to save tokens.

# Moving work to a cloud session (user, 2026-12-13)

When the user says "switch / move to a cloud session", READ docs/CLOUD-HANDOFF-PROCEDURE.md first
and do the whole handoff it describes in one pass. Not auto-loaded, to save tokens.

# Notebook editor: cloud coordinator handoff (2026-12-20)

@docs/NOTEBOOK-CLOUD-HANDOFF.md

# Semantic search: cloud handoff

@docs/SEMANTIC-CLOUD-HANDOFF.md

# Search engine / Otzaria issues: handoff (2026-12-27)

@docs/handoff/2026-12-27/search-engine.md
