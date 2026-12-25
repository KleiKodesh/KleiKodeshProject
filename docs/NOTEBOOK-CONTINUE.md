# Notebook editor: continue here (state of 2026-12-25, 01:40 Jerusalem)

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
App 8a8fc1911 (fonts, 2026-12-25), FastDocView c08470fe, scroller 83f4591.
Issue #385 is closed and answered.

## Next steps, in landing order
Repo of a branch: FDV = FastDocView, app = this repo. "Snapshot" = unfinished work saved at the pause (next section).
1. FONTS: DONE, landed 2026-12-25 (FDV c08470fe, app 8a8fc1911; the check of the next master commit, 51686357591, is green).
2. UNDONE LETTER: LANDED 2026-12-25 (app 612d4e487). UNDO CARET on top of it (an undone deletion, replacement or format of a selection
   selects it again): app wip/undo-caret-app-2 9660e29f3, FDV wip/undo-caret-2 679789dd; local checks green, live 51713183753 /
   51713185930, branch check 51713188244 and QA running; land when green (FDV first).
3. ONE FETCH and 4. SECTION MARK NUMBER: LANDED 2026-12-25 (app 3cb07b9e7, FDV 608eeabd); full live 51694199001 154 of 154.
   Left open: with a second window, held Enter makes that window ask 519 times and the presses reach the file only after 6.4 s
   (51693720889; one window: 4 asks, 0.6 s), being looked into; Pages view: steps 8 and 12.
5. JOINED LANDING: FDV wip/land-fidelity-3 26938b3a, app wip/land-fidelity-app-3 dee6df46d (on top of 3 + 4; layout version 42, journal
   version 5). Harness 51692288260 green, QA of the merges: nothing that blocks. Running: package save 51692290976, golden 51692350357 (base
   = master c08470fe: compare head / verify / tiny and lost letters with base), branch check 51693095814, live 51693098415. Then record
   golden, land. Then "top of a page" (snapshot fdv-top) and the line of a section-ending paragraph (snapshot fdv-line).
6. CUT SPEED: FDV wip/cut-speed-2 6a1ed1e0 (merged onto the joined landing, local tests green; EditSpeed bench on GitHub still to run).
7. THE GAP FIX: rows after a hole in the page layout vanish (27 s) after an Enter near the top. One fix for list numbers,
   Enter and Layout: FDV wip/gap-fix-2 4712aef0 (rowsAfterEditCheck.mjs red before, green after; in QA).
8. LIST NUMBERS: FDV wip/list-numbers-2 (rewritten 2026-12-25 on cut speed + gap fix; the older list-numbers, fold and foldapp are
   superseded). An anchor keeps what its span does to the counters, so an Enter reads two spans at most and names exactly the lists and
   levels that moved; index version 35. Commit 1 green; commit 2 (what is told, the paged cache) has reds being fixed; commit 3 (the app)
   next: held Enter in the Pages view must then ask few times.
9. UNDO NEXT: FDV wip/undo-follow-up f5a1675b (undo-next merged in); harness 51553950491 (8d1fca77) and branch
   check 51554908870 (app ecba8b78) were green; full live not run.
10. LAYOUT TAB: FDV pages-layout-rebased-4 (newest tip), app c1ede08d, scroller pages-layout-rebased 71a5452. Harness and
   Word comparison green on d4cc0bb7. Red: live 51556576433 (Enter right after a turn, both undone: pages stay landscape;
   the reader's place over five turns; margins.narrow frame 104 ms), page checks 51556562200 (nested table 552 against
   512 ms, jump in a 2000-row table 55 against 34 ms). Open: an idle re-read of a whole document took 17 s against 0.85
   on master (local); the base step of random-pages is broken; golden tables-notes 51556569922 unread; seven random
   documents with cut or missing text come first after the merge. User approved merging once checks pass. Version 43.
11. REPLACE ALL in Pages view: FDV wip/replace-pages-2 b12ea2f5, app f883497dc, on top of the Layout tab.
   Done = Replace All, undo, redo and the longest frame at or under Monaco in every round of one notebook-live run
   (only_replace_speed=true).
12. ENTER, state 2026-12-25: wip/keep-rows-3 in all three repos replaces the older keep-rows branches named below (merged with the gap
   fix, step 7). Second window, held Enter: key to paint 28 ms (Monaco 20), 61 asks, in the file after 1.3 s (goal 1 s). Red in the full
   live run 51701709303 (keep-rows-2): the reader's place on a scroll in the turn of an Enter, and on the Pages view switched to there.
   Older notes: app wip/keep-rows a10fb4cf (FDV wip/keep-rows-pages ebaea56c, scroller wip/keep-rows 42bc93b2): branch check
   green, live 51558446655 red in its two new checks. wip/instant-enter must NOT land (Enter 186 to 75 ms, but joins and
   letters over a selection far slower). Order of the work: only rows in reach mounted (snapshot t1-scr-rows), rows 11
   and 6 of the audit, join and replaced selection drawn in the key's turn, undo / redo, then 10, 9, 12, 7.
13. STYLES / FIDELITY 2: FDV wip/docx-fidelity-2 a4b51004, app c9228e82; snapshot fdv-fidelity. Harness green; package
   save red with about 35 differences to read ONE BY ONE and record; live red: keys inside a tracked insertion; branch check
   51557486956 red in useFastDocViewEditor.nested.test.ts.
14. DELETE CONTENT: FDV wip/delete-content 65683e6d. Harness green; cutting 50,000 plain paragraphs 22.5 to 6.5 ms,
   formatted 25 to 28 (a little slower: look). Real Word answered 167 cases; the watcher works (51559688673: 3 of 5 and
   red, as wanted). Package save 51559685099 red: read the bookmark, anchored-object, picture and text-direction cases. Prove from the source
   that LibreOffice deletes a LOCKED content control without asking. Snapshot qe-fdv (probe of fields, comment marks).
15. SAVE ASIDE: FDV wip/save-aside 1ccb1156, app 3e332187; QA round 2's fixes in snapshots fdv-save-aside and
   app-save-aside; then short QA. Must: the kept-version notice was swallowed in useNotebookDocument.ts.
16. FIELD TYPING (snapshots fdv-typing, app-typing; --link-edit fails locally: CountsNothing is per thread), then FIELD
   COUNTERS (app wip/paused-1224-local-field-counters, same commit as app-counters; FDV wip/field-counters), after list numbers.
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
- DocxEditJournal.FormatVersion: master 3, joined 5. PAGED_LAYOUT_VERSION: master 41 (fonts), joined 42, Layout 43, top
  of a page 44, section-ending line 45. Index: .docx 33, .doc 18, .rtf 35 on master; section mark number raises all three.
- Journal bytes and kinds given out: docs/notebook-designs/RULINGS.md.

## Runs
- `gh api -X POST repos/KleiKodesh/<repo>/actions/workflows/<file>/dispatches -f ref=<branch> -f 'inputs[x]=y'`.
- FastDocView: harness.yml (modes separated by ";", fonts, baseline), docx-package-save.yml (only_fidelity,
  fidelity_cases), word-automation-probe.yml (script), page-checks.yml, random-pages.yml, word-page-compare.yml,
  paged-layout-golden.yml (base, corpus, shards), quick-build.yml
  (page-checks and random-pages only on the Layout and random-check branches: dispatch with that ref). App: branch-check.yml, notebook-live.yml, speed-audit.yml.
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

## Found on 2026-12-25 (after the steps they belong to)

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
