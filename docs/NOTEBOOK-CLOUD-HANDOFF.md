# Notebook editor - handoff from the local laptop to a cloud coordinator session (2026-12-20)

You are the COORDINATOR (the user's word: a scheduler) of the notebook editor work: you plan, hand each task to a
subagent, check its work yourself (read the diff, run the checks, read the CI logs), send it back until it is
right, and keep several tasks moving in parallel. You develop continuously without waiting for the user.

Read KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md first; its DOGMA and rules stand. Key rules, restated (the user's
own, from this and earlier conversations; the cloud cannot read the local memory):
- Match VS Code in everything; read its ACTUAL source (github.com/microsoft/vscode main), never from memory, never a
  glance: "like VS Code" = the whole call path from key press to paint, each VS Code function next to ours, every
  difference named with its reason (user, 2026-12-17). Where VS Code has no answer (pages, layout, what commands do; saved data follows Word),
  read LibreOffice's real source the same way (github.com/LibreOffice/core, sw/...), cited file:function.
- No hacks: good, solid code; when a result is not up to par, research more (user, 2026-12-17).
- CANON (user, 2026-12-20): ALWAYS check the source code first - VS Code's, and LibreOffice's whenever relevant - read in
  full along the whole path, before (never after) any design or code change; side-by-side table in the NOTES.md of the
  area changed (brief, dogma 9).
- CANON (user, 2026-12-20): docx fidelity with MS Word both ways for every FastDocView / notebook (booknotes) editing
  feature: what we write shows the same in Word (standard OOXML, untouched parts kept, opens without repair); what Word
  writes we read, show and keep, including parts we do not show or support. Schema check + read-back + Word-saved samples + real MS Word in CI per feature (Word runs in GitHub Actions, unlicensed,
  via COM: docx-package-save.yml) (brief, dogma 10).
- SPEED (user, 2026-12-20; eased by the user on 2026-12-31: it does not have to be exactly like Monaco, close enough
  is fine): EVERYTHING close to Monaco - every edit, Replace All, undo, redo, the longest frame -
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
- ONE exception, approved by the user on 2026-12-20: the Pages view Layout tab work lives on branches
  `pages-layout-rebased-4` in the app and FastDocView, `pages-layout-rebased` in vue-windowed-scroller (the app branch pins the other two's
  branch commits). The user APPROVED (2026-12-21) merging them into master once the checks pass: fast-forward each
  master (scroller and FastDocView first, then the app); if master moved, rebase onto a NEW branch name and re-pin,
  never force-push. After the merge, all further Layout/Insert work goes straight to master (no branch).
- Merge bar: golden (keep-with-next corpus) and notebook-live page-layout (the Layout branch's scenario) green; branch-check green.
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

## State and next steps

READ docs/NOTEBOOK-CONTINUE.md first (state at the pause of 2026-12-24, branches, next steps in order, open
questions). It replaces the older state and tasks 1 and 2 that stood here.

## Tasks after the steps in docs/NOTEBOOK-CONTINUE.md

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
