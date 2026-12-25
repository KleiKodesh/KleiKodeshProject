# FastDocView editing: notes

## A letter undone at once, and an IME begun right after an edit (2026-12-25)

VS Code (src/vs/editor/...) and LibreOffice (sw/source/...) read on main / master, 2026-12-25. The browser draws our typing in the
paragraph itself; the paragraph's HTML from the file is behind it until it is read again. VS Code draws every key from its model.

| Step | VS Code (file: function) | Ours | Difference and reason |
|---|---|---|---|
| What an undo draws again | viewLayer.ts `RenderedLinesCollection.onLinesChanged` -> viewLine.ts `ViewLine.onContentChanged` marks the changed lines alone; `renderLine` compares the new render input (text and decorations) with the drawn one and writes nothing when equal | the changed blocks are read again; `FastDocViewBlock` draws its element anew when its HTML is the one before but the element, typed in by the browser, shows something else (text or formatting) | VS Code's drawn input is always what is on screen. Ours is not after the browser typed: only then is what the element shows compared with the HTML (`fastDocViewTypedRoots`), one paragraph |
| Letters newer than what is drawn | `renderLine` reads the model at render time: it holds every key | a block with typing buffered, in flight or being composed is not drawn from the file (`isBlockHeld`), nor from a block still to be read again; read once let go | the model is in the service, a round trip away |
| A key right after a composed word: the undo step | cursorTypeEditOperations.ts `CompositionOperation.getEdits` and `SimpleCharacterTypeOperation.getEdits` are both `TypingOther`: `shouldPushStackElementBetween` puts no undo stop between them, nor does cursor.ts `endComposition`; an undo ends the step (`onModelContentChanged`) | the key continues the word's step (`typedInModel`, `continuesUndoStep`): one Ctrl+Z takes both | none |
| The caret after an undo | editStack.ts `SingleModelEditStackElement.undo` -> textModel.ts `_applyUndo(..., beforeCursorState)` -> cursor.ts `CursorsController.onModelContentChanged`: the editor with the focus takes the saved selection (`_hasFocus && e.resultingSelection`), another one its markers' (`readSelectionFromMarkers`) | the place the undo step itself keeps, one for the undo and one for the redo (FastDocView `DocxStepCarets`, told as `caretBlock` / `caretOffset`); `undoOrRedo` returns it, `runNow` makes it the caret a row drawn again gets (`keepCaret`) | our places are read from the edit, as LibreOffice's are, not from the cursor before it: a Delete key's undo leaves the caret after the letter (LibreOffice's end too), VS Code before it. An undone delete or replacement of a selection selects it again, as both of them do (`ofSelection` on the edit, told by who made it; `selectionStartBlock` / `selectionStartOffset`; the model's caret keeps `from`, so a key pressed before it is drawn replaces it: `modelRangeFor`). A Backspace's or Delete's letter: a bare caret, as VS Code; LibreOffice selects it. A format, a style, a list or an alignment given on a selection selects its range again undone and redone (VS Code: `beforeCursorState` / `afterCursorState`; LibreOffice: unattr.cxx `SwUndoAttr::UndoImpl` / `RedoImpl`, unfmco.cxx `SwUndoFormatColl`, unnum.cxx `SwUndoInsNum`, `SwUndoNumUpDown`, all `AddUndoRedoPaM`); at a caret, a bare caret. No text changes then, so the rows drawn again cannot be waited for by their text: the selection is kept (`selectionMade`) and selected again by `keepCaret` whenever its drawing is replaced, until a key, an edit or any move of the caret, one made in turn behind the undo too (cursor.ts `onModelContentChanged` sets the state once, nothing brings an old one back); a click while it is being selected ends that. Its start scrolled away: selected whole all the same (`selectFromUndrawn`), and the keys that waited replace all of it. In a paragraph with a field or a link its ends are lined up with the drawing (`alignDrawing` `drawnAt`); an end right after a field is drawn before it. A Tab over list items selects to the last of them, not on to the start of the paragraph after; a sort selects nothing again (LibreOffice does: unsort.cxx `SwUndoSort`). A selection made backward comes back forward (LibreOffice too; VS Code keeps its direction). A step that names no place (Replace All, a sort, a note's own text, a change replayed from the journal as bytes): the end of what changed in its block. LibreOffice puts the caret where the change was: unins.cxx `SwUndoInsert::UndoImpl` (where the text began), unspnd.cxx `SwUndoSplitNode::UndoImpl` (where the paragraphs meet), undel.cxx `SwUndoDelete::UndoImpl` -> undobj.cxx `SwUndRng::AddUndoRedoPaM` -> `SwUndRng::SetPaM` (the restored text selected) |
| Where an IME's text goes | nativeEditContext.ts `textupdate` -> `_emitTypeEvent` -> `_onType`: `ViewController.type` at the model's cursor; `compositionType` only when characters beside the cursor are replaced or the cursor moves (a replace count or position delta) | the typing before it is sent when it begins; the word is one edit when it ends (`putComposed`), over the range it began on or where an edit since left the model's caret (`compositionStart.behind`). A save meanwhile puts in what there is of it, and the word's end takes the place of that | the browser composes in our drawing; VS Code's model has the text at every update. An undo during the word takes back what was typed before it, not the word's letters so far |
| An IME over a selection | cursorTypeEditOperations.ts `CompositionOperation._compositionType`: null (nothing done) for a selection that is not empty; the first text comes by `type`, which replaces it | the word replaces it | the same result. LibreOffice too: edtwin.cxx `Command`, `StartExtTextInput`: `DelRight` when there is a selection, then `CreateExtTextInput` |
| Keys that wait (a caret landing), then a click or another move of the user's | cursor.ts `type` -> `_executeEditOperation`: each key edits at the cursor of its moment, the click moves the cursor after it; a cursor moves with the edits (oneCursor.ts `readSelectionFromMarkers`) | one rule for every command that waits (a key, undo, redo, cut, note, paste, Tab, table command, a word composed): it takes the count of the user's caret moves when it is pressed (`queue`, `movesPressed`) and acts where the caret was at that count (`leftAt`, `leftPlaces`). What was pressed or put after it (the later counts' places, the user's caret or selection) is moved by each edit it makes in one place, once (`onSpliced`, `isLater`), and the user's is put back once its row is drawn (`keepUsersSelection`), not when nothing moved it or it is dragged on. A click in a row that does not show an edit yet is read in the text it shows and taken through the edits since (`undrawnRows`). What an undo changed is told as paragraphs alone: worked out from their texts before and after (`replacedBetween`). At close the same (`typeClosingKeys`) | after a click, a waiting move that only the drawing can make is not made, and the keys behind it are refused and told: Ctrl+A, Ctrl+Shift+Home / End, any Shift+arrow (by letter, word or line), Up / Down, Home / End, PageUp / PageDown, a Tab in a table or over several paragraphs; a waiting Ctrl+B / I / U too. A place inside what an undo of several ranges, or of paragraphs the page does not know, changed: refused and told. Cost: the paragraphs an undo changed that the page knows are read once more (no more than one beyond them), the rows on screen looked at once per edit |
| Shift+arrow behind an undo not answered | cursorMoveOperations.ts `moveRight` / `moveLeft` (`inSelectionMode`) -> cursorCommon.ts `SingleCursorState.move`: `selectionStart` stays, the position moves | the selection the undo put back is extended as drawn; its start scrolled away: its end is moved alone and it is selected from its start again (`moveInTurn`, `anchor`) | same |
| Another view's edit in that paragraph meanwhile: carets, a word composed | cursor.ts `onModelContentChanged` -> cursorCollection.ts / oneCursor.ts `readSelectionFromMarkers`: the cursor follows the edit (a tracked range, `AlwaysGrowsWhenTypingAtEdges`, an empty one taken at its end; moved by intervalTree.ts `nodeAcceptEdit`) | the same rule (`caretAfterTextChange`) when the edit is told: one place in that paragraph (`textChangeOf`: typing, a paste or a delete inside it). Else, or both take the same letters: refused and the user told; of a selection an undo put back only the start's paragraph changed so: a bare caret at its end, and a key that waited for the selection refused and told. Text put in right at the end of a selection a key is to replace, before the page drew it: not taken, whether the key waits (`followedRange`) or is pressed then (`offsetInText`, `isRangeEnd`). **Difference:** VS Code's selection grows at both ends there (`nodeAcceptEdit`: with `AlwaysGrowsWhenTypingAtEdges` the start stays, the end moves), so its key takes that text too; ours never takes text the user was not shown | in the paragraphs an undo, an Enter or a paste of paragraphs by another view changed, only the blocks are told, not the letters; a format tells that the text is the same (`textChangeOf` 'none') |
| The same, what waits: edits given to the session (`sentEdits`), queued inputs, cuts, a word composed (`waiting`), carets | nothing waits: each key is in the model at once (`ViewController.type`) | one rule in one place (`onSpliced`): every action is moved through the others' edits made before it (`movedAction`) and given to the service so in its turn (`editHere`); the page's own places go through the same edit as it comes after what the page already shows (`spliceAfter`). Typing not sent becomes a waiting edit at once (`handOverTyping`). The caret or selection of a paragraph changed is put back moved (`keepCaretBehind`, a selection to the document's edge too). Places being worked out from the file's text are moved as well (`follow`), never worked out again. A place read from the drawing keeps the text it was read with (`Place.shown`), so a word composed there before its turn does not refuse it | the model is in the service, one queue for all views. A place not known: refused and told, the row drawn from the file |
| Drawing while an IME composes | the lines are drawn again freely: the edit context is no part of them (`_updateEditContext`) | the row composed in, and its page in the Pages view, stay as they are until the word is in the file | the composition is in our drawing. When our own code replaces the row's nodes, moves its page or takes it out, Chromium ends it with no event: whoever does that tells (`rootReplaced`: FastDocViewBlock, useFastDocViewPagedEditing `rowDrawn`), and it is let go right then (`compositionDropped`), the caret where it began. What the browser takes out itself is not told and drops nothing. Another view's edit no longer cuts it short: the word is sent when it ends |

Chromium 2026-12-25 (headless, CDP `Input.imeSetComposition`, this editor with FastDocViewBlock and with the Pages view's listeners): the
composition goes on when another row is replaced or attributes of its own row change. Begun over a selection of a whole paragraph of two
runs, or of whole paragraphs, Chromium itself takes out the node it began in and composes on in another, with its `compositionend`. When our
code replaces its node, or takes it out and puts it back, it is gone with no `compositionend`; the word comes in a new composition, or as a
plain `insertText`. A real Windows IME: not tried.

Work: one paragraph's drawing compared for each undo of typing; a key press adds one WeakMap entry; a page row drawn looks at
the page composed in. Another view's edit looks at the edits and inputs of this view still queued. An undo reads the texts of the rows on screen. Nothing follows the document's size.

Not as VS Code: an undo that changes the number of paragraphs, or takes back a Replace All, still draws again the page an IME
composes in (Pages view): the composition is dropped and begins anew at the undo's caret.

Another view's Enter, join or replace over paragraphs is told whole (`replaced`: VS Code's one content change with line ends in it), so places go
with their letters over it too (`caretAfterReplaced`, `followedRange`). Where the place is not told:
- its undo or redo in one paragraph: a caret moves by what the text differs by; paragraphs added or taken away: no caret till the user puts it, a key is told.
- the whole content (its undo of a style): what waits goes in only if its paragraph says what it said when the place was read (`settleLost`); an edit
  given to the session already is refused and told.
- a place read from a row not drawn again yet (`Place.shown`): moved by what the text was changed by since; a selection only if its letters are the same.
- a Backspace or Delete that waits: the letter beside the caret is followed as text from the key on (`deleteBeside`; VS Code takes it at the key,
  cursorDeleteOperations.ts `deleteLeft` / `deleteRight`). The other view took that letter out itself: nothing is deleted, and nothing told.
  Ctrl+Backspace / Ctrl+Delete take the word as the file has it when their turn comes, the other view's letters in it too.
- paragraphs added or taken away above the caret: the drawn caret is put back in its own (`keepRenumberedCaret`): the rows are drawn by number.
Work: the paragraphs of the places that wait, never the document.

Known, not as VS Code: a delete or cut of a selection the other view pressed Enter or typed in is refused (VS Code takes that out too); a replace over
paragraphs with a section mark between them, and lines put in a table's cell, are not told whole.

## One fetch at a time (useFastDocViewDocument.ts, 2026-12-25)

What went wrong: with Enter held, each fetch an edit overtook was thrown away and asked twice. `staleFetch` bumped
`refetchVersion`, so the scroller asked for its window again (WindowedScroller.vue `watch(rowSourceVersion)` -> `refreshRows`
-> `ensureRows`), and `ensureBlocks` asked again itself. An overtaken fetch still running was not counted as running
(`span.epoch === contentEpoch`), so neither ask waited for it. The service answers one call at a time a document: the edits
waited behind the fetches, came back late, and each made every fetch then out stale again. A simulated service (fetch 40 ms,
edit 3 ms, 60 Enters 33 ms apart, window of 87): 5,419 asks, the last Enter in the file 148 s after the key was let go. Now at most one ask of the window a press and one after
the last, the last Enter in the file at most three fetches later (useFastDocViewDocument.oneFetch.test.ts). Simulated, not a live measurement.

VS Code read 2026-12-25, commit 318fc67206a84e1fa2851e8ae97cb1fbc40890c9: src/vs/editor/contrib/semanticTokens/browser
(documentSemanticTokens.ts: one request for the document; viewportSemanticTokens.ts: requests for the ranges on screen, ours is
nearer to that) and src/vs/editor/browser/view/viewLayer.ts.

| Step | VS Code | Ours | Difference and reason |
| --- | --- | --- | --- |
| Content changed, a request running | documentSemanticTokens.ts `ModelSemanticColoring._fetchDocumentSemanticTokensNow`: "there is already a request running, let it finish", returns. viewportSemanticTokens.ts `onDidChangeModelContent`: `_cancelAll()`, and asks again after a debounce | as the first: `askFor` waits for a running fetch that covers a block, also when an edit overtook it | The windowed one cancels; ours does not, as a block call has no cancel in the service: it runs to its end whatever we do, and a second ask waits behind it (one call at a time a document). Its reply is used, moved through the edit |
| Changes meanwhile | `_fetchDocumentSemanticTokensNow`: `onDidChangeContent` pushes to `pendingChanges` | `fileChanged` -> `fileChanges`, kept while a fetch runs; the running fetches' own numbers move too (`InFlightSpan`) | Each of ours has the version it gave the file, as a reply may hold some of them already |
| The reply | `_setDocumentSemanticTokens`: the tokens are moved through `pendingChanges` (sparseMultilineTokens.ts `applyEdit`) and kept. `_requestRange`: `requestVersionId = model.getVersionId()` before, all dropped on another one after | `fetchBlocks`: the reply says its version; `whereNow` moves each block through the changes of a higher version, then through the edits drawn here and not in the file. A block a change replaced goes; one it may have changed is kept only where nothing is drawn, and read again. A reply of a version not told yet waits for its notice; never told, the reply itself is the notice (`whenTold`) | There the request knows its version; ours is read in another process, so the reply tells it. Theirs is dropped as the change is the user's and a new request is due; ours would be a row blank for another round trip. The notice of an edit already made is on its way, so the wait is short |
| Asked again | `rescheduleIfNeeded`: once, if anything changed meanwhile | the next round of `bringWindow`: once, only the blocks a change reached | Theirs covers the document |
| When | `RunOnceScheduler`, languageFeatureDebounce.ts: 300-2000 ms (100-500 for the viewport) | what is on screen: as soon as the reply is back | Colors may come late, text may not. The round trip spaces the asks |
| An edit drawn here, not in the file yet | none: the model is in the process | A block with nothing to show (a jump, a scroll) is read at once by the file's numbers (`numberToRead`: `inFile`), and placed by `whereNow` whatever was made or drawn meanwhile. A block still shown waits for `drawsInFile` | A block shown would be old again with the next of those edits; meanwhile it shows its drawing, moved with the Enters (only list, note and field numbers can be old) |
| Beyond the screen | viewportSemanticTokens.ts `_tokenizeViewportNow`: `getVisibleRangesPlusViewportAboveBelow`, scheduled again by each scroll and each change (100 ms and up) | `readAhead`: after a scroll at once, in its direction; after a change, and with an edit drawn here not in the file yet, both sides, once the edits rest for 100 ms (`readAheadOnceEditsRest`, on the clock of the window the view is in). While edits go on (`keepRowsBeyondDrawn`): a side as soon as a row within 50 of the window there has no drawing at all, since each join or Enter brings one in; only the rows with none, and one such read at a time. A row scrolled to whose drawing is old is mounted with it (`ensureBlocks` resolves) and read again meanwhile | Theirs may come late: a line without colors is still text. A row without its block is blank |
| Failure | the error handler asks again only if something changed | the error is shown once, `retryRead` or the next ask fetches. A failed edit whose drawing again fails too (`drawingAgainFailed`): nothing waits for that edit any more, the retry draws again | The reader sees missing text, not missing colors |

Work: an ask costs the blocks in the window that changed (at most 100 a call); the window is asked for at most once an edit made, and
one fetch of a place runs, whatever the document's size. The unit test makes the same count at 1,000 and 50,000 paragraphs.

A held Enter often ends with one ask in all: while the service is behind, some Enter is always outstanding, so the rows shown wait
(they show the drawn halves and the moved rows, which is the text), and are read once when the last one is in the file.

`readBlocks` (the Pages view, single blocks for the editor): its caller counts the blocks by its own numbering, so an edit that
reaches them ends it at once (`FastDocViewStaleFetchError`) and the Pages layout measures again (pagedLayout.ts
`planBlocksChanged`, at most 25 tries). Blocks had already and past an Enter not in the file are not asked for (they would be old again with
it): it waits for the file. It never returns an old drawing: a block the editor holds is read from the file.

The version (service: FastDocViewOpenDocuments.Editing.cs `UseCounted`): each open copy counts the changes made to it, read and raised
under its lock, in the same step as the blocks or the edit.
- Counts: every edit, undo, redo and Replace All, and a journal brought back by `start`. Does not: a flush, a revert, an undo with nothing to undo,
  an edit refused before anything was made. An edit that failed otherwise counts, as it may have changed the copy; the notebook then asks
  (`tellIfChanged`) and tells the views.
- Told: only useNotebookDocument.ts edits a copy, one edit at a time in its queue, and tells each before the next (`applyEdit`,
  `startEditing`, `tellIfChanged`). A reply of a version not told waits for the notice or for that queue to be done with the edits asked for
  by then (`tellsChanges(settled)`), whichever is first. Still not told (the edit failed, and asking what it left failed too): the reply's
  version and block count are told to every view as a change of the whole content. So no ask waits for a notice that does not come. An edit made after
  a missed one says so by its version, more than one higher than the last told: told as a change of the whole content too.
- Whose: the copy's. All views of a file in one page share one (fastDocViewSharedOpens.ts), so they are told of the same count; another
  process opens another copy, with its own.
- An open copy starts at 0. A save opens the saved file under a new id and carries the count on (`SaveEdits`): the same blocks, so a reply
  asked for under the old id is still used. A file opened again (Word changed it, the service restarted) starts at 0 and nothing read
  before is used (`forgetReplies`).
- "The file ends here" is a reply shorter than asked for (`fileEnd`), good for the version it was read at, until the index grows.

Limit: another holder's change of the block count while this view's own Enters are outstanding (`drawsUnmapped`, `unmappedFrom`): a jump
past it waits until those are in the file. The Enters' places are the view's from before that change, and the notebook does not move them:
it draws the view whole once they are in (useNotebookDocument.ts `stale`).

Not changed here: an Enter in one view still marks every cached block after it stale (`markStaleFrom`: list numbers may have
changed), so a second window further down reads its window again on each Enter. Ending that needs the service to tell which
blocks a change renumbers.

The Pages view pays more for the same rule: its own cache drops every block after an Enter too (pagedBlockCache.ts `splice`, the count
changed), so each Enter reads the pages laid out again - up to the last one shown - and one pass more, asked for ahead
(pagedLayout.ts `measurePass`) and dropped by the next Enter. Measured (live 51691375439): 920 requests for 60 presses, 8 a press at
first, 16 once more pages are shown; one window of the continuous view: 4. It was so before this work. It ends with the list numbers:
both caches keep and shift what no list renumbers, and the pass ahead is asked for only while the edit has pages left to replace.

Key to paint is another matter: an Enter draws every row below it again, as rows are keyed by their index (WindowedScroller.vue
`renderedGroups`, key `r${index}`; nobody calls `replaceRows` for an Enter), so each is given its neighbour's HTML. VS Code keeps
those lines and their DOM nodes and moves only their number (viewLayer.ts `RenderedLinesCollection.onLinesInserted`, told by
viewModelImpl.ts `onDidChangeContentOrInjectedText`).
