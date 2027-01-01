# book-catalog

Book catalog browser: list, cards, tiles and tree views, with index-backed search.

**BookCatalogPage.vue** - main page, orchestrating the address bar and the active view. It owns which face the bar shows (path or search field) — see the `showSearch` note in the file — and forwards the search input's keys to whichever view is on screen. Which view that is comes from `settingsStore.booksView`, an app-wide preference shared by every `/books` tab, not per-tab state; assigning it persists it, so there is nothing to load on mount.

The views also render a third row kind, `file` (a computer file - `fsItemFileIcon.ts`), and emit `selectFile` and, in the tree, `expandFolder`; only UserSpace produces or listens to them.

**BookCatalogView.List.vue** - the catalog list, with folder and book rows.

**BookCatalogView.Tiles.vue** - the same items as a wrapping tile grid, sharing the home page's tile look. Its keyboard steps a whole row at a time and takes left/right within a row (`getColumnsPerRow` / `countGridColumns` in `useInputListNavigation`).

**BookCatalogView.Tree.vue** - the whole catalog as one tree (Otzaria's library layout): a shelf unfolds in place to its subfolders and books instead of being entered. Takes the browsed root and the page's path, which it unfolds to; same rows, icons and keyboard model as the list.

**BookCatalogTitleBar.vue** - the address bar: one pill (`TopSearchBar`) holding home, the breadcrumb or the search field, and — beside the search icon — the view menu (list / cards / tiles / tree). The catalog's view is `settingsStore.booksView`; the home page's is `homeView` — two settings, never linked.

**BookCatalogSearch.vue** - renders book matches and TOC entry matches, in a list or as tiles to match the active view.

**components/LibraryDownloadProgress.vue** - in place of the content while there is no library and one is being downloaded (`isLibraryOnTheWay` in `useSeforimLibraryDownload.ts`): the service's progress, or why it stopped and a retry. Its `strip` form stands above the books when the library comes in place of the one in use (`isReplacementOnTheWay`).

**BookCatalogBreadcrumb.vue** - breadcrumb trail for the current folder path.

**useBookCatalog.ts** - navigation state and folder traversal. Use this for any logic that moves through the folder hierarchy.

**catalogRootOrder.ts** - the user's own order of the top shelves, dragged by the handle all four views share with UserSpace (`useFolderReorder.ts`, `canMove`). Saved in `settingsStore.catalogRootOrder`; empty (nothing dragged yet) = the library's order. Cleared when the library is switched, as its ids belong to one library.

**useBookCatalogSearch.ts** - catalog search. One debounced `catalogTocSearch` call (via `serviceCall`) to the catalog index in the KitveiHakodesh service (Core `SeforimDbCatalogIndex`) answers the whole query: book-title docs and full-TOC-path docs together, ranked by the index (the rules: Core `SeforimDbCatalogOrder.cs`), never capped. Same path in dev and hosted. All normalization (abbreviations, spelling variants, ה-prefix) lives in Core `SeforimDbCatalogTextNormalizer` - add rules there, not in the frontend.

**bookTitleSearch.ts** - `searchBookTitleIds`: book ids matching a query by title, path or author, best first, via `catalogTitleSearch` on the same index. Waits while the index builds; resolves null when stale or when the index cannot answer (the shared index status says why). Used by the full-text-search @ filter, its filter panel, daf-yomi navigation and the home daily-learning resolver.

**bookCatalogTree.ts** - only the tree view-model types (`CategoryNode`, `LocalFileItem`). The page never holds the whole catalog: `useBookCatalog.ts` loads one folder at a time from Core (`getCategoryContents`), book details per rendered row (`stores/bookSummaries.ts`).
