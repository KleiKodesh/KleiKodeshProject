# Layout tab of the Pages view: handoff (2026-12-27)

Goal: Layout > Margins, Orientation, Size and Columns (one section, undo and redo) and raised / lowered text in the Pages view of the
notebook editor, ready to land on master. Rules: CLAUDE.md, `KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md`; older notes: `docs/handoff/2026-12-26-layout`.

## Branches and tips (all pushed; branch `wip/layout-tab-2` in the three repositories, no pull request, nothing on master)
- App: 949f30d24 and this file. Its FastDocView pin is **70dea9a6, the last one the app builds with** (before the merge below).
- FastDocView: e5e869d7 = 70dea9a6 + 4b527048 (merge of golden-read afab9fc3, which holds FastDocView master 3bd3d219) + the repair of seed 28.
- vue-windowed-scroller: 6635f8c (36a82d00 merged into fd37b13).
- Versions in e5e869d7: page layout 50, layout codec format 5, edit journal 14 (page setup = 71, columns = 72), .docx index 37, .odt index 35, .rtf index 37.

## RED / half done
1. **The app does not build with FastDocView e5e869d7**: `FastDocViewOpenDocuments.Editing.cs` uses the `DocxParagraphReplace...` constructor of before
   FastDocView master 3bd3d219. App master (123 commits ahead at 9f2381cd8) pins 3bd3d219: merge app master first, then set the pin, in one go.
2. **Float documents: 23 of 96 fail** (below). The float rule's author repairs it on golden-read; merge that tip again.
3. e5e869d7 itself: only the type check ran. The same repair passed 300 rounds on e72cbf81.
4. Live page-layout has not run on the merge (it did not build). No separate reader (QA) has seen 70dea9a6 or later.

## Done, and how it was checked
On 70dea9a6 / app 949f30d24:
- Live page-layout: 17 passed, 0 failed on Linux, and green on Windows (run 52070884479): the reader's place 0 px off through five turns and undos, down, two pages beside
  each other and sideways. It was red before the golden-read merges too (seen on app 4f5a514d4).
  - The undo of a page setup or columns tells no caret (`DocxUndoneChange.Caret` null).
  - The place in view is kept through the zoom that new paper fits the window by, through a resized row sideways, and where the reader scrolled while a step waited to draw.
  - A jump goes on to its block's page once that page is laid out (`layOutLandedOn`).
- Words on no page after breaks (seeds 2019, 5034): `AT_FIRST_LETTER`, `PageStart.isBreakTaken`. The far table's words on two pages (W050, W124) were the check's fault: it counted hidden words.
- vitest 1,457 of 1,457; type check clean. `--editing`: 2 failures, "a save succeeds while another program holds the original"; probably Linux's file locks, not checked on
  an older version. Run it on Windows (docx-package-save.yml).
On the merge 4b527048 (Linux, Chromium 131 and 159): the ten break-words lists of break-words.yml, breakLine, breakEnd, pageEdges, pagedDrawing, keptPages, tableWindow, farPages,
noteEdit, overtakenPass. rowsAfterEdit: seed 28 failed in 159, repaired in e5e869d7. breakLift passes in 159 and fails in 131 (the workflow leaves 131 out). stableView did not run on the merge.
C# there: --undo-range, --told-edits, --undo-across-save, --page-setup-edit, --columns-edit pass; net48 builds.

## Float documents
`cd paged-view && node playwright/breakWordsCheck.mjs --floats --whole --documents 96 --seed 101 [--tree <repository>] [--keep <folder>]` (without `--whole` each failure is made
smaller). Random paragraphs with square-wrapped pictures and text boxes, breaks, two columns, kept headings, margins 720 / 1440 / 2200. Current Chromium: the same 23 seeds fail on
4b527048 and on afab9fc3 alone: 120 124 125 130 137 142 147 150 151 155 156 157 161 171 172 174 176 177 182 187 190 191 192.
- 120 (short): kept heading `{float 120x420 left, text box}W228 {page}W230`, two long paragraphs after it: W315-W318 on no page.
- 130, 151, 190, 191: many words twice. 155, 172, 187: many on no page.
- Seed 6 (passes, but look at pages 2 and 3): an object anchored before a break in its paragraph is drawn on its page and its lower part again on the next, beside the text after the
  break. The check sees words only, so a picture drawn twice passes. The seeds with one word twice (124, 125, 137) may be this: not checked.
- Not checked: what LibreOffice does with these documents. The generator goes into golden-read too: keep both the same.

## Seed 28 (rowsAfterEditCheck)
A kept run's `next` was renumbered after an edit, the notes it carries were not (`pagedLayout.ts` planBlocksChanged, now `moved`): 105 pages for 106 in about 5 of 150 rounds. golden-read's
code has the same lines: tell its author, or let it come with the merge.

## Next steps, in order
1. Merge app master into `wip/layout-tab-2`. Add as a commit: `page-layout` in `EDITOR_SCENARIOS` of `e2e-hosted/rig-tools.mjs`
   (`runPageLayoutChecks({ ...tools, frontendDir })`, frontendDir = the folder above e2e-hosted), and in `page-layout-scenario.mjs` import `readDocx, writeDocxParts` from `docx-files.mjs`.
2. Merge golden-read's repaired tip, pin FastDocView, then: the ten lists, `--floats`, rowsAfterEdit, stableView, keptPages, and live page-layout
   (`node e2e-hosted/run-linux-rig.mjs page-layout`; needs all submodules and .NET 10). Then the coordinator runs Windows, and a second reader reviews.
3. Small tables: 300-1,000 rows without header rows were 13-40 ms, about 20-25 % slower than master. Seen at 600 rows: `markRowKeeps`, `rowToMoveWhole`, `buildFlow`, drawing the page. Add 300 and
   600 rows to `tableWindowCheck.mjs --time`. GitHub on b6c7f67d: page-checks green but the time of "plain, 2,000 rows" (342 for 333).
4. Scroller: when a5ef46e (wip/command-speed-3) is on its master, drop 61c2d10 for it unless measured worse; look that f3cbe63 goes with 7fc19d5.
5. The Word questions below, then: paragraphs after the last section break without a w:sectPr (drawn with the previous section's page; Word and LibreOffice give a default page);
   a copy while editing writes no superscript (`DocxClipboardHtml.cs`, own commit); the source of the refusal "margins leave no room"; tdf104354 (explicit spacing over inherited
   autospacing: read writerfilter, ask Word); a larger unraised break beside smaller text (porrst.cxx SwBreakPortion::Format); subscript depth (propose first); the mark's line after a break.
6. `isCutElsewhere`: run the table corpus in Chromium 147 or later without its browser test; if no page start moves, leave the test out or write what it saves.

## Questions for Word (one probe, `scripts/ask-word.sh` in FastDocView; not written yet)
- A selection over two and three sections: Margins, Orientation, Size, Columns with and without a selection: which sections change?
- `w:vertAlign` together with `w:position`: LibreOffice draws full size raised by the points; do that unless Word clearly shows otherwise. The answer goes into the test.
- Known difference for NOTES.md: Word turns the margins with the paper, LibreOffice keeps them. Tell both answers; LibreOffice decides unless Word's saved data cannot say it.

## Sources read
- LibreOffice: SwUndoPageDesc.cxx SwUndoPageDesc::UndoImpl / RedoImpl (no cursor set); edundo.cxx SwEditShell::Undo (keeps the cursor); crsrsh.cxx SwCursorShell::UpdateCursor (brings it into view
  until its place stays), MakeSelVisible.
- VS Code: viewModelImpl.ts _captureStableViewport, _onConfigurationChanged, ViewportStart.update / invalidate, StableViewport.recoverViewportStart.
- Ours: useWindowedScrollerWindow.ts holdAnchor (sideways a resized row keeps its fraction).

## Traps
- Never edit `paged-view/src` while a check runs: vite serves it live and the page reloads.
- Checks side by side need their own `PAGED_VIEW_DEMO_PORT`, `FASTDOCVIEW_DEV_URL` and, for breakWords, `--keep` folder. Another browser: `PAGED_CHROMIUM` (breakWords, breakEnd), else `PAGED_VIEW_BROWSER`.
  Chromium 131 came from the npm package @sparticuz/chromium. Build `FastDocView.DevServer` (Release) after C# changes.
- The demo's pages do not follow the window's width by their zoom, the app's do: a green stableView does not cover the app. Run live page-layout.
- "Laid out" in the live test: `hasLayoutWork` counts a step under way since 70dea9a6; before, page counts read too early were wrong (841 for 834).
- Commits: titles end with `[skip ci]`, no AI or co-author line; submodule first, then the pin; no force push.
