# FastDocView editing: notes

## A page or column break inside a paragraph (`w:br w:type="page" / "column"`)

One character (`\n`) of the paragraph's text, as the service counts it. The page draws it as an empty block that the
browser gives no caret stop of its own and no delete range, so the keys beside it are the model's.

| Step | VS Code | LibreOffice | Ours | Difference |
|---|---|---|---|---|
| In the text | a line end, one step of the position | `DomainMapper::lcl_text`: 0x0c / 0x0e are deferred and become the paragraph's break-before property (a page break in a note is ignored); a line break stays a character, 0x0A as `SwWrtShell::InsertLineBreak` inserts it, deferred only in a section's last paragraph | `lockedText`: one `\n` | Word keeps the break as a character inside the paragraph, and the file must keep it |
| Left / Right | `cursorMoveOperations.ts` `leftPosition` / `rightPosition`: one character of the model | `pam.cxx` `GoInContent`, `SwCursorSkipMode::Chars` | `breakStepHere`: one character, forward by the direction of the caret's own paragraph (a cell's in a table) | other characters: the browser's own step |
| Backspace / Delete | `cursorDeleteOperations.ts` `deleteLeft` / `deleteRight`: the range from the model's position | `delete.cxx` `SwWrtShell::DelLeft`: `Left(1, Chars)`, then `Delete` | `breakAtCaret`: the browser's empty range is dropped, the model deletes one character | none |
| Caret after a break that ends the paragraph | the next line | the next paragraph, on the new page | `placeCaret` draws the mark's line, as the Pages view does (`pagedFlow.ts` `markLine`) | the line is drawn only, never text |

Rule: what is drawn for a page never goes into what is stored, copied or sent. A page's copy of a paragraph is not the paragraph: it holds
the lines another page shows, hidden, and parts of the page's own (the mark's line, breaks marked done or joined, a table's repeated
header, spaces changed at a page's top).
- Before a copy is laid out again, split, cut or joined, `removePageDrawing` (FastDocView, beside `buildFlow` that adds them, so that whoever adds one
  sees where it is taken off; `pagedDrawingCheck.mjs` there compares the two flows) takes them out.
- "The same block" does not mean "the browser can do it": the two ends of a selection may be in two pages' copies of one paragraph, with a footer and
  a header between. Ask `isOverRows`. Such a selection is copied, cut, deleted, typed over and composed over by the model;
  `selectedDrawing` gives its drawn text where that is all that is asked for.

Two breaks in a row are shown as one, as LibreOffice's import counts them (`paged-break-joined`), but both are characters of the file. A
place beside the hidden one looks like the place on its other side, so Left / Right go over it with the next character (`stepOverBreak`). Backspace
and Delete take one character of the file, so a press may take the hidden one alone (Word shows it; LibreOffice does not have it).

A page draws the blocks after its end too, hidden (`pagedFlow.ts`). From a page's first line the browser's caret and delete
range go into those hidden copies (the end of a later paragraph), with or without a break, so there the model decides:
the moves below do it, and
`onBeforeInput` drops a delete range that starts after its end. The browser's own move is kept where the next
line or character is shown on the same page.

## The caret over a page's edge (Pages view)

No end of the selection may be in a hidden copy. One place enforces it: `showCaret` (`useFastDocViewPagedEditing.ts`), on
every `selectionchange` and when a drag's button is up, puts each end that no page shows at the same text place in the copy
that shows it. That alone is not enough: the browser's own Up / Down / word move from a page's edge goes to the wrong text,
hidden, and the same text shown is still wrong. So the moves go by the model or the drawn lines (`fastDocViewCaretLines.ts`):

| Step | VS Code | LibreOffice | Ours | Difference |
|---|---|---|---|---|
| Left / Right at an edge | `cursorMoveOperations.ts` `leftPosition` / `rightPosition`: the line before / after | `pam.cxx` `GoInContent` | `edgeStepHere`, also from and into a table, and with a kind not read yet | a break alone in its paragraph is one place, not two |
| Ctrl+Left / Right, also with Shift | `wordOperations.ts` `MoveWordCommand._moveTo`: Shift moves the position alone | `wrtsh4.cxx` `PrvWrd_`: from a paragraph's start to the end of the one before | `wordMoveHere(direction, extend)`: as VS Code, to the last word of the paragraph before | LibreOffice's end-of-paragraph stop |
| Up / Down | `cursorMoveOperations.ts` `vertical`, by view lines, keeping the column; without Shift from the selection's start / end | `swcrsr.cxx` `SwCursor::UpDown`: `UnitUp` / `UnitDown` by the x from the frame's left | `lineMoveHere`: a line another page shows, else the browser's | the column is kept in pixels, from each page's edge |
| Page Up / Down | `coreCommands.ts` `CursorMoveBasedCommand`: `pageSize` view lines | `viewport.cxx` `SwView::PageDownCursor`, by `GetPageScrollDownOffset`: the visible height; `move.cxx` `SwWrtShell::PushCursor`: the text at the caret's point moved by it | `pageMoveHere`: 0.9 of the visible height, the text at that point as far as the page shows text, line by line over a page's edge | the gaps between pages count as height |
| What is brought into view | `cursor.ts` `revealAll`: the active position, never the selection's start | `crsrsh.cxx` `MakeSelVisible`: `m_aCharRect`, the cursor's | `revealCaretLine`: the focus end | none |
| Copy, cut, a key or Delete on a selection over it | `clipboard.ts` `registerExecCommandImpl`, `cursor.ts` `type`: the model's selection | `swdtflvr.cxx` `SwTransferable::PrepareForCopy`: the shell's selection | `isOverRows`: the service's copy, one model edit | none |
| An IME on such a selection | `textAreaEditContext.ts` `onType` -> `viewController.type`: the first letter is typed over the model's selection (`compositionType` only replaces letters around a caret) | `edtwin.cxx` `StartExtTextInput`: the selection is deleted first (`DelRight`), then the input text goes in | `onCompositionStart`: composed at the selection's start, one edit at the end takes both | the selected text stays shown until the composition ends |
| A drag of the mouse that ends off the text (a footer, a margin, between pages) | `mouseHandler.ts` `_onMouseDownThenMove`: outside the editor the text scrolls that way and the nearest position is selected to | `trvlfrm.cxx` `SwRootFrame::GetModelPositionForViewPoint` (the page at the point, gaps counted to one), then `SwPageFrame::`'s: the point brought into it | `useFastDocViewPagedDrag`: the nearest shown line of the nearest page, both in editing and in the read-only view | set when the button is up: while dragging the browser's selection shows |
| Selected text dragged elsewhere while editing | `dragAndDropCommand.ts` `getEditOperations`: the document's own content moved, one command | `swdtflvr.cxx` `SwTransferable::PrivateDrop`: `Copy` to the point, then `DelRight` of the source, in one `StartUndo` | `onDragStart`: inside one row the browser's move; over two rows, or with an end that is not drawn, the drag does not begin (Chromium would take the footer and the hidden lines along); nor with a picture, a note's mark or a field in it (the browser moves text only), nor for a picture outside the selected text (Chromium deletes that text) | the move by the model is a piece of its own |
| The place across, on a line | the view line's column | `itrcrsr.cxx` `GetModelPositionForViewPoint`: portion by portion, then inside one | `nearestOnLine`: the boxes of parts of the line, halved; the line's end by doubled steps (`lineEdge`) | a few dozen boxes, not one per letter |

What is copied, dragged out, searched and read aloud is taken from the drawing without what the pages add (`fastDocViewSelectedDrawing.ts`; one way for
every selection of the Pages view, on one page too): the rows' own elements stay outside, paragraphs, runs and tables stay whole around what is selected.
A part of one paragraph is copied as a run, never as a paragraph, so it stays in the line it is pasted into. `e2e-hosted/page-edge/edge.mjs` checks it.
Blanks and tabs of a copy (`fastDocViewCopiedBlanks.ts`; the service's own HTML the same: `DocxClipboardHtml.cs` `WithBlanksKept`), as Word marks them itself:
repeated blanks, and one at a line's start or end, are no-break spaces and a last blank in `mso-spacerun:yes`, a tab is a tab character in
`mso-tab-count:1`, the paragraph has `white-space: pre-wrap`. Our paste reads both marks, Word's too, as blanks and tabs (`mso-tab-count:2`: two).

| Pasted in | Repeated blanks | A tab |
|---|---|---|
| Word (FastDocView run 51508642689) | blanks | a tab |
| LibreOffice (24.2, a file read in), whole paragraphs | no-break spaces and a blank | a tab |
| LibreOffice, a part of one paragraph | no-break spaces and a blank | a blank: it reads white-space on a paragraph only (`swhtml.cxx` `NewPara`) |
| A browser | no-break spaces and a blank | a tab |

VS Code writes no-break spaces too (`textToHtmlTokenizer.ts` `tokenizeLineToHTML`), without a mark; Word then keeps them as no-break spaces.

At a wrapped line's end one text place has two boxes, the line's end (`caretBox`, the range's first) and the next line's
start (`drawnCaretBox`), which may be on the next page. End, Up / Down, Page Up / Down and a click keep the caret on the line
they mean. End is made here too (`coreCommands.ts` `EndCommand`: move, then reveal): the browser scrolled to the other box. A
line's last spaces hang past the text area's edge, still on the line (`isShown`).

On the document's last (first) line Down (Up), Page Down (Up), also with Shift, go to its end (start), the place across kept
unless the caret was there already (`cursorMoveOperations.ts` `vertical`, `allowMoveOnEdgeLine`). The browser forgets that place
once a script moves the caret, so `lineMoveHere` keeps it over the browser's moves too (`browserLineGoal`).

A break alone in its paragraph has no line of its own on its page, so `addBreakLine` draws the paragraph mark's line there. It
takes no room (`.paged-break-line`): the pages were laid out without it, and what it pushed down was on no page.

Headers and footers (requirement for the Insert tab's header work): a page break put in, removed or undone shifts the pages
after it, and each takes its header anew from its own number: odd / even, first page, page number, also when it is laid out only
later. Different odd and even is a command (`w:evenAndOddHeaders`), together with `w:titlePg`, number starts and sections.
