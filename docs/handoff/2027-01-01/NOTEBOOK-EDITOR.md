# Notebook editor: state of Friday 2027-01-01 (wins over docs/NOTEBOOK-CONTINUE.md and the handoff of 2026-12-31 where they differ)

Scope: the notebook editor and the page view only. The session that coordinates it lands and starts GitHub runs; workers push to `wip/*`.
Shabbat is a pause: each session has its own one-time timer and goes on by itself.

## On master
App 96013a0de, FastDocView (FDV) 2d0bcc69, branch check green. PAGED_LAYOUT_VERSION 80, saved layout format 9. Today: the freeze beside a large picture;
pages stay while a file is read again; keys wait for a service that is away; the browser's steps at 125 / 150 % (pagedSteps.ts); a saved layout only at its
own scale; layout 80 (.rtf / .odt spacing, hidden paragraphs, headers, thick lines); pictures shown and letters kept while another program saves.

## The pieces, in landing order (written Friday 15:15, everyone paused; timers Saturday 18:20)
1. Tables, layout 81: FDV 5ed25017 (wip/tables-5, on FDV master 2d0bcc69), app only the pin (wip/tables-5-pin). First after Shabbat: the reviewer looks at the
   mends after 7c19a025 (an inner table wider than its cell; rows drawn on at a page's end), then it lands. Runs on 5ed25017: Windows green; page checks
   and long checks green but for: 131 columnsN 8, 20, 24 (old), and the new stricter look at whole words in 147: rows with heights seeds 4 and 20, long
   checks heightsE 4 and 20, heights 20, columnsN 20: in the two read, the end of one word lies under the cell beside (not under the closing lines).
   columnsN 20 is so with the earlier source too; the others are NOT yet run on master: do that first, then mend, or name them as known.
   Typing after a table of 1,000 rows with a merged cell 189 -> 130 ms. New standing checks: coveredWords.mjs (what lies over each word), rowsAfterEdits.mjs.
2. Long tables, layout 82: FDV 92d447de, app 903413319 (wip/table-pages). The reviewer found nothing that blocks on 4b39c2ec; the two commits after it are to be
   looked at. Windows green on app cb2fc4c17. Left: merge 1, then page checks, long checks, Windows.
3. Objects, layout 83, format 10: FDV ef1a55ca (wip/objects-83, on 4b39c2ec). Left: reviewer, Windows, corpus, goldens, speed, merging 1 and 2.
4. Hidden letters, part 1: FDV e8d53547, app 77f071b03 (wip/hidden-letters, both masters in). Left: reviewer, Windows, merging what landed. Part 2 (what the
   keys take; a second Delete takes one hidden letter) not built.
5. Then: B of the long tables (wip/table-slice; finish line: a letter in 1,000 rows near Monaco. 900 rows now take 1.6-1.9 s of work a letter); merged-cell-objects
   4303ca2d; the style separator (design agreed, begin with the caret's map); "a page inside a high row: each object cell begins with its own letter";
   wip/pass-size-page-start 5c8a9120 (84).
After 1-3: record the golden anew once (paged-layout-golden.yml, sides ["base"], base = the landed commit).
A long check counts only when its lines show "pages N lost N": the random documents of 7c19a025 tested nothing and were green (mended in 5ed25017).

## Waiting for the user's word
- The scale changes while a file is open (app zoom, Windows scaling, another screen): long tables lose words until it is opened again. Proposed: lay out
  again, the page shown first from its own start, the rest behind (VS Code measures its fonts again: pixelRatio.ts, editorConfiguration.ts). Nothing built.
- Page breaks differ between scales (67 of 75 pages in one test text at 125 %); LibreOffice lays out the same at any zoom. To be looked at afterwards.
- Not to be started: content controls, dragging text or cells, the Layout tab, older Word modes, headers in a copy, a tab's saved place, steps 17-20.

## Known, for later
- Chromium 131 only: columnsN seeds 8, 20, 24; `heights` 11 on and off; most staggered seeds miss words (seen by eye in one).
- Staggered rows in two text columns, seeds 8 and 16: three words on no page. Nested tables seed 12 in 131. Objects: seeds 1049, 1168, 1204.
- One cell merged over 1,000 rows: 5-6 s a letter. A shape's text while typed: margin counted by the old width (fastDocViewShapeText.ts:356).
- Letters refused (and told) when another program puts a paragraph in right above the caret's and takes one out below; the banner of a lost service comes late.
- docs/handoff/2027-01-01/EDITOR-KEYS-AND-REREAD.md: the typing pieces.
- Ctrl+Z did nothing after saving, going to another tab and back (reviewer, on the long tables; not tried on master): to the typing session.
- notebook-live cell-selection: one drag that does not take makes 20 later checks wait in vain; each should begin afresh.
- After edits at 125 %: rowsAfterEdits seed 202, 12 px. 147 columnsN seed 20: one word's last letter under the cell beside. Both on master too.
