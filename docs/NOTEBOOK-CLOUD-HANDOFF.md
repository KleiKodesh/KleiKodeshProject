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
- ONE exception, approved by the user on 2026-12-20: the Pages view Layout tab work lives on branches
  `pages-layout-rebased` in the app, FastDocView and vue-windowed-scroller (the app branch pins the other two's
  branch commits). The user APPROVED (2026-12-21) merging them into master once the checks pass: fast-forward each
  master (scroller and FastDocView first, then the app); if master moved, rebase onto a NEW branch name and re-pin,
  never force-push. After the merge, all further Layout/Insert work goes straight to master (no branch).
- Merge bar: golden (keep-with-next corpus) and notebook-live only_page_layout green; branch-check green except the
  known `isVstoEnvironment` vitest mock failures (another session's; report them, do not fix them).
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

## State at handoff (updated 2026-12-22)

Rules added since 2026-12-20 (see root CLAUDE.md "Two sources of truth"): VS Code and LibreOffice real source are
the two sources of truth, read and cited every time without being reminded; speed and efficiency in all code.
The user also said (2026-12-21): only work verified working goes to master; the notebook editor stays dev-gated until
the user chooses to show it.

Task 1 (Replace All speed): on master (app 9a65cedaa era, FastDocView 558ef091), measured in notebook-live 50697812445,
ours vs Monaco ms: Replace All shown 511/522/731 vs 582/572/572; undo 93/125/287 vs 751/418/433; redo 136/86/96 vs
687/424/427; round-3 longest frame 134. Unmerged FastDocView branch `wip/replace-speed` (tip 2d9fb25e):
- f9dd7f78 = round-3 Replace All fix (aimPages), QA'd, golden never finished.
- e02a2432, 24ea6b3f, 2d9fb25e = table page-break fix for bug59058.docx (table page starts depended on where a pass
  started inside the table) + QA fixes; 24ea6b3f and 2d9fb25e not QA'd. Golden: head != verify on files 2, 250, 687
  (run 50714588931); 2d9fb25e meant to fix 687, unverified; golden file not re-recorded.
- Remove `paged-view/playwright/corpus-trace.txt` and the `--trace` option before merging.
Next: QA 24ea6b3f..2d9fb25e, get golden with zero DIFF lines on head, verify and tiny for every file, files 2 and 250 included (re-record the golden file only after the layout is
right, verify the diff), then merge to FastDocView master, move the pin, run notebook-live only_replace_speed.

Task 2 (Pages view Layout tab): margins, orientation, paper size, columns, keep-with-next and table keep are done on
branches `pages-layout-rebased` (FastDocView 51078e35, app c596ac8ff pinning it, vue-windowed-scroller c677759).
The user APPROVED merging them into master in all 3 repos once checks pass (fast-forward where possible, never force).
Final QA of 51078e35 was clean; local pagedView tests 23/23, net48 build, type check pass. The last two CI runs on it
FAILED and were not yet read: golden keep-with-next corpus 50766851864 (FastDocView, input
corpus=playwright/layout-keepnext.txt) and notebook-live only_page_layout 50766857121 (app; first run of the new live
table-keep check: a kept table taller than a page starts on the next page and splits, as LibreOffice tdf91083).
Note: corpus files 9 and 11 (first-page headers) already differ on master: golden file likely stale there.
Next: read both failures, fix, re-run until green, then merge all 3 repos and dispatch branch-check on master. If it
cannot be fixed, fall back to FastDocView 20032e47 / app d6b411222 (notebook-live 50752153159 green; its golden result
not on record - run paged-layout-golden.yml on it with corpus=playwright/layout-keepnext.txt first).
Open QA nits on 51078e35 (fix when touched): C# tests for a conditional table-style part (firstRow tblStylePr) and a
basedOn style keepNext; unknown pStyle edge case; DocxStyleCascade.cs:351 simplify.
branch-check on these branches fails only on master's known vitest mock missing `isVstoEnvironment` in
`@/webview-host/bridge` (sharedDataPage, tabStore, tabMove, useBookViewLinesScroll) - another session's change.

Sections (section breaks, per-section columns, headers/footers): research doc KitveiHakodesh/docs/SECTIONS-MILESTONE.md
on pages-layout; NO section-break code until the user reviews it.

Temp branches only the user can delete (403 from the cloud proxy): app pages-layout-bisect-scroller-old, -aim-old,
-no-floor, -no-guard, -head-old-scroller; scroller bisect-no-floor, bisect-no-guard; FastDocView bisect/bug59058.
After the merge, the old `pages-layout` branches too (ask the user).

Earlier, done: one-step plain Replace All in the service, Pages view relayout of only changed paragraphs, input yield
(SwLayIdle), all QA'd.

## Tasks, in order (run 1 and 2 in parallel)

1. Finish task 1 (state above). Replace All as fast as Monaco, then undo/redo and the longest frame at or under Monaco's (state above). Done = every round at or under Monaco for Replace All, undo, redo and the longest frame, in one
   notebook-live run. Workflow notebook-live.yml with input only_replace_speed=true
   (rig vue-frontend/e2e-hosted/replace-speed-scenario.mjs; it prints per-stage times, frames over 50 ms, a CPU
   profile's heaviest functions, and Monaco's numbers beside ours).
2. Finish task 2 (state above): fix the two failed runs, merge. Then, on master, the rest of Word's Layout and Insert tab features: inventory first, then
   margins, orientation, paper size, columns, breaks (page, column, section), line numbers, hyphenation; page
   break, blank page, headers and footers edited on the page (different first page / odd-even), page numbers,
   date and time. Each: saved as Word saves it ([MS-OI29500]), LibreOffice's source for layout and editing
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
