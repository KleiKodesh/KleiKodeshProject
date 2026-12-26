# Layout tab, state 2026-12-26 (FastDocView 17b0fda6, app 1caf02208, scroller fd37b133). Everything written is committed.
Done in 17b0fda6 (reasons, LibreOffice table: NOTES.md "The row a page begins with beside a merged cell that runs on"):
- pagedMeasurer.ts cutRowStart (holdRows, collect, cellsAt), splitStart; pagedFlow.ts rowsBegunWith, hideCellsOver, keepRowsShownBefore; pagedLayoutCodec.ts keeps CutCell.isCut (format 3).
- PAGED_LAYOUT_VERSION 47 there; index .docx 37. The Pages view on strip-landing-3 is 46 and its codec may take format 3 too (my branch golden-read, lastLineGap): settle at the merge.
- randomPagesCheck.mjs: kind `reduced` (every file of random-reduced; a file may have `pages`: how many it must have); a page of its own per document, closed after it
  (one kept page came to 2.3 GB); random-pages.yml runs `written,reduced`. random-known.json is empty.
Results (Chromium 159, local):
- mixed seeds 1-20: 20 right (seed 6's w2744 gone). written 36, reduced 15, merged/nested/headers/tables 1-40, the other kinds 1-8, sequences and sequences-small-passes 1-6: all right.
- mixed 7000-7039, before the last change of holdRows: only 7007 and 7039 wrong; both reduced since and right. The seven once known (7000 7005 7008 7014 7023 7026 7033): right.
- NOT run on 17b0fda6: mixed 7000-7059 whole (stopped for memory): run `randomPagesCheck.mjs mixed 60 7000 1`. keptPagesCheck. The app's type check (paged-view's tsc is clean).
To-do list of after-shabbat-2026-12-27.md:
- "seed 6 w2744": fixed. "MASTER: pages without end, mixed-6-*.json": both right here at pass sizes 1 2 3 4 6 9 20; master at its normal pass size not looked at. "no workflow runs that folder": added.
- Heading rule (overflow-wrap, WordDocumentHtmlStylesheet.cs): not compiled, not tested. Needs a build of FastDocView and the DevServer, then
  breakWordsCheck, tableKeepCheck, breakEndCheck, wordPagesCheck, the golden.
Open, found but not done:
- test-data/apache-poi/parentinvguid.doc on this branch (Chromium 147, layoutGolden --letters): 1,727 letters of blocks 574-585 counted on no page, 0 on strip-landing-3. Not looked at
  (its last pages, or the 60 pages the letter check reads).
- forcepoint93-1.rtf, fdo74605.docx, forcepoint75-1.rtf: same counts as strip-landing-3; causes in my report on Chromium 147. fdo74605.docx: 2 pages in LibreOffice, 44 here:
  .docx drawings placed from the page or paragraph stand in the text's flow (NOTES.md "Not yet: page-placed objects in .docx").
- Chromium 109-137 cut a table row's first line in two; the fix is on strip-landing-3 (3dab9fea / ab6010ac) and comes with that merge.
- strip-landing-3 is about to get, from me: contextual spacing at a page's top (pagedFlow.ts spaceTakenBack), lastLineGap in page list and codec (this branch has its own: keep one),
  break-inside for .word-shape, drawnEnd (this branch has endPageAt instead: keep endPageAt), repeated header rows left out of the letter check.
- Known difference: soffice moves two lines of the merged cell of row-height-beside-merged-cell to page 3, ours keeps them on page 2 where there is room.
Tools (throwaway, not in git), /tmp/claude-0/s/644687074087/scratchpad/lt2: zzreduce.mjs <in.json> '<problem regexp>' <out.json> [seconds]; zzdump.mjs <file.json> <pages per pass>. Copy into playwright/ to use.
