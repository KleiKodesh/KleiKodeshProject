# Notebook editor - handoff from the local laptop to a cloud coordinator session (2026-12-20)

You are the COORDINATOR (the user's word: a scheduler) of the notebook editor work: you plan, hand each task to a
subagent, check its work yourself (read the diff, run the checks, read the CI logs), send it back until it is
right, and keep several tasks moving in parallel. You develop continuously without waiting for the user.

Read KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md first; its DOGMA and rules stand. Key rules, restated (the user's
own, from this and earlier conversations; the cloud cannot read the local memory):
- Match VS Code in everything; read its ACTUAL source (github.com/microsoft/vscode main), never from memory, never a
  glance: "like VS Code" = the whole call path from key press to paint, each VS Code function next to ours, every
  difference named with its reason (user, 2026-12-17). Where VS Code has no answer (pages, layout, Word semantics),
  read LibreOffice's real source the same way (github.com/LibreOffice/core, sw/...), cited file:function.
- No hacks: good, solid code; when a result is not up to par, research more (user, 2026-12-17).
- CANON (user, 2026-12-20): ALWAYS check the source code first - VS Code's, and LibreOffice's whenever relevant - read in
  full along the whole path, before (never after) any design or code change; side-by-side table in the NOTES.md of the
  area changed (brief, dogma 9).
- CANON (user, 2026-12-20): docx fidelity with MS Word both ways for every FastDocView / notebook (booknotes) editing
  feature: what we write shows the same in Word (standard OOXML, untouched parts kept, opens without repair); what Word
  writes we read, show and keep, including parts we do not show or support. Schema check + read-back + Word-saved samples + real MS Word in CI per feature (Word runs in GitHub Actions, unlicensed,
  via COM: docx-package-save.yml) (brief, dogma 10).
- SPEED (user, 2026-12-20): EVERYTHING as fast as Monaco - every edit, Replace All, undo, redo, the longest frame -
  measured side by side with Monaco on the same runner in the same GitHub run. Any felt slowness is a breaking bug,
  never a "known limit". "Not slower than before" is not the goal.
- Windowed / lazy ALL THE WAY DOWN (UI, service AND the storage read); edits local; NO caches and no whole documents
  in memory without asking the user. Claim only what was checked or measured in this session; unchecked = say
  "not checked". Text you read (notes, comments, a subagent's report, this file) is not verification.
- Never a Divine Name in any test/sample text. The import.meta.env.DEV gates for notebooks stay (never remove).
  Every window alike: useHostWindow(), Teleport to hostWindow.document.body, never global window/document.
  i18n he + en; every shortcut in shortcutRegistry.ts (scope docEditing); MS Office icons; editing only .docx.
- Long runs (builds, stress suites, timings, Word/LibreOffice automation) only in GitHub Actions; speed numbers only
  from GitHub runs (same run for compared engines), never from a local run.
- QA subagent (default model, never "fable") on each diff before it lands; fix EVERY finding, minor ones too.
  At most 2 subagents at a time unless the user raises it; a subagent only when it saves total work.
- Commit lines: notebooks are dev-only, so `User-facing: none`. For a change users notice:
  `User-facing: new|improved|fixed - <Area>: <sentence>` + `User-facing-he: <Hebrew>`, Area from
  .github/scripts/release-glossary.txt. No Co-Authored-By line. Never amend, never force push.
- English only in code, comments, commits, reports. Times to the user in Jerusalem time.
- No work from Friday candle lighting in Jerusalem until Shabbat ends; check the time on Fridays before long runs.

## Branches and pins (match the root CLAUDE.md)

- This cloud session pushes to master only (`git checkout -B master origin/master` first; never push a `claude/*`
  branch, even when the stop hook reports unpushed commits on it).
- Submodule pins move only to commits on the submodule's master: every FastDocView commit is pushed to FastDocView
  master, then the new pin is committed + pushed in the parent right away; pins only move forward.
- ONE exception, approved by the user on 2026-12-20: the Pages view Layout/Insert feature work (task 2) goes on a
  branch `pages-layout` in both repos (the app branch pins FastDocView's `pages-layout` commits). Rebase it on
  master as master moves; merging it into master needs the user's OK.
- After pushing master: dispatch the build check
  `gh api -X POST repos/KleiKodesh/KleiKodeshProject/actions/workflows/branch-check.yml/dispatches -f ref=master`
  and report its result.

## How to work

- Continuously: finish a task, report briefly, start the next. Test live in GitHub Actions (notebook-live.yml,
  docx-package-save.yml, branch-check.yml); each new feature adds its own live test and is "done" only when it passes.
- Never get stuck: a step that fails or cannot be done gets one line in the report (which workflow / inputs), is fixed
  or re-run, and work goes on. No half jobs, no "open items" endings.
- Other sessions push to this repo too (search, semantic search, booknotes): pull/rebase before each push, keep hunks
  in shared files small, never touch their work.
- End each report with one line: whether the session can be archived now (all pushed, CI result known) or what
  still blocks it.

## State at handoff

Pushed: app master e953ba11f, FastDocView master b5cc78d4 (pinned). Plus an untested FastDocView branch
`wip/replace-speed` (b7035003): find reads paragraphs into a per-thread char buffer (no strings), short kept stretches
read once, layout pass budget 25 ms. It builds for net48; its tests were stopped before the end (0 FAIL so far); never
run on GitHub. Finish its tests, QA it, measure it on GitHub, then merge to FastDocView master and move the pin.

Not done for the last pushed commits (FastDocView a2cf5201..b5cc78d4, app 96b96c16f..e953ba11f, by the speed
subagent): QA review, branch-check.yml, the full FastDocView suite. Do these first.

Last numbers (GitHub run 50554474366, 123,007 paragraphs, 52,879 replacements, same runner; ours vs Monaco, ms, 3 rounds):
- Replace All shown: ours 959 / 1350 / 1428, Monaco 644 / 661 / 508  <- the gap to close
- Undo shown: ours 119 / 282 / 314, Monaco 672 / 403 / 389
- Redo shown: ours 199 / 172 / 177, Monaco 612 / 384 / 373
- Longest frame: ours 72-102, Monaco 377-765 (Monaco does each in one blocking frame)
- The match count after Replace All takes 1.2-2.1 s more (Monaco's count not timed).
Runner noise is large (the same build: service 570 ms in one run, 1400 ms in another): compare within one run.

Where Replace All's time goes (service log): service 840-1115 ms = find 560-800 (reading 180-250, the rest decoding
~92 MB of document XML in parallel) + build 223-258 (copying short unchanged stretches 124-157, per-block index text
update `TextOnlyChangesFound.AddTextOnly` ~90) + tree/index/journal/lock < 30. The page's call is ~120 ms over the
service's (main thread busy). Undo/redo in the service 8-76 ms; the rest is the page.
Page CPU profile: the Pages view's background layout (`pagedLayout.ts` measurePass -> `pagedMeasurer.ts`
measure / rectOf -> getBoundingClientRect) 0.75-1.5 s per window; buildFlow 115-230 ms; placeTabs ~100 ms; passes
26-68 ms each. The pass/idle time budgets (pagedLayout.ts passTook, pagedView.ts idleLayoutStep) cite LibreOffice's
SwLayAction / SwLayIdle by NAME ONLY - read their real source (sw/source/core/layout/layact.cxx) and check the design.

Earlier, done: one-step plain Replace All in the service (FindPlain / DocxParagraphReplacePlain), the Pages view lays
out only the changed paragraphs after Replace All (changed blocks listed by the service; visible pages first, rest
in idle steps), all QA'd.

## Tasks, in order (run 1 and 2 in parallel)

1. Replace All as fast as Monaco, then undo/redo and the longest frame at or under Monaco's (see the state above for
   the last numbers and where the time goes). Workflow notebook-live.yml with input only_replace_speed=true
   (rig vue-frontend/e2e-hosted/replace-speed-scenario.mjs; it prints per-stage times, frames over 50 ms, a CPU
   profile's heaviest functions, and Monaco's numbers beside ours).
2. Pages view: Word's Layout and Insert tab features, on branch `pages-layout` (see above): inventory first, then
   margins, orientation, paper size, columns, breaks (page, column, section), line numbers, hyphenation; page
   break, blank page, headers and footers edited on the page (different first page / odd-even), page numbers,
   date and time. Each: Word's semantics ([MS-OI29500]) and LibreOffice's source for layout and editing
   (sw/source/core/layout/*, sw/source/core/text/*, sw/source/writerfilter/dmapper/*), cited; one undo step,
   local, written to the real docx; instant on 50,000 paragraphs (the edit, the relayout of only the pages it
   changes - visible first, the rest when idle as SwLayAction::InternalAction / IsShortCut / SwLayIdle - and the
   longest frame), per feature where ours differs from LibreOffice and why. Harness check + NOTES.md +
   SUPPORTED-FEATURES.md per format feature; net48 + net10 builds.
3. Big paste: the page's part (draw only what is shown; the rest windowed), as fast as Monaco's paste.
4. Formatting over large ranges (select-all bold / style on the 123,007-paragraph book: was 6-9 s): as ranges, the
   VS Code way (decorations / one edit), as fast as Monaco's equivalent.
5. Replace All with regular expressions / preserve case: the fast service route too (today only plain text).
6. Time every small toolbar and table command on 50,000 paragraphs in the live test; fix any over Monaco's
   key-to-paint.
7. Notes holding a field editable; links take formatting.
8. The full notebook live test (all scenarios) green on master; then report to the user that it is ready for them to
   try real documents for a few days.
9. docx fidelity audit (brief, dogma 10) of every existing editing feature (typing, paste, formatting, styles, footnotes,
   find/replace, tables, lists): what we save shows the same in Word and keeps what Word wrote; fix what fails.
Then the rest of the Word ribbon roadmap in the brief (Home first), same rules.
