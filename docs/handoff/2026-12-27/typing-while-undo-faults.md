# State on 2026-12-31 (wip/typing-while-undo-2; wins over the older list below; delete this file and the probes before landing)
Mended: 1, 2, 3; Ctrl+B then Delete / Ctrl+X; cases 4 (presses 0, 5, 10, 15, 30 ms behind an undo in cells: `cell-selection` and `keys-in-turn`, both views); a style renamed or deleted
with cells selected backwards (also the context menu, which gave every selection back forwards); the caret after the service died; the 28 cases of keys-in-turn.
Not touched, as told: case 5 (dragging cells), the gallery's old name after a rename, the marks drawn for ~8 ms after an undo over 5 paragraphs, formats not drawn at the key in the Pages view,
`loadOutline` reading all headings again, two undo steps for a letter over several paragraphs, the ribbon with the focus in the find box.

Reviewer 02:39Z, older faults (parents too), for wip/typing-while-undo:
1 Pages: format waiting, plain arrow steps from selection START (moveInTurn 5116, modelRangeFor null; keepSelected/reselect). With fault A.
2 both views: Enter behind waiting edit before picture/symbol: next letter goes behind it (replaceLines 847-849, no places) PLAUSIBLE
3 continuous, held: word, arrow over picture, second word: wrong order. Cause unknown.
Undo-landing press proven safe 96/96, 110/110. Cases as text asked for.
Ribbon with focus in find box: LO crsrsh.cxx ShellLoseFocus only hides cursors; txtattr.cxx ExecCharAttr reads rSh.GetCurAttr. Prove on master first.
CASES (reviewer 03:10Z): full text in transcript; id e14fb854. Case 4: press 0-15 ms after an undo in table cells: wrong on master as well (48/84), ours 41/84. Case 5: drag 4 cells into another cell loses text (onDragStart 4856).
OLDER FAULT (mine 03:20Z): rename of a style: gallery keeps the old name. ChangesOthers false (name only) -> change not IsWhole -> useFastDocViewStyles refreshes only onWholeChange; same reading says an undo of it / another window too (not run). Since 5dbf502b (15 Dec).
OLDER (03:45Z, master d4b38985b too): cells selected BACKWARDS, own style renamed/deleted: selection back but its direction lost (rename always, delete mostly). Delete of a style: selection lost altogether, 1 of 16 here, seen on master in Pages. Full test: style-kept-full.mjs (runKept, STYLE).

## From the reviewer, 05:34Z 29 Dec (master too), near the FRONT: text lost
Within 10-20 ms after Ctrl+B on a selection: Ctrl+X does nothing (no message); Delete takes the letter BEFORE the selection ("ורה 21", right "שרה 21"). Right from 30 ms on. Same family as the arrow behind a waiting format.

## Seen 29 Dec (whether on master: not checked)
Undo of a letter typed over 5 paragraphs: selectPlaces -> cells.putBack over rows still old, the table's cells marked ~8 ms; one round of five read had a frame in between.
Bold etc. in the Pages view are not drawn at the key (shownRange null there): named speed bug, after the landing. Slow there: list 40, numbering 38-40, gallery 31-37 ms (Linux).

# Added when the work moved to another user (31 Dec)

## The two reds of the Windows run 52459916994 (d290eb244)
**page-edge: cause read in the code, not mended.** The test's page replaces `@/i18n` by `e2e-hosted/page-edge/stub.js`, which has no `uiLanguage`. The page view now reaches a file that
imports it: PagedViewHost.vue -> usePagedArrowKeys.ts -> usePaneNavigation.ts -> useAppShellPane.ts -> tabStore.ts -> websitesList.ts. A fault of the test's stub, not of the editor. Mend:
`uiLanguage = 'en'` among stub.js's exports; other exports may be missing after it (not run).

**cell-selection, runKept, "a style renamed" (cell-selection-scenario.mjs:584): cause not known.** From the log: the two undos before it were made; then nothing at all for 10 s, and
"renameStyle" is nowhere in the log. So no edit was sent: the test stood still between the right click on the style and Enter, or the page dropped the command. The test cannot say which: `told()`
starts its 10 s before the menu opens, and its timeout ends the run before a click's own 30 s would name the step. First: start `told()` just before Enter, run it again. Passed on Linux
every time here (28/0).

## Known, in no other note
- The reviewer's "Ctrl+X / Delete 10-20 ms after Ctrl+B": NOT reproduced by keys-in-turn on the unchanged editor. Try the caret-places document ("שורה 21"), caret set by script.
- keys-in-turn on the unchanged editor: 19 passed, 28 failed: cut / bold behind an arrow after a format; an arrow after a format (Pages, held); Enter before a picture, then a letter;
  letters or Delete over cells, then bold. That is the list to turn green.
- After the service died and the file is opened again, the page takes it as another view's change (`onWholeChange` -> `handOverTyping`), forgets the caret, and the next letter goes to the
  paragraph's start. Likely mend: keep the caret over a reopening of the same file.
- After a format, undo or list edit `loadOutline` reads all headings and all weights again (200 KB at 50,000 paragraphs); `outlineKept` is told only for text edits (useNotebookDocument.ts).
- Not asked of LibreOffice yet: a letter typed over several paragraphs, then more letters: two undo steps here, one in VS Code.
- Given to others: dragging cells into another cell loses text (table-bugs session). Waiting for the user's word: table rows windowed, an answer by cells.

## typing-while-undo-probes/
Throwaway scripts, paths of the old machine inside. undo-probe, refused-probe, sel-probe, zz-pages-sel: selection and edits timed against each other. sd-*: the service dying, with
service-dies-wiring.patch for the rigs. table-caret-scenario: ms a key in a 20,000-row table. bench, ret, rss: draw speed, what holds memory in a heap snapshot, memory over time. cs-loop: one
scenario on two builds in turn.
