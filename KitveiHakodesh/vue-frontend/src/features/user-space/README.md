# user-space

UserSpace (אזור אישי): the user's own catalog, built from folders they add - catalog categories and folders on the computer.

**Only the roots are stored** (`stores/userSpaceStore.ts`, IDB `app-user-space`). Everything under a root is read when opened: a catalog root is filled one folder at a time from Core like the catalog page (`getCategoryContents`; a category root's title and count via `getCategoryChain`; book details per rendered row), never the whole catalog; a computer root is filled one level at a time from the service (`listLocalFolder` → Core `LocalFolderListing`, openable files only).

**UserSpacePage.vue** - the catalog page's shape: `BookCatalogTitleBar` and the four catalog views (list / cards / tiles / tree), with its own view setting (`settingsStore.userSpaceView`). Add buttons sit in the bar's `actions` slot; remove shows while the path is inside a root (flat views).

**useUserSpace.ts** - builds the catalog-shaped tree (computer folders are `CategoryNode`s with `files`), the browse path, and lazy loading of catalog and computer folders alike (`ensureLoaded`, called on enter and on the tree's `expandFolder`). The picker (UserSpaceCatalogPicker) also loads each catalog folder when entered; a whole-catalog root searches as the top-level ids from `getCategoryContents(null)`.

**UserSpaceCatalogPicker.vue** - dialog that walks the catalog's folders and returns the chosen one.

**useUserSpaceSearch.ts** - one `userSpaceSearch` call (Core UserSpaceSearch): the catalog index filtered to the root categories (category-ancestor field) and the file index filtered to the root folders (path prefix), merged and ranked by the catalog search's own rules - a file ranks like a book title, the user's root order is the last tiebreak. Results render in the catalog's own BookCatalogSearch.

Computer roots are limited to folders file search covers (`checkUserSpaceFolder`): local NTFS drives, not excluded, not a skipped system folder.

## PDF results: page strips, and what makes them fast

A PDF hit in folder / HebrewBooks search shows a strip of its page (`PdfHitCropView.vue`), not its text; the T button on the
row switches that row to its text, and the eye button opens the whole page in a dialog (`PdfPagePreviewDialog.vue`, drawn
the same way with `wholePage`; Escape or a click outside closes it). Every strip has the same height (30% of the row's width; Core
`PdfiumPageImages.StripHeightOfWidth`), and so does the loading animation that holds its place, so rows never jump.

**pdf.js is the viewer's engine only.** Everything outside the viewer - indexing, snippets, these strips - uses PDFium in the
service. The viewer's speed is the target to measure against, not a reason to use pdf.js here.

Measured on a 98 MB HebrewBooks book (CCITT fax scans, about 3000 x 4000 px per page), 2026-12-08:

| Step | Before | Now |
|---|---|---|
| Snippets of the rows shown | ~4 s | 0.06-0.3 s |
| First strip on screen | 1-4.6 s | 0.3-0.4 s |
| Every strip on screen | up to 15 s | 0.5-0.7 s |
| A row scrolled into view | - | 0.1-0.3 s |

What made it fast, each one measured:

1. **The file is never read whole.** PDFium opens it with `FPDF_LoadCustomDocument` and a read callback
   (`PdfiumOpenFiles.ReadBlock`), so a few pages cost a few reads, not 98 MB. Snippets used `File.ReadAllBytes` before.
2. **Files stay open.** Opening a big book costs PDFium 0.3-0.5 s; `PdfiumOpenFiles` keeps the last 4 files open for 30 s
   (closed early when changed on disk). Snippets and strips of the same book share the open document.
3. **The file opens ahead.** Right after the snippets are answered, their PDFs are opened in the background
   (`PdfiumOpenFiles.Warm`), so the first strip does not pay the open.
4. **Native drawing, not pdf.js.** pdf.js decodes CCITT / JBIG2 scans in JavaScript: 1.5-2.8 s a page. PDFium decodes them
   natively in 0.15-0.25 s.
5. **Only the strip is drawn, in grayscale.** The bitmap is the strip, not the page (`RenderLocked` draws with a negative
   start y), and it is 8-bit gray (`FPDFBitmap_CreateEx` gray, `RenderGrayscale`): about half the drawing time and a third of
   the PNG bytes of the whole page.
6. **No word locating at snippet time.** Finding word boxes for every hit while answering snippets cost seconds. Snippets now
   send only the hit's rough place (`PdfCenters`); the service finds the words while it draws that strip (the page's text is
   already loaded then), and a scan without text is cut around the rough place.
7. **Only rows on screen ask.** The windowed scroller mounts extra rows above and below; a strip is asked for only when its row
   intersects the view (`IntersectionObserver` in the row's own window), so those extra rows do not queue ahead of the visible ones.
8. **One strip per call, in order.** PDFium draws one page at a time (one lock per process). One call per strip makes each row
   show as soon as its own strip is drawn, instead of waiting for a whole batch. Strips are kept (LRU, 96) as object URLs.

Dev builds print the timings to the console: `[folder search] snippets of N hits`, `page strip ... ms`, `strip shown ... ms
after its row mounted`.
