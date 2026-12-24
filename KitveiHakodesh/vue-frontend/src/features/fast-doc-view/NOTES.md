# FastDocView page: design notes

## One fetch at a time (useFastDocViewDocument.ts, 2026-12-25)

What went wrong: with Enter held, each fetch an edit overtook was thrown away and asked twice. `staleFetch` bumped
`refetchVersion`, so the scroller asked for its window again (WindowedScroller.vue `watch(rowSourceVersion)` -> `refreshRows`
-> `ensureRows`), and `ensureBlocks` asked again itself. An overtaken fetch still running was not counted as running
(`span.epoch === contentEpoch`), so neither ask waited for it. The service answers one call at a time a document: the edits
waited behind the fetches, came back late, and each made every fetch then out stale again. A simulated service (fetch 40 ms,
edit 3 ms, 60 Enters 33 ms apart, window of 87): 5,419 asks, the last Enter in the file 148 s after the key was let go; now 46
and 0 s. Simulated, not a live measurement.

VS Code read 2026-12-25 (main; commit not recorded), src/vs/editor/contrib/semanticTokens/browser:

| Step | VS Code | Ours | Difference and reason |
| --- | --- | --- | --- |
| Content changed, a request running | documentSemanticTokens.ts `ModelSemanticColoring._fetchDocumentSemanticTokensNow`: "there is already a request running, let it finish", returns | `acquire` / `whatIsMissing`: blocks a running fetch covers are waited for, also when an edit overtook it | Theirs is one request a document, ours one a place: we fetch windows. Another place (a jump) is asked for at once. viewportSemanticTokens.ts `_requestRange` also runs a request a range |
| Changes meanwhile | same function: `onDidChangeContent` pushes to `pendingChanges` | `noteChanged` -> `ChangesMeanwhile` of each running fetch | Ours keeps the first renumbered block and the blocks touched, not every change: enough to know what still holds |
| The reply | `_setDocumentSemanticTokens`: the tokens are moved through `pendingChanges` (sparseMultilineTokens.ts `applyEdit`) and kept | `fetchRequest`: every block no change reached is kept; the others stay stale (still drawn) or missing | Blocks after an Enter are not moved, they are asked again: the request there is made from a known text version, our reply does not say whether the service read it before or after the edit, so a move could count twice. viewportSemanticTokens.ts `_requestRange` drops the whole reply on another version |
| Asked again | `rescheduleIfNeeded`: once, if anything changed meanwhile | `acquire`'s next round: once, only the blocks a change reached | Theirs covers the document |
| When | `RunOnceScheduler`, languageFeatureDebounce.ts: 300-2000 ms (100-500 for the viewport) | as soon as the reply is back | Colors may come late, text may not. No timer of ours to tune: the round trip spaces the asks |
| An edit not in the file yet | none: the model is in the process | `drawsInFile`: the scroller's asks for blocks from the first one drawn here (`drawnFrom`) on wait for it | The file would answer by the old numbers; such an ask was made before, and refused, so a jump right after an Enter was lost |
| Failure | the error handler asks again only if something changed | the error is the caller's: told once, `retryRead` or the next ask fetches | The reader sees missing text, not missing colors |
| The place left | viewportSemanticTokens.ts `_cancelAll` | goes on to its first reply no edit reached | A block call has no cancel in the service |
| Beyond the screen | viewportSemanticTokens.ts `getVisibleRangesPlusViewportAboveBelow`, again after each change | `readAhead` only when the asked window is another one than the last | 100 blocks off screen were read again on each Enter |

Work: an ask costs the blocks in the window that changed (at most 100 a call); asks are at most one a change and one running a
place, whatever the document's size. The unit test makes the same count at 1,000 and 50,000 paragraphs.

`readBlocks` (the Pages view, single blocks for the editor) waits for a running fetch too, but does not go on by itself: its
caller counts the blocks by its own numbering, so an edit that reached them is told (`FastDocViewStaleFetchError`) and
the Pages layout measures again (pagedLayout.ts `planBlocksChanged`, at most 25 tries).

Not changed here: an Enter in one view still marks every cached block after it stale (`markStaleFrom`: list numbers may have
changed), so a second window further down reads its window again on each Enter. Ending that needs the service to tell which
blocks a change renumbers.
