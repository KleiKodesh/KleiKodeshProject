# Notebook editor: handoff to another user on another computer (2026-12-31)

Everything is on GitHub. The old account's sessions, machines and scheduled task cannot be reached and need nothing: no run of ours is going, and all code is pushed (only the reviewers' test scripts may be missing, see below).
**The work is PAUSED (user, 2026-12-29). Go on only when the user says so.**

## Start (the user does 1-3)
1. The GitHub account needs write rights to KleiKodesh/KleiKodeshProject, KleiKodesh/FastDocView (FDV) and KleiKodesh/vue-windowed-scroller.
   In Claude cloud also: connect GitHub at claude.ai, the Claude GitHub App on the three repositories, network "trusted" plus the hosts
   `productionresultssa15.blob.core.windows.net` and `productionresultssa5.blob.core.windows.net` (GitHub Actions logs).
2. On a computer of your own: Windows 10 or later, git, Node 22, .NET SDK 10, `gh auth login`; then
   `git clone --recurse-submodules https://github.com/KleiKodesh/KleiKodeshProject.git`. A folder that is there already: `git pull`, then
   `git submodule update --init --recursive`. Word is not needed: it runs in GitHub Actions.
3. Open Claude Code in that folder and paste the prompt at the end of this file.
Only ONE coordinator at a time: archive the old account's notebook editor sessions first.

## Rules that are easy to miss (the rest: root CLAUDE.md, .claude/skills/orchestrator/SKILL.md, KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md)
- Scope: the notebook editor only. Order of 2026-12-28, still standing: "finish all what working on now but don't start working on new stuff till I tell you; fixing
  bugs is allowed no matter what".
- The coordinator plans, reviews, tests, lands. In cloud the user prefers cloud sessions to subagents, one for each piece; an independent reviewer session reads
  every large change before it lands. Workers push only to `wip/*`, titles end `[skip ci]`, no pull request, no force push.
- No AI attribution in commits. Author and committer KleiKodesh. Body ends `User-facing: none` for the notebook editor.
- No work from Friday candle lighting (Jerusalem) until Shabbat ends.

## On master (2026-12-31)
Pages view, headers and footers, table cell selection, caret places, tables over pages, find in selected cells, copy for Word (FDV 31ea924e, app 3d3e2a356).
Since then others landed on the same files: FDV c64f2c88 (headings by outline level), app a2587ac76, 7b4e9f7b1, 410699813. PAGED_LAYOUT_VERSION 54, journal 20.
Known faults on master, mended or in work below: Ctrl+B then Delete within some 20 ms takes the letter before the selection; table cells dragged with the mouse lose text;
the Pages view of a computer without the Hebrew dictionary keeps some 28 MB for each time it is opened (50,000 paragraphs).

## The pieces, in landing order (each branch's last commit body and NOTES.md have the details)
1. **Command speed**: app wip/command-speed-6 d290eb244, FDV 3196640b, scroller c22e5a66 (seven commits ahead of its master, lands with it). Reviewed: may land.
   Green: golden, page-checks, fidelity in Word (on 3e37d146, no layout change since), save in Word 52459921786 on the tip, branch-check, 13 of 15 live scenarios on Windows (run 52459916994).
   Two scenarios stopped. page-edge is a fault of the test: e2e-hosted/page-edge/stub.js has no `uiLanguage` (looked at: true); add it, others may be missing after it.
   cell-selection (runKept, cell-selection-scenario.mjs:579, renaming a style, no console line within 10 s; 28/0 on Linux): cause NOT known, the log shows no edit was
   sent; start the 10 s just before Enter and run again; until then it can be a real fault.
   Master moved on: the merge conflicts in ServiceRpcRelay.cs (keep BOTH sides: `_closed` for installUpdate and the reply buffer; their one call needs both), in
   FastDocView.Tests/Program.cs (both lines) and in the pin.
   Then: merge, those two scenarios, branch-check, the six command-speed-* parts beside Monaco (never finished on this tip), land.
   Slower than Monaco still: Pages view lists, numbering, style gallery, formats not drawn at the key; continuous view at the document's end (18 against 14 ms).
2. **Typing while an edit waits**: app wip/typing-while-undo 1ade7240a (on top of 1). Half done, 7 unit tests fail (start there, then the shortcut listeners, then the keys in turn). Done since (wip/typing-and-tables); open items: fast-doc-view/NOTES.md, "Commands and buttons behind what waits".
3. **Tables and paste**: FDV wip/table-bugs de2ff889, app 9f86c1b66 (journal 21). NOTES.md there, last section "HANDOFF of wip/table-bugs".
   Open: the second Shift+arrow after a copy jumps in the Pages view (cause not known).
4. **Text beside objects**: FDV wip/text-beside bb10c8c8 (version 55). Its docs/handoff-text-beside/HANDOFF.md (delete before landing) has the open list. Next: one decision which sections end on the page, Chromium 131, the reviewer, the long runs.
5. **Row spans**: FDV wip/row-spans e58ec20f (version 56, on page-ends). A last mend touches ordinary tables: all its runs again (scripts/row-spans/README.md; the scripts were not run since
   their paths became settings), then the reviewer.
Reviewers' test scripts: app wip/review-harness-editing, FDV wip/review-harness-pages. On 2026-12-31 these two were NOT pushed yet (they waited for the user's approval);
if a branch is missing, write the scripts again from the cases in docs/NOTEBOOK-CONTINUE.md. No code of the editor is in them.

## Waits for the user's word (do not start)
Content controls (FDV wip/body-control f02e9583, docs/body-control/HANDOFF.md there; journal 21, take the next free number), moving text and cells by dragging as
LibreOffice does, the Layout tab (wip/layout-tab-2), tables laid out page by page, older Word modes (wip/objects-moved-up), headers in a copy, a tab's saved place,
cell margins and side borders, the edits a table refuses for one tracked-deleted paragraph mark, steps 17-20 of docs/NOTEBOOK-CONTINUE.md.

## How a piece lands
1. Checks on the wip tip: branch-check.yml on the APP side with the new pin (before the landing, not only after), notebook-live.yml (the scenarios of the piece), in FDV
   docx-package-save.yml (and once with `inputs[only_fidelity]=true`), and for layout paged-layout-golden.yml and page-checks.yml. Build FDV for net48 AND net10.0.
2. Order: scroller, FDV, then the app with both new pins, in one go. A merge must be clean; look for conflict marks.
3. branch-check on master; tell the workers; merge the landed commit back into the branches still open.
Look first at what runs in GitHub Actions; one full set for each piece; read a red log before running again.
Real Word: start `word-open.yml` in FDV (ref master), then ask with `scripts/ask-word.sh`; public, so only test texts.
On Linux two save tests of `--editing` fail (another program holds the file) and one console error of the live tests is known (userSpaceFolderIndexStatus, kernel32).
The coordinator's small tools: docs/handoff/2026-12-31/tools.

## Prompt for the new session
```
Read docs/handoff/2026-12-31/NOTEBOOK-EDITOR.md, docs/NOTEBOOK-CONTINUE.md, the root CLAUDE.md and KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md, and quote the key rules.
Check that you can push to KleiKodeshProject, FastDocView and vue-windowed-scroller, and that every branch named in the handoff is where it says.
You are the orchestrator of the notebook editor, and only of it. The pause is over: go on with "The pieces, in landing order", starting with command speed. Finish what is in
work and fix bugs; start nothing new until I say so. No work from candle lighting in Jerusalem on Friday until Shabbat ends.
```
