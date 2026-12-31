# user-space

UserSpace (אזור אישי): the user's own catalog, built from folders they add - catalog categories and folders on the computer.

**Only the roots are stored** (`stores/userSpaceStore.ts`, IDB `app-user-space`). Everything under a root is read when opened: a catalog root is filled one folder at a time from Core like the catalog page (`getCategoryContents`; a category root's title and count via `getCategoryChain`; book details per rendered row), never the whole catalog; a computer root is filled one level at a time from the service (`listLocalFolder` → Core `LocalFolderListing`, openable files only).

**UserSpacePage.vue** - the catalog page's shape: `BookCatalogTitleBar` and the four catalog views (list / cards / tiles / tree), with its own view setting (`settingsStore.userSpaceView`). Add buttons sit in the bar's `actions` slot; an "Add folder" item (`addItem`, drawn by each view as one of its own items) closes the root list and opens the computer folder picker; remove shows while the path is inside a root (flat views).

**useUserSpace.ts** - builds the catalog-shaped tree (computer folders are `CategoryNode`s with `files`), the browse path, and lazy loading of catalog and computer folders alike (`ensureLoaded`, called on enter and on the tree's `expandFolder`). The picker (UserSpaceCatalogPicker) also loads each catalog folder when entered; a whole-catalog root searches as the top-level ids from `getCategoryContents(null)`.

**UserSpaceCatalogPicker.vue** - dialog that walks the catalog's folders and returns the chosen one.

**useUserSpaceSearch.ts** - one `userSpaceSearch` call (Core UserSpaceSearch): the catalog index filtered to the root categories (category-ancestor field) and the file index filtered to the root folders (path prefix), merged and ranked by the catalog search's own rules - a file ranks like a book title, the user's root order is the last tiebreak. Results render in the catalog's own BookCatalogSearch.

**Files in every view** show their modified date in Hebrew letters (`formatHebrewDay`; on tiles in the tooltip only) and, on hover or keyboard highlight, copy path / show in Explorer / open in the default program (`book-catalog/fileActions.ts`; rows `FileRowSide.vue`, tiles `FileTileActions.vue`, cards `extraActions`). The dates come with the listing (`fileDates`) and the search hits (`modifiedDate`, from the file index).

Computer roots are limited to folders file search covers (`checkUserSpaceFolder`): local NTFS drives, not excluded, not a skipped system folder.

## The catalog and the indexes: one list of folders

The catalog (the roots) is the list; an index is something a folder in it can have (`useUserSpaceIndexes.ts`, rules in
`userSpaceIndexRules.ts`). Indexing a folder in "index management" adds it to the catalog; a folder indexed before that joins it when
either page opens. Adding a folder to the catalog does not index it: a passing banner offers to, and its row has an index button beside
remove. "Index management" lists every computer folder of the catalog, indexed or not. While an index builds or reads PDF texts its row has a pause button, and a resume button once paused (as the HebrewBooks panel). The content search's filter
lists the catalog folders too, in UserSpace's order: a computer folder without a built index starts unchecked, and is checked once its index is built
(user, 2026-12-30), unless the user unchecked it. Checked before that, its files are read one by one. The folder button searches any folder once. After a search the filter is the same tree, whole: rows show their hits
(`folderFilterTree.ts`), none is hidden (user, 2026-12-28). Removing a folder from the catalog deletes its index, unless another catalog folder inside it
uses it; removing only the index leaves the folder in the catalog. The HebrewBooks folder's own index is left out
(`isHebrewBooks`) unless the user adds that folder. An indexed folder file search does not cover (a network drive) joins the catalog too:
it can be browsed, but the catalog's name search does not reach it.

## The text search: folder by folder, in UserSpace's order

Each folder's results stand by themselves, in the order of the folders (user, 2026-12-30): `folderSearchSteps.ts` makes the
steps, `useFolderTextSearch.runSteps` runs them. A computer folder goes through its index, or file by file (the
service is asked once for all indexed folders, since it keeps only four searches open, and the page divides the hits: `chunkByStep`); a catalog folder through the
library's own index, looking only in its books (`catalogFolderSearch.ts`, `ftsSearchStream`), so it needs no index of its own. "Best
match" sorts inside each folder: the scores of the two engines cannot be compared. A folder's results show once: one inside
another folder of the search is a row and a part of its own, and the outer one leaves its files out. The two boxes still act as nested ones: the
outer box checks and unchecks the inner folder too, and counts it (`innerRowsOf`, `withInnerRows`; user, 2026-12-31).

In the scope, the filter and the kept results a catalog book is a path, `catalog:\<category ids>\b<book id>` (`catalogPaths.ts`), so
every rule for files holds for books. Catalog paths never reach the service's disk search. A catalog hit is held as its line and book
ids; its row is the library search's own (snippet, TOC path, preview), marked with the search's saved matcher. While the library index
is not ready the catalog folders are left out with a notice and the search goes on by itself once it is; a restored tab keeps the hits
it had until then.

The first visit with no index asks what the HebrewBooks search asks (`FolderIndexLocationChoice.vue`): build the index, and where to keep it. The answer
indexes the computer folders already in the catalog; it, and "not now", end on the "index management" tab.

"Index management" also adds catalog folders (the same picker) and lists them.

## Indexed folder search: kept results, and files that changed

The results of a folder search are kept (`folderSearchCacheStore.ts`), and so are the texts of an indexed search's rows once shown (its
hits arrive without them). A restored tab shows both without a search. It searches again, in the background and in place, only when the
indexes no longer hold what they held then: the first frame of a search carries a stamp over the searched folders' documents
(`UserSpaceFolderIndexSearch.ContentStamp`), and `userSpaceFolderIndexStamp` gives today's, asked once the pass every start of the
app queues has ended (`useFolderTextSearch.updateRestoredIndexed`).

A hit whose file changed since the index read it gets no text and no page strip (chunk flag 16): its row says the file changed, and a
click on that searches again (`useFolderTextSearch.searchAgain`) once the file's index has taken it in (`userSpaceFolderIndexUpdateFile`),
and once only: a file that cannot be read keeps the message. A stop or another search ends the wait.

## PDF results: page strips, and what makes them fast

A PDF hit in folder / HebrewBooks search shows a strip of its page (`PdfHitCropView.vue`), not its text; the T button on the
row switches that row to its text, and the eye button opens the whole page in a dialog (`PdfPagePreviewDialog.vue`, drawn
the same way with `wholePage`; Escape or a click outside closes it). Every strip has the same height (24% of the row's width; Core
`PdfiumPageImages.StripHeightOfWidth`), and so does the loading animation that holds its place, so rows never jump.

A PDF row's header shows the file's TOC over its page (its outline / bookmarks, `PdfiumOutline`: read once per file version
and kept, then a lookup; the outline is read without taking one of the 4 open-file places the strips use,
`PdfiumOpenFiles.UseOnce`; asked for the rows on screen only - never the rows ahead - after their pages, `pdfTocPaths.ts`, one
cache per results list), as the library search shows a
line's TOC path; a file without an outline shows the page number. The file's folder is the gray line under the title.

A PDF row's page-top button (`PdfPageTopTip.vue`) shows the top of its page - the running head that tells where in the book
the page is - in a bubble under the button: drawn on demand by the same strip call (`pageTop`, the top 12% of the page), in
about 70 ms.

Other file results (FastDocView formats) show the headings over the hit's block in their header (`userSpaceFolderIndexTocPaths`:
the headings of the file's kept FastDocView index, which the folder index already holds - no file parse; 180 ms the first time
a file is opened, then a lookup; a file the newest search already opened for its snippets is read there), and nothing when the
file has none. A file the index is re-indexing is read again when its reads were closed under it, so a header or preview never
sticks empty. Rows of the no-index scan have no TOC or preview (the folder index serves both). Their eye button opens the library search's live preview
(`FullTextSearchResultPreview`) over the file's blocks (`useFolderFilePreview.ts`, `userSpaceFolderIndexBlocks`: ~100 ms the
first time, ~7 ms after): seeded around the hit's block, a chunk loaded at the edge the reader scrolls to, the far edge trimmed
past 120 blocks.

**pdf.js is the viewer's engine only.** Everything outside the viewer - indexing, snippets, these strips - uses PDFium in the
service. The viewer's speed is the target to measure against, not a reason to use pdf.js here.

Measured on HebrewBooks books (98 MB, CCITT fax scans, about 3000 x 4000 px per page), dev server, 2026-12-08:

| Step | Before | Now |
|---|---|---|
| Rows on screen after Enter | 2.2-4.9 s | 0.3-0.44 s |
| Places (page + positions) of the rows shown | - | 25-72 ms |
| A strip after its row mounts | 1-4.6 s | 0.25-1.0 s |

What made it fast, each one measured:

1. **The file is never read whole.** PDFium opens it with `FPDF_LoadCustomDocument` and a read callback
   (`PdfiumOpenFiles.ReadBlock`), so a few pages cost a few reads, not 98 MB. Snippets used `File.ReadAllBytes` before.
2. **Files stay open.** Opening a big book costs PDFium 0.3-0.5 s; `PdfiumOpenFiles` keeps the last 4 files open for 30 s
   (closed early when changed on disk). Snippets and strips of the same book share the open document.
3. **Opening a strip row does not wait.** A PDF row whose page is known opens at that page at once; its snippet (behind the
   strips' PDFium lock) is not awaited.
4. **Native drawing, not pdf.js.** pdf.js decodes CCITT / JBIG2 scans in JavaScript: 1.5-2.8 s a page. PDFium decodes them
   natively in 0.15-0.25 s.
5. **Only the strip is drawn, in grayscale.** The bitmap is the strip, not the page (`RenderLocked` draws with a negative
   start y), and it is 8-bit gray (`FPDFBitmap_CreateEx` gray, `RenderGrayscale`): about half the drawing time and a third of
   the PNG bytes of the whole page.
6. **No snippets for strips; the index's positions instead.** A PDF snippet costs its page's text (~0.1 s a page) and holds
   the PDFium lock the strips draw under: 36 rows' snippets took 2-4 s before the first row showed. A row shown as a strip
   asks no snippet: `userSpaceFolderIndexHitPlaces` returns its page and its matched word positions from the index
   (`SearchSession.HitPositions`: line sources + the asked lines' postings, no text). The service boxes the words at those
   positions while it draws (the page's text is loaded then anyway, numbered by the index's own scanner, FtsLib
   `WordPositions`); a hit without positions falls back to the query's words. The snippet is read only for T or opening.
7. **Only rows on screen ask.** The windowed scroller mounts extra rows above and below; a strip is asked for only when its row
   intersects the view (`IntersectionObserver` in the row's own window), so those extra rows do not queue ahead of the visible ones.
   A row that leaves before its strip is drawn withdraws its ask (`AbortSignal`): scrolling past rows queues nothing.
8. **One strip per call, newest first.** PDFium draws one page at a time (one lock per process). One call per strip makes each
   row show as soon as its own strip is drawn, instead of waiting for a whole batch. At most 2 calls are out at once; the rest
   wait in the page, the newest ask first (`pdfPageImages.ts`), so the rows the reader stopped on come before the ones passed.
   The PNG is compressed after the lock is left. Drawn images are kept (LRU, 24 MB) as object URLs; a failure is not kept.

Dev builds print the timings to the console: `[folder search] places of N PDF hits`, `snippets of N hits`, `page strip ... ms`, `strip shown ... ms
after its row mounted`.
