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

The Pages view adds two things around a break (the mark's line, `paged-break-done`). They belong to one page's copy:
`removePageDrawing` takes them out before the copy is laid out again, split, cut or joined.

A page draws the blocks after its end too, hidden (`pagedFlow.ts`). From a page's first line the browser's caret and delete
range go into those hidden copies (the end of a later paragraph), with or without a break, so there the model decides:
`edgeStepHere` for Left / Right (`cursorMoveOperations.ts`: at a line's start the end of the line before), and
`onBeforeInput` drops a delete range that starts after its end. The browser's own move is kept inside a paragraph.
