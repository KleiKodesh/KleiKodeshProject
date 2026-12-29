# full-text-search

Full-text search using Category and book filters, virtual-scrolled results, indexing progress bar.

## Components

**FullTextSearchPage.vue** — orchestrates search bar, filter panel, results list, and indexing overlay. Manages per-tab zoom via `useZoomHandler` — zoom is stored in `TabState.searchZoom` (IDB, per-tab) and passed as a prop to `FullTextSearchResultsList`.

**FullTextSearchBar.vue** — search input with filter toggle button.

**FullTextSearchResultsList.vue** — virtual-scrolled results list. Accepts `results` (filtered), `totalResults` (unfiltered count), and `zoom` (optional number, 50–200). Applies zoom as a font-size scaling on the scroller element. Shows live count during streaming.

**FullTextSearchFilterPanel.vue** — filter dropdown under the search bar. Contains the category/book tree and a book-name search input at the bottom. The book-name query is owned by `useFullTextSearchFilters` (via `v-model:filter-book-query`) so it persists when the panel closes. When a query is typed the tree is replaced by a flat matching-book list (`FullTextSearchFilterBookList`). Tree and list always hold every item, with results or without: rows only show counts, nothing is hidden (user, 2026-12-28).

**FullTextSearchFilterRow.vue** — one row of the filter tree (category, book or computer file, with checkbox), drawn by TreeView. **fullTextSearchFilterTree.ts** builds the rows and the per-category totals and check states once per change.

**FullTextSearchFilterBookList.vue** — flat list of books shown inside the filter panel when the user types a book-name query. Same row styling as the tree nodes.

**FullTextSearchIndexingOverlay.vue** — full-screen overlay shown while the Bloom index is being built.

**FullTextSearchOptionsPanel.vue** — search options panel. Provides conjunction mode toggle (AND/OR), category proximity filtering, and search scope controls.

## Composables

**useFullTextSearch.ts** — executes Bloom filter searches via the C# backend. Supports incremental caching: each batch is written to `searchCacheStore` as it arrives. On re-search or tab restore, cached partial results are shown immediately and the C# stream resumes after the last cached hit's index position (`resumeAfterPosition`). All search execution goes through here.

**Search by meaning and combined search** — the options panel's extra tab (`semantic/SemanticSearchTab.vue`) turns on search by meaning (`settings.searchSemantic`); it also offers "words and meaning together" (`settings.searchCombined`). A combined search is the full-text stream with the search by meaning merged into its head, in C# (Core `SemanticSearch/CombinedSearch.cs`, op `combinedSearchStream`, frames as `ftsSearchStream`'s): `useFullTextSearch` reads it as it reads a full-text search, without the cache. The semantic source is the app's current one (Core `SemanticEngineSource`: a keyed vector set when there is one, else the pack).

**useFullTextSearchIndexingStatus.ts** — polls the C# backend for indexing progress. Use this to drive the overlay and any other indexing-dependent UI.

**useFullTextSearchFilters.ts** — owns all filter state: the catalog selection (`useCatalogFilter.ts`: rules, lazy tree, result books' category chains - no catalog in memory), the @ tokens, `isFilterOpen`. A result is shown when Core's selection verdict for its book (FilterBooksBySelection, asked once per new result book) keeps it and, with @ tokens, its book matches one. Modify filter behavior here, not in the components.

**fullTextSearchTypes.ts** — TypeScript types for the search feature.

## Cache

`searchCacheStore` (in `src/stores/`) persists search results in the `app-search-cache` IDB database. Each entry stores `{ results, complete }`. Batches are appended incrementally so partial results survive tab switches and app restarts. LRU-capped at 100 queries. Each entry also keeps the identity of the index its hits came from (the stream's `indexStamp`): when the index changed since, the search runs again from the start. One place compares them (`bringUpToDate`): after a restore it waits until no build and no library update runs (`isIndexSettled`), then searches again at most once; meanwhile the results stay. Each entry also keeps the search's saved matcher (the stream's `matcher`, a few hundred bytes for plain words): a row not marked yet, or shown with another context size, is marked with it from its line's text (`ftsMarkLines`), with no search and no index, so rows are marked the same while the index is updated, replaced or closed. A matcher the service refuses (another engine version) brings one new search. A search interrupted before it was done (index not ready, `stopped`, or `superseded` by another tab's search) goes on by itself after its last hit once the index can be read, and waits its turn (`afterOthers`), so two tabs never end each other's searches in turns. A failed build does not end the waiting: a later build or reset is picked up.
