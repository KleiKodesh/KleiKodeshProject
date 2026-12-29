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
