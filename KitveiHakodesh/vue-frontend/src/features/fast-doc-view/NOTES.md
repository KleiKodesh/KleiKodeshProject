# FastDocView editing: notes

## A letter undone at once, and an IME begun right after an edit (2026-12-25)

VS Code (src/vs/editor/...) and LibreOffice (sw/source/...) read on main / master, 2026-12-25. The browser draws our typing in the
paragraph itself; the paragraph's HTML from the file is behind it until it is read again. VS Code draws every key from its model.

| Step | VS Code (file: function) | Ours | Difference and reason |
|---|---|---|---|
| What an undo draws again | viewLayer.ts `RenderedLinesCollection.onLinesChanged` -> viewLine.ts `ViewLine.onContentChanged` marks the changed lines alone; `renderLine` compares the new render input (text and decorations) with the drawn one and writes nothing when equal | the changed blocks are read again; `FastDocViewBlock` draws its element anew when its HTML is the one before but the element, typed in by the browser, shows something else (text or formatting) | VS Code's drawn input is always what is on screen. Ours is not after the browser typed: only then is what the element shows compared with the HTML (`fastDocViewTypedRoots`), one paragraph |
| Letters newer than what is drawn | `renderLine` reads the model at render time: it holds every key | a block with typing buffered, in flight or being composed is not drawn from the file (`isBlockHeld`), nor from a block still to be read again; read once let go | the model is in the service, a round trip away |
| The caret after an undo | editStack.ts `SingleModelEditStackElement.undo` -> textModel.ts `_applyUndo(..., beforeCursorState)` -> cursor.ts `CursorsController.onModelContentChanged`: the editor with the focus takes the saved selection (`_hasFocus && e.resultingSelection`), another one its markers' (`readSelectionFromMarkers`) | the end of what the undo changed in its paragraph, compared with the text just before this undo (`undoOrRedo`, in its turn); `runNow` makes it the caret a row drawn again gets (`keepCaret`) | our step holds only the caret's block, so the place is found from the texts. Undoing an Enter so gives the paragraph's end, not the place of the Enter. LibreOffice puts the caret where the change was: unins.cxx `SwUndoInsert::UndoImpl` (where the text began), unspnd.cxx `SwUndoSplitNode::UndoImpl` (where the paragraphs meet), undel.cxx `SwUndoDelete::UndoImpl` -> undobj.cxx `SwUndRng::SetPaM` (the restored text selected) |
| Where an IME's text goes | nativeEditContext.ts `textupdate` -> `_emitTypeEvent` -> `_onType`: `ViewController.type` at the model's cursor; `compositionType` only when characters beside the cursor are replaced or the cursor moves (a replace count or position delta) | in a known paragraph: the browser composes in it, sent as typing. Else one edit at the end: at the model's caret when an edit before it still runs or its caret is not drawn yet (`compositionStart.behind`) | the browser composes in our drawing; VS Code's model has the text at every update |
| An IME over a selection | cursorTypeEditOperations.ts `CompositionOperation._compositionType`: null (nothing done) for a selection that is not empty; the first text comes by `type`, which replaces it | the word replaces it | the same result. LibreOffice too: edtwin.cxx `Command`, `StartExtTextInput`: `DelRight` when there is a selection, then `CreateExtTextInput` |
| Another view's edit in that paragraph meanwhile | cursor.ts `readSelectionFromMarkers`: the cursor follows the edit | the place is not known: the word is refused and the user told (`isPlaceLost`) | the splice tells which blocks, not which letters |
| Drawing while an IME composes | the lines are drawn again freely: the edit context is no part of them (`_updateEditContext`) | the row composed in, and its page in the Pages view, stay as they are until the word is in the file | the composition is in our drawing. Its node taken out of the document ends it with no event (tried in Chromium), so it is let go right then (`redrawWatch` -> `compositionDropped`), the caret where it began |

Chromium 2026-12-25 (headless, CDP `Input.imeSetComposition`): the composition goes on when another row is replaced, attributes of its
own row change, or the browser merges the selected rows; it is gone, with no `compositionend`, when its node is replaced or taken out and
put back. The word then comes in a new composition, or as a plain `insertText`. A real Windows IME: not tried.

Work: one paragraph's drawing compared for each undo of typing; a key press adds one WeakMap entry; while an IME composes, the nodes
taken out are looked at. An undo reads the texts of the rows on screen. Nothing follows the document's size.

Not as VS Code: an undo that changes the number of paragraphs, or takes back a Replace All, still draws again the page an IME
composes in (Pages view): the composition is dropped and begins anew at the undo's caret.
