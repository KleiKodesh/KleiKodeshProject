# Notebook editor: state of Friday 2027-01-01 (wins over docs/NOTEBOOK-CONTINUE.md and the handoff of 2026-12-31 where they differ)

Scope: the notebook editor and the page view only. The session that coordinates it lands and starts GitHub runs; workers push to `wip/*`.
Shabbat is a pause: each session has its own one-time timer and goes on by itself.

## On master
App 96013a0de, FastDocView (FDV) 2d0bcc69, branch check green. PAGED_LAYOUT_VERSION 80, saved layout format 9. Today: the freeze beside a large picture;
pages stay while a file is read again; keys wait for a service that is away; the browser's steps at 125 / 150 % (pagedSteps.ts); a saved layout only at its
own scale; layout 80 (.rtf / .odt spacing, hidden paragraphs, headers, thick lines); pictures shown and letters kept while another program saves.

## The pieces, in landing order
1. Tables, layout 81: FDV wip/tables-5 (a cell with a table at a page's end; rows a few px higher after an edit). Left: speed of a letter beside merged
   cells against layout 80, the 383 .docx, reviewer, page checks.
2. Long tables, own rows per page, layout 82: FDV + app wip/table-pages. Left: reviewer (begun), tables-5 merged in, page checks, long checks, Windows.
3. Objects, lost last words before large pictures, layout 83, format 10: FDV wip/objects-83 (on 2). wip/objects-81 is out of date.
4. Hidden letters beside the caret, part 1: FDV + app wip/hidden-letters. Part 2 (what the keys take) not built; 5 checks red by design until then.
5. Then: wip/merged-cell-objects; the style separator (design agreed, begin with the caret's map); "a page inside a high row: each object cell begins with
   its own letter"; wip/pass-size-page-start 5c8a9120 (cures `heights` seed 11 in 131).
After 1-3: record the golden anew once (paged-layout-golden.yml, sides ["base"], base = the landed commit).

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
