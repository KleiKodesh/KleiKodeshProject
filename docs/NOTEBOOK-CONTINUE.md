# Notebook editor: continue here (paused 2026-12-24, 20:30 Jerusalem)

The user paused all work. Nothing is running: no agent, no GitHub run. Everything is pushed. This file replaces the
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
App e7ca63049 (interface round, 2026-12-24; branch check 51558786233 green), FastDocView 95d1ec8f, scroller 83f4591.
Issue #385 is closed and answered.

## Next steps, in landing order
Repo of a branch: FDV = FastDocView, app = this repo. "Snapshot" = unfinished work saved at the pause (next section).
1. FONTS: FDV wip/font-lookup 27ba4e39, app fcedc8ef. READY: QA passed. Golden 51537041945 (ran on 4a8a268f, red only by these): all 849 files compared, 4
   differ: 403, 429, 474 only stop earlier at the time limit (same starts up to there); 176 (bug59058.docx) also flips
   between copies of the OLD code (run 51557389082), so not the fonts. Merge newest master, land FDV, then app pin,
   branch check. PAGED_LAYOUT_VERSION 41.
2. UNDONE LETTER (text lost, real on master: 51556336948 red): app wip/undo-redraw 7c2980ec redraws right 8 of 8
   (51556341564, the run itself red for what is left). Left: the next letter lands one place off in Pages view; an IME word composed 10-20 ms after an undo
   is lost in the continuous view; FastDocViewBlock.test.ts "first is not iterable" (branch check 51556345005); newer
   unsent letters must not be wiped (unit test). Snapshot app-undo-redraw has work on it.
3. ONE FETCH: while Enter is held, each stale fetch asks twice; 13,293 asks for one window, the file 70 s behind.
   Fix after VS Code documentSemanticTokens.ts _fetchDocumentSemanticTokensNow. Branch wip/paused-1224-local-one-fetch
   (app) plus snapshot oneapp. Not to delay a jump behind an old fetch. Needs: held-Enter live check (plain case), red on master.
4. SECTION MARK NUMBER: FDV wip/section-mark-number 23f30c3f (a list paragraph that only ends a section has no number).
   Harness 51558852403 green, read by the coordinator; QA was cut off by the usage limit: do it, then land alone.
5. JOINED LANDING: FDV wip/land-fidelity-master 5ffcc851, app 13075454 (docx fidelity, notes, page-top fix; layout version
   42, journal version 5). Golden 51555547052 finished red; head / verify / tiny and lost letters NOT yet compared (some files
   still report lost or doubled letters: compare each with base). Then merge fonts, harness, package save, live, branch
   check, QA, record golden, land. Then "top of a page" (snapshot fdv-top) and the line of a section-ending paragraph
   (snapshot fdv-line).
6. CUT SPEED: FDV wip/cut-speed 17667be0, ready, right after the joined landing.
7. THE GAP FIX: rows after a hole in the page layout vanish (27 s) after an Enter near the top. One fix for list numbers,
   Enter and Layout: snapshot t1-hole (FDV) with rowsAfterEditCheck.mjs. Check red before.
8. LIST NUMBERS: FDV wip/list-numbers 19860748, app 040aa564 (live 51553942999 red). QA's 2 musts + 5 shoulds partly
   written in snapshots fold (FDV) and foldapp (app), unbuilt. Tell only items of a list whose counter changed.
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
12. ENTER: app wip/keep-rows a10fb4cf (FDV wip/keep-rows-pages ebaea56c, scroller wip/keep-rows 42bc93b2): branch check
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
   and the rest of Word's Layout and Insert tabs (line numbers, hyphenation, blank page, page numbers, date and time).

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
- DocxEditJournal.FormatVersion: master 3, joined 5. PAGED_LAYOUT_VERSION: master 40, fonts 41, joined 42, Layout 43, top
  of a page 44, section-ending line 45. Index: .docx 33, .doc 18, .rtf 35 on master; section mark number raises all three.
- Journal bytes and kinds given out: docs/notebook-designs/RULINGS.md.

## Runs
- `gh api -X POST repos/KleiKodesh/<repo>/actions/workflows/<file>/dispatches -f ref=<branch> -f 'inputs[x]=y'`.
- FastDocView: harness.yml (modes separated by ";", fonts, baseline), docx-package-save.yml (only_fidelity,
  fidelity_cases), word-automation-probe.yml (script), page-checks.yml, random-pages.yml, word-page-compare.yml,
  paged-layout-golden.yml (base, corpus, shards), quick-build.yml
  (page-checks and random-pages only on the Layout and random-check branches: dispatch with that ref). App: branch-check.yml, notebook-live.yml, speed-audit.yml.
- Speed is compared only inside one run. LibreOffice's install fails now and then: re-run the failed job.

## Open questions to the user (nothing waits on them, except 1)
1. May the session create a scheduled task that wakes it every 5 hours to restart agents stopped by the usage limit?
   The permission check refused it once; only the user can allow it.
2. A Word file whose table of contents was never filled in: keep showing our own list of headings? (suggested: yes)
3. May people type inside a table of contents? LibreOffice locks it, Word allows it. (suggested: as Word)
4. A numbered paragraph at a section's end holding only a line or page break: Word counts it, LibreOffice does not.
   (suggested: as Word)
5. Later: place of watermark / page colour / borders, a Bookmark button, Go to page, deleting the old temp branches (only the user can): app
   pages-layout-bisect-scroller-old, -aim-old, -no-floor, -no-guard, -head-old-scroller; scroller bisect-no-floor,
   bisect-no-guard; FDV bisect/bug59058; the paused-1224 ones once used.

## Known to the user already
Page numbers carry on across a new section break, unlike Word. The usage limit stopped all agents on 2026-12-24.
