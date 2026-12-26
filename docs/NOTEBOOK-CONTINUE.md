# Notebook editor: continue here (state of Sunday 2026-12-27, 00:45 Jerusalem)

One cloud session coordinates; since 2026-12-26 it gives large pieces to cloud sessions of their own (orchestrator skill, rule 10). This file replaces the
"State" and task 1-2 parts of docs/NOTEBOOK-CLOUD-HANDOFF.md; the rules there, in the root CLAUDE.md and in
KitveiHakodesh/docs/NOTEBOOK-EDITOR-BRIEF.md (dogma 10-14) stand.

## How to start on another computer
1. Clone KleiKodesh/KleiKodeshProject with submodules (or `git pull`, then `git submodule update --init --recursive`,
   no `submodule.recurse`). Also clone KleiKodesh/FastDocView and KleiKodesh/vue-windowed-scroller for their branches.
2. Tell Claude: "Read docs/NOTEBOOK-CONTINUE.md, quote its key rules, then continue with 'Next steps' in order."
3. The old session's agents cannot be reached from elsewhere: start new ones, each with its row below, the design in
   docs/notebook-designs/ and the LibreOffice / VS Code / Word line the canon asks for.
4. One session at a time works on this. No work from Friday candle lighting (Jerusalem) until Shabbat ends.

## The user's goal and rules, in short
- "Keep going until both are merged to master" (the Layout tab, then Replace All), "then continue with other stuff",
  pushing step by step.
- The session is the ORCHESTRATOR: it gives tasks, READS each diff itself against the real source, sends back until
  right, has QA read every diff, and only it lands on master. "I haven't checked" is not an answer: check, then report.
- Data in the .docx as MS Word writes it (checked in real Word, both ways); commands, layout and display by
  LibreOffice's actual code; editing, rendering and speed by VS Code / Monaco. Track changes: Word decides everything.
  Calling something a bug needs the deciding source first.
- Everything instant: Enter, Backspace, Delete, letter, undo, redo at or under Monaco, start / middle / end of 50,000
  paragraphs, both views, key held down. A small change costs a small change.
- Only work verified working goes to master; the notebook editor stays dev-gated until the user chooses to show it.
- Each Layout / Insert feature: sources cited, one undo step, written to the real docx, instant on 50,000 paragraphs, harness
  check, NOTES.md, SUPPORTED-FEATURES.md, net48 + net10 builds.
- Style parity with Word for all styles, note text and note reference included.
- Few agents (18 was too many; no exact number given, this replaces "at most 2" in the older handoff). Agents start no GitHub run: they ask, the coordinator starts and combines them.
- Deliberately not on the ribbon: search / replace, copy / paste, side bar, tab strip.
- The user's computer may be used only when VS Code is not open on it.
- Replies: English, short, plain words, answer first.

## On master
App 017a285b1, FastDocView ff670e1f, scroller dd60014.
In: steps 1-9, 12-15, 16 (field typing and counters, half an emoji), after-landing and after-drag fixes; one open Word run for all sessions
(FastDocView word-open.yml, scripts/ask-word.sh); the live test in parts side by side with the kept service (e2e-hosted/notebook-live-plan.mjs).

## Next steps, in landing order
Repo of a branch: FDV = FastDocView, app = this repo. Every line: merge the newest master first, then its runs, then land FDV and scroller, then the app.
A. SUPERSCRIPT / SUBSCRIPT IN A PARAGRAPH STYLE (lines were drawn on each other; released code): FDV wip/raised-styles 70c5c5c8, layout version 46.
   Golden (short corpus) and docx-package-save run on it. A line of only DIRECTLY superscripted text is a fix of its own, later (Layout session).
B. WORD ORDER OF TWO DIRECTIONS as Word saves it: FDV wip/text-direction d203c7b9 (journal takes 12). Word answered every case (docs/EDIT-FIDELITY.md).
   Replace All Hebrew to Latin 59 -> 74 ms. Fourth review and docx-package-save run. Then app pin, full live, branch check.
C. LIVE TESTS WITHOUT WINDOWS: app wip/linux-live (session of its own): `node e2e-hosted/run-linux-rig.mjs <scenario>`. It lands when saveAndRead waits for the
   save's answer (the checks read an older file) and Windows is green. With it, as a commit of its own: closing a tab during its save asks though nothing is lost.
D. REPLACE ALL WITH EXPRESSIONS: app and FDV wip/replace-all-1 (session of its own). NEVER land FDV 506c8ca3 or 3b3f701b: two searches could read into one
   array (fixed in e1396564). Left: Unicode properties in service and page, what holds up the drawing, QA on the whole diff; then line ends as its own piece.
E. PAGES VIEW: `strip-landing-3` app e39faa0f9, FDV 84135d74, scroller d9910f2b (merging today's masters), with FDV wip/golden-current 842c4fb1 and the golden commit
   b6071456; letters lost on pages: FDV local branch golden-read; then the golden files are recorded. Held Enter: 59 ms against Monaco's 41, must go. Layout version 47.
F. LAYOUT TAB (10): wip/layout-tab-2 in app, FDV and scroller (session of its own): Margins, Orientation, Size, Columns land first, right after E;
   then designs for line numbers, hyphenation, unequal columns.
G. FASTER BUILD CHECK: app wip/ci-speed ed4b4e32e: page tests on Linux, selftests side by side, the completion bench in parts, Monaco at a fixed version. Proof runs going.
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
- On master: DocxEditJournal.FormatVersion 11, PAGED_LAYOUT_VERSION 45, index .docx 36, .doc 19, .rtf 36, .odt 33. Waiting: journal 12 (B), 13 (D); page layout 46 (A), 47 (E),
  48 (F); index .docx 37 (F).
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
