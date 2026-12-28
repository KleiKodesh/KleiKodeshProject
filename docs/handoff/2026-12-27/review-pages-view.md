# Review of FastDocView `golden-read` (Pages view), state 2026-12-27

Tip reviewed: afab9fc3 (against 2f8acbb8). NO verdict "may land" was given for it, and none may be read from this file.
The float rule (43fc6773, paged-view/src/pagedFloats.ts) is being repaired by its author: the Layout session's
breakWordsCheck.mjs --floats fails in 23 of 96 on afab9fc3 (their number, not run by me).

## Found right (proof)
- find-steps (fdde6c54..3bd3d219): approved, on master.
- 27575449..2f8acbb8 without the float rule: read; its one High (percent sizes) is repaired by 6b8c74c3.
- 6b8c74c3, .docx percent sizes before the index is there: A3 document with 60,000 paragraphs: at the open the saved size
  (244.8 x 554.4 pt) and provisional; indexed 336.76 x 833.39 pt and final. Last lines of `--relative-size` seen: PASS.
- 9a74b496 (.odt percent of a column, no split at the page's foot): read, nothing found; not run by itself.
- b7ed4683 (golden run tries a refused connection again): read, nothing found.
- Codec format 4: 120,000 random pages round trip, 0 wrong (worst 0.0155 px = 1/64), the new flag too.
- The break in caret, selection, layout: breakLineCheck.mjs in 147: ALL PASSED (836 lines).
- Copying, Enter, typed layout in the app (740f76275): each takes the break out by removePageDrawing; domText counts no
  text for it (read). Native typing, Delete, Backspace beside it in 147: the text is the same as without it, 24 of 24;
  Delete / Backspace also remove the break element from the drawing (12 of 12), so until the page is drawn again the
  line can show on this page. Typing leaves it.
- Float documents in English: 48 of 48 and 96 of 96 (another seed), in 147 and in 131.

## Open findings on afab9fc3
1. HIGH, printing shows text twice. The app draws the print's pages into `.kh-print-root`, display:none until @media print
   (app printPagedDocument.ts), and PagedView.fitFloats returns when the body has no height (`if (!(perPixel > 0)) return`):
   a page that ends before a float's line gets no break. 147, pages drawn hidden / shown: f016-any 407 / 0 letters twice,
   f030-note 755 / 0, f062-note 537 / 0 (revPrint.mjs, Hebrew set). The real print and master (3bd3d219) not compared: whether
   it is new is not known. Fix to consider: draw while laid out off screen, as the measuring host is. alignVertically and
   levelColumns are called on the same hidden page: whether they fail too is not checked.
2. HIGH, Hebrew set (64 documents; tables, notes, columns): letters twice or on no page. 147: 7 fail, 131: 9 fail.
   Letters twice, both browsers: f013-tab, f015-col, f027-col, f043-col, f047-col; only 131: f045-tab, f057-tab; f015-col in 131
   also 309 letters on no page. NOTES.md names columns and table cells "not covered", but in the -tab documents the floats
   stand beside tables, not in cells. Cause not found. Not compared with master.
3. f026-note, f030-note (both browsers): a note missing on its reference's page (page starting 15:687 note 30; 15:583 notes 35, 36).
   No float in block 15. Whether it is a note that goes on on the next page, as it may, or lost, is not checked.
4. Low: allowOverlap="0" is not followed: LibreOffice CalcOverlap (tocntntanchoredobjectposition.cxx) returns where overlap is
   allowed, else shifts the object below the other; `lift` lays it over regardless. NOTES.md does not say so.
5. Low: ImplAdjustVertRelPos lifts within the page frame, and within the text body only in some cases (compatibility 15);
   ours is always the text's foot. Whether NOTES.md should name it: author.

## Not checked
- For the next tip, asked by the coordinator: where in LibreOffice each half of the float rule stands. The lift: ImplAdjustVertRelPos, opened.
  "The page ends before the line": no LibreOffice source, NOTES.md names it a difference (CSS cannot lift over lines).
- keptPagesCheck.mjs --only picture; breakLineCheck and the key test in 131; spell check and find marks over a break.
- Percent sizes in headers and footers while the index is being built (WordPageBox.Of(section), DocxWindowedDocument.cs:1032-1088).
- Cost of lineOf / isShownAbove (they list the text of blocks above, for floats only): not measured.

## Next
Take the new tip, run the three sets in both browsers and revPrint.mjs, then the points above, then the verdict.
Tools: ho-tools/README.txt beside this file.
