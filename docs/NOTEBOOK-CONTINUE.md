**Moved to another user (2026-12-31): read docs/handoff/2026-12-31/NOTEBOOK-EDITOR.md first; it wins over everything below.**

# Notebook editor: continue here (state of Sunday 2026-12-27, about 10:00 Jerusalem)

Work was stopped by the user (tokens) and moves to another computer with a different Claude account. Nothing of the old sessions,
agents or their machines can be reached: all that counts is on GitHub and in this repo. This file replaces the "State" and task 1-2 parts of
docs/NOTEBOOK-CLOUD-HANDOFF.md; the rules there, in the root CLAUDE.md and in KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md stand.

**SCOPE (user, 2026-12-27): the session that continues here works on the NOTEBOOK EDITOR ONLY** (editing .docx in Kitvei HaKodesh: FastDocView,
vue-windowed-scroller and the editor's part of the app). Not the PDF viewer, search, HebrewBooks, zmanim, installer or releases, also when this
file or another handoff names them. Something found there: one line to the user, no work and no message to another session.

## How to start on another computer
1. GitHub access with write rights to KleiKodesh/KleiKodeshProject, KleiKodesh/FastDocView (FDV) and KleiKodesh/vue-windowed-scroller.
2. Clone KleiKodeshProject with submodules (or `git pull`, then `git submodule update --init --recursive`, no `submodule.recurse`).
3. Tell Claude: "Read docs/NOTEBOOK-CONTINUE.md and the root CLAUDE.md, quote the key rules, then continue with 'Next steps' in order."
4. Each piece has its own file in docs/handoff/2026-12-27/ (copied here from the branches): read it before touching that piece.
5. One coordinator at a time. No work from Friday candle lighting (Jerusalem) until Shabbat ends.

## The user's goal and rules, in short
- Finish the Pages view, Layout tab, Replace All and command speed on master, step by step, then other features modelled on MS Word.
- The session is the ORCHESTRATOR (.claude/skills/orchestrator/SKILL.md): it gives tasks, READS each diff against the real source, sends back until
  right, has QA read large or risky diffs, alone starts GitHub runs and alone lands. "I haven't checked" is not an answer: check, then report.
- It stays inside its own task and directs only the sessions IT started (user, 2026-12-27; orchestrator skill, rule 12).
- A claim about a fault is verified before it is told (user, 2026-12-27: "maybe these words are actually twice in the document").
- Data in the .docx as MS Word writes it (checked in real Word, both ways); commands, layout and display by LibreOffice's actual code; editing,
  rendering and speed by VS Code / Monaco. What the user sees is never invented: it follows a known app whose source was opened.
- Everything instant, close to Monaco (close enough is fine, not exactly the same: user, 2026-12-31), in both views, 50,000 paragraphs, key held down. A small change costs a small change.
- Only work verified working goes to master; the notebook editor stays dev-gated until the user chooses to show it.
- Bring no questions to the user (asked of a consultant agent instead), except: deleting others' work or branches, permissions, a release, showing
  the editor to users, a new cache in memory.
- Few agents; tests in parallel, only the ones that belong to the piece. Speed claims only from one GitHub run beside Monaco.
- Replies: English, short, plain words, answer first.

## On master
App f4e3b507d and later, with the page organizer's own X (it asks, and waits for a save; Windows run 52077727380 green);
FDV 3bd3d219, scroller dd600143. In since 26 Dec: find and Replace All by expressions, file index repairs, unsaved PDF work asked about at every way of
leaving it (new tab confirmed on Windows, run 52074911710), Save all, one question at a close, the freeze cure, live tests on Linux
(`node KitveiHakodesh/vue-frontend/e2e-hosted/run-linux-rig.mjs <scenario>`), one open Word run for all.

## NO NEW WORK until the user says so (user, 2026-12-28, evening; wins over every "next" and "then" below)
As said: "finish all what [you are] working on now but don't start working on new stuff till I tell you; fixing bugs is allowed no matter what".
- To finish: command speed, caret places, page-ends, text beside objects, find in selected cells, the copy for Word (indents, line spacing, fonts).
- Bugs go on: typing while an undo waits, an input method's word beside a box, cells over several rows across a page's end.
- Waiting for the user's word: the Layout tab, body control, tables laid out page by page, the older Word modes, headers in a copy, steps 17-20.

## PAUSED by the user, Tuesday 2026-12-29, 08:20 Jerusalem (wins over all below)
All work stands still until the user says to go on; then the same limits as in "NO NEW WORK" above. Every session has stopped and pushed; the scheduled task
(trig_01CTC9wJCa3NwjMEHKEYvBAc) is switched off, turn it on again when work resumes. Each tip's commit body has its own handoff.
Landed 29 Dec: find in selected cells + copy for Word (FDV 31ea924e, app 3d3e2a356; branch-check green). Journal on master 20, PAGED_LAYOUT_VERSION 54.

1. Command speed, nearest to landing: app wip/command-speed-6 d290eb244, FDV 3196640b, scroller c22e5a66 must land with it. Reviewed; golden, page-checks and
   fidelity in Word green on 3e37d146 (no layout file changed since). branch-check green. Windows live 52459916994: 13 of 15 scenarios green, two stopped:
   page-edge: cells-over-pages.mjs, "/stub.js does not provide an export named 'uiLanguage'" (the stub lacks a new export; cause not looked at);
   cell-selection: runKept, cell-selection-scenario.mjs:579, 10 s without the console line it waits for (on Linux 28/0; test or page: not known).
   Then again: those two; docx-package-save on the tip (52459921786 did not run); the six command-speed-* parts (52459965900 cancelled).
   Slower than Monaco still: Pages view lists, numbering, style gallery, formats not drawn at the key; flow at the document's end (18 against 14 ms).
2. Typing while an edit waits: app wip/typing-while-undo f57bd5010 (on 1's tip). Half done: 7 unit tests fail, the shortcut listeners, no live run yet.
   List: docs/handoff/2026-12-27/typing-while-undo-faults.md on that branch. On master today, keys within some 20 ms: Ctrl+B then Delete takes the letter before the selection.
3. Tables and paste: FDV wip/table-bugs 0565e661, app 5be2ea1b4 (journal 21). Reviewer's points: 4 done; 2 and 5 written, not fully run; 1 open: in the Pages view the second
   Shift+arrow after a copy jumped to the paragraph before; 3 stays as Word does it. Then runs, NOTES, review.
   Reviewer's cases for 1 (block "שורה 21", caret after ש; S = Shift+arrow, C copy, X cut, L a letter; 0 and 150 ms apart, with and without a held edit):
   S C S C -> "ור"; S C S X -> "ור", text "שה 21"; S C S S C -> "ורה"; S C S L -> "ו", "שםה 21"; S C S Delete -> "ו", "שה 21".
   For 2: "ו" bold, copied, three arrows, paste after 0 / 20 / 100 ms -> "שורהו 21", both ו bold.
4. Text beside objects: FDV wip/text-beside 93a71a57 (version 55). Indents, columns and the kept paragraph mended in the known cases; the columns still decided in two places;
   not run in Chromium 131. Then the reviewer, the long runs, golden.
5. Row spans: FDV wip/row-spans 9c8f1a75 (version 56). A last mend touches ordinary tables: run 931, page checks, the 368 random documents again, then the reviewer.
Waiting for the user's word besides the list above: moving text and cells by dragging as LibreOffice does (one undo step, formatting kept).

## State of Tuesday 2026-12-29, 03:30 Jerusalem (older)
Landed since: typing's place, headers and footers, objects through the page, cell selection, section after notes, order of marks, caret places,
an input method's word beside a box, page-ends (FDV a61fac03, app 8b3c256c2). branch-check on master d2d7eb239 green. PAGED_LAYOUT_VERSION 54, journal 20.
In work, a cloud session each; every tip has its open findings, none may land as it is:
1. Command speed: app and FDV wip/command-speed-5, scroller c22e5a66. All of master merged in; its Linux live list and a review of the meeting with caret
   places run. Then Windows live, save + fidelity in Word, golden, page-checks, the long command-speed-* runs beside Monaco. After it: wip/typing-while-undo.
2. Text beside objects: FDV wip/text-beside (version 55). Five findings of its review: words twice in columns beside an object and with an object higher than its
   column; a line lost with tabs; text drawn on two pictures that do not fit side by side; an edit in columns with notes. Then golden, 931 in both browsers.
3. Find in selected cells + copy for Word: app and FDV wip/copy-for-word. Replace All could change cells not selected (an ended scope came back, a split cell);
   the copy 5 times slower at 80,000 paragraphs; David pasted as Arial (the user's lead: Word's two sets, Latin and Hebrew, of font, size, bold, italic).
Bug pieces after or beside them: wip/row-spans (cells over rows, tables in two columns, exact-height rows; version 56), wip/table-bugs.
Run branch-check on the APP side BEFORE a landing too: page-ends broke 4 unit tests with a stand-in measurer.

## State of Monday 2026-12-28, 12:00 Jerusalem (older; the rules in it stand)
On master: the Pages view (B), with its golden files recorded anew; C's first parts; D, Replace All over line ends, in two speed steps; G; missing list definitions;
text put at a paragraph's end. Old item "document 1 stops partway / its cut table of contents" and "Letters found on no page" (below): cured with B.
Letters on no page in the corpus: 4,246 before, 2,723 now; drawn twice 4,539, now 184 (FDV test-data/paged-golden/letters.txt has each document).
Five cloud sessions work, a piece each, on wip branches; the coordinator reviews, runs and lands. Landing order now:
1. Typing's place, FDV wip/typing-place (accepted; journal 18). Then its `data-place` marks: the app part must land together with the pin.
2. Headers and footers, app and FDV wip/headers-page-2 (journal 15's switches, page part 51). Open: a press swallowed by a toast in the live test, odd / even pages'
   first press. After it: tables with a header row built anew for every page (wip/header-row-tables).
3. Objects that go through the page, FDV wip/objects-through (accepted). Then text beside an object across paragraphs; then tdf160049 (17 pages against LibreOffice's 7).
4. Replace All, FDV wip/line-ends-lighter, then a prototype: a changed paragraph keeps its old bytes by reference. Windows, shown, ms: lineEnds 947-950 against
   Monaco's 590-646, plain 410-445 against 592 (run 52266167353). Fault: after a Replace All the page asks for all weights and sections again.
5. Command speed, app wip/command-speed-5: letters typed behind an edit that is then refused are never lost without a word (in work).
6. Cell selection, FDV and app wip/cell-selection (journal 19; the library's part accepted, the page's in work).
Then app wip/enter-space, E (a paragraph over many pages, joinedLines), F (Layout tab), steps 17-20 below.
Rule in use for objects where Word and LibreOffice differ: LibreOffice's way; where LibreOffice loses content that Word shows, Word's place.
Open choices of the user (built as LibreOffice until told otherwise): a picture that does not fit in files of newer Word (Word: next page; recommended); one click into a
header (Word: double click); a narrow table beside a picture (recommended: beside).
Known, worse than before B: forcepoint75-1.rtf, forcepoint93-1.rtf (39 letters on no page each), tdf168017.docx (21 letters twice).

## Next steps, in landing order
Merge the newest master first, vue-tsc for app AND node after every merge (clean text merges hid type errors three times), then its runs,
then land scroller and FDV, then the app. Never two dispatches of one workflow on one branch at once: the second cancels the first.
B. PAGES VIEW (pages-view.md, pages-view-app.md, review-pages-view.md): FDV wip/golden-read 6da4d77f, app wip/strip-landing-3 380cce1ca (pins
   ff0767e0: move the pin to the golden-read tip), scroller 36a82d00. MAY NOT LAND yet. In this order:
   1. VERIFY THE FLOAT COUNTS (user's wish): 96 random documents, seeds 101-196, run 52076403145: words on no page or on two in 23 on the new
      view, 73 on master. What was read on 27 Dec (breakWordsCheck.mjs floatDocument, drawnPages, lost): the generator writes each word W001, W002 ...
      exactly once into the .docx, so "twice" is not in the document's text; a word counts as shown when its middle lies inside the page's body.
      NOT verified: by eye. Open 3-4 failing seeds (--seeds 120 --whole --keep <folder>), check document.xml for the word, look at both pages, and at
      the same file in LibreOffice (and real Word). A word clipped or out of the body by right would be a fault of the check, not of the view.
   2. Mend the float rule by LibreOffice (two causes read, not built: pages-view.md), green in both browsers on two seeds of 96 and the older sets.
   3. Printing: the app prepares print pages hidden, there the rule does not run: text twice in 3 of 64 (review-pages-view.md 1). Real print and master
      not compared.
   4. Pictures beside columns and tables, Hebrew: 7-9 of 64 (review 2); missing notes (review 3). Same verification first.
   5. Take over the repair of "seed 28" (one page too few, long footnotes: pagedLayout.ts planBlocksChanged) from FDV wip/layout-tab-2.
   6. Document 2's two table places; then a new recording, compare, --write, the reviewer's verdict, full live on Windows, landing.
C. EDITOR COMMAND SPEED: app and scroller wip/command-speed-3 (command-speed.md), app tip c91018f8;
   its 5 red undo-redraw checks are cured by wip/strip-landing-3 380cce1ca: merge that.. Windows run of flow-start on f22e90041: 52077147851
   (read it). Before it: show marks 16 ms against Monaco's 17, heading 18/17, bold 27/18, indent 28/22. Next: formats drawn at once in the page.
D. REPLACE ALL OVER LINE ENDS: app 17efe7af0, FDV 1eec279b, wip/replace-all-2 (replace-all.md, review-replace-all.md). MAY NOT LAND: the review was stopped
   with no verdict. Windows on 2e8aafe31 / 1ea55e1e: branch check green, find-expression green, replace-speed (123,007 paragraphs; Replace All /
   undo / redo, ms): plain 369/167/70, lineEnds 1455/917/719, overLineEnds 1859/1483/1941, joinedLines 17672/832/6427. Word's save check
   green (52075649885). First of the review: does "\n" replaced touch a table cell's end, and what does Word do with ^p there.
E. A PARAGRAPH OF MANY PAGES is measured whole and twice (pagedLayout.ts measurePass): the page stands still 11 s after a replace that joins all.
   As LibreOffice: SwLayAction IsInterrupt and a frame per page (to be read in full).
F. LAYOUT TAB: wip/layout-tab-2 in app (ccb8aa9df), FDV (e5e869d7), scroller (6635f8c) (layout-tab.md). The app does not build with the merged FDV: merge app
   master first. Lands after B. 17 of 17 live on Windows before the merge (run 52070884479).
G. Released view: paragraphs with contextual spacing lie over one another (pages-view.md, "After the landing", 1).
Our own choices, to be told to the user when they land: a page ends before the line of an object that does not fit (LibreOffice lifts it); the host asks
itself after 3 s without an answer of the page; Undo of deleted pages stays after a crop or OCR; a joined paragraph keeps the FIRST one's properties.
Told to the user, no answer yet: the PDF blur leaves the text in the file (selectable, copyable). Suggested: a warning at the first use, a real
"remove text" tool later.
NOT PART OF THIS SESSION'S WORK, kept so that nothing is lost; only if the user gives it to somebody:
- PDF package, app wip/pdf-nothing-lost-1 21545883f (docs/handoff/2026-12-27/pdf-package.md): its last two code commits need a reader; its branch check is
  green (52076713167); pdf-unsaved and file-editing on Windows green too (52076711351).
- A release: offered on 27 Dec, the user first wanted the organizer's X, which is on master now. The user decides.
- Search engine: docs/handoff/2026-12-27/search-engine.md, its own session.

Older steps, after B-G:
17. HEADERS / FOOTERS: FDV wip/headers 81f919e3 (package save green), wip/header-heights 571e46ee (page checks red: jump in
   a 2000-row table 72 against 53 ms), app: snapshot app-headers. Must support page breaks and odd / even headers.
18. INTERFACE, next pieces: app wip/paste-permission; FDV wip/format-toggle with snapshots ui-app2 and
   local-format-service; ui-app3 (small labels and tooltips); ui-app + ui-app-fdv (cell looks).
19. Then: sections phase 2 (KitveiHakodesh/docs/SECTIONS-MILESTONE.md on app wip/sections; the user approved section
   breaks in the paused session as long as they are verified with LibreOffice's code), track changes (wip/track-marks-notes), comments
   (wip/comments-marks, wip/comments), links (wip/link-places, app wip/links-app), Home tab (wip/home-land,
   wip/same-style-land, app wip/home-app), note settings (wip/note-sections), regex replace (wip/regex-replace),
   paste (app wip/paste-fixes), drag (app wip/drag-model), IME (app wip/ime-start), work count (app
   wip/small-change-page), autosave, large pastes, large formatting, pictures, unequal columns,
   white space of a w:t without xml:space="preserve" (Word drops it, we draw it), a list item whose paragraph mark is deleted (Word
   gives it no number: 51683317755), an IME over two paragraphs takes out the next row (Chromium; seen in a test page),
   FastDocView --list-fold: 3 checks red on master c08470fe too (harness 51689448186; the code or the test: not checked),
   and the rest of Word's Layout and Insert tabs (line numbers, hyphenation, blank page, page numbers, date and time).
20. AFTER ALL OF THE ABOVE (user, 2026-12-25): go on with more features modelled on MS Word: the ribbon roadmap in
   KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md, item 4, tab by tab, Home first, same rules and proofs.

Read of all this: a run named green or red was read; anything else is NOT checked.

## Snapshots saved at the pause
Branches `wip/paused-1224-<name>`: half-done work of the stopped agents, NOT reviewed, NOT tested, some does not build.
Read the diff against its parent before use; never merge one into master.
- App: app-headers, app-home, app-save-aside, app-typing, app-undo-redraw, foldapp, oneapp, ui-app, ui-app2, ui-app3,
  ui-run (an old copy used for local tests), app-counters.
- FastDocView: fdv-fidelity, fdv-layout (random page checks), fdv-line, fdv-save-aside, fdv-top, fdv-typing, fold,
  m-fdv, qe-fdv, t1-hole, t1-w-layout (random test documents), ui-app-fdv.
- Scroller: t1-scr-rows.
- Local branches and stashes never pushed before: app 9 local-*, FastDocView 3 local-* and 2 stash-*. local-one-fetch,
  local-undo-redraw, local-field-counters and local-format-service are current; the others older, probably superseded.

## Versions (each landing takes master + 1)
- On master: DocxEditJournal.FormatVersion 17, DocxRandomAccessIndex.FormatVersion 38, PAGED_LAYOUT_VERSION 50 (B). Waiting: journal 14 (F), 18 (typing's place), 19 (cell selection); page layout 51 (headers); F and text beside objects take the next at landing.
- Journal bytes and kinds given out: docs/notebook-designs/RULINGS.md.

## Runs
- `gh api -X POST repos/KleiKodesh/<repo>/actions/workflows/<file>/dispatches -f ref=<branch> -f 'inputs[x]=y'`.
- FastDocView: harness.yml (modes separated by ";", fonts, baseline), docx-package-save.yml (only_fidelity,
  fidelity_cases), word-open.yml (the open Word: root CLAUDE.md), page-checks.yml, random-pages.yml, word-page-compare.yml,
  paged-layout-golden.yml (sides, base, corpus, shards; the "base" side only when asked for), quick-build.yml
  (page-checks and random-pages only on the Layout and random-check branches: dispatch with that ref). App: branch-check.yml, notebook-live.yml (scenarios, by name: all wanted of one commit in one run), speed-audit.yml.
- Speed is compared only inside one run. LibreOffice's install fails now and then: re-run the failed job.

## Decisions (user, 2026-12-25: questions go to a consultant agent on the Fable model, and its answer is acted on)
Only the user can still approve: deleting branches or others' work, permissions, a release, showing the notebook editor to users.
1. A table of contents that was never filled in: keep showing our own list of headings; a save leaves the field as Word wrote it
   (to check: what LibreOffice's handleToc shows, and a harness check of the field's bytes).
2. Typing inside a table of contents: locked, as LibreOffice (tox.cxx SwTOXBase: m_bProtected); text typed there in Word is kept.
3. A numbered paragraph at a section's end holding only a break: counted, as Word (built in step 4).
4. Watermark / page colour / borders, a Bookmark button, Go to page: decided when their step comes, from LibreOffice's source.
5. Landing order: ONE FETCH, then UNDONE LETTER merged on top of it before its live run, then undo-caret.
For the user alone: deleting the old temp branches: app
   pages-layout-bisect-scroller-old, -aim-old, -no-floor, -no-guard, -head-old-scroller; scroller bisect-no-floor,
   bisect-no-guard; FDV bisect/bug59058; the paused-1224 ones once used.

## Known to the user already
Page numbers carry on across a new section break, unlike Word. The usage limit stopped all agents on 2026-12-24.

## Open, found on 2026-12-25 (newest first)
- After a cut that begins right after a link with a page number: the joined paragraph in real Word is not checked (FastDocView run and XML: right).
- Half an emoji can be deleted by a Backspace among keys waiting at a save (in master): fixed on `after-16` (A2).
- Emoji joined of several characters, and variation selectors, are deleted one part at a time; LibreOffice and VS Code take them whole. No surrogate-pair test for note text.
- After an undo, a selection moved by touch handles or a screen reader may be replaced by the undone one: by reading, in master too; cured in A.
- Two views, both carets right after one field that is text, both press Backspace within one edit's time: the second takes a letter (read in code only).
- Undo caret: one Backspace swallowed in a rare order; a click and a key while an Enter is being undone is refused.
- Pages view, held Enter: slowest press 59 ms against Monaco's 41, longest frame 65 against 41 (B).
- Cutting 50,000 formatted paragraphs 28 ms against 25 before. DocxBlocksChange.cs MovedEnd reaches too far.
- A figure number (REF) in a header or footer, or in a note open for typing, keeps the old number until it is read again.
- A find landing on a hidden copy of a line; a line clipped behind repeated header rows counts as shown; replacing an empty range makes an empty undo step.
- The branch check downloads Unicode's word-break file at each run (gen-unicode-word-break.py): red when that site answers 503. It should not depend on another site.

## Found earlier on 2026-12-25 (written before the landings above: check against master first)

- Joined landing (5), golden run 51692350357: its 24 changed page starts were explained one by one (8 are older, FDV 92af0de7:
  the golden file was never recorded again). Record the golden file AND test-data/paged-golden/letters.txt (missing at 26938b3a, so
  the head side checks no letters). Known faults that go in with it: 176 (161 letters lost, 88 twice; master never ends),
  557 (1234 twice: block 5 drawn from its top on two pages). NOTES.md:6554 says 627's block 210 goes to page 24; the layout says 211.
- Body height falls to 48 px where a header or footer holds a wrapped object or table: 60316.docx (LibreOffice 1 page, ours 16)
  and tdf135595_HFtableWrap_c12.docx (LibreOffice 1, ours 2). Not new. Needs LibreOffice's rule (hffrm.cxx FormatSize) read in full.
- Undo next (9) is written fresh on FDV undo-next-2, not merged: far-apart pages in the Pages view, a letter in a table (bytes per
  key), notes and headers already drawn, .odt start values, Save As keeps undo, a file changed outside. The heading list and
  paragraph lengths, read whole again after an Enter, are their own step after the Layout tab (10).
- List items inside table cells: no count is kept, so an item after the table may show another number than Word. Word's and
  LibreOffice's rule not looked up yet.
- FDV and app `wip/train` hold steps 5-8 and 12 together.
- State 2026-12-25 05:05: `wip/train` (app 420785400, FDV aee9a50f, scroller dd60014 = wip/keep-rows-3) passed the full live 51709539659,
  133 of 133, and its branch check; it lands once the golden run is recorded (805 documents: none loses more letters, 38 fewer).
  Held Enter: continuous view as Monaco, one and two windows; Pages view 1.6 s a key: fix in work on FDV / app `train` (2438332b / 5a23c2513).
- A key in a big table (24 ms in 2,000 rows) is being cut to its row: steps 1 undo step names only the changed range, 2 row index in
  memory for the caret's table (numbers only; allowed by the consultant), 3 page and renderer by row, 4 commands in cells. FDV undo-next-2.
- A document without a styles part (other programs; our own plain-text rescue copy) refuses Heading 1-6, Title, a new style, and a
  table gets no Table Grid (ResolveParagraphStyleLocked, FDV bb2ad3fa): the save must add the part, as LibreOffice does
  (docxexport.cxx DocxExport::InitStyles). Starts with a Word run: what Word writes then.
- Table steps 1 and 2 are on FDV undo-next-2 (f3e6fb88): a key in 2,000 rows 0.3 ms (was 24, local). Entering a table reads it whole
  once: 5.5 ms in 2,000 rows, 116 ms in 20,000 (local); if felt when measured in GitHub, the row index goes in the index file.
- Page starts that depend on timing (found in golden 51692350357, older than the branch): document 1's tables of contents are flagged
  dirty (0x8c), so we drop Word's saved result and build it from the headings indexed so far (WordFieldEvaluator.cs:388); the block is
  marked provisional but the Pages view drops the mark (PagedBlock, FastDocViewPagedView.vue:177), so it is not measured again when the
  index is complete. LibreOffice tests only 0x10 there (ww8par5.cxx:1622, 1946). Check in real Word first, then: keep the saved table or
  not, and measure provisional blocks again. Document 2 also gives 4375 / 4376 pages: cause not looked for.
- The Pages view may stop for good when a pass waits for the index ("try later", pagedLayout.ts:757 -> pagedView.ts:1064 isStalled, cleared only
  by a jump or a reset): read in code, seen once in a verify warmup at page 721. Must go on by itself.
- Letters the golden's letters check finds on no page or on two, in 76 of 931 documents (FDV test-data/paged-golden/letters.txt), older than this work:
  look at the real books first (paged-real/hon-yosef.doc 414 lost, hon-yosef-libreoffice.docx 271), then the largest. Fault or a miscount of the check: not known.
- Tables by rows (FDV docs/paged-view/TABLE-ROWS-DESIGN.md on undo-next-2): the consultant accepted the design with conditions (written there). First two Word runs:
  Word's saved w:tblGrid against the widths it shows; a row added with the rows below keeping their w:cnfStyle. A big table nested in one cell
  stays one unit until its own step (needs the user's yes to leave it longer).
