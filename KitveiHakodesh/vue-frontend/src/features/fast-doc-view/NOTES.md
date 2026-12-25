# FastDocView page: design notes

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
| The rows shown, the file changed since their ask began | viewportSemanticTokens.ts `onDidChangeModelContent`: `_cancelAll`, `_tokenizeViewportNow` asks for the whole visible ranges again | `askFor` (`isChangedSince`): from the first old row to the last in one request | Asked for one by one, a reply read after the next Enter lacks a row of the window; the round for it leaves the others old, and each two Enters add a piece. Live, 60 Enters with the end in a second window: 873 requests, up to 32 at once, every second row (run 51697616565) |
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
changed), so a second window further down reads its window again on each Enter (the blocks before the Enter it keeps: useNotebookDocument.ts
`applyEdit` no longer has the other views drawn whole from the file for it). Ending that needs the service to tell which
blocks a change renumbers.

The Pages view pays more for the same rule: its own cache drops every block after an Enter too (pagedBlockCache.ts `splice`, the count
changed), so each Enter reads the pages laid out again - up to the last one shown - and one pass more, asked for ahead
(pagedLayout.ts `measurePass`) and dropped by the next Enter. Measured (live 51691375439): 920 requests for 60 presses, 8 a press at
first, 16 once more pages are shown; one window of the continuous view: 4. It was so before this work. It ends with the list numbers:
both caches keep and shift what no list renumbers, and the pass ahead is asked for only while the edit has pages left to replace.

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

LibreOffice, for the caret in view: crsrsh.cxx `SwCursorShell::UpdateCursor` -> `MakeSelVisible` makes the cursor's own rectangle visible (`MakeVisible(m_aCharRect)`): `revealCaret`.
The Pages view: its rows are pages; what they keep is in FastDocView's NOTES.md ("An edit keeps the page rows after it").
Work of an Enter: the mounted rows. Two things still grow with the document: the Pages view walks its page list (`PagedRows.publish`, `renumber`), and
the blocks after an Enter are still marked stale, so the rows shown are read again (above).
