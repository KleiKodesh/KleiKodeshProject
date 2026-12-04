# home

Home page: a unified quick-search bar above one collection of suggested cards.

**HomePage.vue** — page shell. Owns the layout (scrolling search + tile group above, fixed date bar below), the search input markup, tile keyboard traversal, and cold-start focus. It wires the composables below and holds no search, tile, or date logic of its own.

**Wide: the search + tile group is vertically centered. Narrow: anchored to the top.** The breakpoint is 720px, expressed as a CSS container query on `.home-page` rather than a media query, so a split pane is judged on its *own* width — half a wide monitor is a narrow pane and gets the top layout. The centering uses plain `justify-content: center`, **not** `safe center`: `safe` falls back to top-alignment as soon as the content overflows the scroll area, which made the placement depend on how many tiles there happened to be rather than on width — with a long tile list the page read as top-anchored even on a wide screen. Overflow stays reachable because the sticky search blanket pins the bar while the tiles scroll under it.

**The search bar and the card collection share one width cap** (`--home-content-width` on `.home-page`). The cards are a CSS grid (`auto-fill`, min 220px), so they reflow by width alone.

**The search pill is 30px tall at every width**, the same height `components/TopSearchBar.vue` gives the catalog, dictionary and every other page that uses it; the 13px field font already matches. It is deliberately not a hero-sized bar on wide panes — one search bar height across the app beats a per-page one. Keep the two in step: if TopSearchBar's height changes, change `.home-search-bar` here too.

**HomeSuggestionCard.vue** — one card: icon, title line, muted path line (wraps to two lines then clips, never overflows). Calls `card.open(newTab)`; history cards also get pin/remove actions (hover, or long-press on touch). Card data shape: `homeSuggestionCard.ts`.

**useHomeSuggestionCards.ts** — the ONE card collection, in order: history (`useHomeHistoryCards.ts`: recent documents, then frequent folders), today's learning (`useHomeDailyLearning.ts`), then the navigation destinations (`useHomeNavCards.ts`). The destination list must be kept in sync with `AppTitleBarNavDropdown.vue`; neither is derived from the other.

**Book card path = full resume path**: catalog category path (stored on the recents entry, `categoryPath`) › book title › TOC breadcrumb of the saved position (`tocPath` on `tabStore.recentLocations` for the same document key). Built by `homeResumePath.ts`. Opening a book card applies that same recents location (`tabStore.locationPatch`), so it resumes where the path says.

**Popularity, not recency.** Both dynamic tile groups — the opened documents and the frequently-visited folders — rank by *time-decayed frequency*: each visit adds a point and accumulated points halve every 14 days, so what you open daily outranks what you glanced at an hour ago. The model lives in `stores/popularityScore.ts` and is shared by `recentLocations` (the documents - the same list the address bar dropdown shows newest first) and `frequentFoldersStore`. Scores decay lazily (each entry records when its score was last computed), so there is no sweep and a long-closed app still comes back correctly aged.

**Frequently visited folders.** `stores/frequentFoldersStore.ts` counts which folders files are opened from. They appear as cards right after the recent-document cards, carrying the same pin and trash actions; clicking one opens the file dialog already pointed at that folder.

**How many dynamic tiles there are is a flat count, not a width calculation.** The two groups share `MAX_HISTORY_CARDS` (18) between them at every window size. It used to be `DYNAMIC_TILE_ROWS` × tiles-per-row plus the static row's leftover tail, which meant a nine-wide window showed 45 dynamic tiles while a narrow one showed about ten — same user, same work — and the static row's wrap point nudged the total on top of that. These lists are a shortlist of what you are actually working in, and that does not change when you resize the window.

Folders get **half** the dynamic tile budget (rounded down) or `MAX_FOLDER_CARDS` (6), whichever is lower: they earn their points from the same opens the documents do, so an unsplit budget would let a morning's work in one folder push the documents off the page. The flat 6 sits below half of 18 on purpose, so it is the binding limit rather than dead code — folders are the shorter list in practice and the documents take the slack. The half-share is a ceiling, not a reservation: when there are fewer folders than that the documents take the slack. Both limits are ceilings on the folders rather than reservations, so with the documents switched off the folders still stop at 6 and the rest of the budget simply goes unused rather than filling the page with folders. Visits are recorded in `tabStore.trackTabNavigation`, which deliberately skips HebrewBooks downloads — those land in our own cache directory, which the user never chose.

**useHomeSearchBar.ts** — the hero search bar's own state: dropdown open/closed, its fixed-position anchor (computed once on open, never tracked reactively — reactive tracking fights the dropdown's `scrollTop`), the animated typing placeholder, and the input's keyboard handling. Knows nothing about where results come from or where selecting one navigates.

**useHomeSearchNavigation.ts** — turns a dropdown selection or a recently-opened tile into a navigation. Owns all four `onSelect*` handlers (catalog book, catalog TOC entry, HebrewBooks book, local file), `openRecentEntry`, and `openFullTextSearch`. Every handler honours Ctrl/⌘-click for open-in-new-tab. This is the only file in the feature that touches `tabStore` / `localFileStore` / the bridge.

**HomePageDateBar.vue** — the bottom bar: clock, nearest zman, Hebrew date and daily learning, each opening its own in-app dropdown (world clock: HomeWorldClockDropdown; month: HomeCalendarPopup, whose "open full" opens the calendar widget). The Hebrew date rolls over at צאת הכוכבים rather than civil midnight, reusing `useNextZman`'s tzeit as the single source of truth.

**useHomeDateBarFit.ts** — keeps the date bar on one line by dropping optional items by priority (clock first, then the zman) instead of wrapping. Handles resizes itself; call `remeasure()` when the bar's *content* changes.

**homeDateInfo.ts** — loads the Hebrew date and Daf Yomi for the date bar. No `use` prefix: a plain module with lazy-loaded shared state, not a reactive composable.

**homeDailyLearningTargets.ts** — pure: for each daily-learning cycle, which book (title + library section) and which TOC path to open (daf, perek, klal/seif, gate/chapter).

**homeDailyLearningResolver.ts** — every card's book and place in one service call (`resolveDailyLearning`; Core `SeforimDbDailyLearningTargets`: spelling-folded title match preferring the base text, the TOC path walk, alt TOCs, line anchors).

**homeDailyLearningBookMatch.ts** — `normalizeHeadingText`, for wording the cards.

**useNextZman.ts** / **NextZmanPopup.vue** — nearest-zman computation and the all-times list (date-bar popup and the zmanim widget).

## Search bar wiring

The search engine and the results dropdown are NOT here — they live in `features/global-search/` (`useGlobalSearch.ts`, `GlobalSearchDropdown.vue`), because the title-bar `AddressBar` shares them. This feature owns only the home page's own instance of the search UI: `HomePage.vue` holds the input markup and refs, `useHomeSearchBar.ts` owns the dropdown's open/anchor/keyboard state, and `useHomeSearchNavigation.ts` turns selections into navigation. Result fetching comes from `useGlobalSearch`.

The search bar wrapper (`searchBarRef`, in `HomePage.vue`) is the `useDropdownClose` target — clicking anywhere outside the wrapper closes the dropdown. The dropdown opens on `@input` when the query is ≥ 2 chars, and on `@focus` when results already exist. The search answer (catalog, HebrewBooks and files in one call) opens it once it lands, via `openWhenAsyncResultsArrive`.

`close()` and `reset()` are deliberately different: `close()` only hides the dropdown and preserves what the user typed (used when clicking away), while `reset()` also clears the query and the fetched results (used on Escape, on submit, and after any navigation).

Dependencies point one way: `useHomeSearchBar` knows nothing about navigation. It reports intent via `onSubmit` and `onDropdownKeydown`, and `HomePage.vue` decides what those mean. Keep it that way — having the bar call into `useHomeSearchNavigation` directly would create a cycle, since navigation needs `reset` from the bar.

Keyboard navigation follows the combobox model (`useInputListNavigation`): focus never leaves the input. The input's keydowns are forwarded to `GlobalSearchDropdown.onSearchInputKeydown`, which moves a highlight through the flattened item list; Enter with a highlight activates the row, Enter without one submits the full-text search. While the user is arrowing, the page pauses `useGlobalSearch` so async results don't reshuffle the list under the highlight; typing resumes it.

## Card visibility rules

**The navigation cards are hidden entirely while this pane's nav rail (`AppNavSidebar`) is showing.** The rail holds the same destinations on every page (its tail collapsing into a `more` flyout in a short pane), so beside it the tiles are pure duplication; what home then shows is what the rail cannot — the search bar, the frequent folders and the recent documents. Turning the rail off (per pane — `settingsStore.getNavSidebarVisible(paneId)`, injected as `paneId`) brings the whole row straight back. The freed rows are deliberately **not** given to the dynamic groups: the page gets shorter, the lists do not get longer — the dynamic budget is a flat count and does not move with the static row at all. The grid's width cap still measures the full static row even while it is hidden, so the remaining tiles keep the same grid instead of spreading across the window.

While the row IS shown, the first two tiles are DB-dependent and swap based on DB state. All other tiles are visible regardless of DB state.

When `isHosted && !dbReady`: the first two tiles are **הורד מסד ספרים** and **בחר מסד ספרים**, which let the user set up a database.

When DB is available (or not hosted): the first two tiles are **ספרים** and **חיפוש**, which require a DB to function.

Beyond those first two and the rail rule above, never hide or conditionally render individual tiles — the rest (פתח קובץ, היברו-בוקס, חיפוש קבצים, מילון, לוח שנה, מידות ושיעורים, הגדרות) come and go only as one row.

Workspaces (סביבות עבודה) is deliberately **not** a tile and not a page: it is a picker, reached from the shell's own menus (`layout/WorkspaceMenu.vue`), not a place you navigate to.
