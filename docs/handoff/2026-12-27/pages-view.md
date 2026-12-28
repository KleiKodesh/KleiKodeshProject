# Pages view: landing of golden-read (2026-12-27)

FastDocView branch `wip/golden-read`, tip 0e527117 (needs a push; 40f718e6 is on GitHub). It holds strip-landing-3 and FastDocView master 3bd3d219.
Not landed. In the way: the float documents below, then a new recording, then --write.
`paged-view/src` and the C# are those of afab9fc3; the two commits after it are checks, workflow, NOTES and a script.
The Layout session has merged afab9fc3 into `wip/layout-tab-2`: it takes what comes next here.

## Versions
- PAGED_LAYOUT_VERSION stays 47 on this branch. The saved layout codec is FORMAT_VERSION 4 (flag `endsAtNext`): the Layout tab numbers after it.
- Browsers: 147 (current, the golden files') and 131 (old), .github/actions/paged-chromium.

## Green on afab9fc3
page-checks 52070045973; break-words; recording 52070042249; three sets of 48 float documents; pageEdges, keptPages, pagedDrawing, breakLine in both browsers.
Not run after the merge of master: the C# find tests that came with it (only --relative-size was).

## The floating object rule (paged-view/src/pagedFloats.ts; NOTES "The edges of a page")
One rule, run over the measured flow and over every drawn page. Chromium puts a float that does not fit alone into the next column. Then:
- nothing shown above its line on the page: `lift`, up to the page's foot (higher than the page: cut there);
- else the page ends before the object's line: `breakLine` (named difference: LibreOffice lifts it and wraps the lines above, CSS cannot);
- its line on a page before: `takeOut`; no width left beside the others: laid over its neighbour.
LibreOffice read: anchoredobjectposition.cxx ImplAdjustVertRelPos; flowfrm.cxx IsKeepFwdMoveAllowed; fly.cxx CalcRel, IsFlySplitAllowed;
tocntntanchoredobjectposition.cxx CalcOverlap; anchoredobject.cxx FindAnchorCharFrame; txtfly.cxx InitAnchoredObjList.

## RED: random documents with floats (page-checks job `floats`, run 52076403145, 96 seeds from 101)
| | afab9fc3 | master 3bd3d219 |
|---|---|---|
| Chromium 147, documents that fail | 23 | 73 |
| Chromium 131, documents that fail | 23 | 73 |
- Fail here and not on master: 125, 156, 177 in 147; 125, 156 in 131. So the landing is much better in all, but not in every document.
- The 23 in 147: 120 124 125 130 137 142 147 150 151 155 156 157 161 171 172 174 176 177 182 187 190 191 192. Some that fail on both lose more words here (155, 172).
- Words on no page: 120 142 147 150 155 156 161 172 174 176 187.
- One: `node playwright/breakWordsCheck.mjs --floats --seeds 120` (makes it smaller; --whole does not; --keep <folder> keeps the .docx).
- On GitHub: page-checks.yml, inputs only_floats, float_seed, float_base (a second commit, told and not judged).
Cause, from reading only; nothing built or tested:
1. `fitFloats` asks where the text AFTER the object stands (`textAfter`). With a page or column break between them that is already the next page, so an object pushed there looks right.
   LibreOffice asks for the anchor's own page. Ask for the anchor's line instead: the text before it on the line, or the break itself.
2. An object anchored before a break hangs, on the page after it, from the hidden lines above the top into the page ("its lower part again": 124 125 137 ...).
   In LibreOffice a line wraps only around objects of its own page (page's GetSortedObjs). Idea: cut such an object at the page's top.
   Do not give it height 0: the hidden lines above would wrap otherwise and move the page's start (y0). Except .odt frames that may split.
Not looked at: which seeds each explains, the kept headings (120), two columns (the rule was written for one column).
Bar set by the coordinator: 96 from 101 and 96 from another seed green in both browsers, the sets of 48 still green (they are not in the repo; test-data/paged-float has five of them).

## The recording 52070042249 (afab9fc3) against the golden files; NOT written
931 documents: 863 same, 62 other page starts, 6 only y0 or height. Accounted for except document 2.
- Document 2, dor-hamelaktim-shabbat.docx, 4376 -> 4374 pages, 11 places. Read in the HTML, NOT measured: pages 360, 1045, 3584 have a Hebrew hyphen (line end new in 147);
  six places from page 4286 on have 4-6 notes (mark raised once, SwSubFont::CalcEscAscent). NOT explained: two places in tables, blocks 18720 and 104890.
  To measure: old code 6edf2350 and new code, each in 131 and 147 (layoutGolden.mjs with a list of this one file, --tree).
  The coordinator wants this before --write.
- Letters only, to 0, by the corrected letter check: 478 707 798 800 803.
- Worse than the golden files: 482 (lost 13 -> 160), 486 (30 -> 60), 670 (0 -> 4). Reasons in "After the landing"; 670 only with the runner's fonts, cut not known.
- 738's failed font request does not count: `fdv-font:` is the host's to resolve; the app does, the demo does not. No longer told.
The mend of the floats moves pages, so record again. Compare the new one with 52070042249 first: only float documents should differ.

### Steps
1. paged-layout-golden.yml on the pushed branch: sides ["base"], base = the tip's full hash, shards [0,1,2].
2. Each job's log: `gh api repos/KleiKodesh/FastDocView/actions/jobs/<job>/logs > <folder>/base-<shard>.log`
3. `python3 -I paged-view/playwright/compareRecordings.py <folder of 52070042249> <folder>` (two recordings).
4. Build FastDocView.DevServer in Release, then in paged-view `node playwright/recordGolden.mjs <folder>` (against the golden files). List what is new, give it to the coordinator.
5. After the coordinator's word: the same with --write; DEFAULT_BASE in paged-layout-golden.yml = the recorded commit; one commit.
6. Then the sides head, verify, tiny.
Runs (their logs are on GitHub as long as it keeps them): 52070042249 = afab9fc3, jobs 161002553202 (0), 161002553480 (1), 161002553459 (2);
52055772268 = 69f35905 (its float rule had faults, comparison only); 52028885463 = 03d2e510 (document 2 broke off there).

## After the landing, in this order
1. Released view: paragraphs with contextual spacing lie 10 pt over one another. WordParagraphFormatting.ToCss takes back the paragraph's own space after, not that of the one before.
   First LibreOffice (SwFlowFrame::CalcUpperSpace) and real Word, one script, w:contextualSpacing on one side and both, unequal before / after. Then the repair, `User-facing: fixed`.
2. 366 testWORD_2006ml.doc: the cover's rectangle, placed on the page, is drawn on pages 1 and 2 (older than this work).
3. 482, 486: letters far taller than their exact line are cut at page edges; LibreOffice draws them whole.
4. 432 at-char-image-copy.odt: its doubled line is mended (0 letters twice). It has 4 pages, 2 in the golden files; not compared with LibreOffice's pages.
5. deep-table-cell.docx, 5,000 nested tables, crashes the tab in every view. Design in NOTES (stop at a depth of 100); LibreOffice's and Word's own limit not looked at.
6. Held Enter: 36.8 blocks and 2.5 ms a press, the same before and after the float rule. The app's worst 120-129 ms was not reproduced.
7. 176: 161 letters on no page, not looked into; only if quick.
8. A paragraph of many pages is measured whole, and twice (the coordinator's item; I did not look at it).

## Traps
- Never edit paged-view/src while a browser check of that tree runs: Vite reloads the page and a result is lost.
- FastDocView.DevServer takes its address from FASTDOCVIEW_DEV_URL, not from ASPNETCORE_URLS.
- breakWordsCheck and pagedDrawingCheck take the browser from PAGED_CHROMIUM, the others from PAGED_VIEW_BROWSER.
- recordGolden.mjs writes only from a whole run. A push that starts page-checks runs the red `floats` jobs too.
- 131 cuts an image higher than the page into pieces; 147 moves a float with a large margin-top although it fits: both handled in `lift`.
