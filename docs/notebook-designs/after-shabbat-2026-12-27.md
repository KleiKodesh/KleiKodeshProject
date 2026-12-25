# To do after Shabbat: findings on step 16's last fixes and the merged Pages view (2026-12-25)

A reviewer's report, read in code or run in a scratch copy as said; not checked again by the coordinator.

## Step 16: app 1b05320ad (fix both Mediums before it lands)
- M1, reproduced: `isMovedUntold` is asked only in the `selectionchange` listener (useFastDocViewEditor.ts:1915). The Pages view calls `keepCaret()` itself
  (useFastDocViewPagedEditing.ts:155, 210, 301, 352), which goes to `keepSelectionMade` and selects the undone selection again before that event runs. Trial fix:
  `if (isMovedUntold()) return` in `keepCaret` (:1973), just before the `selectionMade` line; the test: undo, setBaseAndExtent elsewhere, `keepCaret()` before the event.
  Most likely why live run 51784919339 was red in the Pages view only (not proven).
- M2, read: `Refusable` around the whole of ApplyEditAction also types real failures as refusals: ChangedOutside, "still being indexed", "The edit's new blocks were
  not where they were expected" / "could not be read" (DocxWindowedDocument.Editing.cs:2405, 2468, 2645, 2821, 3063). `runNow` (:2773) then shows `cannotEditHere` in
  place of the message that says where the edits are kept, and logs no error; `drawnEditFailed` (:1107) shows the raw marker. Fix: the text by reason
  (`refusedReason.ChangedOutside` exists); "not where expected" and "could not be read" stay errors.
- Lows: `showCaret` moving the selection's end to the other copy of a block cut between pages counts as the user's move (compare places too); the VS Code citation
  (textAreaEditContext.ts onSelectionChangeRequest) not opened by the reviewer; notebooksApi.ts:91-94 and, on after-16, :120: comments not current.

## After 16 (emoji): app 1ba90e111, FastDocView c88d6757: may land
Not run: replay of a version 10 journal under 11. after-16 merges 1b05320ad: run the editor tests again once M1 and M2 are in.

## strip-landing-3: app 150e6f7a2: reviewed "may land", but full live 51786077003 has 151 pass, 5 red
- Two are step 16's (above).
- Insert > Table: "the caret after delete-row: row 1 column 0, want row 1 column 1": the new rule (LibreOffice fetab.cxx SwFEShell::DeleteRow: the next row's first cell):
  the live test's expectation is to be corrected, after opening that source.
- "an Enter drawn while a save is out counts its row once": rows 62 -> 62. Cause not looked for; green on step 16 alone (51781841086) and on 1034227ef (51780743661).
- "ribbon Home > Font": the run in the saved file has an empty w:rPr, no strike, size, colour. Cause not looked for; green on the same two runs.
Green on it: undo-redraw 51786079648 (107), branch check 51786081997, Word 51786084469, page checks 51786064848.

## Text faults, second part: app wip/after-landing 969c61258: NOT yet
Green: undo-redraw 51786713782 (86), branch check 51786716362.
- High, reproduced (6 of 16 variants, 0 on 00069f2cb): a composed word is dropped, told, when another is begun after a click while the service is slow: word `2`, key `3`,
  word `4`, click in another paragraph, word `5`: `4` is gone. `startComposition`'s new block sets modelCaret over the one word `4` still needs. Fix tried by the
  reviewer: `(replay.pending || pendingInputs === 0)` added to that block's condition: 16 of 16 right, 487 editor tests pass.
- Low: the user's own selection put back after an edit above it, then a selection made with no mouse or key event and Ctrl+Shift+End: starts from the old one in 7 of 12
  cases that were right before. Idea, not tried: a `selectionchange` the editor did not make is the user's move also while inputs wait (belongs with M1 above).
- Random mix after the fix: 1 wrong of 500 (seed 20416: an Enter after a click goes one letter too far; also on 00069f2cb; not explained).
- The harness corrections were checked: they do not blind it (the old editor is still wrong in 13 of 700 on it).
The reviewer's test cases: app branch wip/review-probes, folder probes/ (p21 the High, p19 the Low, probeN step 16's shape, p16 the mix; each says where to append it).

## Layout tab: app 1caf02208, FastDocView 28659ee2 (wip/layout-tab-2; not reviewed)
Words on no page in random `mixed`: seeds 1, 8, 13 were mostly the check itself (it looked at the text area only); a long word in a heading made a table wider than the
paper (overflow-wrap, WordDocumentHtmlStylesheet.cs; not compiled yet); a row that keeps with the next beside a merged cell that runs on was on neither page.
- Open: seed 6: word w2744 at the top of page 35 and again on page 40 (NOTES).
- MASTER too (author, two reduced documents, passes of one page): a kept row beside a merged cell of the row above gives pages without end. At the normal pass size: not
  looked at. paged-view/playwright/random-reduced/mixed-6-*.json; no workflow runs that folder: add it.
- To run: build FastDocView and DevServer; breakWordsCheck, tableKeepCheck, breakEndCheck, wordPagesCheck; `randomPagesCheck.mjs mixed 20 1 3` (expect only seed 6)
  and `sequences,sequences-small-passes 6 1 3`; random-known.json against the changed test stylesheet; the golden (the heading rule can move lines).
