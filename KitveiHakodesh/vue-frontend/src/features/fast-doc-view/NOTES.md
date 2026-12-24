# FastDocView editing: notes

## A letter undone at once, and an IME begun right after an undo (2026-12-25)

VS Code read on main, 2026-12-25 (src/vs/editor/...). The browser draws our typing in the paragraph itself; the paragraph's HTML
from the file is behind it until it is read again. VS Code draws every key from its model.

| Step | VS Code (file: function) | Ours | Difference and reason |
|---|---|---|---|
| What an undo draws again | viewLayer.ts `RenderedLinesCollection.onLinesChanged` -> viewLine.ts `ViewLine.onContentChanged` marks the changed lines alone; `renderLine` compares the new render input with the drawn one and writes nothing when equal | the changed blocks are read again; `FastDocViewBlock` draws its element anew when its HTML is the same as before but the element, typed in by the browser, shows another text | VS Code's drawn input is always what is on screen. Ours is not after the browser typed: only then are the two texts compared (`fastDocViewTypedRoots`), one paragraph |
| Letters newer than what is drawn | `renderLine` reads the model at render time: it holds every key | a block with typing buffered, in flight or being composed is not drawn from the file (`isBlockHeld`), nor from a block still to be read again; read once let go | the model is in the service, a round trip away |
| The caret after an undo | editStack.ts `SingleModelEditStackElement.undo` -> textModel.ts `_applyUndo(..., beforeCursorState)` -> cursor.ts `CursorsController.onModelContentChanged` -> `setStates(..., resultingSelection)`: the model's cursor, before anything is drawn | `runNow`: the edit's caret becomes the one a row drawn again gets (`keepCaret`), the typing's own (`typedCaret`) is dropped | the DOM holds our caret, so it is put back after each redraw |
| Where an IME's text goes | nativeEditContext.ts `_emitTypeEvent` -> `_onType` -> cursor.ts `compositionType` -> cursorTypeEditOperations.ts `CompositionOperation._compositionType`: a replace at the model's cursor | begun behind an edit still running: one edit at the caret that edit leaves (`compositionStart.behind`) | elsewhere the browser composes in the paragraph and the text is sent as typing |
| Drawing while an IME composes | the lines are drawn again freely; `_updateEditContext` gives the edit context the new text | the row composed in, and its page in the Pages view, stay as they are until the word is in the file | the composition is in our drawing: replacing the row ends it, with no compositionend (tried in Chromium), so it is let go at the next input (`compositionDropped`) |

Work: one paragraph's text read and drawn for each undo of typing; a key press adds one WeakMap entry. Nothing follows the document's size.

Not as VS Code: an undo that changes the number of paragraphs, or takes back a Replace All, still draws again the page an IME
composes in (Pages view).
