# Big paste as fast as Monaco's: research and design (2026-12-22)

Read-only research. No product code changed, nothing built, no CI started.

Sources read (all by commit; no access was refused):
- FastDocView `origin/wip/replace-speed-2` eb92ae39 (below: **FDV**); differences on `origin/pages-layout-rebased` 015ae85a.
- App `origin/master` 6b2a599a7 (`KitveiHakodesh/...`; "fdv/" = `vue-frontend/src/features/fast-doc-view/`).
- vue-windowed-scroller 83f45910 (the app's pin).
- VS Code main 1c91914a, `src/vs/editor` (**VSC**). LibreOffice core 032b9383, `sw/source` (**LO**).

N = blocks in the document, P = pasted paragraphs, S = pasted bytes, Pg = pasted pages.
"Inferred" = follows from the code read, not run. "Not checked" = not opened or not measured.

## 0. Answer

The service's edit is not the main problem. The page is: it waits for the whole edit, then (Pages view) lays out up to
41 passes before it draws anything, and undo / redo of a paste is announced as "the whole document changed".
VS Code makes one local edit and draws one viewport. The design does the same: every edit (undo and redo too) answers
with its splice and the blocks around the caret, and Pages view lays out the caret's pages first and leaves the rest of
the paste as a gap. (LibreOffice lays out the whole paste before the caret shows and never shows estimated pages; the gap is ours, see "Decisions from LibreOffice's source".)

## 1. Numbers that exist

There is NO measurement of a paste in the app, and none of a paste in Monaco. The first commit must add one.

**Service only** (FastDocView run 51035119352, `docx-package-save.yml`, head 3d09ce38 on pages-layout-rebased; the
50,000-paragraph stress test, `FastDocView.Tests/DocxEditStressTest.cs:276-287`; one run, one sample each):

| Step | ms | of it: whole rescan |
|---|---|---|
| plain paste, 10k lines (~1 MB) | 101 | 0 (local index update 7.6) |
| undo it | 11 | 0 |
| plain paste, 100k lines (~10 MB) | 333 | 40 |
| undo it | 17 | 17 |
| rich paste, 10k paragraphs (~1 MB) | 166 | 23 |
| rich paste, 100k paragraphs (~10 MB) | 993 | 111 |
| undo it | 14 | 14 |

A 10 MB plain paste allocated 131.7 MB and kept 17.3 MB (same log). So the whole rescan is a small part of a big paste, though
it is nearly all of the undo. No page work, transport or layout is in these numbers.

**The app against Monaco, Replace All only** (notebook-live run 50697812445): ours shown 511 / 522 / 731 ms, Monaco
582 / 572 / 572. This says nothing about paste.

## 2. Our path today

### 2.1 Ctrl+V to the service

| # | Step | Where | Cost, and what is held |
|---|---|---|---|
| 1 | `paste` event: reads html AND plain text | fdv/useFastDocViewClipboard.ts, `useEventListener(host,'paste')` | O(S); both strings whole |
| 2 | Keeps them for the options button | same file, `lastPaste` | whole clipboard held until the caret moves or a key; to be removed (decision 2) |
| 3 | Html parsed and walked | `buildPaste` -> `DOMParser.parseFromString` -> `htmlToPasteParagraphs` (fastDocViewPasteHtml.ts) | O(html), one synchronous block on the key's own frame; DOM + paragraph objects + lines, all whole. `lookOf` builds new RegExps per element style |
| 4 | Plain text split | `plainLines` | O(S), an array of P strings |
| 5 | Edit made | fdv/useFastDocViewEditor.ts `pasteContent`, `replaceLines` | rich text is sent TWICE (`lines` and `paragraphs`); the service then recomputes `lines` itself (FastDocViewOpenDocuments.Editing.cs, case "replace") |
| 6 | Encoded | webview-host/serviceClient.ts:179-183 | `transformKeys` deep copy, msgpack of the args, msgpack of the envelope, `.slice()`: four whole copies, synchronous; `console.debug` gets the whole args (:276) |
| 7 | Relay | KitveiHakodeshLib/Bridge/ServiceRpcRelay.cs, `ReadAll(request.Content)` then one pipe frame | whole body in memory; `OnWebResourceRequested` runs on the host's UI thread (its own comment) |
| 8 | Limit | `MaxFrameBytes` 64 MB (Ipc/FrameProtocol.cs:17), `MaxBodyBytes` 64 MB (Http/HttpProtocol.cs:23) | the double text halves what fits; what the user sees past the limit: not checked |

### 2.2 The model edit (service)

| # | Step | Where (FDV `FastDocView/Docx/`) | Cost, and what is held |
|---|---|---|---|
| 9 | Lock | DocxWindowedDocument.Editing.cs `ApplyParagraphEdit` | `_readLock` held for the whole paste, journal included: every block fetch waits |
| 10 | Selection read | `ReplaceRangeLocked` | EVERY selected paragraph's XML into a `List<string>`: a paste over select-all holds the whole document's text |
| 11 | New paragraphs | `DocxParagraphEditor.ReplaceRange`, `FormatPastedParagraphsLocked` | O(S), all new paragraphs in a second `List<string>`, only then encoded a chunk at a time into `DocxPieceRunBuilder` |
| 12 | Splice | `SpliceRunLocked` -> `DocxLiveBody.ReplaceRun` | piece references; undo holds no copy of the text. Good, the same idea as LO's |
| 13 | Index | `IndexAfterSpliceOrTakeBackLocked`; `IsWorthLocal` | local while removed + inserted < half the body, else `ReindexLiveLocked`, O(body) |
| 14 | Journal | `JournalOrTakeBack` -> DocxEditJournal.cs `Encode` (MemoryStream, ToArray), `WriteRecord` (another copy) | the whole paste as ONE record. The reader refuses a record over 64 MB (`TryReadRecordBytes`); `AppendChange` / `WriteRecord` do not check when writing. The transport limit mostly hides this today; it becomes reachable if pastes are sent in parts |
| 15 | Answer | FastDocViewOpenDocuments.Editing.cs, `FastDocViewEditResult` | BlockCount, CaretBlock, no blocks. A paste gets no `[edit-timing]` line (only replacePlain, replaceEach, undo, redo) |

### 2.3 Back to paint

| # | Step | Where | Cost |
|---|---|---|---|
| 16 | Views told | notebooks/useNotebookDocument.ts `noteContentChanged` | the paste itself is told as a local splice (first, oldLast, newLast). Good |
| 17 | Block cache | fastDocViewBlockCache.ts `splice` | bounded by the cache, not by the range. Good |
| 18 | Blocks fetched | useFastDocViewDocument.ts `fetchSpan` | first drawing needs a SECOND round trip |
| 19 | Caret | useFastDocViewEditor.ts `runNow` -> `textOfCaretBlock`, `placeCaretWhenDrawn` | a further round trip, then a wait of up to 60 frames |
| 20 | Outline | useFastDocViewDocument.ts `loadOutlineSoon` -> `loadOutline` | 500 ms later: ALL headings and ALL weights again, O(N) |

**Flow view.** `WindowedScroller.revealIndex` -> `scrollToIndex` mounts only a window around the caret. Its scrollbar
rebuilds prefix sums, O(N) (useWindowedScrollerBarMapping.ts `rebuildPrefixSums`). So Flow's cost is steps 1-19, not layout.

**Pages view.** Three more costs:
1. **Up to 41 passes before the first drawing.** pagedLayout.ts `isEditReplaced` returns false until the edit's last block
   is on a page ("the caret goes there after a paste"). `planBlocksChanged` therefore repeats up to `MAX_MORE_EDIT_PASSES`
   = 40 more passes (:55), and only the callback applied afterwards changes the pages. Its aim-at-one-page shortcut does
   not apply before the end of the paste. pagedView.ts `layOutBlocks` also moves `shownEnd` past the paste. A paste longer
   than those passes can hold is cut off there anyway, so the caret's page is not even among the pages laid out (inferred).
2. **The caret is blocked meanwhile.** useFastDocViewPagedEditing.ts `blockElement` returns null for every block from the
   edit on until that layout is done, while `placeCaretWhenDrawn` gives up after 60 frames.
3. **Poor size estimate.** FastDocViewPagedView.vue `renumber` gives every pasted block the weight of the block pasted
   into, until the next refresh. After a paste into an empty paragraph, the estimated pages are wrong.

### 2.4 Undo and redo of a paste

- FDV `UndoOrRedoBlocksLocked` works on pieces and is local when the paste was. A paste that needed a rescan never got
  `MarkLastBlocks` (called at :2185 only when the local update succeeded), so its undo and redo rescan too.
- No range is told for a step that changes the block count (`_undoRedoChangedBlocks` = `splice.ChangedBlocks`, null here).
- useNotebookDocument.ts `undoneInPlace` needs an unchanged block count, so the change goes out as `{kind:'all'}`.
- useFastDocViewDocument.ts `followContentChange` 'all': every cached block stale, then `blocksChanged(0, countBefore-1, count-1)`.
- Pages view then lays out from block 0 towards the shown page, again up to 41 passes, and drops all old pages.
  A deep page is slow or not reached (inferred).
- Redo returns `splice.CaretBlock` (DocxLiveBody.cs `Redo`), the paste's FIRST block. VS Code restores the cursor state from
  after the edit, the paste's end. A visible difference, to fix here.

### 2.5 Saved docx

`SaveLiveLocked` streams the body through the pieces (`DocxPieceTreeStream`), never flattened: no paste-specific cost there.
Pasted lists go into numbering.xml in `AddPastedListsLocked` and styles in `StylesPartWithAddedStylesLocked`; each reads that
one part whole. The page's paste drops images and links and turns tables into tab-joined paragraphs (fastDocViewPasteHtml.ts).

## 3. The real sources

### 3.1 VS Code

1. `nativeEditContext.ts:167` paste listener; `ClipboardEventUtils.getTextData` reads text/plain only. Html goes only to
   async, cancellable paste providers (`copyPasteController.ts` `doPasteInline`).
2. `cursor.ts:609 paste` -> `_executeEditOperation:354` (an undo stop on each side) -> `PasteOperation._simplePaste`: ONE
   `ReplaceCommand` with the whole string.
3. `textModel._doApplyEdits:1503` -> `pieceTreeBase.insert:851` / `createNewPieces:1166` (65,535-character chunks). The
   event is a RANGE and a count, no text (`ModelRawLinesInserted`).
4. `viewModelImpl.onDidChangeContentOrInjectedText:322` computes line breaks for every inserted line, synchronously: O(S).
   A model too large when created uses identity lines instead (`viewModelImpl.ts:94`; 20 MB / 300K lines, `textModel.ts`).
5. `viewLayer.ts` `RenderedLinesCollection.onLinesInserted` drops lines pushed out; `ViewLayerRenderer.render` draws the
   viewport only, in the next animation frame (`view.ts:707`). The caret is revealed at the paste's END.
6. Undo / redo (`textModel._applyUndo:1441`, `_applyRedo:1453`) go through the same `_doApplyEdits`, so the same local
   events. Never "all".
7. Tokenizing is idle work in slices that yield (`textModelTokens.ts:447-540`).

VS Code does hold the whole paste, several times, for a moment. Its speed is one in-memory edit plus one viewport drawn.

### 3.2 LibreOffice

1. `swdtflvr.cxx` `SwTransferable::PasteData:1721`: deleting the selection and the paste share one action and undo bracket.
2. `PasteFileContent:2199` -> a streaming reader: `parasc.cxx SwASCIIParser::ReadChars:260` (blocks of ASC_BUFFLEN),
   `swhtml.cxx SwHTMLParser::NextToken:1039` (tokens, no DOM).
3. Undo is a node range (`untblk.cxx SwUndoInserts::SetInsertRange:118`); undoing MOVES the nodes (`MoveToUndoNds`), no copy.
4. `frmtool.cxx MakeFrames:2100`: for more than 120 nodes the following content is moved to a next page and `InsertCnt_:1527`
   makes the frames unformatted. The estimated page count (`laycache.cxx SwLayHelper::CalcPageCount`) is used only when a whole layout is built, NOT for a paste: no page is made ahead.
5. `layact.cxx SwLayAction::InternalAction` starts at the first visible invalid page; `IsShortCut` stops below the visible
   area. The rest is `SwLayIdle`, which any input interrupts.
6. `crsrsh.cxx UpdateCursor` formats the caret's frame, and `calcmove.cxx SwFrame::PrepareMake` first formats every invalid frame before it.
   The caret is at the paste's end, so the whole paste is laid out before the caret shows (by reading, not run).

## 4. Side by side

| VS Code / LibreOffice | Ours | Difference | Reason or fix |
|---|---|---|---|
| VSC default paste reads text/plain only | reads and parses html on the key's frame | O(html) blocking | we must keep Word's look; F3 |
| VSC one string passed by reference | 2 texts, 4 encodings, 1 relay copy | copies | the service is another process; F2 |
| LO streaming ascii / html readers | whole lists of strings | memory | F4 |
| LO delete + paste in one undo step | `ReplaceRangeLocked`, one splice | none | keep |
| VSC / LO never read the replaced text paragraph by paragraph in the paste (VSC does copy it once for undo) | reads each selected paragraph's XML | whole selection in memory | F4 |
| VSC pieces of 65,535; LO moves nodes | `DocxPieceRunBuilder`, piece references | none | keep |
| VSC event = range + count | same for paste; 'all' for its undo / redo | whole document announced | F1 |
| VSC cursor state restored on redo | caret at the first pasted block | wrong place | F1 |
| VSC draws the viewport next frame from memory | up to 3 round trips | latency | F2: answer carries the caret's window |
| LO real pages up to the caret first, then visible pages; rest when idle; no estimates | up to 41 passes first | nothing drawn meanwhile | F5; ours differs from LO on purpose (speed) |
| VSC line breaks for every inserted line | Flow: only mounted rows | ours does less | keep |
| VSC tokenizes when idle | headings and weights whole after 500 ms | O(N) reply | F6 |
| VSC has no crash journal in this path | the paste written before the answer | O(S) write | ours by design (crash safety); streamed in F4 |

## 5. Design

**F1. Every edit answers with its splice.** `FastDocViewEditResult` gains `First, OldLast, NewLast` and a caret block and offset
for every action, undo and redo included. FDV records the counts on the step also when the index was rescanned
(`MarkLastBlocks` after `ReindexLiveLocked`, once old and new counts are known) and `Undo` / `Redo` hand them out.
useNotebookDocument sends a local 'blocks' change; 'all' is left for a reopened or replaced document. The caret goes to
the paste's end after redo, to the old place after undo. A step replayed from the journal answers the same way.

**F2. One round trip to the first drawing.**
- The request carries plain text as ONE string, split in the service; a rich paste sends `paragraphs` only.
- `console.debug` logs sizes, not the args. The paste's args are written with their final key names, so no `transformKeys` copy.
- The answer carries the rendered blocks of a bounded window around the caret (at most the 100 of one block request) and the
  caret paragraph's text, so steps 18 and 19 need no further call. They go into the bounded block cache already there; no new cache.
- It also carries the pasted range's total weight, for F5's estimate.

**F3. Html off the key's frame.** `DOMParser` stays, then the walk runs in short slices that yield, sending finished
paragraphs in parts; the RegExps are made once. The `parseFromString` call itself cannot be sliced. Commit 1 measures it: if it
alone exceeds Monaco's longest frame, the raw html goes to the service and a streaming token reader makes the paragraphs
there, as `SwHTMLParser` does. That second form is more work and must match the page's present results byte for byte.

**F4. The service streams.**
- `begin / part / commit`: each part goes straight into a `DocxPieceRunBuilder` belonging to this paste, outside `_readLock`.
  Nothing is in the document until commit, which is one splice and one undo step. A cancel or a closed page drops the builder.
  The place is checked again at commit; edits of this page already wait in its queue. Small pastes stay one call.
- The selection: only the first and last paragraphs' XML are read. The blocks between are checked by kind from the index, and
  only blocks of kind Other are read, to keep the present refusal rules.
- The journal gets the body change in parts (`KindBodyChangeInParts` / `KindBodyChangePart` exist), read from the builder's
  buffers, each far below 64 MB, all or nothing as `AppendChange` already does. Writing refuses any record over the read limit.
  The answer still comes only after the journal write, so crash safety does not change.
- Formatting stays once per shape (`DocxPastedParagraphShapes`), byte for byte as now. Pasted styles and list numbers are
  resolved at commit order, as now, so that ids do not change on replay.

**F5. Pages view: the caret's pages first.** For a count-changing edit whose new blocks hold more than one pass's pages:
1. Lay out the first pass from the edit's restart point only when it is on screen; the caret is at the end, so usually it is not.
2. Start an island at a restart point near the caret (`planIsland` / `restartPoint` exist) and lay out only the shown pages.
3. The pasted middle is a gap (`PagedGap`, `estimatedPages` exist), sized for scrolling only by the weight from F2; its size is never shown as a page number. Pages after the paste stay,
   renumbered, as `planBlocksChanged` does today.
4. `renumbering` settles when the island is applied, so the caret is found at once.
5. The rest is laid out by the present `pump`, which waits for quiet and yields to input. `joinFollowing` joins the runs
   where page starts meet, and drops the island's earlier pages where they do not.

A small paste keeps today's exact path. `isEditReplaced` no longer waits for `newLast` when an island holds the caret.
Consequence: until the layout from above reaches them, page cuts around the caret may move and the page number there is unknown: show none, and the
page count of the pages really laid out. LibreOffice has no such state (it lays out up to the caret first). The reader's place must be held when the join moves a cut (whether today's jump join holds it: not checked).

**F6. Outline by range.** After an edit, ask for headings and weights of blocks [first, newLast] only and splice them in.
The prefix sums (`refreshBlockCount`, `rebuildPrefixSums`) stay O(N) arithmetic over an array; measure before changing them.

**Memory.** The browser hands the clipboard over whole, so the page holds it once during the paste; VS Code too. No other layer
holds the whole paste except as the document's own pieces, and no layer holds the whole document.

**Word fidelity.** This design changes when and how bytes are made, not which bytes: the same paste must give the same
document.xml, styles.xml and numbering.xml as before. That is the test (section 7).

## 6. Commits, in order

RS = file also changed by wip/replace-speed-2; PL = by pages-layout-rebased. All are `User-facing: none`.

| # | Commit | Files | Overlap |
|---|---|---|---|
| 1 | Live test: paste beside Monaco, plus an `[edit-timing]` line for "replace" | new e2e-hosted/paste-speed-scenario.mjs, monaco-paste-speed.mjs; run-hosted-rig.mjs, notebook-live.yml, FastDocViewOpenDocuments.Editing.cs | rig, yml, Editing.cs: PL |
| 2 | F1 in FDV: counts on every step, undo / redo tell the splice and the caret | DocxLiveBody.cs, DocxWindowedDocument.Editing.cs, tests | both RS; Editing.cs also PL |
| 3 | F1 in the app: result fields, local change for undo / redo | FastDocViewOpenDocuments.Editing.cs, notebooksApi.ts, useNotebookDocument.ts, useFastDocViewEditor.ts | all PL |
| 4 | F5: island at the caret, gap for the middle | paged-view/src/pagedLayout.ts, pagedView.ts | both RS and PL |
| 5 | F5 in the app: weight of the pasted range, caret while the gap is pending | FastDocViewPagedView.vue, useFastDocViewPagedEditing.ts, PagedViewHost.vue | all PL |
| 6 | F2: text once, caret window in the answer | useFastDocViewClipboard.ts, serviceClient.ts, useFastDocViewEditor.ts, useFastDocViewDocument.ts, FastDocViewOpenDocuments.Editing.cs | the first two none; the rest PL |
| 7 | F4: selection by index, paragraphs streamed, journal in parts | DocxWindowedDocument.Editing.cs, DocxParagraphEditor.cs, DocxPieceRun.cs, DocxEditJournal.cs | Editing.cs RS + PL; journal PL |
| 8 | F4: begin / part / commit | FastDocViewOpenDocuments.Editing.cs, Dispatcher.cs, notebooksApi.ts, useFastDocViewClipboard.ts | first three PL |
| 9 | F3: sliced html walk (or the service reader, by commit 1's numbers) | useFastDocViewClipboard.ts, fastDocViewPasteHtml.ts, fastDocViewPasteStyles.ts | none |
| 10 | F6: outline by range | useFastDocViewDocument.ts, its service op | PL |

Every FDV commit is followed by the pin move. NOTES.md (RS + PL) gets the table of section 4 for the area changed.
Commits 2-5 should give the largest gain for big pastes in Pages view and for undo / redo (inferred; commit 1 will show it).

**What the branches change here.** PL gives `planBlocksChanged` a `reflows` argument, waits for a frame between passes, adds
per-paper weights, and touches the same loop F5 changes. RS adds the shown-pages prefetch and the one-page aim in that loop.
Start commit 4 only after both are merged. Only commit 9 and the two new test files are free of overlap now.

## 7. Tests

**Live speed (commit 1).** Pattern: `replace-speed-scenario.mjs` `runReplaceSpeed` and `monaco-replace-speed.mjs`, same job and
runner, 3 rounds, same document (`dor-hamelaktim-shabbat.docx`, 123,007 blocks).
- Sizes: 100, 10,000 and 100,000 plain paragraphs. Rich: 100, 10,000 and 100,000 paragraphs (Word-like html). Neutral
  generated text only.
- Cases: at a caret in the middle; over a 10,000-paragraph selection; over select-all; in Flow and in Pages view.
- The clipboard is set first (as notebook-scenario.mjs does with Set-Clipboard) and a real Ctrl+V is sent. A dispatched
  ClipboardEvent would skip the clipboard read.
- "Shown" = from just before the key to the first frame where the paste's last line AND the caret are in the viewport. The
  same definition in Monaco. Also: undo until the old text and caret are back, redo until the paste's end is back.
- Longest frame from the key until 1.5 s after "shown"; long-animation-frame entries logged with their scripts.
- Typing one letter right after the paste: key to paint while the layout runs.
- Monaco has no rich paste of this kind. Rich pastes are compared with Monaco pasting the same text as plain.
- Pass: ours at or under Monaco in every round for shown, undo, redo and longest frame.

**Correctness.**
- FDV: old and new code give the same bytes of document.xml, styles.xml and numbering.xml for plain, rich, list, style, in-table and
  across-table pastes; undo and redo give the original bytes back; journal replay after a crash, with a record torn mid-paste;
  paste larger than half the body, then undo locally.
- Pages view: after the idle layout, page starts equal a fresh layout's (paged-layout-golden pattern), with the paste on
  the first page, in the middle, before a section break and among footnotes.
- App: undo and redo of a paste send no 'all' change; the reader's place holds when the island joins.

**Docx (`docx-package-save.yml`).** A saved 10,000-paragraph rich paste with lists and styles, and a paste over a table: schema
check, read-back, opened by real Word and LibreOffice, text and formatting compared. Word's own file with the same paste read
by us. The workflow already installs both programs; whether it has a paste sample today: none seen in its step names.

## Decisions from LibreOffice's source (2026-12-22)

User: all questions are decided by what LibreOffice does. Call paths, lines and commit (519be9d0): `libreoffice-decisions.md` in this folder. These rules overrule anything else in this file; [C#] = a clash listed there, for the user or coordinator to confirm.

1. **Numbers.** Page count and page-number fields show the pages really laid out and change as the idle layout goes on. No estimates. Cross-references and the table of contents keep their old text until the layout is finished.
2. **Full layout first, with progress:** print, PDF, table-of-contents update, any file that needs page numbers. "Go to page N" lays out up to page N only.
3. **Caret island (F5) stays, as our own deviation [C1]:** LibreOffice lays out the whole paste before the caret shows. While the gap exists, no page number is shown at the caret.
4. **After a paste nothing is kept** but its place and its undo step. `lastPaste` goes, and so does the 1 MB limit. An option = undo this paste, read the clipboard now, paste the chosen way, one undo step. The button is Word's, not LibreOffice's; it goes away when the clipboard changed or the document was edited [C2].
5. **Content kept:** tables as `w:tbl`, links as `w:hyperlink`, lists as numbering, clipboard and data: images embedded. A style name the document already has wins; missing styles are added. Headers, footers and page setup are not pasted.
6. **Tables into tables:** html table into a cell = paragraphs. Our own copy that starts with a table, caret in a cell's first paragraph = fills the cells; nested only by its own command; whole rows or columns = inserted.
7. **Order of formats:** our own, then html, then text. (LibreOffice takes RTF before html; we have no RTF reader.) Images rank before html there: a clip with both gives the picture. For us: html first when it holds text; not LibreOffice's order, a consequence of having no RTF.
8. **Remote images** [C3, settled 2026-12-22]: the paste ends at once with a placeholder for each picture; the pictures are then fetched in the background
   and embedded in the document, as part of the paste's one undo step. One that cannot be fetched stays a linked picture and shows as missing. LibreOffice
   fetches them during the paste and waits. To work out first: an edit, undo, save or close while a picture is still coming; size and time limits; only http(s).
9. LibreOffice holds a whole copied document for its own clipboard; ours must not [C5].

## 8. For the user to decide

1. **Page numbers after a big paste.** Decided in part: real numbers only, never estimates. To confirm [C1]: show the caret at once, before the paste
   above it is laid out, with no number there. LibreOffice waits; waiting cannot match Monaco.
2. **Paste options memory.** Decided: keep nothing; read the clipboard again when an option is chosen; no size limit. To confirm [C2]: the button itself,
   which LibreOffice does not have, goes away once the clipboard changed.
3. **Tables, images and links.** Decided: they must come in as real content, as LibreOffice's do. Still its own commits after the speed work, since it
   changes what is written. Remote images: fetched in the background and embedded, see rule 8.

Not a decision unless commit 1 shows it is needed: moving the html reading into the service (F3).

## 9. Not checked

- Any paste time in the app or in Monaco, `DOMParser` time, encoding and relay time. No such run was found.
- What the user sees when a paste passes the 64 MB limit.
- How paste behaves in a note (`useFastDocViewNoteField.ts` `paste` was found, its path not followed).
- Whether the present jump join holds the reader's place exactly.
- pages-layout-rebased was compared by diff, not read in full; its pagedView.ts changes were not read.
- Real Word's own behaviour and speed with these pastes.

## SOURCE CHECK 2026-12-23: NOT YET - settle before building (checker a8f9091259507c138; rulings by the coordinator)
Holds: one-edit paste, local undo, rendering path.
a. VS Code has a paste-options button (postEditWidget.ts, copyPasteController.ts): only with more than one paste kind; goes on caret move, edit, Escape; a choice = undo + the other edit. Cite, take its rules. Reading the clipboard again instead: DIFFERS.
b. Undo and redo restore whole selections (editStack.ts:24-57; LO undel.cxx:1202), not only a caret.
c. A table pasted with the caret not in the cell's first paragraph IS nested (fecopy.cxx ~985-1000).
d. Spreadsheet cells pasted into a table cell fill the cells; a one-cell sheet comes in as text (tdf#37223, swdtflvr.cxx ~1526-1610).
e. Smart spaces around a copied word (swdtflvr.cxx PrivatePaste).
f. VS Code cancels a slow paste when text or selection changes, and shows progress. RULING: do the same.
g. C3 "fetch nothing" is wrong; rule 8 stands (placeholder, background download, embedded, one undo step: user). Update 2.4 for the undo-range work.
Not opened: list joining, HTML reader details, our service and scroller code.
