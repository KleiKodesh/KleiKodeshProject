# src/features/fast-doc-view

The FastDocView page (route `/fast-doc-view`, multi-instance, keyed by tab id + file path): a Word-family / OpenDocument / RTF / text file read in windows of blocks from the service, never whole. It is NOT the book view - it borrows only the book view's design and the shared pieces (`WindowedScroller`, `SplitPane`, `SidePanel`, `TreeView`, `useZoomHandler`, `useScopedKeys`, `useVirtualizedTextSelection`, the reading-column stylesheet `assets/styles/readingColumn.css`). Never import from `features/book-view`; move a shared piece out first.

Every file-opening path asks `opensInFastDocView(path)`: the file picker (`webview-host/bridge.ts`), home search, file search, address bar, recents (`localFileStore.openFromHistory`) and the `localFileTxtReady` push event. The hosted C# open (`KitveiHakodeshLib` `LocalFileHandler`, pick and Open-With) pushes `localFileTxtReady` with the path only for .txt and the Word family, so no Word -> PDF conversion starts by default. "Open as PDF" (toolbar button) converts on request through `openLocalFile` and turns the tab into a PDF tab. A restored `/fast-doc-view` tab needs no lazy restore: the page reads `localFilePath` itself.

## Files

**FastDocViewPage.vue** - page shell: toolbar, side panel (TOC over the headings), `SplitPane` with the text (WindowedScroller, rows `.reading-column-line.fast-doc-view-block` with the block's HTML) above and the notes pane below. Content root `.fast-doc-view-content` carries `dir` from the summary; the split pane (text + notes) carries `data-fast-doc-view-root` and the library's stylesheet is injected wrapped in `@scope ([data-fast-doc-view-root=...])`; it applies inside `.word-document` (each block's text and each note body). The column's only margins are the document's text width plus a fixed 12px gutter (`--fast-doc-view-column-max-width`, `--fast-doc-view-column-padding`); a file without a page width of its own (.txt, web archives: no sections from the service) takes the book view's reading-column width (`--lines-content-max-width`), as does "Ignore document margins". Position (`fastDocViewBlockIndex` / `fastDocViewBlockOffset`) and zoom (`fastDocViewZoom`) are per tab in `TabState`; the opening position goes through `initialIndex`, navigation only through `scrollToIndex`.

**FastDocViewPagedView.vue** - the Pages view (toolbar "Page view" button, per tab `fastDocViewPagesView`): FastDocView's paginator (`@fast-doc-view-paged` = `../FastDocView/paged-view/src`, design in that repo's docs/paged-view/) over the same windowed calls plus `pageSections` / `pageAnchors` / `headerFooter` / `noteKinds`. Only pages near the viewport are measured and mounted; footnotes at each page's foot, endnotes after the text, headers / footers per section, page fields filled. The page's scoped stylesheet applies (`data-fast-doc-view-root` on its host); blocks come at most 100 per call; pictures get their sources before a page is measured (kept until unmount); the index build stays the page's (the view follows the summary). Position, TOC, search, line / section steps and Ctrl+wheel zoom go to it in this mode; the notes pane, its sync and the note tooltip are off (the notes are on the pages).

**FastDocViewToolbar.vue** - TOC toggle, notes-pane toggle, zoom out / in, open as PDF. Same look as the book-view toolbar (top position). Zoom keys (Ctrl +/-/0, Ctrl+wheel, pinch) are the shared `useZoomHandler` on the scroller.

**FastDocViewNotesPane.vue** - the footnotes / endnotes of the blocks mounted in the window.

**useFastDocViewDocument.ts** - one open document: `open(path)`, `ensureBlocks(start, end)` (the scroller's `ensureRows`), `blockAt`, `notesInRange`, `landmarkTiers` (headings by level), `rowWeights` (only while their length equals the count), `contentVersion` (the scroller's `rowSourceVersion`, bumped on a reopen), `isIndexComplete`. After an open with an incomplete index it calls `fastDocViewScan` in a loop (one call at a time, and none while a block fetch is pending, so the screen comes first; stops on a document switch, dispose or a changed file; any other failure is retried after 0.5/1/2/4/8 s, then `indexBuildFailed` is set and the page shows a warning); the count only grows; on completion headings and weights are fetched again. A restored position (`open(path, { reachIndex })`) is scanned to first - scans only, counts come back - so the scroller mounts with that block known, or the reader would land elsewhere. One fetch of a place runs at a time; its reply is moved through the edits made meanwhile, and what they changed is asked for again once it is back (NOTES.md, "One fetch at a time"). Closes the document on dispose. Takes the API as a parameter (tests pass a fake).

**fastDocViewBlockCache.ts** - the bounded block cache (400 blocks): missing-span detection, eviction farthest-from-focus first, retained ranges (window, pinned selection rows, selection) never evicted.

**fastDocViewOutline.ts** - headings -> `TreeNodeItem` rows (parent = nearest earlier heading of a lower level).

**useFastDocViewDocument.test.ts** - cache/window logic against a fake API.

**useFastDocViewDocument.oneFetch.test.ts** - how many times the blocks are asked for while they are edited, and that what is kept is what the file holds.

## Service contract (C# must match exactly)

Ops go through `serviceCall` (MessagePack envelope, camelCase keys) - see `webview-host/fastDocViewApi.ts`.

- `fastDocViewOpen` `{ path: string }` -> `{ documentId: string, blockCount: int, knownBlockCount: int, isIndexComplete: bool, isRightToLeft: bool, stylesheet: string, headingCount: int, footnoteCount: int, endnoteCount: int, version: int }`. `blockCount` is the scroller count: the blocks known so far, never an estimate - while the index is incomplete (first open of a big file) it only grows (`knownBlockCount` is the same number). Access through `LocalFileGrants`.
- `fastDocViewBlocks` `{ documentId, first: int, count: int }` -> `{ version: int, blockCount: int, blocks }`: `version` = how many changes the open copy had when they were read, `blockCount` = how many blocks it had then (the open reply, a save's summary and each edit's result carry it too; NOTES.md, "One fetch at a time"), `blocks` = array of `{ index: int, kind: string, html: string, notes: [{ kind: "footnote" | "endnote", number: int, label: string, html: string }] }`, in index order, clamped to the known blocks. `count` is at most 100.
- `fastDocViewHeadings` `{ documentId }` -> array of `{ blockIndex: int, level: int, text: string }` (level 1 = top); the ones known so far while the index builds.
- `fastDocViewWeights` `{ documentId }` -> bytes (MessagePack bin): Int32 little-endian per block, the estimated text length. Used only when the length equals `blockCount`.
- `fastDocViewWatch` `{ documentId, seen }` -> `{ changed: bool, stamp }`: waits up to 20 seconds; true once another program changed the file (whole and readable) and nothing is unsaved here (`seen`: the `stamp` of a change told already, not told again). The page (useFastDocViewFileWatch.ts) asks again, and opens a changed file again.
- `fastDocViewScan` `{ documentId, blocks: int, sectionsVersion: int }` -> `{ knownBlockCount: int, isIndexComplete: bool, footnoteCount: int, endnoteCount: int, sections, sectionsVersion: int }` (sections only when newer than the `sectionsVersion` the caller holds, so every view of a shared copy gets each change; the open reply carries `sectionsVersion` 1): builds up to `blocks` more of the index but stops after about 5 ms (Core `ScanTimeBudget`), so a block fetch never waits long for the document lock; renders and sends nothing else. Note counts grow with the index; the page updates its summary from every reply.
- `fastDocViewSections` `{ documentId }` -> array of `{ firstBlockIndex: int, textWidthTwips: int }`: page text width per Word section (page width - margins - gutter), block order; the page sizes each block's column from it, scaled with zoom.
- `fastDocViewBookmark` `{ documentId, name }` -> `{ blockIndex: int | null }`: the block of an internal link's target (`<a href="#bookmark-<escaped name>">`); the page jumps there windowed.
- `fastDocViewPicture` `{ documentId, pictureId }` -> `{ contentType, bytes }`, or an empty result (never an error) for an unknown picture or a document no longer open: the box stays empty and nothing is logged: one picture of a rendered block, by its `<img data-word-picture>` id - the hosted app's leg. In dev the `<img>` loads `GET /fast-doc-view-picture/<documentId>/<pictureId>` on the service's HTTP host directly (tokenless; the open document id is the capability). Block HTML never carries picture bytes; **useFastDocViewPictures.ts** sets each shown picture's `src` (one request per picture, bounded source map, object URLs revoked).
- `fastDocViewClose` `{ documentId }` -> nothing.
- Editing (notebooks, `webview-host/notebooksApi.ts`; a .docx only, Core `FastDocViewOpenDocuments.Editing.cs`):
  - `fastDocViewKeptVersions` `{ path, told: string[] }` -> `{ paths: string[] }`: the versions kept beside the document (there or missing) the user was not told of yet; `told` are never told again (`FastDocViewKeptVersionsTold.txt` beside the app).
  - `fastDocViewEdit` `{ documentId, action, block, offset, length, text, continuesUndoStep, endBlock, endOffset, lines, ... }` -> `{ blockCount, caretBlock, hasEdits, canUndo, canRedo, recovered, droppedEdits, rescuedPath, keptVersionPaths, unformattedRuns, skippedTables }`.
    `action`: `start` (attach the crash journal, replay unsaved edits; the file changed outside since: they are saved as a separate file, `rescuedPath`, from the original the first `flush` kept; `droppedEdits`: no original was kept, they were dropped; `keptVersionPaths`: other versions kept beside the file (a save cut short, or another program saving just then), newest first, until the page says they were told), `text` (replace `length` characters of the paragraph's
    text from `offset` with `text`; `continuesUndoStep`: one undo takes it back with the previous text edit of the same
    paragraph), `split` (Enter at `offset`), `join` (with the next paragraph), `replace` (paste / typing over a selection:
    `block`/`offset` .. `endBlock`/`endOffset` becomes `lines`, one paragraph each, one undo step), `undo`, `redo`, `flush`
    (the crash journal forced to the disk), `revert` (drop the unsaved edits and the journal: take the file's version), `deleted` (the same after the user deleted the file: edits of other app versions go too), `format` (`block`/`offset` .. `endBlock`/`endOffset`; `bold`, `italic`, `underline`, `color`,
    `highlight`, `fontSizeHalfPoints` - null leaves a property alone; one undo step), `style` (`block` .. `endBlock`,
    `styleId` `Heading1`-`Heading3`, null or `Normal` for the default; a missing heading style is added on save).
    `format` also returns `unformattedRuns` (runs in the range left as they were: inside links, content controls) and
    `skippedTables` (tables in the range, left as they were). A refused format/style throws `FastDocViewEditRefused:<Reason>: <detail>`
    (`Field`, `TrackedChange`, `Style`, `Other`).
  - `fastDocViewParagraphText` `{ documentId, block }` -> the paragraph's text as edit offsets count it.
  - `fastDocViewSaveEdits` `{ documentId, overwrite }` -> `{ summary, changedOutside, cannotOverwrite, historyKept }`: the saved file opened
    again (`summary`, a new `documentId`), or `changedOutside` (nothing written: ask the user; `overwrite` writes over it, refused
    with `cannotOverwrite` when the references the body uses are gone); `historyKept`: undo goes on across the save (false: the old text it needs could not be kept, told to the user).
  - `fastDocViewSelectionText` `{ documentId, block, offset, endBlock, endOffset }` -> the plain text of that range (copy / cut,
    select-all included) as the page copy shapes it: one line per paragraph (edit offsets; hyperlink text and text boxes included),
    table cells one per line, no trailing line end, blocks clamped; tables and field / tracked-deletion paragraphs whole.
  - `fastDocViewSelectionHtml` (same args) -> the same range as clipboard HTML, written beside the text by copy / cut over
    paragraphs: `h1`-`h6` for heading styles, `li` in nested `ul` / `ol` for list items, `p` else (alignment, direction), each run's
    direct formatting as an inline-styled `span`; read in batches of blocks.
  - `fastDocViewSaveEditsAsCopy` `{ documentId }` -> `{ path, textOnly }`: the rescue after `cannotOverwrite` - the held version written
    to a new file beside the original ("<name> (my version).docx", numbered when taken), the original untouched, the edits still held;
    `textOnly` when the file changed so the body no longer fits its other parts (text, tabs, breaks and direction kept, no formatting).
  - `notebookFile` `{ folder, categoryPath, title, create }` -> `{ path, exists }` (Core `Notebooks/NotebookFiles.cs`).
- Errors: the file changed on disk, or an unknown / idle-closed `documentId`, must fail with a message containing `FastDocViewSourceChanged`; the page reopens the path and retries once.
- `stylesheet` is plain CSS for the rendered blocks; the page scopes it, so it must not rely on `html` / `body` selectors.
- **fastDocViewFontwork.ts** (`v-fast-doc-view-fontwork` on the block HTML): lays out WordArt text effects once the fonts are loaded; the layout itself is FastDocView's `paged-view/src/fontwork.ts` (`layoutFontwork`), which the Pages view's `decorate` calls too.
- Nothing in an edit's turn (the editor's queue) ever waits for the drawing: a block whose read failed is not drawn again, and the typing after it and the save would wait with it.
- Known: Clear formatting, then Grow / Shrink Font at once, steps from the size drawn at the press; wrong when that size was set on the text itself (the style's is not known here until the text is drawn).
