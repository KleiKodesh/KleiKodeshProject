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
| Where an IME's text goes | nativeEditContext.ts `textupdate` -> `_emitTypeEvent` -> `_onType`: `ViewController.type` at the model's cursor; `compositionType` only when characters beside the cursor are replaced or the cursor moves (a replace count or position delta) | the typing before it is sent when it begins; the word is one edit when it ends. One function puts it in (`putWord`: its end, a save while it is composed, a close), by one rule: nothing of it in the file yet, it goes where the keys right before it or an edit since it began left the caret, else over the range it began on; once a save has put a part in, that part's range is its only place: every edit moves it (`savedWordAfter`), what the word becomes replaces it, wherever any caret is, and a range not known any more is refused and told. Dropped by Chromium after a save: the part stays (cursor.ts `endComposition` takes nothing out) and the word goes on in its place (`droppedWord`): the next composition with nothing done in between, or text no key was pressed for, Chromium's commit then | the browser composes in our drawing; VS Code's model has the text at every update. So an undo pressed during the word takes the word out of the page with it (`takeComposed`): alone when nothing right before it is of its undo step, else with that step; where another view's edit came after the word, that edit is undone and the word is gone too, one press sooner than in VS Code; the user is not told, and redo brings back the edit, not the word (it was in no undo step). **What is left:** after a drop with a part saved, a composition of another word, or text of the emoji panel (no key either), right then, takes the part's place, so the saved part is lost: Chromium tells nothing to know them by |
| An IME over a selection | cursorTypeEditOperations.ts `CompositionOperation._compositionType`: null (nothing done) for a selection that is not empty; the first text comes by `type`, which replaces it | the word replaces it | the same result. LibreOffice too: edtwin.cxx `Command`, `StartExtTextInput`: `DelRight` when there is a selection, then `CreateExtTextInput` |
| Keys that wait (a caret landing), then a click or another move of the user's | cursor.ts `type` -> `_executeEditOperation`: each key edits at the cursor of its moment, the click moves the cursor after it; a cursor moves with the edits (oneCursor.ts `readSelectionFromMarkers`) | one rule for every command that waits (a key, undo, redo, cut, note, paste, Tab, table command, a word composed): it takes the count of the user's caret moves when it is pressed (`queue`, `movesPressed`) and acts where the caret was at that count (`leftAt`, `leftPlaces`). What was pressed or put after it (the later counts' places, the user's caret or selection) is moved by each edit it makes in one place, once (`onSpliced`, `isLater`), and the user's is put back once its row is drawn (`keepUsersSelection`), not when nothing moved it or it is dragged on (told by the mouse being down, `isDraggedOn`, also once what the drag had is landing; mouseHandler.ts `_onMouseDownThenMove`: every move of the mouse is the cursor's at once; the drag ends as there when its own pointer is up or moves with other buttons, globalPointerMoveMonitor.ts `startMonitoring`, and at a key that is no modifier, editorDom.ts `GlobalEditorPointerMoveMonitor.startMonitoring`; a selection begun in a row that does not show its text yet waits for that row too, 60 frames at most: then the next key is refused, `RefusedAsNotDrawn`). A selection drawn in part keeps the end it was begun at (`VirtualSelection.isBackward`; cursorCommon.ts `SingleCursorState.move`: selectionStart stays). A click in a row that does not show an edit yet is read in the text it shows and taken through the edits since (`undrawnRows`, `followedSelection`: the letters that are left; none left, a caret after what replaced them that remembers it was a selection, `isEmptied`). A selection of the user's whose row is drawn again is selected again (`selectionMade`). So is one an undo put back, till the user selects otherwise: a press or a key says so, the handles of a touch screen and a screen reader do not (`isMovedUntold`, asked at `selectionchange` and before the caret is kept, which then reads the selection at once (`readSelection`), by places: the same place in a block's other drawing is no move; textAreaEditContextInput.ts `_installSelectionChangeListener`, told apart by time there). Bold and the like set at a waiting caret go to the letters typed there (`setCaretFormat`). What an undo changed is told as paragraphs alone: worked out from their texts before and after (`replacedBetween`). At close the same (`typeClosingKeys`) | after a click, a waiting move that only the drawing can make is not made, and the keys behind it are refused and told: Ctrl+A, Ctrl+Shift+Home / End, any Shift+arrow (by letter, word or line), Up / Down, Home / End, PageUp / PageDown, a Tab in a table or over several paragraphs. Letters selected in a row drawn before they were taken out: a delete key does nothing, also when an undo brought them back since (they are not followed); a cut from the menu or one that waits is told (`nothingLeftToCut`). A place inside what an undo of several ranges, or of paragraphs the page does not know, changed: refused and told. Cost: the paragraphs an undo changed that the page knows are read once more (no more than one beyond them), the rows on screen looked at once per edit; what they do not show yet is kept once a paragraph (typing in it is one change), and let go when its row shows what was read again or it leaves the cache |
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
the page composed in. Another view's edit looks at the edits and inputs of this view still queued. An undo reads the texts of the rows on screen. A word saved in part reads its
one paragraph. Nothing follows the document's size.

Keys that wait at a save or a close are one input in the queue of inputs (`flushWaitingKeys`): after those given before it, before those given after it. A Backspace at a
paragraph's start among them is not made, and told. An Enter or a join the page drew and the service refused: the keys behind it are not made and told, the caret goes
back to where it was made (`sendDrawn`). The turn ends when their edits are made, as any input's: told their caret before that, `onSpliced` moved it through them once more, and
the next key went a paragraph too low. A save or a close waits for no more by it: what it does next is queued behind those edits (useNotebookDocument.ts `edit`, `saveHeld`).
A selection put back in rows not drawn yet is the model's till then (`runNow`, `modelRangeFor`), as one an undo selects again: the keys that wait take it, whatever the rows show. A word
begun while keys wait at the same caret: they go where that caret was, the word after them. A selection cut twice in a row that still shows it, text typed at its end between: the
second cut, told, leaves the caret before that text.
Each count of the user's caret moves keeps its own caret while inputs pressed with it are made or wait: a click leaves the one before in `leftAt`, the inputs still being made tell it where they end (`runNow`), and all read it in one place (`modelCaretFor`), whatever later count has `modelCaret`. An edit whose row shows its text already, though its splice is told (a word put in, at its end, by a save or a close; typing sent or handed over because another view edits), says so (`SentEdit.isInRow`; a word also in which row, `row`): a click in that row is not moved by it once more. Another view's edit is kept for a row as it comes to what the row shows, with the typing and words the file does not have yet (`inRows`). A word that waits leaves the caret itself: the drawn one behind it is not put back, and keys before the word go to its start (`wordAtCaret`).
A cut that waits at a save may be refused; the keys behind it are then not made, or refused, and told.
**Difference:** a letter another view types inside a selection a key that waits is to replace goes with it, untold (VS Code: the selection grows with it too, but its key acts at once).

Not as VS Code: an undo of another view that changes the number of paragraphs, or takes back a Replace All, still draws again the page an IME
composes in (Pages view): the composition is dropped and begins anew at the undo's caret.

Another view's Enter, join or replace over paragraphs is told whole (`replaced`: VS Code's one content change with line ends in it), so places go
with their letters over it too (`caretAfterReplaced`, `followedRange`). Where the place is not told:
- its undo or redo in one paragraph: a caret moves by what the text differs by; paragraphs added or taken away: no caret till the user puts it, a key is told.
- the whole content (its undo of a style): what waits goes in only if its paragraph says what it said when the place was read (`settleLost`); an edit
  given to the session already is refused and told.
- a place read from a row not drawn again yet (`Place.shown`): moved by what the text was changed by since; a selection only if its letters are the same.
- a Backspace or Delete that waits: the letter beside the caret is followed as text from the key on (`deleteBeside`; VS Code takes it at the key,
  cursorDeleteOperations.ts `deleteLeft` / `deleteRight`). The other view took that letter out itself: nothing is deleted, and nothing told.
  The service tells how long the letter is (`deletedLength`; FastDocView `CharacterLengthBeside`: a surrogate pair is one letter): a key given before the row is read knows no text.
  Ctrl+Backspace / Ctrl+Delete take the word as the file has it when their turn comes, the other view's letters in it too.
- a click behind a word that waits is read in a row that shows the word: another view's edit is taken through the word before it moves what was pressed or put after it
  (`behindWords`, by the caret moves of each), and the word's own edit does not move it, also when an Enter before it took the paragraph's text to the next one
  (`isDrawnThere`; VS Code composes in the model itself: nativeEditContext.ts `_onType`). The word is drawn in the row it was composed in alone: another row may show the same
  paragraph without it (drawn from the file after that Enter), and a click there is moved by the word like any other. So the row each click was read in is kept (`readIn`, `isReadWith`),
  not only its number.
- another view takes out the letters between a click and keys that wait behind it: those go in behind the click still (`keepBefore`, `Place.isBefore`; VS Code has put them in at
  the key: cursor.ts `type` -> `_executeEditOperation`).
- Ctrl+A, Ctrl+Shift+Home / End pressed one after another while an edit lands: each goes from where the one before began (`anchorLeftAt`; cursorCommon.ts `SingleCursorState.move`).
- paragraphs added or taken away above the caret: the drawn caret is put back in its own (`keepRenumberedCaret`): the rows are drawn by number.
Work: the paragraphs of the places that wait, never the document.

Known, not as VS Code: a delete or cut of a selection the other view pressed Enter or typed in is refused (VS Code takes that out too); a replace over
paragraphs with a section mark between them, and lines put in a table's cell, are not told whole.
Known, a step of its own (touch handles, screen readers): a selection or caret put with no press or key while an edit is pending or a put-back selection is still landing
loses to it, and the next letter, or Ctrl+Shift+Home / End, goes to the put-back one (a drag does not: the mouse is down). `isMovedUntold` compares with what the editor drew, and a selection still landing is not drawn yet.
Once drawn it is told also when that drawing is gone (another view, a row or page drawn again): the browser leaves an end only in what held it (`drawnNow` keeps those, as for a virtual
selection), so an end anywhere else is the user's. VS Code asks this of its text area, not of the drawn text: textAreaEditContextInput.ts _installSelectionChangeListener takes a selection
reported there as the cursor's, unless it comes within 100 ms of its own change, while composing, or when the area's text is not what it wrote (Chrome only).

## Commands and buttons behind what waits (2026-12-31)

Read on main / master, 2026-12-31: VS Code cursor.ts, clipboard.ts, cursorDeleteOperations.ts `cut`, modelService.ts, the functions named; LibreOffice crsrsh.cxx `UpdateCursor` and txtattr.cxx `ExecCharAttr` in full.

| Step | VS Code / LibreOffice | Ours | Difference and reason |
|---|---|---|---|
| Ctrl+B, Ctrl+X, a ribbon button behind an arrow that waits | cursor.ts `_executeEditOperation`: a command reads `getSelections()`, which `_interpretCommandResult` of the one before set in its key | `commandInTurn`: behind anything that may still move the selection (`isSelectionToCome`: a move, a landing, an edit) it runs in its turn and reads the selection then; else at once | the edits are a round trip away. A format or a copy moves nothing (`isStanding`): the next one does not wait for it |
| The same, an edit before it refused because the text changed meanwhile | none: VS Code runs a command in its key, LibreOffice at once | not made, and told (`refusals`), as a cut and letters typed there | our own choice; no app read has the case |
| A letter, a selection made by two Shift+arrows and Ctrl+B, a click behind that letter, a letter, all before the first is answered | none: each key is over before the click | the click's place is moved through the first letter by the rule for a tracked place (`caretAfterTextChange`) | our own choice; VS Code has no such moment |
| What a format leaves selected | `_interpretCommandResult`: the command's own selection, its direction kept | `standingOf`: the model's selection, from the same end (`isPoint`) | same |
| Shift and arrows over cells, faster than `selectionchange` | crsrsh.cxx `SwCursorShell::UpdateCursor`: the table cursor is made when the key's action ends, and stays with P back in M's cell | `cells.keepEnds` in the key, after the step | same |
| Ctrl+V behind a copy or cut that waits | clipboard.ts `registerExecCommandImpl`: the copy writes in its key, the paste finds it | the paste takes what that copy will write (`clipboardToCome`); it writes nothing: the clipboard as it was at the paste | same text |
| A selection changed with no press or key (a braille display, touch handles) | textAreaEditContextInput.ts `_installSelectionChangeListener`: another selection than the one it set is the user's; not the first change within 100 ms of its own (it clears the mark), nor one less than 5 ms after the one before, nor while the text differs (screenReaderContentSimple.ts `_setSelectionChangeListener`, the other input path, does not look at the text) | `noteMoveFromTyping` behind a letter, `noteUntoldMove` while inputs wait (`selectionRests`), also where nothing was selected (a file just opened) | the same; in the milliseconds behind an undo or a format it is mostly not seen, as there |
| The file read again (another program saved it, the service ended, the unsaved edits given up for the file's version) | modelService.ts `updateModel` -> `_computeEdits`: it comes as edits between the lines that are the same at its start and at its end, the cursor is tracked through them. A model with unsaved edits is never read again: a letter typed stays, and the save asks (textFileEditorModelManager.ts `onDidFilesChange`, textFileEditorModel.ts) | one way for all, `openAgain` (useNotebookDocument.ts), also when the page finds the change by itself (useFastDocViewFileWatch.ts) or a window that only reads the file does (it asks the one that edits it, `bringsBack`, and follows; VS Code: every editor of a file holds its one model, textModelResolverService.ts `doCreateReferencedObject` -> `textFileService.files.resolve`, and never opens it for itself): the views are asked first for the paragraphs their caret is in, those are looked for at the old number and at that number moved by as many as there are more now (`paragraphNow`, fastDocViewReopened.ts: its own text and one paragraph beside it the same; or both beside it, in a file of as many). No other paragraph is read. The caret goes there (`keepCaretOverReopening`), and the letters and Enters on their way (`placeNow`), in order, each through what changed in the paragraph. Behind an Enter the page drew the file has no such paragraph yet: the view asks for none then, the letters find it by its text once the Enter is made, and the caret is looked for after that. What waits and what is known of the file as it was are numbered as that file is, and go through every edit made since as it was given on that one (`moveWaiting`, `throughEdit`), the file as it is through the edit as it was made; an Enter in a known paragraph makes two known ones. It is read before it is used. A key that waits in the caret's paragraph goes on where that is now, or looks for it in its turn when an Enter before it is not made yet or its row still shows the file as it was (`asBefore`, `settleLost`); in any other paragraph it is refused and told (`keepCaretOverReopening`, `isOfRowBefore`): the arrows may have left the caret in a paragraph of which only the old number is known. One of several equal (or blank) paragraphs side by side is told as `_computeEdits` does, among the rows drawn: its own number where all from the first drawn row to it read as they did (`_commonPrefix` goes first), else the one moved by as many as there are more where all from it on do (`alikeNow`; `alikeParagraphs` finds them all at the opening, and only where two alike stand side by side); where neither holds, refused. The rows drawn are first taken back to what the file says, without the letters, Enters and joins on their way (`withoutDrawnEdits`): with the letter Q in it still, the middle one of three alike was alike to none. A key refused because its place is not known takes with it whatever else was pressed before the user puts a caret (`placeLost`, asked at the one place every edit has its turn: `editHere`): letters, Enter, Backspace, Delete, a paste, a format, undo. An undo or a redo pressed once the user was told is made: it needs no caret, and its own is the caret then (`isToldLost`; VS Code: by the model alone). Over a selection the caret stays (`deselect`). While the caret's paragraph is looked for, the browser's caret stands in whatever row was drawn anew under it: a key pressed then is for the caret's own paragraph (`sought`), and refused with the Enter before it when that is not found. What takes nothing out (`isPutIn`: also an Enter the service makes, lines pasted at the caret) goes to its paragraph, what takes text is refused. When the service alone ended, the file is as it was: the next row. Not found, or found twice: none is written, there is no caret (`noCaret`), and that they were not written is told, for each key that would edit after it too. The caret Chromium puts at the document's start by itself at a key is taken away again (`isCaretPut`) | the file is read as it is needed, so the old text is gone once another program wrote it: the letters go into the new one, where VS Code keeps the old one and asks at the save. One put in above and another gone or put in below: the caret's is looked for among the 40 on each side of its old number, by its own text and both beside it the same, once (`paragraphNear`); not found, there is no caret, where VS Code's would stay at its line's number, in another text (its diff takes all between as one change). A Backspace or a delete on its way is refused: it was for the old text. A letter whose paragraph's text is still being read when the file changes and another window's Enter comes, all in one moment: not written, and told |
| The service ended and was started again, the file as it was | ipc.net.ts `PersistentProtocol`: a connection made anew sends again every message that was not acknowledged (`endAcceptReconnection`), the other side drops those it has (`_incomingMsgId`) | each answer of an edit says where the service's journal of unsaved edits ends (`journalPlace`: its salt and count of records, FastDocView `DocxEditJournal.Place`). The file is opened again with the last place answered: the journal is brought back up to there (`KeepUpTo`), so it holds exactly the text the page shows, and the views go on with it under its new id as after a save (`goOnAsItWas` -> `replace`): nothing is drawn again; carets, selections, what waits and the count of the blocks' version stay. The edit that had no answer is sent again as it was, of whatever kind: made once, with its own answer | the other side lived on there; ours starts anew, so the unanswered edit is taken out of its journal instead of being recognised. A file whose text is not known to be the same is read again (the row above) |
| Ctrl+S behind a letter whose paragraph's text is still read | the model has the letter in its key, a save holds it (textFileEditorModel.ts `doSave`) | the save waits for the edits on their way (`editsDone`) | none |

Every document shown keeps one call open that waits for its file to change (`useFastDocViewFileWatch`). It takes no turn from other calls in the app: measured on Windows, 1 to 8 documents shown, a window
each, an ordinary call takes 3 to 4 ms (one of 13; branch `wip/watch-limit`, 2026-12-31). On Linux the watch does not stay open (`ExplorerDriveWatch.Window` needs an STA thread), so nothing is told there.

How long keys wait: the page draws a letter at the key when it knows its paragraph's text. It asks for that text as the caret lands (`knowTextsAhead`), once the row is drawn from the file as it is now, behind the edits
already queued; a key sooner is made by the service and drawn with its answer. Measured on the Linux rig, 5,000 paragraphs, continuous view, six times each, from the key to the letter in the page (2026-12-31):

| Key after | a click | Ctrl+Home / End |
|---|---|---|
| 3-20 ms | 17-30 ms, the first of all 145 | 2-64 ms |
| 23-31 ms | 2-34 ms | 1-26 ms |
| 54 ms and more | 2-4 ms | 1-2 ms |

Home, End, up, down and the page keys (Shift held too) behind an edit that waits, then a click before the answer (2027-01-01): the move is made from the caret of its own press, for the keys pressed behind it; the click's caret
stays (`moveAsDrawn`, useFastDocViewMovesInTurn.ts). The line's end is read from the drawn row once that shows the edit, by the browser, with the page's selection given back in the same turn (VS Code: cursorMoveCommands.ts
`_moveToLineEnd`, from the model's cursor and the lines laid out). Before: not made, and told. Still refused and told: up and down from a table's cell or into one, over a page's edge, and a row that is not drawn any more.

A format that waited while the user put the caret elsewhere selected its text again over that, and the next letter took the text's place (`actsAtKey`, useFastDocViewFormatEdits.ts: userActs was counted in its turn, not at its
key). Steps: Pages view, Enter, two letters selected, Ctrl+B, End, x, a click in the paragraph above, y, 5 to 10 ms apart. VS Code: a command changes the cursor it was given alone (cursor.ts `_executeEditOperation`).

Ctrl+Y with nothing to redo, or Ctrl+Z with nothing to undo, as the file is read again, and a letter behind it: the undo left no caret, and the letter went to the caret's old number, the paragraph above or below. The caret stays
now, moved with its paragraph (`caretAsItWas`, useFastDocViewUndo.ts; VS Code: no edit, no cursor set). Tests: live `keys-in-turn` ("a press ... behind"), `file-changed` ("nothing to redo").

After Ctrl+A (or Ctrl+Shift+Home / End) a key that moves the caret (2026-12-31, live `select-all`):

| Key | VS Code (cursorMoveOperations.ts) | Ours |
|---|---|---|
| Left / Right | the start / the end of the selection (`moveLeft`, `moveRight`) | the same, by the direction of the paragraph the selection's caret is in (cursorMoveCommands.ts `_moveLeft`), read from the file when it is not drawn: in Hebrew Left goes to the end (`moveFromVirtual`, `isRtlIn`) |
| Up / Down, PageUp / PageDown | from its start / its end (`moveUp`, `moveDown`) | the same: the caret goes there first, the move is made from there in its turn |
| Home / End, Ctrl+Left / Right | from the cursor, the selection's moving end | the same |

It was the browser's own move, which goes by what is drawn: in the Pages view 28 of 32 were wrong, Up and Ctrl+Left in the continuous one too. Past the last letter the browser stops in the section's mark, which holds no
text; `selectionchange` takes the caret out of it, and a letter before that was refused. A key asks for it now (`caretOffMarkup`), after a plain arrow too. Work: what a jump to the document's end costs.

Known, a piece of its own: strikethrough, super / subscript, grow / shrink and change case read the browser's own selection (useFastDocViewFormatting.ts `runLooksNow`, `growFont`, `changeCase`,
`cycleCase`). With a note opened while they waited that selection is the note's: the format goes to the text, but the toggle's direction, the size counted from or the word at a caret can be wrong.

Open bug, older than this (the reviewer's probe, 2 of 9 rounds, on master too): an undo's caret is put twice, as the page is drawn (`keepCaret`) and again some milliseconds later (`placeCaretWhenDrawn`). A caret put
between the two with no press or key (as in the table's row above) is lost, and a paste goes to the undo's. VS Code sets the undo's caret in the undo's own call (cursor.ts `onModelContentChanged`, `resultingSelection`).

Ctrl+S (`save`), Save As (`saveAs`) and deleting a notebook (`remove`, useNotebookDocument.ts) wait for what waits in the OTHER windows of the same document too, as the file menu's Save does (`sendTyped`); a letter that cannot be
sent fails the save. VS Code has one model for all its windows' editors.

A window that only reads the document in the Pages view is told of every change as the continuous view is, and stays as it is over a save (`useFastDocViewPagedFollowing`; until 2027-01-01 it showed what was typed
elsewhere only once it was saved). The breaks of pages laid out from text not saved are not kept as the file's (`isChanged`, FastDocViewPagedView.vue). VS Code: one model, every editor of it follows.

Seen while this was made, not mended (2026-12-29 to 31): a letter typed over several paragraphs and the letters after it are two undo steps, one in VS Code (LibreOffice not read); the styles gallery keeps the old name of a
style renamed, until the document is read again (useFastDocViewStyles.ts refreshes on a whole change only); behind an undo over five paragraphs a table's cells are marked for some 8 ms.

The service away for longer than a call waits for it (2027-01-01; `editsWaitForService.ts`): an edit that finds no service waits; the service alone is asked every half second whether it is there (`ping`), and the edit is sent
once it is. Its letters stay drawn, what is typed after it waits behind it, and the app's own banner tells that the service is away. VS Code keeps what the other side did not acknowledge and sends it again when it is there, for
3 hours (ipc.net.ts PersistentProtocol, `endAcceptReconnection`, `ProtocolConstants.ReconnectionGraceTime`). Before, the letters were taken back after the first call. A close does not wait for it: what waits fails then, at once,
and is told as any edit that failed (`withoutWaiting`). A close while the first call that finds no service is still on its way waits for that call: up to 25 s in the app (pipe 5 s, start 20 s; KitveiHakodeshServiceLauncher.cs).
Ended again while the file is opened again after it: the same is done once more (`onOpenCopy`), the carets and what waits stay.
Limits: "try again" in the banner loads the whole page again (serviceAvailability.ts `retryService`), and what waits goes with it; App.vue's `beforeunload` has the browser ask first (in the app not checked). Nothing tells the service
that an edit sent again is the same one; no layer stops waiting for an answer by time while the service lives (postRpc, ServiceRpcRelay.cs, KitveiHakodeshServicePipeChannel.cs: 5 s to connect alone; PipeServer.cs), so none is made twice.
Later: VS Code tells of a lost connection at once ("Disconnected. Attempting to reconnect...", remote.ts `ConnectionLost`), our banner comes when the first call has failed, up to 25 s in the app.

Work: a command that waits is one queued input; a step over a picture reads the caret's one paragraph (`thingsAt`), what changed in it since it was drawn worked out once (`MovedInText`). Nothing follows the document's size.
Tests: live `keys-in-turn` (each case slowly, held back and 0-30 ms apart, both views), `file-changed`, `service-dies` (Linux rig alone).

## The answer to a click, read in the click's own frame (2026-12-28)

After a click Chromium holds the page's tasks back, a service's answer too, until the frame the click asked for is drawn (main_thread_scheduler_impl.cc `MainThreadSchedulerImpl::Policy::IsQueueEnabled`: `UseCase::kDiscreteInputResponse` under `kDeferRendererTasksAfterInput`, read in 159.0.8154.112 and main, 2026-12-28): what the
service had ready in 5 ms was drawn a frame late. The host therefore writes the answer into memory it shares with the page as well (ServiceReplyBuffer.cs, WebView2's shared buffer), and the page
looks there as that frame begins (webview-host/serviceReplyBuffer.ts).

| | |
|---|---|
| Which calls | edits (undo and redo too) and blocks, when a click's frame is still to come. Not a key's: nothing is held back for it. Not a click whose result the page drew itself (`shownByPage`): its answer changes nothing on screen, and read in the frame it made that 4 ms longer. Every other call goes as before: nothing a click shows waits for it alone |
| How long it waits | not at all: one look, as the frame begins. Not there: the ordinary answer, always sent too, is drawn when it comes. A slow or dead service, a refusal, a closed window, a second command in the frame and a reply over 256 KB all end there |
| Memory | 256 KB a page (the desktop app's windows are one page; a Word pane is one each), made at the first blocks or edit, freed when the page goes |
| WebView2 | the shared buffer became stable in SDK 1.0.1661.34, which needs Runtime 111.0.1661.34 or later (Microsoft, release-notes/sdk/1-0-1661-34.md); the app takes none under 125 (WebView2Requirement.cs) |
| Work | the size of the answer, copied once more |

Real app, Windows, run 52240936513 (the trial, medians of 70 commands): 24 ms instead of 33.
The first jump to a heading (Linux rig): 37 ms, 28 with its blocks read this way, 24-25 since the scroller mounts what the screen shows first (useWindowedScrollerWindow.ts `rowsOnScreen`).

## What a press of a held Enter costs here (2026-12-27)

Local times on Linux (`run-linux-rig.mjs held-enter`, 50,000 paragraphs), one run each; the numbers that count are GitHub's (notebook-live.yml, `held-enter`).

| What | Before | VS Code | Now |
| --- | --- | --- | --- |
| Continuous view: the rows after the new one | the cache made a new block object for each number that moved, so each of the 64 rows held was a changed one: its HTML was parsed and locked again (`useFastDocViewBlockHtml.ts`, 64 parses a press), and its component drawn | viewLayer.ts `RenderedLinesCollection.onLinesInserted`: the line objects stay, only their place in the list moves | `FastDocViewBlockCache.splice` numbers the same objects anew; a width's column style is one object (`columnStyles`, FastDocViewPage.vue). 3 parses a press; Vue's part 13.5 -> 4.7 ms, the median press 21 -> 13 |
| Pages view: the caret's place | every page drawn measured where the caret stands (`pageFilled` -> `showCaret`), each a layout of its own | not looked up | only the page that holds the caret's or the anchor's block shows it again (`useFastDocViewPagedEditing.ts` `pageFilled`) |
| Both: rows mounted ahead | a scroll that followed the caret counted as the reader's speed, so pages far below were made ready between the keys | not looked up | vue-windowed-scroller takes the speed from the reader's own scroll only |

A copy handed out of the cache (`readBlocks`) is a copy: its number stays what it was when it was asked for.
Left in the continuous view: finding the words at the top before the rows change (`findTextAnchor`, 0.8 ms; VS Code holds a line's number and the distance to it, viewModelImpl.ts `_captureStableViewport`),
the first read of a style after they changed (`readDirection`, 0.7 ms; any next read would pay it).

## One command, one call (2026-12-28)

A command never asks the service first for what the service can see itself in the edit:
| command | here | the model |
|---|---|---|
| list, border, spacing buttons; align left / right | the format with `toggle`, or 'visualLeft' / 'visualRight', decided in the edit (FastDocView `DocxParagraphFormat.Toggle`) | LibreOffice txtnum.cxx `SwTextShell::ExecEnterNum`; borders and spacing: Word, asked (FastDocView NOTES.md) |
| Replace, on a match of the list | the edit at once; the list is of this very text (`upToDate`) | VS Code findModel.ts `replace` searches again (`_getNextMatch`), in memory |
| Cut in one paragraph, Ctrl+X and the menu | the browser copies what is drawn, the delete is drawn in the press (`typeInPage`), one undo step of its own | VS Code clipboard.ts `registerExecCommandImpl`, cursorDeleteOperations.ts `cut` |
| Cut over paragraphs | drawn in the press (`cutInPage`), then one edit whose turn (`beforeEdit`) reads text and HTML together, writes the clipboard and only then deletes: keys typed meanwhile are made after it, and another window's edit cannot come between. Refused (the text could not be read, or the clipboard's write rejects): not deleted, told, and nothing typed behind it is lost - the document is told its drawn delete was made and its text then put in there by somebody else (`takeBackDrawn`), so the edits that wait move with it as with another view's (`onSpliced`) and are made, the letters after the text. The write rejects when the window lost the focus meanwhile, an Alt+Tab right behind the key (clipboard_promise.cc `ValidatePreconditions` -> `RejectIfDocumentNotFocused`), or without permission (`HandleWriteWithPermission`; main, 2026-12-28); a clipboard another program holds does NOT reject: Chromium tries 5 times, 5 ms apart, and returns as if written (clipboard_win.cc `WritePortableAndPlatformRepresentations`), so such a cut deletes with nothing copied | VS Code: the clipboard, then the delete in a task after it (textAreaEditContextInput.ts `onCut` -> `_asyncTriggerCut`), a failure not told to it. LibreOffice: `SwTransferable::Cut` (swdtflvr.cxx) copies, then `DeleteSelection`; `CopyToClipboard` (transfer.cxx) drops the clipboard's error, so it deletes all the same. Ours keeps the text: our choice |
| A cut or a paste over a selection that the page does not draw (behind an edit that waits), refused | as the drawn cut: the text stays, and the letters typed behind it go after it, those typed later too (`runNow`: `caretAfterKept`, for the edits that said by `editsOver` what they go over); with nothing typed behind it the selection stays. Over cells of a table they go behind the text of the later cell, the one a letter typed over cells goes into (LibreOffice `wrtsh1.cxx` SwWrtShell::Insert, NormalizePam), wherever in it the selection ends. Before, those letters replaced the text that was kept | none: in VS Code nothing waits between the cut and the letters. Ours is the rule of the row above |
| An edit the page drew that is not made (a full disk, an error of the service), and what is typed behind it | the owner asks the service whether the file is as it was (`tellIfChanged`: its version). It is: the view takes back that one edit in its turn (`takeBack` -> `takeBackDrawn`: a letter, an Enter, a join, a delete or a letter over paragraphs), told as made and then undone by somebody else, so what waits moves with it and is made; the refusal is told. (A join with markup between its paragraphs: what was typed in those is refused and told, the rest is made; the same for typing whose place another window's edit took.) Not known: the drawn edits behind it are skipped, the page is drawn from the file again, and how many were not made is told (`keysDropped`). Never silent. Tests: notebooks/notebookRefusedCut.test.ts (7 edits x 6 kinds of typing behind x 3 answers). Known: that second message takes the place of the reason after 0.1 s (one banner) | neither has the case: their edit is made in the memory of the same program, and cannot fail behind a drawing. Ours is a choice: typed text is never lost silently (2026-12-28) |
| The paste options (the button after a paste) and an edit made by no key: an undo from the ribbon or the tab strip, another window's | gone with any edit told (`onEdited`: the document's splices and whole changes); before, an option chosen then undid one step more than the paste | postEditWidget.ts `PostEditWidgetManager`: `onDidChangeModelContent` -> `clear` |

How some numbers of the command speed check are taken (50,000 paragraphs, the caret in the middle):
- Paste from the menu: our menu beside Monaco's menu, both wait for the clipboard's `readText`. Linux 35.7-36 ms, Monaco 41.7; Windows 33-34 ms. By keys the browser hands the text over in the paste event: 19.5 ms on Linux.
- Undo of a paste by keys: 34.5 -> 18.3 ms, of five paragraphs 35.8 -> 20.5 (Linux). The key took the paste options button off the screen, which asked for a frame, and Chromium holds the undo's answer back until such a frame is drawn. The button now goes with the undone text, as VS Code's (postEditWidget.ts `PostEditWidgetManager`: `onDidChangeModelContent` -> `clear`).
- Merge cells: clicked 300 ms after the selection. Clicked at 150 ms, before the ribbon has read the look (200 ms after a selection changes): 22.2 ms, undo 17.6, redo 17.7 (Linux), one frame each, so a reader who is quicker loses nothing.
- An answer over 256 KB does not fit the memory shared with the page (ServiceReplyBuffer.cs) and comes as the ordinary message, a frame later: checked by the live scenario `large-reply`.

Still two trips: Replace whose new text is made from the match ($1, preserve case), or in a searched selection with an expression or whole words
(`replaceOneOf`); a cut the page does not draw (a table, everything selected, an end beside a field, a row not mounted): text and HTML read, the clipboard written, then the delete.

OPEN: seen once in the live check (file-editing, continuous view, 2026-12-28), a selection made by a script right behind three Backspaces lost the part in the paragraph typed in: the caret was put back at its start. Not found why. Tried since: keys, the mouse and the script, 40 each, 0-105 ms after the Backspace: not seen again.

## A format drawn at the key, while the file is behind it (2026-12-28)

| Here | VS Code |
|---|---|
| From the key till its edit is in the file nothing read of the file is put over the drawing (`formatsAhead`, `isFormatAhead`, asked by the document's `isBlockHeld`): Enter, then Ctrl+E at once showed centre, not centred, centre | the model has the edit from the key on (textModel.ts `_doApplyEdits`); nothing older is ever drawn |
| But for a paragraph whose text another window's edit changed since (joined, split, cut into, typed in): the file's drawing of it is let through (`isOutdated`). The format looks for its place in that drawing (`placeToFormat`), and was refused when each waited for the other | the same: another editor's edit is in the model at once, and the line drawn from it |
| Its blocks are followed through every splice (`onSpliced`), and so is every block number the editor keeps over an await (`whereItIs`, or a place in `waiting`): another window's Enter above it moved the paragraph, and a refused format was taken back in the wrong one | the same: decorations and markers move in the edit (`_decorationsTree.acceptReplace`) |
| A selection stays through another window's edits: moved with the text and selected again as its row is drawn (`selectionMade`), the one a format was made on too (`keepSelected`) | cursor.ts `CursorsController.onModelContentChanged` -> oneCursor.ts `readSelectionFromMarkers` |

A paragraph of 10,000 runs, all of it selected, Ctrl+B (Chromium on Linux, the drawing alone, median of 7; the numbers grow with the paragraph's runs, as its HTML does): at the key 77 ms (before 102, and 82 more to compare it with
what was drawn: now a format that changes nothing is known from the pieces it is drawn of, `isWrittenAlike`), and once, as the file's answer comes, 80 ms to tell that it looks the same (`isSameDrawing`; before 100). OPEN: VS Code
stops at a line's first 10,000 characters (`editor.stopRenderingLineAfter`); a paragraph here is drawn whole.

## A format in one cell of a large table (2026-12-28): NOT the cost of one cell yet

A table of 15,000 cells, one word of one cell selected (Linux, production build, `run-linux-rig.mjs table-cell-format`). Master (a0330d948) and here taking turns, alone on the machine, three rounds of three presses:
the median of nine, key to the look / longest frame, ms (the longest frames are spread widely, in brackets):

| One window | master | here |
|---|---|---|
| Ctrl+B | 2,740 / 1,483 (850-2,367) | 1,504 / 833 (633-950) |
| Ctrl+E | 1,684 / 683 (550-950) | 1,033 / 633 (600-1,117) |
| Ctrl+Shift+> | 3,619 / 2,167 (833-3,017) | 1,281 / 717 (617-1,033) |
| a letter | 379 / 800 (583-1,100) | 225 / 800 (583-933) |

- OPEN, worse than master: the document open in TWO windows, the table drawn in both (`TABLE_WINDOWS=2`; one round, three presses, longest frame): Ctrl+E 1,667, 2,150, 1,700 against master's 850, 1,183, 850; Ctrl+B 1,567, 2,317, 1,600
  against 1,100, 2,700, 1,083; Ctrl+Shift+> 1,783, 2,350, 1,850 against 2,117, 3,100, 2,150. The look itself is there sooner (Ctrl+E 2.0-2.6 s against 2.4-3.6 s). A second probe found the same. Read from its list of frames, not traced: master puts
  the answer in the two windows in two frames, here both are in one. It goes with the answer that brings only the cells that changed.
- At the key: each question "where is the selection" of the same key read the table's HTML and text again, because the row of the edit before stayed in the list of rows not drawn yet until the next edit
  (`undrawnIn`). It goes from the list as soon as it is seen drawn. Ctrl+B's key handler 1.7 s -> 0.4 s (traces of single presses).
- The answer: the service sends the table's whole HTML (1.94 MB) and the page puts all of it in: 264,024 elements get their style and layout again in one task (Ctrl+E, traces: 724 ms on master, 850-960 here, of it 590-660 the
  selection put back, which has the layout made at once). The alignment button's look was read in that same frame, 60 ms for the text of the whole table; in a table it is read right after the frame now (`useFastDocViewParagraph.ts`, `isInTable`).
  Left for the next piece: the answer brings, and the page puts in, only the cells that changed. VS Code: a changed line alone is drawn (viewLayer.ts `RenderedLinesCollection.onLinesChanged`).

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
| The rows shown, the file changed since their ask began | viewportSemanticTokens.ts `onDidChangeModelContent`: `_cancelAll()`, then `scheduleTokenizeViewport()`: `_tokenizeViewportNow` asks for the whole visible ranges again, 100-500 ms after the last change (`{ min: 100, max: 500 }`) | `askFor`: rows not had with others between them are one request, up to its 100 blocks (a list's items are scattered too), once the fetch under way is back: not cancelled (first row), and with no wait of its own ("When", below) | Asked for one by one, a reply read after the next Enter lacks a row of the window; the round for it leaves the others old, and each two Enters add a piece. Live, 60 Enters with the end in a second window: 873 requests, up to 32 at once, every second row (run 51697616565) |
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

An edit not made is told by its kind, drawn already or not (`failureText`, fastDocViewRefusals.ts; a new notebook's draft too): a place that is not edited: `notebooks.cannotEditHere`; the
document that takes none (changed on disk, with where the edits are kept; still indexed; another version's edits wait; too big): `fastDocView.notEdited`; both are answers,
logged as warnings. A fault of FastDocView's own (`DocxEditRefusal.Inconsistent`) is no refusal: the service sends it as an error, with its text, and it is logged as one.

The version (service: FastDocViewOpenDocuments.Editing.cs `UseCounted`): each open copy counts the changes made to it, read and raised
under its lock, in the same step as the blocks or the edit.
- Counts: every edit, undo, redo and Replace All, and a journal brought back by `start`. Does not: a flush, a revert, an undo with nothing to undo,
  an edit refused before anything was made. An edit that failed otherwise counts, as it may have changed the copy; the notebook then asks
  (`tellIfChanged`) and tells the views. One whose text changed before its turn (`FastDocViewTextChanged`) was never sent: nothing to ask.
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

## What an edit changes elsewhere

An Enter used to make every block after it old, in the view's cache and the pages', as its list number might have changed. Now the file tells it.

| Step | VS Code / LibreOffice | Ours |
|---|---|---|
| The edit tells what it changed | textModel.ts `_doApplyEdits` (an undo by the same way, `_applyUndo`): `ModelRawLinesInserted` and the like name the lines. SwNumberTree.cxx `SwNumberTreeNode::NotifyInvalidChildren` tells the later items of a list | FastDocView's `DocxEditOutcome.Told` -> service `BlocksChanged`, for an edit, an undo and a redo alike: the range, and beside it lists by level and from where to where, notes, fields (`PagedEditReach`). Named, never listed block by block |
| To the views | `onDidChangeContent` | useNotebookDocument.ts `applyEdit` -> `FastDocViewContentChange.reach`. A view's own drawn edit, and one that changes the count, is told by the blocks it is of, since the places after them move by it; the rest of the file's range goes in `reach.beside` |
| The lines after it | viewLayer.ts `RenderedLinesCollection.onLinesInserted`: kept, their number moved | `cache.splice` moves them; `reachBlocks` marks old only what `isReached` says (one rule with the pages, pagedBlockCache.ts): a list item by the list and levels its label shows, a note, a field |
| Replies under way | `pendingChanges` | `FileChange.reach`: `whereNow` asks the same rule of each block of the reply |
| An edit drawn here, not in the file yet | none | `movedReach`: what the file tells is moved through those edits to the view's numbers. Where another holder's edit crossed them they no longer tell the numbers (`isMapped`): everything from there on is read again once they are in |
| The Pages view | | `PagedView.blocksChanged` / `blocksChangedInPlace` take the `reach`. What reaches the page typed into waits until the editor lets the typed block go (`dueAfterTyping`) |

Work: an Enter reads its two halves again, and the items after it that are cached, in one request (`askFor` joins them), whatever the document's length.
An edit of a style others are in, or of a section, is told as the whole document.

## The rows after an edit are kept (2026-12-25)

An Enter, a join, a paste, an undo, here or in another view: the rows after it keep their elements and only their index moves
(FastDocViewPage.vue `onSpliced` -> the scroller's `replaceRows`; its rows are keyed by an id that goes with them).

| | VS Code | Here |
|---|---|---|
| Lines after an added one | viewLayer.ts `RenderedLinesCollection.onLinesInserted`: line objects and DOM nodes stay; as many go off the end as came in | WindowedScroller.vue `rowId` / `replaceRows`; rows far outside the view go after the patch (`settleAfterPatch`) |
| An edit wholly above the view | the same function: `_rendLineNumberStart += insertCnt`, nothing else | the window moves with its rows; no row trimmed or asked for. The index attributes of the mounted rows are written again (VS Code's lines carry none) |
| Wholly below | nothing | nothing |
| A letter typed with the caret off the screen | cursor.ts `_executeEdit`: `revealAll` after the edit | the caret's row is brought in first, then the key is typed (useFastDocViewEditor.ts `caretOutOfWindow`): its element is only kept for the selection, in a box of no size at the content's top, and a letter the browser typed there scrolled the view to that box |
| A jump or a scroll after an Enter | the reveal is made in the edit's own turn, so what comes after it stands | the caret is placed later, once its row is drawn: `viewSent` counts jumps and scrolls since the key, and the caret is then not brought into view |
| The caret's place on the screen already | viewLines.ts `_computeMinimumScrolling`: the scroll position is kept | the row: `revealIndex`. The Pages view: `PagedView.revealBlock` moves nothing when the scroller has the caret's page, then `revealCaretLine` shows its line |

The Pages view's `revealIndex` was a jump (`jumpToBlock`), which puts the page's top at the view's: after an Enter no page has the new number until
it is laid out, so every Enter moved a reader standing part of the way down a page to its top. Difference left: after a format, a selection on a
page just beside the view is not scrolled to (LibreOffice's cursor is shown after every action, `SwCursorShell::EndAction` with `SCROLLWIN`).

LibreOffice, for the caret in view: crsrsh.cxx `SwCursorShell::UpdateCursor` -> `MakeSelVisible` makes the cursor's own rectangle visible (`MakeVisible(m_aCharRect)`): `revealCaret`.
The Pages view: its rows are pages; what they keep is in FastDocView's NOTES.md ("An edit keeps the page rows after it").
Work of an Enter: the mounted rows. One thing still grows with the document: the Pages view walks its page list (`PagedRows.publish`, `renumber`).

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
- A selection to the document's start or end (`virtual`) is the model's (VS Code cursor.ts `CursorsController.getSelections`): a row or page it is drawn in taken out
  leaves the DOM's selection in what held it, and `keepVirtual` shows it again; one that stands anywhere else is the user's (`hasVirtualFallen`).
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
| Ctrl+Left / Right, also with Shift | `wordOperations.ts` `MoveWordCommand._moveTo`: Shift moves the position alone | `wrtsh4.cxx` `PrvWrd_`: from a paragraph's start to the end of the one before | `wordMoveHere(direction, extend)`: as VS Code, to the last word of the paragraph before; with something selected too, from the end that moves | LibreOffice's end-of-paragraph stop |
| Up / Down | `cursorMoveOperations.ts` `vertical`, by view lines, keeping the column; without Shift from the selection's start / end | `swcrsr.cxx` `SwCursor::UpDown`: `UnitUp` / `UnitDown` by the x from the frame's left | `lineMoveHere`: a line another page shows, else the browser's | the column is kept in pixels, from each page's edge |
| Page Up / Down | `coreCommands.ts` `CursorMoveBasedCommand`: `pageSize` view lines | `viewport.cxx` `SwView::PageDownCursor`, by `GetPageScrollDownOffset`: the visible height; `move.cxx` `SwWrtShell::PushCursor`: the text at the caret's point moved by it | `pageMoveHere`: 0.9 of the visible height, the text at that point as far as the page shows text, line by line over a page's edge | the gaps between pages count as height |
| What is brought into view | `cursor.ts` `revealAll`: the active position, never the selection's start | `crsrsh.cxx` `MakeSelVisible`: `m_aCharRect`, the cursor's | `revealCaretLine`: the focus end | none |
| Copy, cut, a key or Delete on a selection over it | `clipboard.ts` `registerExecCommandImpl`, `cursor.ts` `type`: the model's selection | `swdtflvr.cxx` `SwTransferable::PrepareForCopy`: the shell's selection | `isOverRows`: the service's copy, one model edit | none |
| An IME on such a selection | `textAreaEditContext.ts` `onType` -> `viewController.type`: the first letter is typed over the model's selection (`compositionType` only replaces letters around a caret) | `edtwin.cxx` `StartExtTextInput`: the selection is deleted first (`DelRight`), then the input text goes in | `onCompositionStart`: composed at the selection's start, one edit at the end takes both | the selected text stays shown until the composition ends |
| An IME where the caret is not drawn (its row out of the window, or an edit's caret on its way to another paragraph) | `textAreaEditContextInput.ts`: the IME always writes into a text area beside the text | not looked up | `composesAway`, `composeInBox`: composed in a box of its own over the text, by the drawn caret or at the view's top; at the end the same one edit as any composed word (`putComposed`), its row brought into view then and not at the first letter. Behind an edit in its own paragraph it composes in the row, held till the word is in. Elsewhere the IME still composes in the paragraph |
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

## The Pages view while the file is read again (2027-01-01)

The pages stay, with the focus, the caret, the zoom and the scroll place (until then the whole view was taken out and made anew: the focus fell to the page's body, and keys pressed till the new pages stood went nowhere, untold).
VS Code: modelService.ts `updateModel` changes the one model by `_computeEdits`, the editor stays. Here (`reopenCopy`, useFastDocViewDocument.ts): `spliceOfReread` tells what was put in or taken out from the rows near the
reader, the same from the start first, then from the end; the held blocks and the pages move by it, and all else is read again in place: the pages shown now, the others when shown or idle, so the work goes by the screen.
Where the change is above all those rows its place is not known: it is put right above them. Sections, headers, notes and pictures are read again too (`readAgain`, FastDocViewPagedView.vue). The text read stays at its height
(`holdsReader`), also with the focus here, where VS Code's moves: our choice. The pages wait for the file's whole index. Only a document opened anew makes a new view (`documentsOpened`). Live: `pages-reread`, `file-changed-pages`.
Once every page is laid out by the new file (`laidOutAnew`, PagedViewHost.vue) a page that only reads keeps its page breaks for the next opening, unless the text was changed elsewhere meanwhile, and the pictures of the
file before are let go (`takeAnew`; they were kept till the view closed). A block that reads as before is drawn with the new file's pictures too. Tests: FastDocViewPagedView.readAgain.test.ts, live `pages-reread` ("only read").
Pictures (both views): each has a new source after a reread, so every picture on the screen was missing for 1 or 2 frames (measured on the Linux rig, a picture of 900 x 600). The old one is shown till the new one is read and
decoded (`pictureReady`; `outdated`, useFastDocViewPictures.ts); at an opening nothing waits for it. Live: `pages-reread` ("pictures shown"). By what the page's images say of themselves in each frame, not by pictures of the screen.

## The caret in an empty paragraph (2027-01-01)

It is put in the paragraph itself (`placeCaret`, notebookDomText.ts), as a click puts it. A text node without a letter, alone in a `<p>`, makes Chromium's up and down go over that
paragraph (tried in bare Chromium: with it, rows 2 -> 4; without it, or with a `<br>` beside it, 2 -> 3). One was left behind in each empty paragraph the caret had been put in. Steps, continuous
view: Enter, Enter, Up, Up, Down, a letter: it went into the paragraph before. Test: keys-in-turn, "arrows over blank paragraphs the caret was in".

## The caret beside a table that stands in a cell (2027-01-01)

Chromium's arrows stop before such a table and after it, in the cell itself and in no paragraph (tried in bare Chromium: k1, beside, n0 ... m1, beside, the next paragraph). VS Code's cursor is always on
a text position, so there is no such place here (`fastDocViewNestedTableEdge.ts`): Left and Right go over the table's edge to the text beside it (`tableEdgeStepHere`), and a caret that comes there another
way goes into the paragraph it counts as being in (`caretOffTableSide`, at the key and when the selection is told). Before: an arrow press more at each edge, a letter typed there was drawn in a
line of its own until the answer, and Backspace right after it did not take it. Test: live `nested-end`.

A table that stands first in the first cell has no text beside it in its block: the step back from its first letter goes to the text before the whole table (`stepOverTableEdge` gives no paragraph, `stepBeside`), and the
step into it, where the browser stops before the whole table, goes to its first letter. Before, in the continuous view, Left did not move the caret there.
The same step from an empty paragraph that stands first, a table behind it: Chromium stops before the whole table, and a letter went into the empty paragraph. So a step back from a table's first place, or on from its last, is
always made here. Live: `nested-end` ("behind an empty paragraph").

## The caret beside a picture and the like (2026-12-28)

A picture in the line, a symbol, a note's mark, a content control, ... has a place but no letter in the text the offsets count (FastDocView NOTES.md, "The caret beside what counts no text"). The drawing marks each
(`fastDocViewPlaceMarks.ts`); `placesBefore(root, node, offset)` in notebookDomText.ts is the one function that says on which side a DOM place is: `places`, how many of those at that offset are before it (none told: nothing
stands there), `within`: between the letters a control shows, where nothing is typed. A `Place` (a `NotePlace`) carries the count; every edit with a place sends it for both ends (`sidesOfRange`), the letters drawn at
the key too (`typing.sides`); undo and redo bring it back from the service, in a note from the note's two texts (`placeAfterChange`). What draws nothing is never a second place that looks the same (`seenPlaces`).
What an action reads: nothing where the drawing holds no such mark; else the caret's paragraph, in a table its own cell paragraph (`scopeOf`; the letters read are counted in notebookDomText.test.ts: the same in 4 rows and in 400). Where only a place is known, its
paragraph is the one with as many marks of the table's text before it (`paragraphsAt`; the browser counts the elements: 2.5 ms in 15,000 cells, 16 with the header rows a page repeats). **Not so yet**: `domOffset`, `domText` and
`domPosition` read the whole table (24 to 30 ms in 15,000 cells, as before there were counts), so a key there waits for that. A word's move or delete reads the paragraph, in a table its neighbours too, with a letter for each thing (`thingsNear`,
`TextWithThings`). A change told to other windows and to the letters that wait has the counts too (`madeAs`, `changeIn`, `replacedBy`), so a caret there stays on its side. An undo or a redo tells its change as well, the things it brings and
takes among it (`stepText`; FastDocView NOTES.md), so nothing waits for the drawing; an Enter, a join or a delete over paragraphs taken back too, and each cell of a table; only one at several places (`isTextUnknown`: a Replace All, rows that came or went) is found by the letters, once the row shows it (`settleChanges`). A row that shows the paragraph's letters may not show yet that a picture or a note's mark was put in or taken out: `undrawnRows` compares the count of marks too (`placeMarksIn`, `placeMarksDrawn`),
and a caret lands, or is read, by what the row will show. A row drawn again keeps the caret's side (FastDocViewBlock.vue).

| | The source | Here |
|---|---|---|
| One place on each side | LibreOffice: each is a character of the text (ndtxt.cxx `SwTextNode::InsertText`, CH_TXTATR); VS Code: one position per caret (cursorMoveOperations.ts `leftPosition` / `rightPosition`) | the same; `placeOverThing` steps over one, as Chromium's own arrow stops twice between two pictures that touch |
| Backspace, Delete | delete.cxx `SwWrtShell::DelLeft` / `DelRight`: one press takes it | the same ('deleteBeside' with the count). A note's mark takes its note with it. A control: nothing goes, nothing is told (sw::CalcBreaks: a control's one end alone is not deleted); LibreOffice's caret steps into it, here what is in one is not edited, so the caret stays |
| A box, a line or a note's mark at a line's end or start | a character like the others | Chromium has no caret place of its own there: its Home goes into the box, its End from before a box that ends the paragraph into the next one, and a letter typed before one that begins a paragraph goes into the paragraph before. So Home and End are put right (`moveToLineEnd`), and a letter goes where the caret stands, not to the browser's target range (`isTakenElsewhere`). A word an input method composes right there Chromium put in the neighbouring paragraph, or on the other side of a second box: it gets a text of its own at the caret while it is composed (`heldForWord`), in a note too. LibreOffice puts it at the cursor as any text (edtwin.cxx `SwEditWin::Command`, StartExtTextInput: `CreateExtTextInput`) |
| Ctrl+Backspace / Delete, Ctrl+arrows | swcrsr.cxx `GoNextWordWT` / `GoPrevWordWT` by the break iterator, the thing's character CH_TXTATR_BREAKWORD (thints.cxx `GetCharOfTextAttr`). Asked of LibreOffice 24.2: a picture is a word of its own, moves stop on both its sides; Ctrl+Backspace behind "picture, space" takes both | the same (`CharClass.Thing`). **Differs**: Ctrl+Delete before "space, picture" takes the space alone (VS Code's `deleteWordRight`, as before every word), LibreOffice both; one that no key takes is not taken with the space behind it either |
| One that draws nothing (an empty control, hidden text) | Asked: Delete steps into an empty control, then out, then takes the letter | one press takes the letter the user sees, the control stays (`deletedBeside`; the service: `DocxRangeContent.Beside`). An arrow passes it with the letter (`placeOverUndrawn`) |
| Alt+Enter | Chromium: nothing, beside a picture or not (editing_behavior.cc `kKeyboardCodeKeyPressEntries` has it with no Alt; measured) | the same |
| Enter | a paragraph, whatever stands beside | the same. Chromium gives Enter beside a part that is not typed in as a line break (insert_commands.cc `ExecuteInsertNewline`: `CanEditRichly` is asked of the caret's node): `pressedInputType` |
| A caret inside a range another view replaced | VS Code: the end of the new text | lands in the new text; behind the things at its end where an undo or a redo brings them (`things`), another edit does not tell how many it brings |

A press on a picture itself puts no caret in the text (Chromium's, the picture is not typed in; as it was). Live test: `caret-places`: every place among them in the body, a cell and a note, both views, and the saved file. In selected cells: a picture that is all a cell holds is taken with the cell, typed over and put back; the arrows and Shift with them go over a picture that ends a cell first and into the next cell then. The changes an edit over cells tells (`textChanges`) carry the counts, so that a caret beside a picture in another cell stays on its side. Back in the cell the selection was begun in, right at the place it was begun, that cell stays selected (LibreOffice crsrsh.cxx `SwCursorShell::UpdateCursor`: `HasMark() && m_pTableCursor`, the two places are not compared).

## Closing a tab while its .docx is being saved

| | VS Code (`editorGroupView.ts`, main, read 2026-12-27) | Here |
|---|---|---|
| One editor closed, its save running | `handleCloseConfirmation`: awaits `joinPendingSave()`, no limit of time, nothing drawn; asks then only if still dirty | `tabStore.ts` `waitsForSave`, then `guardPdfClose`; a split tab waits for both panes' saves |
| The editor left the group meanwhile | `contains(editor, strictEquals)`: nothing more | the tab gone, in another window, or showing something else: nothing more |
| Closed again meanwhile | each call awaits, one question (`mapEditorToPendingConfirmation`) | the second joins the first; a later close, also of more tabs, waits for the question that is up and goes on after its answer (`askedAbout`) |
| "Save" answered, and something typed while it saved, or it failed | `doHandleCloseConfirmation`: `return editor.isDirty()`, stays open, not asked again; Close All alone asks about what is left (`editorActions.ts` `AbstractCloseAllAction`) | the same (`tabStore.ts` `guardPdfClose`, `asksAgain`) |
| Several files unsaved | `abstractFileDialogService.ts` `showSaveConfirm`: Save All, Don't Save, Cancel; the first is the default (`dialogMainUtils.ts`) | the same (`WindowOverlays.vue`) |
| A save that takes long | `doSave` shows its progress after 3 s | nothing shows it: open, to be done |
| A short auto-save delay | `isSaving`: neither waits nor asks | AutoSave on: waits for the save that runs, and asks about what is in none |
| Several closed at once | `closeEditors`: `waitForSave` only for one; `handleCloseConfirmation` asks about each in turn before any closes, the first Cancel (or a save that left something) stops: all stay, those answered before are saved or reverted | the same (`tabStore.ts` `allAnswered`); the tab asked about is named, not switched to |
| Typed during the save | in the model at once: dirty | the editor holds it while the save runs: it is sent before the question (`useNotebookDocument.ts` `afterPendingSave`) |
| A key pressed just before | in the model at once: dirty | it may wait in the editor for its caret: counted as unsaved from the press on (`inputsWait`), and the close, the app's too, waits till it is given, then asks |
| The app quits (electron-browser/`workingCopyBackupTracker.ts`) | `onBeforeShutdownWithModified`: what AutoSave would save is saved, the rest asked about; `confirmBeforeShutdown`: "Save" that left something keeps the app open | `unsavedQuitGuard.ts` `mayQuit`: the same. No quit without a question (hot exit) |
| The app's X again meanwhile | electron-main/`lifecycleMainService.ts` `unload`: one unload at a time, a second press gets its promise | one quit, from the first press to the last save. A replace that runs, and a tab's question that is up, come first; the quit goes on after any answer, or when the question goes by itself (`dialog.contribution.ts` `processDialogs`: one dialog after the other), and saves that run are waited for before the question, as at a tab's close |
| The quit's saves take long | `withProgressAndCancellation`: after 800 ms a dialog with Cancel, which stops the waiting, not the save; then asked about what is unsaved. "Don't Save" the same, and the app closes | the same (`waitedFor`, `bookViewStore.longWait`). Beside a file whose save asks something itself: a strip at the window's foot, as there the status bar |
| What "Save" saves | `AbstractCloseAllAction`: the editors the question named; `editorService.ts` `save`: those with a file side by side, those that ask for a place one after the other, till one is cancelled | the same (`bookViewStore.ts` `saveFiles`): a tab's PDF alone when only it was named, not a .docx held behind it |
| Saved again while a save runs | `textFileEditorModel.ts` `doSave`: the same version joins it, a newer one is saved after it | `oneSaveAtATime.ts` (PDF, organizer); a .docx: its edit queue |

Unsaved is: edits the service told of, edits it has not answered yet, and letters the editor still holds. The letters are counted; a save or a flush
marks them sent, else a timer a second after the last one, never while a save or an edit is in the way or an IME holds a word.

A drag over a row drawn again meanwhile (right after an undo) keeps its start, and the mouse has its moving end (`useFastDocViewEditor.ts` `dragMoved`,
`readUntoldSelection`; VS Code `mouseHandler.ts` `MouseDownOperation`). Open: after a double or triple click such a drag keeps the first word or
paragraph at its first move only, then goes on by letters (VS Code keeps the whole first range and moves by words: `cursorMoveCommands.ts` `moveTo`, `cursorCommon.ts`
`_computeSelection`). Chromium forgets the unit once a selection is put by script, so every later move of the mouse would have to be put again by us.

A file opened again while its close still runs (`textFileEditorModelManager.ts`, main, read 2026-12-27): VS Code's `resolve` waits for a pending
resolve, and `doResolve` disposes a model whose first resolve failed, so the next one starts anew. Here the notebook of a file stays in its registry
until the close is over, and the view that opens it waits its turn in the edit queue (`attach`). Whatever leaves nothing open (the edits given up, an
opening that failed) must leave `located` false, or that view takes the file for a notebook not made yet and stays blank.

## Replace and Replace All: what the user notices, and where it comes from

Read 2026-12-27: VS Code main (`findModel.ts`, `findController.ts`, `editorGroupView.ts`, `terminalEditorInput.ts`, `textFileEditorModel.ts`), LibreOffice master (`viewsrch.cxx`, `swcrsr.cxx`, `findtxt.cxx`).
The expressions and new texts (`replacePattern.ts`, `textModelSearch.ts`): FastDocView's NOTES.md.

| What the user notices | Source | Here |
|---|---|---|
| A replace always finishes; what is pressed meanwhile (closing the bar or the tab, another tab, quitting) comes after it | VS Code `replaceAll` -> `_largeReplaceAll` / `_regularReplaceAll`: in one go on the window's thread. LibreOffice `SvxSearchCmd::REPLACE_ALL`: under `SwWait` | the same: `useVsCodeFind.ts` `runningReplace`, `bookViewStore.ts` `afterReplaces`, `FastDocViewPage.vue` `waitsForReplace`. Not waited for: a new tab, the tab moved to another window, the edit switch. The page goes at once there, and a replace already sent is made all the same, as the document's edit. The bar closed right after a single Replace may close before the next match is selected; VS Code selects it first |
| It begins at once, without the count of the matches | VS Code: the same | the same for what the service finds and replaces in one step. A single Replace, a new text with a line end, and an expression only the page reads wait for the search; when their page goes first they are not made, and the user is told |
| Text typed in the find box meanwhile | VS Code: looked for after the replace | the same, for a replace at work. One still waiting for the count of the matches is not made of the new text; the user is told that nothing was replaced |
| A close, or leaving the page, that waited a second: "Replace is still running. Do you want to stop it?" | none has the case: one without an end holds both apps up for good. The nearest: VS Code asks before it closes a terminal with work in it (`confirm`: "Do you want to terminate running processes?") | OUR CHOICE. Over by itself meanwhile: the question goes, the close goes on. Enter answers Cancel, as in our unsaved question; VS Code's answers Terminate |
| "Replacing... (Esc to stop)" after a second, and Escape stops it, nothing changed, told by a message | VS Code: no way out. LibreOffice: none by a key; after 60,000 replacements, not after a time, it asks (`swcrsr.cxx` `lcl_FindSelection` -> `viscrs.cxx` `SwShellCursor::MaxReplaceArived`): Yes goes on and throws the undo history away, else it ends there, and what was replaced up to there stays, as one undo step (`findtxt.cxx` `EndUndo`). Word: not checked | OUR CHOICE, for one without an end. Before that second Escape closes the bar after the replace, as in VS Code |
| A save (Ctrl+S) held up by a replace for a second: "The save waits for Replace to finish" | VS Code: cannot happen; it tells of a slow save after 3 s (`doSave`) | OUR CHOICE |
| "Searching..." after a second; the matches shown until then are of the search before | VS Code: the window stands still meanwhile | OUR CHOICE |
| A slow find ends when something else is looked for or the bar is closed, and gives way to an edit | VS Code: the next key is handled after it | OUR CHOICE: nothing the user made is lost by it |
| Groups, `$1`, case kept, whole word, `^` and `$` at paragraphs | VS Code `replacePattern.ts`, `textModelSearch.ts` | the same; the differences are in FastDocView's NOTES.md (expressions) |
| Matches in locked content controls are left, their number told | Word's data: a locked control is not edited | FastDocView's NOTES.md |
| One undo takes a Replace All back, however many it made | VS Code: the same. LibreOffice: up to 60,000 replacements | VS Code's |
| The page loaded again (F5, another workspace) while a replace runs | VS Code: handled after it | the browser's own question ("leave the page?"), as with unsaved edits |

Every way out of the page while a replace runs (VS Code: each comes after it, for the window stands still):

| Way out | What becomes of the replace |
|---|---|
| The tab or its second pane closed, all tabs, a window, "close page" | waited for, asked about after a second (`tabStore.ts` `closeTab`, `closeSplitPane`, `guardPdfClose`) |
| Another tab, Back or Forward, another page or file in the tab, another hit in the same file | the same (`switchTab`, `guardPdfLeave`, `applyTabPatch`) |
| The app closed | the same, then what is unsaved is asked about (`unsavedQuitGuard.ts`) |
| A new tab (Ctrl+T, a book opened in one), the tab moved to another window, the edit switch | not waited for. Sent already: made; shown again meanwhile, the page asks after a second. Not sent yet: not made, and the user is told |
| The page loaded again (F5), another workspace | the browser's own question (`App.vue` beforeunload); left all the same, one not over is lost with the page's queue or finished by the service |
| The service gone meanwhile | the file is opened again with the edits of its journal (`useNotebookDocument.ts` `onOpenCopy`); the replace, given for the text before, is not made on it (`useFastDocViewEditor.ts` `isForText`), and the user is told that the text changed. Read in the code, not tested |

## Headers and footers in the Pages view (2026-12-28)

A header (footer) is typed in where its page draws it, in the field notes are typed in (FastDocViewInlineNoteEditor.vue), over the page it was pressed on;
the other pages follow. The library's part: FastDocView NOTES.md "The text of headers and footers edited", "Headers and footers on and off", and the pages' room.
Read in LibreOffice 9360d142:

| | LibreOffice | Here |
|---|---|---|
| Enter | edtwin.cxx `SwEditWin::MouseButtonDown`: one press above or below a page's text (`IsInHeaderFooter`) | one click: `pressOnMargin` in FastDocViewPage.vue, the only place that says it (Word's is a double click) |
| A press where the page has none | shows the control, a second one hides it; nothing while a header (footer) of that kind is typed in; an empty footer's first press leaves the caret (tdf#84929), a header's does not | the same |
| The control | paintfrm.cxx `SwPageFrame::PaintDecorators`, FrameControlsManager.cxx, HeaderFooterWin.cxx: dashed line and name on every page in view; "+" or a menu | FastDocViewHeaderControls.vue. The menu has not the page style's and the border's dialogs; its fields are disabled while no header is typed in |
| What is dimmed | nothing | nothing |
| Leave | `SwEditWin::KeyInput`, Esc: `SttPg` out of a header, `EndPg` out of a footer | `toPageEdge` / `pageTextEdge` |
| To Header / To Footer | txtcrsr.cxx `FN_TO_HEADER`, `FN_TO_FOOTER`: out again when in one, the page's first (last) line when it has none; Ctrl+PageUp / PageDown | `goToStory`, `doc.header.toHeader` / `toFooter`: **no default key**, those are the app's tabs; the user can set one |
| Put on | wrtsh1.cxx `ChangeHeaderOrFooter`: typed in at once | `switchHeaders`, on the page it was put on from |
| Taken out | the same function: asks once, the header typed in left first, the view stays | the same; "in all sections" always asks |
| Undo | SwUndoPageDesc.cxx: the header is left, the text's cursor stays; a header's text: the cursor goes to it (unins.cxx) | `headersUndone` (`keepsCaret`), at the place the step names (`storySelection`), open or not. A note's undo still finds it by what changed |
| Page Up / Page Down | viewport.cxx `SwView::PageDownCursor` -> move.cxx `SwWrtShell::PushCursor` -> trvlfrm.cxx `SwRootFrame::GetNextPrevContentPos`: into the body's text, a window's height on; with Shift nothing is selected from a header into the text (crsrsh.cxx `SetCursor`), the pages scroll alone | `pageFromStory`, `pageMoveHere`'s `left`. Not here: the key back right after returns to the header there (`PopCursor`); our text has no such stack |

Ours, or Word's: the "Header & Footer" ribbon tab; Link to Previous (a page style in LibreOffice has no such link); "Go to footer" puts one on where there is none.
Differences left: entered on the click, not the press (as notes are), so a drag does not select from its first press; a page without any text gives its section by the
first block in view.

An object anchored in a header is not chosen from the text: the pages' headers take no presses while the document is edited (`fast-doc-view-pages--typed`).

**What it costs.** A letter: the field alone, then one edit of one part and the pages in view that show it (`{ kind: 'headers', stories }`); no page is laid out
while its height stays. A header put on or taken out: the sections, the headers the service tells as changed or a section shows for the first time (`stories`, `othersShown`), and the pages whose room changes (LibreOffice: `SwHeadFootFrame::GrowFrame`, page by page).
The controls: the pages in view, when something moved (useWhenPlacesMove).

A key pressed before the frame that puts the caret where the click was: the caret is put there first, then the key acts (`caretToStart`). It came after the key
before, and took a Ctrl+A back; notes too.

Live test: `header-footer` (e2e-hosted/header-footer-scenario.mjs), on Windows notebook-live.yml, on Linux run-linux-rig.mjs. It ends in a second window
(typed in, undone, Page Down), and sets a letter typed in a header beside Monaco's of the same run (monaco-held-enter.mjs `typed`), judged on Windows only.

## Selecting table cells (2026-12-28)

`fastDocViewTableGrid.ts`, `useFastDocViewCellSelection.ts`; the rules, LibreOffice's function for each and every difference: FastDocView NOTES.md, "Selecting table cells". The DOM selection's two ends are the state,
nothing else is kept but the first cell once others were selected. Work of a key or a drag step: the rows that come, go or hold an end (2 to 3, the same on 20 and on 20,000 rows). Live scenario: `cell-selection`.
Edits over cells: a selection moved backwards is marked on its start (`Place.isPoint`) and sent as `pointIsStart` with `ofSelection` (`ofSelected`), for text in the body too: an undo then selects it the same way
round (VS Code: the cursor state before the edit, direction and all; LibreOffice's undo always selects forwards in the body, `SwUndRng::SetPaM`). The caret after an edit over cells is the service's
(`isOfCells`, `caretOverCells`), at a save or a close too (`typeClosingKeys`). The page never draws such an edit itself (`typeInPage`: "over cells"; `structureInPage`: paragraphs only).
Copy, cut and paste of cells (`useFastDocViewClipboard.ts`, `pasteTableOf`, `pasteCells`): several cells, or one selected as a cell (`Place.isCell`), are always the service's copy, not the browser's; a cut says `isCut`, over a
whole table the table goes. A clipboard that begins with a table is sent as one where a table is ('pasteTable'), as lines and paragraphs elsewhere. Our own two lines for the user: cells left out, only the table pasted.
Another paste option goes over the places the first paste was put over, as the undo leaves the text (`pasteContent` `at`): before, a paste over a selection left the old text beside the new.
The letters after the first are an undo step of their own, as in LibreOffice (its replace is a list action, which docundo.cxx `GetLastUndo` does not give to group with). Open: every change of any selection in a table reads the whole table's text several times (`placeOf`), 1.5 to 5.6 s on 20,000 rows, cells selected or not.
