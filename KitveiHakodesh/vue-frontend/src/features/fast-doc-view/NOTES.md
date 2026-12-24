# FastDocView page: design notes

## One fetch at a time (useFastDocViewDocument.ts, 2026-12-25)

What went wrong: with Enter held, each fetch an edit overtook was thrown away and asked twice. `staleFetch` bumped
`refetchVersion`, so the scroller asked for its window again (WindowedScroller.vue `watch(rowSourceVersion)` -> `refreshRows`
-> `ensureRows`), and `ensureBlocks` asked again itself. An overtaken fetch still running was not counted as running
(`span.epoch === contentEpoch`), so neither ask waited for it. The service answers one call at a time a document: the edits
waited behind the fetches, came back late, and each made every fetch then out stale again. A simulated service (fetch 40 ms,
edit 3 ms, 60 Enters 33 ms apart, window of 87): 5,419 asks, the last Enter in the file 148 s after the key was let go; now 47
(the read-ahead after it among them) and 1 ms. Simulated, not a live measurement.

VS Code read 2026-12-25, commit 318fc67206a84e1fa2851e8ae97cb1fbc40890c9: src/vs/editor/contrib/semanticTokens/browser
(documentSemanticTokens.ts: one request for the document; viewportSemanticTokens.ts: requests for the ranges on screen, ours is
nearer to that) and src/vs/editor/browser/view/viewLayer.ts.

| Step | VS Code | Ours | Difference and reason |
| --- | --- | --- | --- |
| Content changed, a request running | documentSemanticTokens.ts `ModelSemanticColoring._fetchDocumentSemanticTokensNow`: "there is already a request running, let it finish", returns. viewportSemanticTokens.ts `onDidChangeModelContent`: `_cancelAll()`, and asks again after a debounce | as the first: `askFor` / `whatIsMissing` wait for a running fetch that covers a block, also when an edit overtook it | The windowed one cancels; ours does not, as a block call has no cancel in the service: it runs to its end whatever we do, and a second ask waits behind it (one call at a time a document). What the edit did not reach of its reply is used |
| Changes meanwhile | `_fetchDocumentSemanticTokensNow`: `onDidChangeContent` pushes to `pendingChanges` | `noteChanged` -> `ChangesMeanwhile` of each running fetch | Ours keeps the first renumbered block and the blocks touched, not every change: enough to know what still holds |
| The reply | `_setDocumentSemanticTokens`: the tokens are moved through `pendingChanges` (sparseMultilineTokens.ts `applyEdit`) and kept. `_requestRange`: all dropped on another `getVersionId()` | `fetchRequest`: every block no change reached is kept; the others stay stale (still drawn) or missing | Blocks after an Enter are not moved: their request is made from a known text version, our reply does not say whether the service read it before or after the edit, so a move could count twice. Where it is known they are moved (`fetchInOrder`, below) |
| Asked again | `rescheduleIfNeeded`: once, if anything changed meanwhile | the next round of `bringWindow`: once, only the blocks a change reached | Theirs covers the document |
| When | `RunOnceScheduler`, languageFeatureDebounce.ts: 300-2000 ms (100-500 for the viewport) | what is on screen: as soon as the reply is back | Colors may come late, text may not. The round trip spaces the asks |
| An edit drawn here, not in the file yet | none: the model is in the process | A block with nothing to show (a jump, a scroll) is read in the edit queue (`fetchInOrder`, the owner's `inEditOrder`): no edit is made while it runs, so the edits the file holds are those told by then, and the others (`draws`) give each block's number there and here (`inFile`, `inView`). A block still shown waits for `drawsInFile` | Asked outside the queue, "the view's number less the edits not told" is not exact: one may be made before the read and told after it, and the reply has no version. A block shown would be old again with the next of those edits; meanwhile it shows its drawing, moved with the Enters (only list, note and field numbers can be old) |
| Beyond the screen | viewportSemanticTokens.ts `_tokenizeViewportNow`: `getVisibleRangesPlusViewportAboveBelow`, scheduled again by each scroll and each change (100 ms and up) | `readAhead`: after a scroll at once, in its direction; after a change both sides, once the edits rest for 100 ms (`readAheadAfterEdits`). A row scrolled to whose drawing is old is mounted with it (`ensureBlocks` resolves) and read again meanwhile | Not lengthened by how long the provider takes: it starts only when the window's own ask is back |
| Failure | the error handler asks again only if something changed | the error is shown once, `retryRead` or the next ask fetches. A failed edit whose drawing again fails too (`drawingAgainFailed`): nothing waits for that edit any more, the retry draws again | The reader sees missing text, not missing colors |

Work: an ask costs the blocks in the window that changed (at most 100 a call); the window is asked for at most once an edit made, and
one fetch of a place runs, whatever the document's size. The unit test makes the same count at 1,000 and 50,000 paragraphs.

A held Enter often ends with one ask in all: while the service is behind, some Enter is always outstanding, so the rows shown wait
(they show the drawn halves and the moved rows, which is the text), and are read once when the last one is in the file.

`readBlocks` (the Pages view, single blocks for the editor): its caller counts the blocks by its own numbering, so an edit that
reaches them ends it at once (`FastDocViewStaleFetchError`) and the Pages layout measures again (pagedLayout.ts
`planBlocksChanged`, at most 25 tries). Blocks past an Enter not in the file are not asked for (that reply was thrown away each
time): it waits for the file. It never returns an old drawing: a block the editor holds is read from the file.

Limit: another holder's change of the block count while this view's own Enters are outstanding (`drawsUnmapped`): a jump past
it waits until those are in the file.

Not changed here: an Enter in one view still marks every cached block after it stale (`markStaleFrom`: list numbers may have
changed), so a second window further down reads its window again on each Enter. Ending that needs the service to tell which
blocks a change renumbers.

Key to paint is another matter: an Enter draws every row below it again, as rows are keyed by their index (WindowedScroller.vue
`renderedGroups`, key `r${index}`; nobody calls `replaceRows` for an Enter), so each is given its neighbour's HTML. VS Code keeps
those lines and their DOM nodes and moves only their number (viewLayer.ts `RenderedLinesCollection.onLinesInserted`, told by
viewModelImpl.ts `onDidChangeContentOrInjectedText`).
