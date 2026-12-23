# Command speed, 50,000 paragraphs, ours vs Monaco (measured 2026-12-22/23, branch wip/command-speed ea7d23369)
Key or click to first painted frame showing the result; median of 5 rounds; ms. Short table: median over scopes and start/middle/end; (over/measured combinations).
Continuous runs: 51180477343 start, 51190637799 middle, 51180505912 end. Pages runs: 51218884043 start, 51218849027 middle, 51218918780 end.
Full causes and fixes: at the end of this file.

| Command | Continuous: do | undo | redo | Pages: do |
|---|---|---|---|---|
| type a letter | 18/21 x0.8 (3/9) | 51/25 x2.0 (9/9) | 72/21 x3.5 (9/9) | 40/21 x1.9 (7/7) |
| Enter | 50/25 x2.0 (9/9) | 74/26 x2.8 (9/9) | 73/29 x2.5 (9/9) | 146/24 x6.0 (7/7) |
| Backspace | 19/23 x0.8 (5/9) | 48/21 x2.3 (9/9) | 63/23 x2.8 (9/9) | 58/21 x2.7 (8/8) |
| Delete | 16/22 x0.7 (1/3) | 40/18 x2.3 (3/3) | 63/16 x3.8 (3/3) | 30/23 x1.3 (2/2) |
| Ctrl+Backspace | 30/20 x1.5 (3/3) | 50/22 x2.3 (3/3) | 40/21 x1.9 (3/3) | 60/20 x3.0 (3/3) |
| Backspace joins paragraphs | 30/24 x1.3 (3/3) | 55/26 x2.1 (3/3) | 67/27 x2.5 (3/3) | 150/25 x6.0 (3/3) |
| cut (keys) | 48/23 x2.0 (6/6) | 66/24 x2.7 (6/6) | 64/21 x3.1 (6/6) | 80/19 x4.3 (5/5) |
| copy (keys) | 6/4 x1.3 (4/6) | - | - | 7/12 x0.5 (0/6) |
| paste (keys) | 28/39 x0.7 (0/3) | 76/17 x4.4 (3/3) | 55/25 x2.2 (3/3) | 78/45 x1.7 (3/3) |
| paste 5 paragraphs (keys) | 60/52 x1.2 (3/3) | 81/26 x3.2 (3/3) | 67/32 x2.1 (3/3) | 121/42 x2.9 (2/2) |
| cut (right-click menu) | 46/23 x2.0 (3/3) | 59/24 x2.5 (3/3) | 48/17 x2.9 (3/3) | 69/19 x3.6 (3/3) |
| paste (right-click menu) | 44/39 x1.1 (2/3) | 69/17 x4.0 (3/3) | 46/25 x1.8 (3/3) | 80/45 x1.8 (3/3) |
| select all (keys) | 13/37 x0.3 (0/3) | - | - | 20/46 x0.4 (0/3) |
| replace one (find bar) | 43/26 x1.7 (3/3) | 54/20 x2.8 (3/3) | 29/21 x1.4 (3/3) | 74/20 x3.8 (2/2) |
| undo (tab strip) | 46/20 x2.3 (3/3) | - | - | see seconds table |
| redo (tab strip) | 48/24 x2.0 (3/3) | - | - | see seconds table |
| undo 3 steps (tab strip list) | 48/20 x2.4 (3/3) | - | - | see seconds table |
| zoom in (tab strip) | 42/34 x1.3 (2/3) | - | - | 14/33 x0.4 (0/3) |
| side bar opened (tab strip) | 18/12 x1.5 (3/3) | - | - | - |
| heading picked (side bar) | 39/16 x2.5 (3/3) | - | - | 23/18 x1.3 (3/3) |
| bold (keys) | 32/21 x1.5 (9/9) | 42/21 x2.0 (9/9) | 54/24 x2.3 (9/9) | 60/23 x2.7 (9/9) |
| bold (ribbon) | 30/21 x1.4 (3/3) | 38/20 x1.9 (3/3) | 38/24 x1.6 (3/3) | 60/23 x2.6 (3/3) |
| italic | 30/21 x1.4 (9/9) | 46/21 x2.2 (9/9) | 44/24 x1.8 (9/9) | 59/23 x2.6 (9/9) |
| underline | 30/21 x1.4 (8/9) | 46/21 x2.2 (9/9) | 54/24 x2.2 (9/9) | 62/23 x2.8 (9/9) |
| underline style | 32/21 x1.5 (9/9) | 39/21 x1.8 (9/9) | 48/24 x2.0 (9/9) | 63/23 x2.8 (9/9) |
| strikethrough | 30/21 x1.4 (9/9) | 43/21 x2.0 (9/9) | 67/24 x2.8 (9/9) | 62/23 x2.7 (9/9) |
| subscript | 32/21 x1.5 (9/9) | 39/21 x1.8 (9/9) | 69/24 x2.9 (9/9) | 56/23 x2.5 (9/9) |
| superscript | 30/21 x1.4 (9/9) | 38/21 x1.8 (9/9) | 64/24 x2.7 (9/9) | 56/23 x2.4 (9/9) |
| font name | 34/21 x1.6 (9/9) | 40/21 x1.9 (9/9) | 51/24 x2.1 (9/9) | 63/23 x2.8 (9/9) |
| font size | 31/21 x1.5 (9/9) | 40/21 x1.9 (9/9) | 64/24 x2.7 (9/9) | 63/23 x2.8 (9/9) |
| grow font | 34/21 x1.6 (9/9) | 48/21 x2.3 (9/9) | 60/24 x2.5 (9/9) | 55/23 x2.4 (9/9) |
| shrink font | 33/21 x1.5 (9/9) | 43/21 x2.0 (9/9) | 57/24 x2.4 (9/9) | 59/23 x2.6 (9/9) |
| text colour | 31/21 x1.4 (9/9) | 44/21 x2.1 (9/9) | 67/24 x2.8 (9/9) | 60/23 x2.7 (9/9) |
| highlight | 30/21 x1.4 (9/9) | 46/21 x2.2 (9/9) | 61/24 x2.5 (9/9) | 61/23 x2.7 (9/9) |
| change case | 30/20 x1.5 (9/9) | 46/18 x2.5 (9/9) | 61/24 x2.6 (9/9) | 69/22 x3.2 (9/9) |
| clear formatting (Ctrl+Space) | 31/21 x1.5 (3/3) | 43/20 x2.2 (3/3) | 62/24 x2.6 (3/3) | 56/23 x2.4 (3/3) |
| clear all formatting (ribbon) | 30/20 x1.5 (9/9) | 44/20 x2.1 (9/9) | 66/19 x3.4 (9/9) | 59/22 x2.7 (9/9) |
| format painter (paste format) | 30/21 x1.4 (8/9) | 45/21 x2.1 (9/9) | 61/24 x2.5 (9/9) | - |
| align centre (keys) | 32/20 x1.6 (9/9) | 49/20 x2.4 (9/9) | 53/19 x2.7 (9/9) | 52/22 x2.4 (9/9) |
| align left (ribbon) | 30/20 x1.5 (9/9) | 43/20 x2.1 (9/9) | 64/19 x3.3 (9/9) | 60/22 x2.8 (9/9) |
| justify (keys) | 30/20 x1.5 (9/9) | 44/20 x2.2 (9/9) | 44/19 x2.3 (9/9) | 57/22 x2.6 (9/9) |
| indent | 32/19 x1.7 (8/9) | 45/22 x2.1 (9/9) | 46/23 x2.0 (9/9) | 53/20 x2.6 (9/9) |
| outdent | 33/24 x1.4 (9/9) | 41/24 x1.7 (9/9) | 54/25 x2.1 (9/9) | 53/22 x2.4 (9/9) |
| left to right | 30/20 x1.5 (9/9) | 43/20 x2.1 (9/9) | 51/19 x2.6 (9/9) | 51/22 x2.3 (9/9) |
| line spacing | 31/20 x1.6 (9/9) | 44/20 x2.2 (9/9) | 55/19 x2.8 (9/9) | 55/22 x2.5 (9/9) |
| space after | 31/20 x1.6 (9/9) | 42/20 x2.1 (9/9) | 57/19 x2.9 (9/9) | 57/22 x2.6 (9/9) |
| shading | 31/20 x1.5 (9/9) | 48/20 x2.3 (9/9) | 47/19 x2.4 (9/9) | 54/22 x2.5 (9/9) |
| border | 31/20 x1.6 (9/9) | 42/20 x2.1 (9/9) | 65/19 x3.3 (9/9) | 55/22 x2.5 (9/9) |
| list | 32/20 x1.6 (9/9) | 41/20 x2.0 (9/9) | 64/19 x3.3 (9/9) | 54/22 x2.5 (9/9) |
| Hebrew numbering | 32/20 x1.6 (9/9) | 40/20 x2.0 (9/9) | 66/19 x3.4 (9/9) | 55/22 x2.5 (9/9) |
| heading 1 (keys) | 33/20 x1.7 (9/9) | 43/20 x2.1 (9/9) | 50/19 x2.6 (9/9) | 50/22 x2.3 (9/9) |
| style (gallery) | 31/20 x1.5 (9/9) | 47/20 x2.3 (9/9) | 46/19 x2.4 (9/9) | 54/22 x2.5 (9/9) |
| sort | 32/21 x1.5 (3/3) | 45/23 x2.0 (3/3) | 64/23 x2.8 (3/3) | 67/23 x2.9 (3/3) |
| show marks | 14/19 x0.7 (1/3) | - | - | 16/20 x0.8 (2/3) |
| list item a level down | 32/18 x1.7 (3/3) | 45/20 x2.3 (3/3) | 40/23 x1.7 (3/3) | 121/18 x6.7 (3/3) |
| Enter in a list | 56/25 x2.2 (3/3) | 78/29 x2.6 (3/3) | 55/32 x1.7 (3/3) | 150/24 x6.3 (2/2) |
| footnote | 44/23 x1.9 (3/3) | 64/21 x3.0 (3/3) | 74/23 x3.2 (3/3) | see seconds table |
| endnote | 46/23 x2.0 (3/3) | 76/21 x3.6 (3/3) | 69/23 x3.0 (3/3) | see seconds table |
| type in a table cell | 16/20 x0.8 (1/3) | 47/26 x1.8 (3/3) | 39/19 x2.0 (3/3) | 38/25 x1.5 (3/3) |
| insert table 3x3 | 64/32 x2.0 (3/3) | 77/30 x2.6 (3/3) | 69/30 x2.3 (3/3) | 120/28 x4.3 (2/2) |
| table row above | 32/30 x1.1 (2/3) | 35/30 x1.2 (3/3) | 36/32 x1.1 (3/3) | 83/34 x2.4 (3/3) |
| table row below | 32/32 x1.0 (1/3) | 33/31 x1.1 (2/3) | 58/28 x2.1 (3/3) | 38/15 x2.5 (1/1) |
| table new row (Tab in the last cell) | 34/32 x1.1 (2/3) | 47/31 x1.5 (3/3) | 68/28 x2.4 (3/3) | 87/33 x2.7 (3/3) |
| table delete row | 31/32 x1.0 (1/3) | 38/30 x1.3 (3/3) | 35/26 x1.3 (3/3) | 62/28 x2.2 (3/3) |
| table column right | 31/21 x1.5 (3/3) | 34/25 x1.4 (3/3) | 36/17 x2.1 (3/3) | 64/26 x2.4 (3/3) |
| table column left | 31/21 x1.5 (3/3) | 34/25 x1.3 (3/3) | 32/17 x1.9 (3/3) | 63/26 x2.4 (3/3) |
| table delete column | 31/17 x1.8 (3/3) | 35/20 x1.8 (3/3) | 33/22 x1.5 (3/3) | 63/24 x2.6 (3/3) |
| table merge cells | 30/23 x1.3 (3/3) | 35/26 x1.4 (3/3) | 36/28 x1.3 (2/3) | 66/28 x2.4 (3/3) |
| table split cell | 33/25 x1.3 (3/3) | 35/29 x1.2 (3/3) | 34/32 x1.1 (3/3) | 99/33 x3.0 (3/3) |
| delete table | 54/33 x1.6 (3/3) | 81/31 x2.6 (3/3) | 70/29 x2.4 (3/3) | 113/20 x5.6 (2/2) |

## Since then: undo and redo draw only the blocks they changed (branch wip/undo-range)
Pages view at the end of the document, run 51418912312 (app 769625a30), caret at paragraph 49,986; ms, ours / Monaco in the same run, L = our longest frame.
Before: 11,000-13,000 for every undo and redo here.

| Command | Undo | Redo |
|---|---|---|
| type a letter | 35 / 12, L26 | 48 / 12, L29 |
| Enter | 41 / 12, L29 | 42 / 12, L29 |
| cut five paragraphs | 46 / 13, L29 | 39 / 10, L28 |
| paste five paragraphs | 49 / 10, L20 | 52 / 15, L20 |
| bold, a word | 48 / 12, L29 | 47 / 12, L30 |
| centre | 48 / 10, L30 | 44 / 12, L30 |
| list, five paragraphs | 54 / 12, L38 | 58 / 17, L41 |
| insert table 3x3 | 44 / 13, L32 | 49 / 12, L18 |
| table row below | 31 / 10, L26 | 35 / 11, L27 |

Undo work is in proportion to the step's own blocks (the range is read from the piece tree, O(log n)); the page asks for those blocks again: a second round trip.
Still over Monaco: that second trip and the page's layout pass. Middle of Pages (run 51406632619): an Enter, its undo and redo, and a letter over
several lines still cost what comes after them, 345-2,926 ms. Not measured in Pages: footnote, endnote and the side bar ("changed nothing that is drawn").
Not measured since: the continuous view and the start of Pages.

## Continuous, per scope
| Command | On | Do ours / Monaco (ratio), worst, longest frame | Undo ours / Monaco (ratio), worst, longest frame | Redo ours / Monaco (ratio), worst, longest frame |
|---|---|---|---|---|
| type a letter | caret | 14 / 20 (x0.7), w19, L18/20 ok | 48 / 26 (x1.9), w57, L26/26 | 73 / 19 (x3.8), w96, L23/19 |
| type a letter | word | 18 / 21 (x0.8), w26, L20/21 ok | 45 / 25 (x1.8), w58, L24/25 | 67 / 21 (x3.2), w102, L21/21 |
| type a letter | lines | 65 / 34 (x1.9), w80, L35/34 | 86 / 35 (x2.5), w135, L39/35 | 72 / 30 (x2.4), w1571, L39/30 |
| Enter | caret | 34 / 25 (x1.3), w46, L34/25 | 54 / 29 (x1.8), w78, L41/29 | 73 / 32 (x2.3), w98, L39/32 |
| Enter | word | 62 / 25 (x2.5), w70, L30/25 | 82 / 22 (x3.8), w134, L35/22 | 73 / 29 (x2.5), w89, L36/29 |
| Enter | lines | 59 / 29 (x2.0), w80, L33/29 | 78 / 31 (x2.5), w121, L30/31 | 71 / 26 (x2.8), w87, L32/26 |
| Backspace | caret | 16 / 19 (x0.9), w24, L18/19 ok | 48 / 17 (x2.9), w135, L22/17 | 64 / 23 (x2.8), w111, L20/23 |
| Backspace | word | 19 / 25 (x0.7), w25, L21/25 ok | 40 / 21 (x1.9), w46, L23/21 | 39 / 18 (x2.2), w88, L23/18 |
| Backspace | lines | 61 / 31 (x1.9), w79, L33/31 | 86 / 27 (x3.2), w137, L37/27 | 63 / 27 (x2.3), w88, L30/27 |
| Delete | caret | 16 / 22 (x0.7), w18, L18/22 ok | 40 / 18 (x2.3), w54, L22/18 | 63 / 16 (x3.8), w96, L19/17 |
| Ctrl+Backspace | caret | 30 / 20 (x1.5), w49, L18/20 | 50 / 22 (x2.3), w167, L22/22 | 40 / 21 (x1.9), w78, L23/21 |
| Backspace joins paragraphs | lineStart | 30 / 24 (x1.3), w43, L30/24 | 55 / 26 (x2.1), w70, L42/26 | 67 / 27 (x2.5), w86, L37/27 |
| cut (keys) | word | 37 / 23 (x1.6), w54, L19/23 | 44 / 24 (x1.9), w90, L23/24 | 58 / 17 (x3.5), w87, L22/17 |
| cut (keys) | lines | 68 / 31 (x2.2), w87, L39/31 | 82 / 29 (x2.8), w124, L28/29 | 70 / 31 (x2.3), w86, L34/31 |
| copy (keys) | word | 6 / 4 (x1.3), w14, L16/16 | - | - |
| copy (keys) | lines | 6 / 5 (x1.3), w19, L17/16 | - | - |
| paste (keys) | caret | 28 / 39 (x0.7), w53, L19/26 ok | 76 / 17 (x4.4), w90, L25/17 | 55 / 25 (x2.2), w72, L22/25 |
| paste 5 paragraphs (keys) | caret | 60 / 52 (x1.2), w90, L29/34 | 81 / 26 (x3.2), w136, L32/26 | 67 / 32 (x2.1), w85, L33/32 |
| cut (right-click menu) | word | 46 / 23 (x2.0), w46, L18/23 | 59 / 24 (x2.5), w79, L20/24 | 48 / 17 (x2.9), w92, L20/17 |
| paste (right-click menu) | caret | 44 / 39 (x1.1), w45, L18/26 | 69 / 17 (x4.0), w85, L19/17 | 46 / 25 (x1.8), w66, L20/25 |
| select all (keys) | caret | 13 / 37 (x0.3), w22, L17/37 ok | - | - |
| replace one (find bar) | find | 43 / 26 (x1.7), w54, L19/26 | 54 / 20 (x2.8), w93, L19/21 | 29 / 21 (x1.4), w74, L18/21 |
| undo (tab strip) | word | 46 / 20 (x2.3), w51, L21/20 | - | - |
| redo (tab strip) | word | 48 / 24 (x2.0), w54, L21/24 | - | - |
| undo 3 steps (tab strip list) | word | 48 / 20 (x2.4), w64, L18/20 | - | - |
| zoom in (tab strip) | caret | 42 / 34 (x1.3), w52, L42/34 | - | - |
| side bar opened (tab strip) | caret | 18 / 12 (x1.5), w19, L18/16 | - | - |
| heading picked (side bar) | caret | 39 / 16 (x2.5), w62, L39/18 | - | - |
| bold (keys) | word | 29 / 21 (x1.4), w40, L18/21 | 38 / 20 (x1.9), w73, L23/20 | 51 / 24 (x2.1), w81, L21/24 |
| bold (keys) | paragraph | 30 / 27 (x1.1), w60, L18/27 | 50 / 21 (x2.3), w67, L21/21 | 68 / 24 (x2.9), w72, L19/24 |
| bold (keys) | lines | 35 / 19 (x1.8), w54, L19/19 | 41 / 23 (x1.8), w98, L24/23 | 54 / 20 (x2.8), w88, L22/20 |
| bold (ribbon) | word | 30 / 21 (x1.4), w45, L18/21 | 38 / 20 (x1.9), w53, L22/20 | 38 / 24 (x1.6), w71, L23/24 |
| italic | word | 29 / 21 (x1.4), w45, L18/21 | 46 / 20 (x2.3), w99, L21/20 | 42 / 24 (x1.7), w80, L21/24 |
| italic | paragraph | 30 / 27 (x1.1), w38, L18/27 | 42 / 21 (x2.0), w87, L21/21 | 44 / 24 (x1.8), w89, L22/24 |
| italic | lines | 33 / 19 (x1.7), w48, L18/19 | 50 / 23 (x2.1), w77, L23/23 | 70 / 20 (x3.6), w108, L24/20 |
| underline | word | 31 / 21 (x1.4), w47, L18/21 | 57 / 20 (x2.9), w81, L22/20 | 54 / 24 (x2.2), w93, L22/24 |
| underline | paragraph | 30 / 27 (x1.1), w46, L18/27 | 40 / 21 (x1.9), w65, L20/21 | 50 / 24 (x2.1), w75, L21/24 |
| underline | lines | 26 / 19 (x1.4), w58, L18/19 | 46 / 23 (x2.0), w79, L22/23 | 59 / 20 (x3.0), w102, L23/20 |
| underline style | word | 30 / 21 (x1.4), w46, L18/21 | 39 / 20 (x2.0), w68, L22/20 | 51 / 24 (x2.1), w94, L22/24 |
| underline style | paragraph | 32 / 27 (x1.2), w32, L18/27 | 38 / 21 (x1.8), w67, L22/21 | 42 / 24 (x1.8), w89, L22/24 |
| underline style | lines | 45 / 19 (x2.4), w46, L18/19 | 69 / 23 (x3.0), w88, L26/23 | 48 / 20 (x2.4), w77, L21/20 |
| strikethrough | word | 30 / 21 (x1.4), w31, L17/21 | 43 / 20 (x2.2), w54, L22/20 | 69 / 24 (x2.9), w103, L23/24 |
| strikethrough | paragraph | 30 / 27 (x1.1), w31, L17/27 | 51 / 21 (x2.4), w60, L24/21 | 55 / 24 (x2.3), w92, L22/24 |
| strikethrough | lines | 33 / 19 (x1.8), w44, L19/19 | 42 / 23 (x1.8), w84, L24/23 | 67 / 20 (x3.4), w78, L24/20 |
| subscript | word | 30 / 21 (x1.4), w42, L18/21 | 48 / 20 (x2.4), w68, L22/20 | 69 / 24 (x2.9), w98, L23/24 |
| subscript | paragraph | 31 / 27 (x1.2), w39, L17/27 | 36 / 21 (x1.7), w82, L22/21 | 70 / 24 (x2.9), w80, L23/24 |
| subscript | lines | 33 / 19 (x1.7), w41, L19/19 | 39 / 23 (x1.7), w54, L24/23 | 66 / 20 (x3.4), w89, L24/20 |
| superscript | word | 29 / 21 (x1.4), w39, L18/21 | 37 / 20 (x1.9), w67, L23/20 | 67 / 24 (x2.8), w88, L23/24 |
| superscript | paragraph | 30 / 27 (x1.1), w52, L18/27 | 37 / 21 (x1.8), w89, L22/21 | 64 / 24 (x2.7), w91, L22/24 |
| superscript | lines | 32 / 19 (x1.7), w44, L18/19 | 38 / 23 (x1.6), w81, L24/23 | 62 / 20 (x3.2), w82, L23/20 |
| font name | word | 33 / 21 (x1.5), w47, L18/21 | 40 / 20 (x2.0), w76, L23/20 | 67 / 24 (x2.8), w75, L24/24 |
| font name | paragraph | 32 / 27 (x1.2), w36, L17/27 | 40 / 21 (x1.9), w75, L23/21 | 71 / 24 (x3.0), w84, L24/24 |
| font name | lines | 46 / 19 (x2.4), w48, L18/19 | 68 / 23 (x2.9), w82, L25/23 | 50 / 20 (x2.6), w72, L26/20 |
| font size | word | 30 / 21 (x1.4), w32, L18/21 | 37 / 20 (x1.9), w88, L22/20 | 69 / 24 (x2.9), w79, L23/24 |
| font size | paragraph | 31 / 27 (x1.2), w33, L17/27 | 40 / 21 (x1.9), w80, L23/21 | 68 / 24 (x2.9), w82, L24/24 |
| font size | lines | 35 / 19 (x1.9), w46, L18/19 | 45 / 23 (x1.9), w80, L24/23 | 48 / 20 (x2.5), w81, L24/20 |
| grow font | word | 34 / 21 (x1.6), w47, L19/21 | 48 / 20 (x2.4), w72, L22/20 | 62 / 24 (x2.6), w74, L23/24 |
| grow font | paragraph | 30 / 27 (x1.1), w42, L18/27 | 44 / 21 (x2.1), w65, L22/21 | 60 / 24 (x2.5), w77, L23/24 |
| grow font | lines | 37 / 19 (x1.9), w55, L21/19 | 50 / 23 (x2.1), w84, L22/23 | 46 / 20 (x2.4), w83, L24/20 |
| shrink font | word | 34 / 21 (x1.6), w53, L19/21 | 43 / 20 (x2.2), w83, L23/20 | 42 / 24 (x1.8), w77, L23/24 |
| shrink font | paragraph | 30 / 27 (x1.1), w39, L18/27 | 40 / 21 (x1.9), w77, L24/21 | 59 / 24 (x2.5), w86, L22/24 |
| shrink font | lines | 34 / 19 (x1.8), w44, L20/19 | 52 / 23 (x2.2), w85, L23/23 | 60 / 20 (x3.1), w79, L24/20 |
| text colour | word | 29 / 21 (x1.4), w31, L17/21 | 40 / 20 (x2.0), w52, L23/20 | 69 / 24 (x2.9), w86, L22/24 |
| text colour | paragraph | 30 / 27 (x1.1), w31, L17/27 | 44 / 21 (x2.1), w65, L22/21 | 70 / 24 (x2.9), w100, L24/24 |
| text colour | lines | 35 / 19 (x1.8), w45, L17/19 | 49 / 23 (x2.1), w87, L24/23 | 56 / 20 (x2.8), w82, L24/20 |
| highlight | word | 30 / 21 (x1.4), w31, L16/21 | 43 / 20 (x2.2), w53, L23/20 | 69 / 24 (x2.9), w86, L23/24 |
| highlight | paragraph | 30 / 27 (x1.1), w31, L17/27 | 46 / 21 (x2.2), w55, L23/21 | 59 / 24 (x2.5), w71, L23/24 |
| highlight | lines | 34 / 19 (x1.8), w44, L19/19 | 46 / 23 (x2.0), w86, L23/23 | 61 / 20 (x3.1), w81, L25/20 |
| change case | word | 30 / 21 (x1.4), w50, L18/21 | 46 / 20 (x2.3), w57, L23/20 | 61 / 21 (x2.9), w72, L22/21 |
| change case | paragraph | 30 / 20 (x1.5), w59, L18/20 | 42 / 17 (x2.5), w82, L25/17 | 42 / 24 (x1.8), w77, L23/24 |
| change case | lines | 37 / 24 (x1.6), w65, L18/24 | 50 / 22 (x2.3), w87, L24/22 | 65 / 24 (x2.7), w84, L22/24 |
| clear formatting (Ctrl+Space) | formatted | 31 / 21 (x1.5), w37, L18/21 | 43 / 20 (x2.2), w53, L22/20 | 62 / 24 (x2.6), w220, L20/24 |
| clear all formatting (ribbon) | caret | 30 / 18 (x1.7), w31, L17/18 | 48 / 17 (x2.8), w51, L23/17 | 69 / 19 (x3.6), w84, L22/19 |
| clear all formatting (ribbon) | paragraph | 30 / 26 (x1.1), w31, L17/26 | 44 / 20 (x2.1), w66, L23/20 | 59 / 23 (x2.6), w74, L23/23 |
| clear all formatting (ribbon) | lines | 34 / 20 (x1.7), w44, L19/20 | 39 / 25 (x1.6), w76, L24/25 | 66 / 24 (x2.8), w109, L20/24 |
| format painter (paste format) | word | 26 / 21 (x1.2), w35, L17/21 | 44 / 20 (x2.2), w88, L24/20 | 64 / 24 (x2.7), w76, L22/24 |
| format painter (paste format) | paragraph | 34 / 27 (x1.3), w65, L18/27 | 48 / 21 (x2.3), w70, L24/21 | 60 / 24 (x2.5), w88, L23/24 |
| format painter (paste format) | lines | 35 / 19 (x1.9), w74, L20/19 | 45 / 23 (x1.9), w60, L24/23 | 61 / 20 (x3.1), w79, L23/20 |
| align centre (keys) | caret | 26 / 18 (x1.4), w41, L18/18 | 49 / 17 (x2.9), w102, L20/17 | 43 / 19 (x2.3), w84, L20/19 |
| align centre (keys) | paragraph | 34 / 26 (x1.3), w64, L18/26 | 39 / 20 (x1.9), w77, L23/20 | 66 / 23 (x2.9), w91, L21/23 |
| align centre (keys) | lines | 32 / 20 (x1.6), w48, L18/20 | 50 / 25 (x2.0), w83, L21/25 | 69 / 24 (x2.9), w87, L24/24 |
| align left (ribbon) | caret | 30 / 18 (x1.6), w33, L18/18 | 42 / 17 (x2.5), w50, L24/17 | 47 / 19 (x2.5), w83, L24/19 |
| align left (ribbon) | paragraph | 30 / 26 (x1.1), w31, L18/26 | 43 / 20 (x2.1), w66, L21/20 | 64 / 23 (x2.8), w101, L23/23 |
| align left (ribbon) | lines | 30 / 20 (x1.5), w31, L18/20 | 45 / 25 (x1.8), w55, L23/25 | 67 / 24 (x2.8), w85, L23/24 |
| justify (keys) | caret | 27 / 18 (x1.5), w43, L17/18 | 44 / 17 (x2.6), w87, L23/17 | 42 / 19 (x2.2), w66, L23/19 |
| justify (keys) | paragraph | 30 / 26 (x1.1), w48, L18/26 | 44 / 20 (x2.1), w78, L24/20 | 46 / 23 (x2.0), w84, L23/23 |
| justify (keys) | lines | 32 / 20 (x1.6), w51, L18/20 | 48 / 25 (x2.0), w85, L22/25 | 60 / 24 (x2.5), w74, L20/24 |
| indent | caret | 33 / 18 (x1.8), w61, L18/18 | 47 / 20 (x2.4), w81, L21/20 | 45 / 23 (x1.9), w75, L21/23 |
| indent | paragraph | 32 / 24 (x1.3), w45, L18/24 | 40 / 25 (x1.6), w68, L24/25 | 63 / 24 (x2.7), w92, L20/24 |
| indent | lines | 32 / 26 (x1.2), w54, L18/26 | 46 / 26 (x1.8), w72, L25/26 | 44 / 18 (x2.4), w82, L21/18 |
| outdent | caret | 33 / 24 (x1.3), w50, L18/24 | 41 / 24 (x1.7), w78, L21/24 | 38 / 26 (x1.5), w69, L24/26 |
| outdent | paragraph | 30 / 26 (x1.2), w53, L18/26 | 44 / 21 (x2.1), w74, L21/21 | 56 / 26 (x2.2), w101, L24/26 |
| outdent | lines | 36 / 21 (x1.7), w48, L19/21 | 38 / 24 (x1.6), w64, L22/24 | 61 / 22 (x2.8), w89, L23/22 |
| left to right | caret | 30 / 18 (x1.6), w30, L18/18 | 45 / 17 (x2.6), w51, L24/17 | 43 / 19 (x2.2), w97, L21/19 |
| left to right | paragraph | 30 / 26 (x1.1), w44, L18/26 | 39 / 20 (x1.9), w65, L21/20 | 57 / 23 (x2.5), w80, L22/23 |
| left to right | lines | 31 / 20 (x1.5), w31, L17/20 | 43 / 25 (x1.7), w72, L24/25 | 51 / 24 (x2.2), w80, L24/24 |
| line spacing | caret | 31 / 18 (x1.7), w33, L18/18 | 40 / 17 (x2.3), w61, L24/17 | 55 / 19 (x2.9), w84, L20/19 |
| line spacing | paragraph | 30 / 26 (x1.2), w32, L17/26 | 45 / 20 (x2.2), w56, L23/20 | 44 / 23 (x1.9), w91, L22/23 |
| line spacing | lines | 31 / 20 (x1.6), w33, L17/20 | 49 / 25 (x2.0), w115, L26/25 | 57 / 24 (x2.4), w92, L25/24 |
| space after | caret | 31 / 18 (x1.7), w33, L17/18 | 42 / 17 (x2.5), w66, L25/17 | 43 / 19 (x2.2), w84, L24/19 |
| space after | paragraph | 31 / 26 (x1.2), w34, L18/26 | 39 / 20 (x1.9), w57, L23/20 | 58 / 23 (x2.6), w84, L21/23 |
| space after | lines | 34 / 20 (x1.7), w36, L17/20 | 44 / 25 (x1.8), w89, L21/25 | 59 / 24 (x2.5), w76, L25/24 |
| shading | caret | 31 / 18 (x1.7), w32, L18/18 | 46 / 17 (x2.7), w75, L24/17 | 42 / 19 (x2.2), w70, L22/19 |
| shading | paragraph | 30 / 26 (x1.1), w32, L18/26 | 48 / 20 (x2.3), w52, L22/20 | 64 / 23 (x2.8), w84, L24/23 |
| shading | lines | 31 / 20 (x1.6), w47, L18/20 | 51 / 25 (x2.1), w76, L25/25 | 47 / 24 (x2.0), w94, L21/24 |
| border | caret | 31 / 18 (x1.7), w36, L18/18 | 41 / 17 (x2.4), w52, L23/17 | 71 / 19 (x3.7), w84, L22/19 |
| border | paragraph | 30 / 26 (x1.1), w32, L17/26 | 42 / 20 (x2.1), w57, L23/20 | 59 / 23 (x2.6), w97, L23/23 |
| border | lines | 32 / 20 (x1.6), w35, L18/20 | 44 / 25 (x1.8), w52, L21/25 | 66 / 24 (x2.8), w102, L21/24 |
| list | caret | 33 / 18 (x1.8), w36, L19/18 | 36 / 17 (x2.1), w46, L24/17 | 70 / 19 (x3.6), w89, L23/19 |
| list | paragraph | 31 / 26 (x1.2), w34, L18/26 | 45 / 20 (x2.2), w49, L22/20 | 59 / 23 (x2.6), w80, L20/23 |
| list | lines | 34 / 20 (x1.7), w45, L19/20 | 39 / 25 (x1.6), w82, L22/25 | 64 / 24 (x2.7), w82, L24/24 |
| Hebrew numbering | caret | 33 / 18 (x1.8), w37, L20/18 | 38 / 17 (x2.3), w68, L21/17 | 73 / 19 (x3.8), w85, L23/19 |
| Hebrew numbering | paragraph | 31 / 26 (x1.2), w45, L17/26 | 46 / 20 (x2.2), w77, L23/20 | 66 / 23 (x2.9), w90, L23/23 |
| Hebrew numbering | lines | 35 / 20 (x1.7), w36, L20/20 | 42 / 25 (x1.7), w50, L23/25 | 66 / 24 (x2.8), w117, L21/24 |
| heading 1 (keys) | caret | 33 / 18 (x1.8), w52, L19/18 | 43 / 17 (x2.5), w63, L24/17 | 46 / 19 (x2.4), w91, L23/19 |
| heading 1 (keys) | paragraph | 33 / 26 (x1.2), w49, L18/26 | 37 / 20 (x1.8), w87, L24/20 | 50 / 23 (x2.2), w84, L23/23 |
| heading 1 (keys) | lines | 34 / 20 (x1.7), w61, L19/20 | 46 / 25 (x1.9), w108, L22/25 | 57 / 24 (x2.4), w77, L21/24 |
| style (gallery) | caret | 31 / 18 (x1.7), w32, L18/18 | 47 / 17 (x2.7), w68, L25/17 | 57 / 19 (x3.0), w90, L25/19 |
| style (gallery) | paragraph | 31 / 26 (x1.2), w32, L17/26 | 42 / 20 (x2.1), w56, L24/20 | 44 / 23 (x1.9), w88, L24/23 |
| style (gallery) | lines | 30 / 20 (x1.5), w33, L18/20 | 49 / 25 (x2.0), w76, L23/25 | 46 / 24 (x1.9), w78, L22/24 |
| sort | lines | 32 / 21 (x1.5), w35, L18/21 | 45 / 23 (x2.0), w51, L24/23 | 64 / 23 (x2.8), w93, L20/23 |
| show marks | caret | 14 / 19 (x0.7), w36, L33/19 ok | - | - |
| list item a level down | listItem | 32 / 18 (x1.7), w55, L20/18 | 45 / 20 (x2.3), w78, L22/20 | 40 / 23 (x1.7), w73, L22/23 |
| Enter in a list | listItem | 56 / 25 (x2.2), w79, L32/25 | 78 / 29 (x2.6), w103, L32/29 | 55 / 32 (x1.7), w101, L26/32 |
| footnote | caret | 44 / 23 (x1.9), w70, L25/23 | 64 / 21 (x3.0), w82, L22/21 | 74 / 23 (x3.2), w98, L24/23 |
| endnote | caret | 46 / 23 (x2.0), w64, L25/23 | 76 / 21 (x3.6), w107, L22/21 | 69 / 23 (x3.0), w85, L22/23 |
| type in a table cell | cell | 16 / 20 (x0.8), w21, L18/20 ok | 47 / 26 (x1.8), w57, L24/26 | 39 / 19 (x2.0), w83, L22/19 |
| insert table 3x3 | caret | 64 / 32 (x2.0), w66, L28/32 | 77 / 30 (x2.6), w119, L31/30 | 69 / 30 (x2.3), w82, L30/30 |
| table row above | cell | 32 / 30 (x1.1), w38, L18/30 | 35 / 30 (x1.2), w61, L20/30 | 36 / 32 (x1.1), w83, L23/32 |
| table row below | cell | 32 / 32 (x1.0), w44, L17/32 ok | 33 / 31 (x1.1), w63, L23/31 | 58 / 28 (x2.1), w85, L20/28 |
| table new row (Tab in the last cell) | lastCell | 34 / 32 (x1.1), w54, L18/32 | 47 / 31 (x1.5), w88, L25/31 | 68 / 28 (x2.4), w91, L24/28 |
| table delete row | cell | 31 / 32 (x1.0), w33, L17/32 ok | 38 / 30 (x1.3), w82, L23/30 | 35 / 26 (x1.3), w76, L22/26 |
| table column right | cell | 31 / 21 (x1.5), w32, L17/21 | 34 / 25 (x1.4), w45, L22/25 | 36 / 17 (x2.1), w81, L20/17 |
| table column left | cell | 31 / 21 (x1.5), w45, L17/21 | 34 / 25 (x1.3), w75, L22/25 | 32 / 17 (x1.9), w82, L23/17 |
| table delete column | cell | 31 / 17 (x1.8), w32, L17/17 | 35 / 20 (x1.8), w58, L22/20 | 33 / 22 (x1.5), w86, L20/22 |
| table merge cells | cells | 30 / 23 (x1.3), w34, L17/23 | 35 / 26 (x1.4), w65, L22/26 | 36 / 28 (x1.3), w82, L23/28 |
| table split cell | cell | 33 / 25 (x1.3), w45, L18/25 | 35 / 29 (x1.2), w85, L21/29 | 34 / 32 (x1.1), w87, L21/32 |
| delete table | cell | 54 / 33 (x1.6), w63, L24/33 | 81 / 31 (x2.6), w125, L28/31 | 70 / 29 (x2.4), w85, L31/29 |

## Pages, per scope (undo/redo medians mix places: start ~0.1 s, end ~12 s)
| Command | On | Do ours / Monaco (ratio), worst, longest frame | Undo ours / Monaco (ratio), worst, longest frame | Redo ours / Monaco (ratio), worst, longest frame |
|---|---|---|---|---|
| bold (keys) | paragraph | 66 / 23 (x2.9), w94, L42/23 | - | - |
| bold (keys) | lines | 63 / 23 (x2.8), w73, L38/23 | - | - |
| bold (ribbon) | word | 60 / 23 (x2.6), w64, L48/23 | - | - |
| italic | word | 57 / 23 (x2.5), w90, L47/23 | - | - |
| italic | paragraph | 59 / 23 (x2.6), w97, L46/23 | - | - |
| italic | lines | 61 / 23 (x2.7), w86, L35/23 | - | - |
| underline | word | 61 / 23 (x2.6), w65, L45/23 | - | - |
| underline | paragraph | 62 / 23 (x2.8), w65, L36/23 | - | - |
| underline | lines | 66 / 23 (x2.9), w220, L37/23 | - | - |
| underline style | word | 62 / 23 (x2.7), w64, L36/23 | - | - |
| underline style | paragraph | 63 / 23 (x2.8), w72, L36/23 | - | - |
| underline style | lines | 66 / 23 (x2.9), w68, L36/23 | - | - |
| strikethrough | word | 62 / 23 (x2.7), w64, L35/23 | - | - |
| strikethrough | paragraph | 62 / 23 (x2.8), w70, L36/23 | - | - |
| strikethrough | lines | 65 / 23 (x2.9), w68, L37/23 | - | - |
| subscript | word | 56 / 23 (x2.4), w94, L46/23 | - | - |
| subscript | paragraph | 56 / 23 (x2.5), w86, L46/23 | - | - |
| subscript | lines | 66 / 23 (x2.9), w99, L37/23 | - | - |
| superscript | word | 60 / 23 (x2.6), w89, L47/23 | - | - |
| superscript | paragraph | 55 / 23 (x2.4), w70, L47/23 | - | - |
| superscript | lines | 66 / 23 (x2.9), w107, L35/23 | - | - |
| font name | word | 63 / 23 (x2.7), w66, L36/23 | - | - |
| font name | paragraph | 61 / 23 (x2.7), w65, L34/23 | - | - |
| font name | lines | 65 / 23 (x2.9), w78, L36/23 | - | - |
| font size | word | 63 / 23 (x2.7), w68, L49/23 | - | - |
| font size | paragraph | 63 / 23 (x2.8), w73, L49/23 | - | - |
| font size | lines | 68 / 23 (x3.0), w76, L38/23 | - | - |
| grow font | word | 56 / 23 (x2.4), w91, L46/23 | - | - |
| grow font | paragraph | 55 / 23 (x2.4), w84, L46/23 | - | - |
| grow font | lines | 61 / 23 (x2.7), w72, L36/23 | - | - |
| shrink font | word | 58 / 23 (x2.5), w85, L45/23 | - | - |
| shrink font | paragraph | 59 / 23 (x2.6), w86, L46/23 | - | - |
| shrink font | lines | 64 / 23 (x2.8), w97, L34/23 | - | - |
| text colour | word | 59 / 23 (x2.6), w63, L34/23 | - | - |
| text colour | paragraph | 60 / 23 (x2.7), w86, L35/23 | - | - |
| text colour | lines | 64 / 23 (x2.8), w66, L35/23 | - | - |
| highlight | word | 61 / 23 (x2.6), w87, L47/23 | - | - |
| highlight | paragraph | 60 / 23 (x2.7), w64, L46/23 | - | - |
| highlight | lines | 64 / 23 (x2.8), w66, L36/23 | - | - |
| clear formatting (Ctrl+Space) | formatted | 56 / 23 (x2.4), w93, L46/23 | - | - |
| clear all formatting (ribbon) | caret | 59 / 21 (x2.8), w62, L44/21 | - | - |
| clear all formatting (ribbon) | paragraph | 58 / 24 (x2.4), w64, L45/24 | - | - |
| clear all formatting (ribbon) | lines | 63 / 22 (x2.9), w68, L34/22 | - | - |
| align centre (keys) | paragraph | 58 / 24 (x2.4), w100, L46/24 | - | - |
| align centre (keys) | lines | 52 / 22 (x2.4), w2481, L45/22 | - | - |
| align left (ribbon) | caret | 60 / 21 (x2.9), w62, L35/21 | - | - |
| align left (ribbon) | paragraph | 60 / 24 (x2.5), w62, L33/24 | - | - |
| align left (ribbon) | lines | 59 / 22 (x2.7), w61, L46/22 | - | - |
| justify (keys) | caret | 57 / 21 (x2.7), w85, L46/21 | - | - |
| justify (keys) | paragraph | 56 / 24 (x2.3), w87, L45/24 | - | - |
| justify (keys) | lines | 57 / 22 (x2.6), w88, L45/22 | - | - |
| indent | caret | 53 / 18 (x3.0), w65, L42/18 | - | - |
| indent | paragraph | 55 / 26 (x2.1), w64, L42/26 | - | - |
| indent | lines | 50 / 19 (x2.6), w64, L40/19 | - | - |
| outdent | caret | 55 / 21 (x2.6), w65, L41/21 | - | - |
| outdent | paragraph | 53 / 30 (x1.8), w62, L40/30 | - | - |
| outdent | lines | 50 / 24 (x2.0), w61, L40/24 | - | - |
| left to right | caret | 51 / 21 (x2.4), w58, L37/21 | - | - |
| left to right | paragraph | 53 / 24 (x2.2), w58, L39/24 | - | - |
| left to right | lines | 51 / 22 (x2.3), w61, L37/22 | - | - |
| line spacing | caret | 55 / 21 (x2.6), w58, L41/21 | - | - |
| line spacing | paragraph | 57 / 24 (x2.3), w60, L43/24 | - | - |
| line spacing | lines | 55 / 22 (x2.5), w64, L42/22 | - | - |
| space after | caret | 57 / 21 (x2.7), w60, L43/21 | - | - |
| space after | paragraph | 57 / 24 (x2.3), w66, L41/24 | - | - |
| space after | lines | 56 / 22 (x2.6), w65, L41/22 | - | - |
| shading | caret | 54 / 21 (x2.6), w61, L40/21 | - | - |
| shading | paragraph | 54 / 24 (x2.2), w60, L40/24 | - | - |
| shading | lines | 54 / 22 (x2.5), w62, L40/22 | - | - |
| border | caret | 54 / 21 (x2.6), w62, L40/21 | - | - |
| border | paragraph | 55 / 24 (x2.3), w62, L41/24 | - | - |
| border | lines | 55 / 22 (x2.5), w66, L40/22 | - | - |
| list | caret | 55 / 21 (x2.6), w63, L41/21 | - | - |
| list | paragraph | 54 / 24 (x2.2), w62, L40/24 | - | - |
| Hebrew numbering | caret | 55 / 21 (x2.6), w65, L41/21 | - | - |
| Hebrew numbering | paragraph | 55 / 24 (x2.2), w67, L41/24 | - | - |
| Hebrew numbering | lines | 55 / 22 (x2.5), w65, L41/22 | - | - |
| heading 1 (keys) | caret | 49 / 21 (x2.3), w53, L42/21 | - | - |
| heading 1 (keys) | paragraph | 51 / 24 (x2.1), w76, L43/24 | - | - |
| heading 1 (keys) | lines | 53 / 22 (x2.4), w72, L42/22 | - | - |
| style (gallery) | caret | 54 / 21 (x2.6), w66, L40/21 | - | - |
| style (gallery) | paragraph | 52 / 24 (x2.1), w62, L40/24 | - | - |
| style (gallery) | lines | 56 / 22 (x2.6), w91, L43/22 | - | - |
| list item a level down | listItem | 121 / 18 (x6.7), w151, L41/18 | - | - |
| bold (keys) | word | 50 / 23 (x2.2), w72, L37/23 | 6457 / 17 (x378.7), w12950, L89/20 | 6275 / 15 (x407.5), w12725, L82/18 |
| align centre (keys) | caret | 47 / 21 (x2.2), w64, L38/21 | 6364 / 14 (x461.2), w12949, L93/18 | 6186 / 17 (x373.8), w12690, L84/20 |
| list | lines | 54 / 22 (x2.5), w62, L42/22 | 6173 / 20 (x305.6), w12412, L87/21 | 6054 / 19 (x324.6), w12047, L96/21 |
| type a letter | word | 36 / 21 (x1.7), w47, L37/21 | - | - |
| type a letter | lines | 115 / 23 (x5.0), w157, L35/25 | - | - |
| Enter | word | 146 / 24 (x6.0), w304, L53/24 | - | - |
| Enter | lines | 114 / 22 (x5.1), w188, L35/23 | - | - |
| Backspace | caret | 39 / 19 (x2.0), w185, L40/19 | - | - |
| Backspace | word | 41 / 23 (x1.7), w185, L41/23 | - | - |
| Backspace | lines | 118 / 22 (x5.3), w166, L36/25 | - | - |
| Delete | caret | 30 / 23 (x1.3), w75, L30/24 | - | - |
| Ctrl+Backspace | caret | 60 / 20 (x3.0), w76, L35/20 | - | - |
| Backspace joins paragraphs | lineStart | 150 / 25 (x6.0), w193, L52/25 | - | - |
| cut (keys) | word | 61 / 19 (x3.2), w116, L36/19 | - | - |
| copy (keys) | word | 6 / 12 (x0.5), w16, L16/16 ok | - | - |
| copy (keys) | lines | 7 / 15 (x0.5), w16, L16/17 ok | - | - |
| paste (keys) | caret | 78 / 45 (x1.7), w98, L34/29 | - | - |
| cut (right-click menu) | word | 69 / 19 (x3.6), w98, L30/19 | - | - |
| paste (right-click menu) | caret | 80 / 45 (x1.8), w104, L36/29 | - | - |
| select all (keys) | caret | 20 / 46 (x0.4), w26, L20/46 ok | - | - |
| replace one (find bar) | find | 74 / 20 (x3.8), w84, L27/20 | - | - |
| zoom in (tab strip) | caret | 14 / 33 (x0.4), w16, L16/33 ok | - | - |
| heading picked (side bar) | caret | 23 / 18 (x1.3), w25, L23/19 | - | - |
| change case | word | 67 / 18 (x3.8), w97, L37/18 | - | - |
| change case | paragraph | 71 / 27 (x2.6), w88, L36/27 | - | - |
| change case | lines | 69 / 27 (x2.5), w99, L35/27 | - | - |
| sort | lines | 67 / 23 (x2.9), w92, L36/23 | - | - |
| show marks | caret | 16 / 20 (x0.8), w49, L35/20 ok | - | - |
| Enter in a list | listItem | 150 / 24 (x6.3), w230, L56/25 | - | - |
| type in a table cell | cell | 38 / 25 (x1.5), w58, L38/25 | - | - |
| table row above | cell | 83 / 34 (x2.4), w121, L54/34 | - | - |
| table new row (Tab in the last cell) | lastCell | 87 / 33 (x2.7), w113, L54/33 | - | - |
| table delete row | cell | 62 / 28 (x2.2), w106, L33/28 | - | - |
| table column right | cell | 64 / 26 (x2.4), w72, L34/26 | - | - |
| table column left | cell | 63 / 26 (x2.4), w74, L33/26 | - | - |
| table delete column | cell | 63 / 24 (x2.6), w72, L35/24 | - | - |
| table merge cells | cells | 66 / 28 (x2.4), w77, L37/28 | - | - |
| table split cell | cell | 99 / 33 (x3.0), w107, L69/33 | - | - |
| delete table | cell | 113 / 20 (x5.6), w161, L41/23 | - | - |
| type a letter | caret | 33 / 20 (x1.6), w43, L33/21 | 6292 / 18 (x358.5), w12598, L85/20 | 6211 / 18 (x349.9), w12648, L73/21 |
| Enter | caret | 123 / 24 (x5.2), w293, L64/25 | 5896 / 23 (x252.0), w11864, L83/23 | 6528 / 25 (x263.2), w13123, L81/26 |
| cut (keys) | lines | 127 / 21 (x6.1), w174, L42/23 | 5908 / 24 (x245.7), w11901, L97/25 | 6666 / 23 (x295.6), w13333, L90/23 |
| paste 5 paragraphs (keys) | caret | 121 / 42 (x2.9), w166, L41/29 | 5820 / 23 (x252.5), w11660, L88/26 | 6542 / 21 (x313.8), w13093, L94/24 |
| insert table 3x3 | caret | 120 / 28 (x4.3), w228, L43/28 | 5654 / 26 (x220.0), w11347, L98/27 | 6298 / 24 (x257.6), w12604, L99/26 |
| undo (tab strip) | word | 5901 / 24 (x249.0), w12639, L94/24 | - | - |
| redo (tab strip) | word | 5961 / 20 (x299.5), w13072, L101/20 | - | - |
| undo 3 steps (tab strip list) | word | 6399 / 17 (x375.3), w12894, L103/20 | - | - |
| footnote | caret | 12695 / 13 (x961.7), w12948, L87/17 | - | - |
| endnote | caret | 15653 / 13 (x1185.9), w16586, L90/17 | - | - |
| table row below | cell | 38 / 15 (x2.5), w38, L25/17 | 12482 / 12 (x1031.6), w12820, L130/17 | 12504 / 14 (x880.5), w12626, L135/17 |

## Pages view, commands that take seconds (ms, ours / Monaco)
| Command | start | middle | end |
|---|---|---|---|
| undo of 8-9 different commands | 82-115 / 20-37 | not measured by key | 11,201-12,815 / 8-17 |
| redo of the same | 83-113 / 20-35 | not measured by key | 12,002-13,219 / 9-16 |
| undo button (tab strip) | 104 / 24 | 5,901 / 24 | 12,398 / 10 |
| redo button (tab strip) | 174 / 20 | 5,961 / 26 | 12,479 / 11 |
| undo 3 steps (tab strip list) | 218 / 24 | not measured | 12,579 / 10 |
| footnote | not measured (edit refused) | not measured | 12,695 / 13 |
| endnote | not measured (edit refused) | not measured | 15,653 / 13 |

## Causes, by how much a user feels them, and proposed fixes (none made)
1. Pages undo / redo / notes, seconds. The wait grows with the place in the document (0.1 s start, 6 s middle, 12 s end); the service's own undo takes under 1 ms.
   useNotebookDocument.ts applyEdit: only an undo with changedBlocks and the count kept is told as 'blocks'; every other goes 'all' + reloadBlocks, and pagedView.ts
   layOutBlocks lays out from block 0. FastDocView DocxWindowedDocument.Editing.cs UndoOrRedoBlocksLocked fills _undoRedoChangedBlocks only from splice.ChangedBlocks / Texts,
   although its Splice knows CaretBlock, RemovedBlocks, InsertedBlocks. VS Code: textModel.ts _applyUndo / _applyRedo -> _applyUndoRedoEdits -> _doApplyEdits, the same change events as an edit.
   Fix: undo / redo tells first, oldLast, newLast (count changes too). Files: DocxWindowedDocument.Editing.cs, FastDocViewOpenDocuments.Editing.cs, the edit result type, useNotebookDocument.ts.
   Take care of list numbers, notes, styles. Footnote / endnote at the end: same size of wait, so probably the same whole relayout; its path was not traced.
2. Pages: the app's keys also act on text keys. Ctrl+U in the text opens the user-space tab (seen in 4 runs). useAppTitleBarShortcuts.ts isTextEditingKey looks for
   .fast-doc-view-scroller[contenteditable="true"], which only the continuous view has (Pages: .paged-view-scroll). From the registry the same clash holds for Ctrl+B, E, M, L, J, D, H,
   Ctrl+Shift+M, Ctrl+Shift+8, Ctrl+Shift+C / V, Ctrl+= (only Ctrl+U was pressed and checked). Fix: match the Pages host too. File: useAppTitleBarShortcuts.ts.
3. Pages, edits that change the paragraph count (Enter, delete / type over lines, tables): 110-250. "paged pass blocks read" is 38-99 of it: the blocks of the pass are fetched again
   (pagedView.ts layOutBlocks cache.splice, then pagedLayout.ts layOutPass cache.get). Also "service call split" 62-91 on Enter; its cause was not found.
   Fix: keep and renumber cached blocks not changed by the edit; take the changed ones from the edit's reply. Files: pagedBlockCache.ts, pagedView.ts, useFastDocViewDocument.ts.
4. Pages, every format: 50-66 vs ~23. The pass over the changed blocks is 27-36 at start / middle (layout 17-21, the longest frame), 16-18 at the end. layOutPass measures pagesPerPass + 1 pages before anything is drawn.
   Fix: measure and draw the changed page first, the rest when idle. Files: pagedLayout.ts, pagedView.ts.
5. Continuous undo / redo: 2-4x. Same 'all' path as 1: blocks, styles and paragraph text read again. Fixed by 1.
6. Both views, lock wait. fastDocViewWeights walks all 50,001 blocks (WordWindowedDocumentSet.cs EstimatedTextLengths) and fastDocViewHeadings lists all headings, inside the document lock
   (FastDocViewOpenDocuments.cs Weights / Headings), 500 ms after an edit (useFastDocViewDocument.ts loadOutlineSoon). An edit landing on them: median service time 12-30 instead of 3 (redo 25-30).
   The test's rounds are about that far apart, so it meets them more often than a user would, mostly on redo. Fix: tell only the changed blocks' weights / headings, or work off the lock.
   Files: WordWindowedDocumentSet.cs, FastDocViewOpenDocuments.cs, useFastDocViewDocument.ts.
7. Continuous, formats and small edits: ~31 vs ~21, one frame more. The page waits for the edit's reply (3), then asks for the blocks 11-13 later (4), then paints ~10 later.
   VS Code applies the edit at once and draws in the next frame (view.ts _scheduleRender, viewLayer.ts _finishRendering). Fix: the reply carries the changed blocks' HTML, or the format is drawn locally first as typing is.
   Files: FastDocViewOpenDocuments.Editing.cs, useNotebookDocument.ts, useFastDocViewDocument.ts, useFastDocViewEditor.ts.
8. Continuous, typing / Enter / cut over 5 lines, insert / delete table: 54-78. Two fetch rounds, scroller count update 20-22, replace redraw ~22 (read from an earlier flow-middle run, 51171050114).
   Heading picked in the side bar (39 vs 16) and zoom (42 vs 34): forced layout in the scroller update; the zoom one is seen in a profile, the heading one was not traced.

## Runs
- Used: 51180477343, 51190637799, 51180505912 (continuous), 51218884043, 51218849027, 51218918780 (Pages). All end red by design: the scenario fails when a command is over.
- Thrown away: 51165922157, 51171050114 (7 combinations missing, redone), 51171076463, 51180445336, 51184800697, 51190310169, 51213824767 (test faults or filtered).
  51194527403 looks good (Pages ~33 ms) but measured the CONTINUOUS view by a test fault: do not use it. Cancelled: 51201514236 (mine).

## Not checked
- Pages middle: undo / redo by key, undo 3 steps, typing / Enter / Backspace over lines, Delete, Enter in a list, replace one, delete table: test failures there ("block 24999 not drawn after 5 jumps", "not shown as in the calibration round").
  Whether that is the test or the view staying blank was not settled. Pages undo is timed on 9 commands only, not on each.
- Pages: footnote / endnote at start and middle are refused with "this paragraph can't be edited here"; they work in the continuous view. Not traced; may be a real fault.
- Pages: side bar opened, format painter (its keys are the app's there), underline by key (timed by button). Pages numbers are with the clashing app keys unbound.
- Monaco has no pages; the Pages numbers are held against its ordinary view.
- No QA subagent was available: the test's diffs were reviewed only by me. LibreOffice's source was not read for this task.
- A command menu's opening, dialogs, save, read aloud and side-bar thumbnails are not timed (reasons in the scenario's header). Page break and link commands do not exist in the editor on this branch.
