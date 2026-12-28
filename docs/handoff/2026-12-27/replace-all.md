# Find and Replace All by expressions: handoff (2026-12-27)

## Goal
Find and Replace All by expressions in the notebook editor (FastDocView), as fast as Monaco, the results VS Code's, the saved data as
Word expects. "Piece B" = expressions with a line end in them, searched and replaced in the service, no longer in the page.

## Branches (both repos: `wip/replace-all-2`, nothing of B is on master)
- App: the tip is this file's commit. FastDocView: the pin of that commit. Merged into it: app master f4e3b507d; FastDocView master 3bd3d219.
- Windows runs were started on app 2e8aafe31 / FastDocView 1ea55e1e (replace-speed, find-expression, docx-package-save, branch check);
  their results are in the general handoff. Commits after that, in FastDocView: `StartsIn` over a string removed (--find-replace passed,
  net48 built), then QuickPart (last commit, state below).
- `wip/find-steps` and `wip/replace-all-1` have landed: finished.
- Rules held: push only to wip branches, no force push, titles end with [skip ci], body ends with "User-facing: none", no AI line.

## Done, and how it was checked (at 2e8aafe31 / 1ea55e1e, on Linux)
- Service: `DocxWindowedDocument.FindJoined.cs` (JoinedSearch, ReplaceJoinedLocked), `DocxJoinedText.cs`, `DocxTextFind.cs` (LineReach, GrownRuns).
- Replace: `DocxWindowedDocument.FindReplace.cs`: ReplaceInParagraphs (each paragraph by itself, joined in one go), InsideParagraph and
  LastChangedBlock (a change at a paragraph's end made by the search's thread), WithoutSameEnd, ReplaceInTable (cells in one pass),
  KeptPlaces (the service tells where the selection is), BlockSearch (the threads hold no document), a most of threads (DocxSearchThreads).
- Page: `useVsCodeFind.ts` sends every expression with a line end, and a plain text over two lines, to the service.
- Checks: `--find-expression` and `--find-replace` ALL PASSED (1,576 documents, 17,198 matches, 0 different; 607 also made one change after
  the other: the same); find-joined-cases.txt read alike by service and page; type check; 1,422 page tests; live find-expression 10/10.
- NOT checked: MS Word opening a file B saved (docx-package-save of the run above). No review of B by anybody but its author was finished.

## Half done: QuickPart (FastDocView, last commit)
Joined paragraphs' parts made in their bytes, not by several XML readings (`QuickPart`, `PartReader`, a quick way in
`DocxParagraphEditor.JoinedContent`, `TryReplaceEach` without a direction cutter). Net10 builds. Test state: `--find-expression` ALL PASSED with it; `--find-replace` not run.
Net48 not built with it, live not run with it. If it is in the way: revert that one commit, the rest does not need it.

## Next steps, in order
1. The Windows results and the review of B's whole diff; above all ReplaceInParagraphs, ReplaceInTable, a landmark's reach
   (`DocxScriptExpression.LandmarkIn`, `Landmark.Most`). Fix, then B may land (agreed: before 3).
2. QuickPart finished; then the joined replace's time: 5.5 s -> 4.3 s with it in the service (sample book). Work is proportional to the
   paragraphs joined, not quadratic; before QuickPart 11.7 s of processor time went to the parts, 1.6 s to garbage collection pauses.
   lineEnds and overLineEnds to the level of "plain", by Monaco's numbers of the Windows run.
3. A paragraph of many pages (Pages view, its author's piece): pagedLayout.ts measurePass measures whole blocks: 115 pages in 5.0 s, then 69
   of them again in 5.8 s, one frame of 11-12 s. Lay out only the pages wanted, none twice.
4. Groups in a repeated part, `(?:(a)b)+`, to the service. When nothing refers back to such a group it does not decide where a match is: read as
   a plain one. When the new text uses it: capture the repeated part too, take the group only if it lies in the last round. ECMA-262
   RepeatMatcher has still to be read and cited; check matches AND every group's text against V8 by random expressions. Groups in a
   negative lookahead with it (always empty).
5. What stays in the page, with its reason, is a table in FastDocView NOTES.md ("Find and Replace All with expressions"). Asked for and not
   done: Monaco's time beside ours for one of each; whether VS Code's find accepts any expression we refuse outright (none known, not checked).
6. Not now: Backspace at a paragraph that ends a section (refused today): ask Word and LibreOffice then.

## Numbers (cloud machine, 4 processors; not comparable with Windows)
Sample book dor-hamelaktim-shabbat.docx, 123,007 blocks, key to drawn text, rounds 2-3 (round 1), before QuickPart:
- `\n+` -> text + `\n` (106,419 matches) 1.3-1.5 s (3.7); `(.)\n(.)` (91,167) 1.6 (1.7); `\n` -> text (123,394) 16.3 (17.7), most of it drawing.
- Service alone: plain word 0.33 s, the first two 1.2 and 1.5, joined 5.5 (QuickPart 4.3).
- 50,250 even paragraphs: `\n` -> space 0.75 s (did not end within a minute before), `\n+` -> `\n` 0.36 s.
- 100,000 blank paragraphs: `\n+` 43 ms (1,300 before), `\n+x` 50 ms (V8 3,305).
- Windows, find-steps before B, ours / Monaco ms: plain 475/645, regex 450/607, lineEnd 2,873/597, pageOnly 2,836/582.
Measure: `FastDocView.Tests --replace-expression-time <docx> <expression> <new> ...` (KH_EDIT_TIMINGS=1 for stages);
`REPLACE_CASES=lineEnds,overLineEnds,joinedLines node e2e-hosted/run-linux-rig.mjs replace-speed`.

## Sources read
- VS Code: textModelSearch.ts (_doFindMatchesMultiline, _doFindNextMatchMultiline, _doFindPreviousMatchMultiline), findModel.ts
  (research, replaceAll, _largeReplaceAll), replacePattern.ts; viewLineRenderer.ts:481 only at the line that cuts at stopRenderingLineAfter.
- LibreOffice: findtxt.cxx DoSearch, docedt.cxx sw_JoinText, sw_GetJoinFlags. Only searched, NOT read through: layact.cxx (IsInterrupt),
  frmform.cxx (SplitFrame, FormatAdjust).

## Word's answers (asked 2026-12-27; probes in FastDocView/scripts, answers kept as tests)
- word-section-replace-probe.ps1: `^p` never takes a section break; `two^p` before a break alone in its paragraph is made, the break stays.
- word-replace-paragraph-ends-probe.ps1: a new paragraph end has the properties of the paragraph the match begins in; what follows the match
  keeps its own. Paragraphs that become ONE: Word gives them the last one's properties, we the first one's (LibreOffice, as our Delete does).
  The coordinator decided to keep LibreOffice's; the difference is in NOTES.md.

## Traps
- `--find-replace` runs the expression checks too; never run it beside `--find-expression` from one folder (same test files).
- White space between blocks is in the tree's block but not in the batch's span: compare lengths before using a batch's bytes.
- Text put in at a link's end goes outside the link; the quick ways step aside for "hyperlink".
- Changes are journaled as made (WithoutSameEnd included): Replace All and its replay must give the same bytes.
- Limit vitest's forks and run one heavy job at a time: memory ran out once.
