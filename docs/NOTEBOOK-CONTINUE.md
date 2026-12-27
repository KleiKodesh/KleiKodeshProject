# Notebook editor: continue here (state of Friday 2026-12-25, 15:15 Jerusalem)

Work goes on in one cloud session. This file replaces the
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
App 14b37e08f, FastDocView f3bbd9d5, scroller dd60014 (landed 2026-12-25, each with full live, undo-redraw, branch check, Word run and QA).
In: steps 1-9 and 12 (fonts, undone letter, undo caret, one fetch, section mark number, joined landing, cut speed, gap fix, list numbers,
undo next, Enter), 13-15 (styles / fidelity 2, delete content, save aside).

## Next steps, in landing order
Repo of a branch: FDV = FastDocView, app = this repo. Every line: merge the newest master first, then its runs, then land FDV and scroller, then the app.
A. STEP 16, FIELD TYPING + COUNTERS: FDV wip/field-typing-2 b60da1ab, app wip/field-typing-2 1b05320ad. It holds 00069f2cb (the key after a save goes where
   the caret is). Green on bd7f23df1 (same product but for the last commit): Word 51781852956, undo-redraw, field typing, counters, branch check; full live
   51781841086 133 pass, 1 red = the test's old expectation (a cut after a link with a page number is now made), corrected in 504cb14af. Then 51784919339: a
   selection made with no mouse or key event after an undo was lost in the Pages view (isMovedUntold, 1b05320ad), and a refused cut logged as an error
   (Refusable in the service). On 1b05320ad: file editing 51787593394 (69), undo-redraw 51787595480 (86), branch check 51787600174 green; full live 51787597668: 135 pass, green. Its review found two Mediums to fix first (M1, M2): docs/notebook-designs/after-shabbat-2026-12-27.md.
   Merge master, land FDV first, then the app; branch check on master.
A2. AFTER 16: app wip/after-16 1ba90e111, FDV wip/after-16 c88d6757: half an emoji deleted (the service decides the letter's length, deletedLength; a place
   inside a surrogate pair is refused; journal 11). Local tests green. Reviewed: may land after A.
B. PAGES VIEW SPEED: `strip-landing-3`: app 150e6f7a2, FDV 6edf2350, scroller d9910f2 = the kept pages + FDV wip/table-faults 978156dd + step 16 up to 504cb14af (merge
   1b05320ad into it before landing). Its review: may land. Full live 51786077003: 151 pass, 5 red, three of them its own: docs/notebook-designs/after-shabbat-2026-12-27.md.
   Golden: 54 documents differ from the old file by page NAMES only (169 names, compared page by page, run 51781273158); recorded in 6edf2350. Still to run on this
   tip: paged-layout-golden.yml (layout version 46 also holds master's theme font rule; 2 hours). In the older run 51769022956 (7ecc60e8) shard 22 was stopped unfinished.
   Named: held Enter in the Pages view, median 14 / 16, p95 22 / 33 ms (ours / Monaco), but the slowest press 59 / 41 and the longest frame 65 / 41: must go.
C. AFTER-LANDING, second part: app wip/after-landing 969c61258 (on 00069f2cb): a selection put back is the model's; keys that wait beside a composed word; the word /
   click / save mix 27 of 700 wrong to 0 (partly harness corrections). Open: seed 2110 (waitingKeys saves, 16 acts): right result not known; 3071: harness at
   fault by reading; 4: wrong but told; 214: failed once, told, not looked into. Reviewed: one High (a composed word lost, told), fix known: docs/notebook-designs/after-shabbat-2026-12-27.md.
D. LAYOUT TAB (10): layout-tab-2: scroller fd37b133, FDV 28659ee2, app 1caf02208, on strip-local 7ecc60e8. Merge B onto it. Local: page setup, columns, table,
   note, editing, tableKeepCheck and the page checks pass. Open: randomPagesCheck `mixed` seed 6: one word on two pages. Tests to run and what is open: docs/notebook-designs/after-shabbat-2026-12-27.md. Branch check on 6efb4a5ca green.
   It cures a picture of a cut table row that is mostly on no page (master has it: a picture beside a cell longer than the page). Layout version 46.
   Not run: vitest, golden, live (full and only_page_layout), package save, wordPagesCheck, stableViewCheck.
E. REPLACE ALL (11): first the Pages view's speed (FDV wip/replace-pages-2 b12ea2f5, app f883497dc), then expressions and preserve case (wip/regex-replace): design and
   rulings in docs/notebook-designs/replace-all-expressions.md. Done = edit, undo, redo and longest frame at or under Monaco in one run (scenario replace-speed).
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
- On master: DocxEditJournal.FormatVersion 9, PAGED_LAYOUT_VERSION 45, index .docx 35, .doc 19, .rtf 36, .odt 33. Waiting: journal 10 (A), 11 (A2); page layout 46 (B; the
  Layout tab has a 46 of its own: it takes 47 or more); index .docx 36 (A; the Layout tab has a 36 of its own: it takes 37).
- Journal bytes and kinds given out: docs/notebook-designs/RULINGS.md.

## Runs
- `gh api -X POST repos/KleiKodesh/<repo>/actions/workflows/<file>/dispatches -f ref=<branch> -f 'inputs[x]=y'`.
- FastDocView: harness.yml (modes separated by ";", fonts, baseline), docx-package-save.yml (only_fidelity,
  fidelity_cases), word-automation-probe.yml (script), page-checks.yml, random-pages.yml, word-page-compare.yml,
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
