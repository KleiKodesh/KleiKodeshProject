# src/stores

Pinia stores, plus a couple of plain state-infrastructure modules. Owns all *structured* persistence — everything in IndexedDB, and the localStorage slices below. Features may read and write their own scalar settings through `lsGet`/`lsSet` directly; they must not touch an IDB API.

Not everything here is a Pinia store. `tabStatePersistence.ts` and `bookLastRead.ts` are plain modules: they hold no reactive state, but both `tabStore` and feature composables use them, so they belong in neither a feature folder nor `utils`. Anything named `*Store.ts` is a Pinia store; anything else here is not.

**Storage keys and schemas live with their owner, never centrally.** `persistence.ts` is a driver and holds neither. Each module defines the disk names for the values it owns and the shape of what it writes:

| Owner | Defines |
| --- | --- |
| `settingsStore` | the ~42 app settings keys, and `clearPersistedSettings` (settings-vs-structural reset) |
| `bookViewStore` | the book-view UI-state keys (`bookView.*`) |
| `workspaceStore` | `Workspace`/`WorkspaceList`, `workspaces.list`, the exported `tabsListKey(wsId)`, and `deleteWorkspaceData` |
| `tabStatePersistence` | `TabState`/`BookState`, and the `app-tabs` key layout (`tab:`, `book:`) |
| `bookLastRead` | `LastReadState`, and the 1000-entry on-disk cap |
| `themeStore`, feature modules | their own single keys |

Every localStorage key is namespaced `area.name` so two owners can never claim the same slot — localStorage has one flat namespace, and a collision silently overwrites with no error. Never add a bare key. Structural keys use the `tabs:` and `workspaces.` prefixes, which is how `clearPersistedSettings` preserves them without a hardcoded name list.

A database may be opened outside `persistence.ts` only when its schema needs something the driver cannot express — in-line keys, secondary indexes, or multiple object stores. `hebrewBooksHistoryStore` qualifies (`keyPath: 'id'` plus a `lastAccessed` index); such an owner must also export a `drop*` function for `appResetState` to call.

Initialization order matters: `workspaceStore` must init before `tabStore`. See `main.ts`.

**tabStore** — central store. Tab lifecycle and navigation. Most features read from it. It re-exports the persistence API from the two modules below, so callers keep using `tabStore.getBookViewState(...)` etc. as before.

**tabStatePersistence.ts** — the `app-tabs` slice: everything keyed by workspace + tab. `TabState` get/set (search filters, scroll restore, per-tab zoom), `BookState` get/set/clear (reading position and commentary layout, per tab *and* book), the in-memory book-state cache, and `deleteAllStateForTab(tabId)`. Use that last one for teardown — it drops the `TabState`, every `BookState` beneath the tab, and the cache entries together, and every close path calls it. A closed tab's reading position is not lost with it: `disposeClosedTab` copies it into the tab's location record first (see `navLocation.ts`). Also exposes `peekTabViewState` / `peekBookViewState`, synchronous reads of the write-through caches, for callers that must capture a position mid-navigation and cannot await.

**The three tab collections.** The app follows the browser model, and the three are deliberately separate — same idea of "a place", different scope and different eviction:

| | browser equivalent | scope | lifetime | eviction |
|---|---|---|---|---|
| `tabStore.tabs` | open tabs | window | until closed | closed → removed |
| `recentLocations` | History + Recently-closed (address bar dropdown + home page cards) | per workspace, persisted | outlives the tab | popularity + pins, deduped per document |
| `navHistory` | Back/Forward stack | ONE tab | dies with the tab | in memory only |

**navLocation.ts** — the shared record. A `NavLocation` is SELF-DESCRIBING: it carries its own `position`, so it does not depend on any live tab. That is what decouples recents from tabs. Also owns `locationKey` (document identity, for dedupe) and `isRecordableLocation` (home, the singletons and an empty search page are not places worth remembering — navigating onto one records nothing, so pressing Home does not bury the book you were reading).

**recentLocations.ts** — the `app-recent-tabs` slice: locations visited, persisted per workspace, capped at `RECENT_LOCATIONS_MAX` (50) by popularity (pins stay) and deduped per document so revisiting a book bumps its row rather than stacking duplicates. Selecting one navigates the current tab; removing one closes nothing.

**navHistory.ts** — per-tab Back/Forward, in memory. A list plus a cursor rather than two stacks, because navigating from anywhere other than the end must TRUNCATE the forward branch — the rule that makes back-then-navigate behave as people expect. Besides `stepHistory` (±1), it exposes `jumpHistory` (cursor straight to an index), and `historyEntries` / `historyCursor` for the title bar's hold-to-show history dropdown; jumps go through `tabStore.goHistoryToIndex`, which shares the move logic with `goHistory` so neither records a new frame.

Recording happens in `tabStore.applyTabPatch`, and only when a patch changes which DOCUMENT a tab shows (`isNavigationPatch`). `tocPath` arrives on every scroll event, so treating it as a navigation would push a history frame per scroll. The native chrome tab strip mirrors `tabs`, never these lists. Patches that merely COMPLETE an already-recorded navigation — a file restore arriving with the served URL and route — go through `tabStore.updateTabWithoutHistory`, so Back never needs two presses to leave a restored file.

**bookLastRead.ts** — the `app-lastread` slice: the global per-book last-read position. Not tab-scoped, and it deliberately outlives tab close — that is what separates it from `BookState`, which has nearly the same shape but describes one tab's view of a book. Owns `LastReadState` and both caps: the 200-entry in-memory cache and the 1000-entry on-disk cap. Always write through `setLastReadPos()` so both are applied. Use `updateActiveTab` for in-place navigation, `openTab` only for explicitly creating a new tab, and `navigateToSingleton(route, pane, openInNewTab)` for singleton routes (singletons are enforced per-pane).

**mergeTabLists.ts** - all Word panes show one tab list (`tabStore.ts`, "One tab list in all Word panes"; the desktop app has its own). A pane never writes its copy over the stored list: `syncTabs` merges what it changed since its last save, announces `tabs` (`webview-host/sharedData.ts`), and the other panes merge and take the result. Opening, closing, moving, pinning and going to another page reach every pane; which tab is on screen, and the place in the text, are each pane's own. A closed tab is told by its id in `closed`, never by its absence. A tab with unsaved edits in a pane stays open there when another pane closes it, until they are saved. In single tab mode panes are independent and only save; when tabs are turned on they come together, each keeping its page. A file that fails to load in one pane leaves the shared tab as it is (`keepsTabForLater`). In tabs mode every tab is saved, the catalog and searches too.

Split view (a second pane inside one tab): the second pane is an ordinary entry of `tabs` with `splitOf: <host id>`; the host holds `splitRatio`. `tabsIn`, `mruTabs`, `activeIdIn` and the strip never list it, and activating it activates its host. `openSplitPane(hostId, fields)` opens or navigates it (never through `openTab`, which in a strip-less host would navigate the tab itself), `splitTab` opens it on home, `closeSplitPane` closes it (PDF edits guard), `showBeside(tabId, fields)` puts content in the OTHER pane of the same tab (the book view's HebrewBooks editions and the search results' split view, `composables/useOpenSearchResult.ts`, use it; `otherPaneOf(tabId)` names that pane). `reconcileSplitPanes` (a watcher, and once in `init`) closes a pane whose host is gone and moves it with its host between windows. Persisted with the tab list (whatever its route); duplicate, reopen-closed (`ClosedTab.split`) and the cross-window move (`webview-host/tabMove.ts`, `MovedTab.split`) carry it; a move or a close-window asks about unsaved PDF edits in the pane too. **Keys**: the pane the reader last clicked or focused takes the page keys (`setKeyPane` / `keyTabOf` / `takesKeys`, transient): find, zoom, panels, print, Back/Forward and Home act on that pane only; Ctrl+W still closes the whole tab.

Persistence: the tab list is saved to localStorage per workspace under `KEYS.tabsList(wsId)` as `{ tabs, activeTabId, nextId }`; singleton-route tabs and in-memory-only fields (e.g. `localFileVirtualUrl`) are stripped before saving. Per-tab and per-book view state go to IndexedDB (`KEYS.tab`, `KEYS.book`).

**bookViewStore** — book viewer UI state: toolbar visibility, search bar position, and per-tab+book zoom map. Read `zoom` as a computed for the active tab and book.

**settingsStore** — all app-wide settings. Each setting has its own localStorage key and is watched individually so only the changed key is written. Add new settings here, not as local component state.

To add one: put a default in `DEFAULTS`, declare a `ref`, call `loadSetting(KEYS.X, theRef)` inside `init()`, call `persistSetting(theRef, KEYS.X)`, and export the ref. Consumers then just assign it — the watcher persists. Per-feature *display* preferences belong here too (`fileSearchSortOrder`); only genuinely per-tab state belongs on the tab.

**No catalog store.** The page never holds the whole catalog: folders load one at a time from Core (`getCategoryContents`), book details per rendered row (`bookSummaries`).

**workspaceStore** — workspace management. All tab and book IDB keys are workspace-scoped. Switching workspaces changes `activeId` and reloads tabs.

**navSidePanelTabs.ts** — the stand-in tabs the rail's side panel draws its pages on: one per page and app window, with a lasting id, saved in their own record (`nav-side-panel.tabs:<storageId>:<window>`). Never in the tab list; `tabStore.updateTab` reaches them by id.

**Per-workspace display state.** A workspace keeps its own layout: tabs, scroll and book state (above), the desktop app's windows and where each was when it was left (`windowLayoutKey`, `switchWorkspaceAndReload.ts`), plus the nav side panel (open, route, width), the book-view toolbar, the home / books / user-space / websites view modes and the three side-panel modes (book, FastDocView, PDF). Their disk names come from `workspaceDisplayKey(name)` (`ws-display:<storageId>:<name>`; settingsStore wraps them with `inWorkspace`, the side-panel modes use `useWorkspaceDisplayRef`). Display settings are written through `workspaceStore.saveDisplaySetting`, which skips the write once the workspace was switched or deleted. Per-tab keys that sit outside the `app-tabs` database (`search.scroll`, `folder-search.*`, `folder:tab:`) also carry the storage id, since tab ids restart at 1 in every workspace. `deleteStorageIdData` removes all of them. Reusable data and app settings (fonts, search options, caches, theme, zmanim) stay global.

**localFileStore** — Local file and Word file state. Manages conversion, HebrewBooks download state, and PDF/HTML tab session restore. Listens to C# push events. Any code opening or closing a local file tab should go through this store.

**localFileTabLazyRestore** — `restoreLocalFileTabsLazily()`, called once from `main.ts`: restores the persisted /pdf-view and /html-view tabs through `localFileStore.restoreTab`, but only the active tab per pane at boot; every other one is restored the first time it becomes active.

**searchCacheStore** — LRU cache for full-text search results, capped at 100 entries. Do not cache search results anywhere else.

**hebrewBooksHistoryStore** — owns the `app-hb-history` IDB database. Tracks which HebrewBooks PDFs the user has downloaded, LRU-capped at 25 entries. All history reads and writes go through here — do not import from `persistence.ts` for this database anywhere else.

**recentLocations** — the `app-recent-tabs` IDB slice, per workspace: ONE list behind the address bar dropdown (newest first) and the home page document cards (pinned first, then by **popularity** - a visit adds points that decay; scoring in **popularityScore**, shared with `frequentFoldersStore`). Library switch prunes book and search entries; files, HebrewBooks and sites stay. Held live as `tabStore.recentLocations`.

**popularityScore** — the ranking model behind both dynamic home-tile groups: time-decayed frequency (a visit adds a point, points halve every 14 days), decayed lazily on read rather than by any sweep. Also owns the two rules that stop a full list freezing against newcomers — pins may not fill every slot, and the entry just visited is never evicted. Pure functions, no state, no IDB.

**frequentFoldersStore** — owns the `app-frequent-folders` IDB database. Tracks which folders files are opened from, ranked by the same **popularityScore** model; the home page shows the highest-ranked as tiles that reopen the file dialog in that folder (they get half the dynamic tile budget, so how many depends on the window width). HebrewBooks downloads are excluded (they land in our own cache directory, which the user never chose).

**pdfOcrStore** — Pinia store for PDF OCR state. Manages OCR activation toggle, script selection (Hebrew/Rashi/mixed), and the skip-existing-text flag.
