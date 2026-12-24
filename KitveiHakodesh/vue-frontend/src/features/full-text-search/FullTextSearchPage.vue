<script setup lang="ts">
import { useFocusSearchOnClick } from '@/composables/useFocusSearchOnClick'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { t } from '@/i18n'
import { ref, computed, inject, watch, onMounted, onBeforeUnmount, onScopeDispose, nextTick } from 'vue'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import { useFullTextSearch, type HeldSearch } from './useFullTextSearch'
import { useFullTextSearchPanelsClose } from './useFullTextSearchPanelsClose'
import { useFullTextSearchFilters, parseSearchQuery } from './useFullTextSearchFilters'
import { useFullTextSearchIndexingStatus, watchFullTextSearchIndexStatus, type IndexBookOrder } from './useFullTextSearchIndexingStatus'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useTabStore } from '@/stores/tabStore'
import { searchCachePinOwner } from '@/stores/tabStatePersistence'
import { navigatesDestinationsInPlace } from '@/webview-host/bridge'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { lsGet, lsSet, lsDelete } from '@/utils/persistence'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import FullTextSearchBar from './FullTextSearchBar.vue'
import FullTextSearchResultsList from './FullTextSearchResultsList.vue'
import SearchStageRow from './SearchStageRow.vue'
import { useSearchResultsKeyboard } from './useSearchResultsKeyboard'
import { useOptionsPanelBinding } from './useOptionsPanelBinding'
import SearchBanner from './SearchBanner.vue'
import FullTextSearchFilterPanel from './FullTextSearchFilterPanel.vue'
import FullTextSearchIndexingOverlay from './FullTextSearchIndexingOverlay.vue'
import FullTextSearchLayout from './FullTextSearchLayout.vue'
import SemanticSearchTab from './semantic/SemanticSearchTab.vue'


const paneNavigation = usePaneNavigation()
// For the page's own keyboard shortcuts: which pane this is, and whether it is the
// focused one (see the window handler below).
const bookViewStore = useBookViewStore()
const tabStore = useTabStore()
const settings = useSettingsStore()

// Capture tabId at mount time — stable for this component's lifetime (/search is keyed by tabId)
const tabId = paneNavigation.activeTabId

// Synchronous localStorage mirror of the scroll position. The canonical per-tab state lives
// in IDB (setTabViewState), but that write is ASYNC — on a page reload (F5) the document is
// torn down before the transaction commits, so the reload-time save never landed and every
// boot restored the PREVIOUS save (tab-switch saves worked because the SPA keeps running
// long enough for IDB to commit). localStorage writes are synchronous and survive teardown,
// so the mirror always holds the latest position; boot prefers it over the IDB value.
// Tab ids restart at 1 in every workspace, so the key carries the workspace's storage id.
const scrollMirrorKey = `search.scroll:${useWorkspaceStore().storageId}:${tabId}`

// In the rail's side panel the results start smaller: a narrow companion column beside the
// book. Still the reader's to change (Ctrl+wheel / Ctrl+±).
const SIDE_PANEL_RESULTS_ZOOM = 85
const inSidePanel = useIsInNavSidePanel()
const hostWindow = useHostWindow()
const defaultZoom = inSidePanel ? SIDE_PANEL_RESULTS_ZOOM : ZOOM_CONFIG.DEFAULT
const zoom = ref<number>(defaultZoom)
const isSearchActive = computed(() => paneNavigation.activeTab?.route === '/search')

const { state: indexingState } = useFullTextSearchIndexingStatus()

// Keep the overlay visible for a short window after indexing completes so the
// "finalizing" message is readable. C# sends isIndexing=false at 100% in one shot —
// without this delay the overlay would disappear before the user sees the message.
const showIndexingOverlay = ref(false)
let overlayHideTimer: ReturnType<typeof setTimeout> | null = null
watch(
  indexingState,
  (s) => {
    if (s.isIndexing) {
      if (overlayHideTimer) { clearTimeout(overlayHideTimer); overlayHideTimer = null }
      showIndexingOverlay.value = true
    } else if (showIndexingOverlay.value) {
      // Was showing — keep it up briefly so the user sees the final state
      overlayHideTimer = setTimeout(() => { showIndexingOverlay.value = false }, 1500)
    }
  },
  { deep: true },
)

const {
  results,
  resultsVersion,
  resultCount,
  matchedTermsOf,
  isSearching,
  stageLabel,
  hasSearched,
  executedQuery,
  searchError,
  unreadableRowCount,
  maxWordDistance,
  requireOrdered,
  allWords,
  setAllWords,
  perWord,
  isOptionsActive,
  sortOrder,
  indexBookOrder,
  setDefaultSortOrder,
  executeSearch,
  cancelSearch,
  clearSearch,
  loadCachedResults,
  clearCachedResults,
  held,
  refine,
  startingSearches,
} = useFullTextSearch(
  () => indexingState.value.isIndexing,
  searchCachePinOwner(tabId),
  // The filter runs inside the search (FTS5 looks only in those books). Read at search time
  // only, after setup, so the filter state (declared below) exists by then.
  async () => ({ rules: catalog.coreRules(), atBookIds: await atScopeBookIds() }),
  // Each stream hands its books to the filter: verdicts known to pass, chains off its frames.
  (rules) => streamBooks(rules),
)

const {
  streamBooks,
  searchQuery,
  isFilterOpen,
  catalog,
  filterActive,
  atFilters,
  atFilterVersion,
  atScopeBookIds,
  atScopeBookIdsNow,
  filteredResults,
  filteredVersion,
  filteredCount,
  filteredBookCount,
  filteredGeneration,
  resultCounts,
  categoryTotals,
  setAtFilters,
  toggleBook,
  toggleCategory,
  checkAll,
  uncheckAll,
  checkVisible,
  handleSearch,
  handleClearSearch,
  handleResultClick,
} = useFullTextSearchFilters(
  () => results.value,
  () => resultsVersion.value,
  () => executedQuery.value,
  matchedTermsOf,
  executeSearch,
  clearSearch,
  // A smaller word distance filters the held results here, no search.
  () => maxWordDistance.value,
)

const searchBarRef = ref<InstanceType<typeof FullTextSearchBar> | null>(null)
/** Opens a result. In the side panel the reader keeps working in the results: the focus goes back to the search field. */
async function openResult(...args: Parameters<typeof handleResultClick>) {
  await handleResultClick(...args)
  if (inSidePanel) void nextTick(() => hostWindow.requestAnimationFrame(() => searchBarRef.value?.focus({ silent: true })))
}
// A click anywhere in the page focuses the search field (silently: no recents popup), so the
// results' keyboard navigation works after a click - in a tab and in the rail's side panel.
const layoutRef = ref<InstanceType<typeof FullTextSearchLayout> | null>(null)
// On this page's own element: the side panel's search and a search tab in the same window each zoom
// only their own results (keys while focus is inside the page). Handled here, the app-zoom fallback
// on the window leaves it alone.
useZoomHandler({ zoom, target: computed(() => (layoutRef.value?.$el as HTMLElement | undefined) ?? null), enabled: isSearchActive })
useFocusSearchOnClick(
  computed(() => layoutRef.value?.$el ?? null),
  () => searchBarRef.value?.focus({ silent: true }),
)
const filterPanelRef = ref<HTMLElement | null>(null)
const resultsListRef = ref<InstanceType<typeof FullTextSearchResultsList> | null>(null)
// The saved position is the row the results scroller is CREATED at (a windowed scroller
// takes its start row as an argument; it is never opened at the top and moved
// afterwards), so it has to be known here, at setup, before the list exists. That is
// what the localStorage mirror is for: it is read synchronously, where the IndexedDB
// copy would only arrive after mount. There is deliberately no IndexedDB fallback.
// A fresh navigation to this page (not Back/Forward, not a tab switch) starts blank.
const startFresh = tabStore.consumeFreshSearch(tabId)
let restoringSavedState = !startFresh
// A returning tab shows its saved query in the box from the first frame (the results follow in onMounted).
// Text typed but not searched before a tab switch (issue #416) wins over the last searched query.
const savedDraft = startFresh ? undefined : paneNavigation.tabs.find((t) => t.id === tabId)?.searchDraft
if (!startFresh) searchQuery.value = savedDraft ?? paneNavigation.tabs.find((t) => t.id === tabId)?.searchQuery ?? ''
// Consumed: the unmount handler writes it again if the box still holds unsearched text.
if (savedDraft !== undefined) tabStore.updateTab(tabId, { searchDraft: undefined })
const _scrollMirror = startFresh ? null : lsGet<{ i: number; o: number }>(scrollMirrorKey)
const initialScrollIndex = ref<number | undefined>(_scrollMirror?.i)
const initialScrollOffset = ref<number | undefined>(_scrollMirror?.o)
const isOptionsOpen = ref(false)
const optionsPanel = useOptionsPanelBinding({
  maxWordDistance, requireOrdered, allWords, setAllWords, perWord, query: searchQuery,
  onSearchModeChanged: () => onSemanticChanged(),
})
const optionsPanelRef = computed(() => (layoutRef.value?.optionsPanel ?? null) as HTMLElement | null)
// Scroll position owned here — updated by SearchResultsList via saveScroll emit
// Set for one tick while the searchRestore watcher is applying a history position, so the
// new-search reset can recognize that navigation no matter which watcher runs first.
let restoringNonce: number | null = null
let lastScrollIndex: number | undefined
let lastScrollOffset: number | undefined

// Clean page (nothing searched yet, no popup open): offer the search options up front
// as a centered card so the user can set them before launching the first search.
const showOptionsCard = computed(
  () => !hasSearched.value && !isSearching.value && !executedQuery.value && !isOptionsOpen.value
     && !indexingState.value.dbNotFound && !searchError.value
     // A tab returning to a saved search restores it asynchronously (onMounted); the saved
     // query is known synchronously, so gate on it or the card flashes before the restore.
     && !paneNavigation.tabs.find((t) => t.id === tabId)?.searchQuery,
)

// In the card the filter toggle is the card's own dropdown button, not the bar's.
const cardFilterBtnRef = computed(() => layoutRef.value?.cardFilterEl ?? null)
const panelToggles = computed(() => ({
  filterBtnRef: showOptionsCard.value ? cardFilterBtnRef.value : layoutRef.value?.dockFilterEl ?? null,
  optionsBtnRef: searchBarRef.value?.optionsBtnRef ?? null,
}))
useFullTextSearchPanelsClose({ searchBarRef: panelToggles, filterPanelRef, optionsPanelRef, isFilterOpen, isOptionsOpen })

// A search on screen follows an option change, once per user action - with the least work:
// a stricter setting filters the held results, a looser one checks only what is not held,
// another query or word option searches afresh (useFullTextSearch.refine).
let rerunScheduled = false
function scheduleRerun() {
  if (rerunScheduled) return
  rerunScheduled = true
  void nextTick(() => {
    rerunScheduled = false
    if (hasSearched.value && executedQuery.value) void refine()
  })
}

watch(
  [
    maxWordDistance,
    requireOrdered,
    allWords,
    perWord,
    () => settings.searchContextMarginWords,
  ],
  () => scheduleRerun(),
)

// The index builds in the background; a search issued before the first segments
// flush returns 'indexNotReady' and the results area shows that error until the
// user searches again. Re-run the pending search automatically the moment the
// index becomes searchable, so results appear without a manual retry.
watch(
  () => indexingState.value.isReady,
  (ready, wasReady) => {
    if (ready && !wasReady && searchError.value === 'indexNotReady' && executedQuery.value) {
      handleSearch(executedQuery.value)
    }
  },
)

// A NEW search starts at the top of its OWN result list. The saved scroll position is
// per-tab (not per-query), so without clearing it here the previous search's index would be
// restored into the new results -- the list would open mid-way instead of at the first hit.
// Only user-initiated NEW searches call this: the filter/sort and index-ready watchers above
// re-run the SAME query and must keep the user where they were.
function resetScrollForNewSearch() {
  // Back/Forward (and picking a search row from the address-bar dropdown) patches
  // `searchRestore` and `searchQuery` in the SAME patch, so this runs for that navigation
  // too -- and its sibling watcher below is deliberately restoring a position. Order between
  // the two watchers is not guaranteed, so defer to the explicit intent whenever the field is
  // still pending: that navigation is a RESTORE, not a new search.
  if (paneNavigation.tabs.find((t) => t.id === tabId)?.searchRestore || restoringNonce != null) return
  initialScrollIndex.value = undefined
  initialScrollOffset.value = undefined
  lastScrollIndex = undefined
  lastScrollOffset = undefined
  lsDelete(scrollMirrorKey)
  // Clear the IDB copy too, not just the mirror. The mirror is only PREFERRED over IDB on
  // boot -- when it is absent the IDB value is still used as the legacy fallback, so leaving
  // it behind means a reload right after a new search would restore the stale index anyway.
  // Go through saveFilterState: setTabViewState REPLACES the whole record, so writing the
  // scroll scalars alone would drop the tab's checked books, filters, zoom and sort order.
  // lastScroll* are already cleared above, so this persists them as absent.
  void saveFilterState(true)
  resultsListRef.value?.cancelRestore()
}

// The results hold the books the search ran in. A filter change that only NARROWS keeps them
// (the page hides the rest); one that reaches books not held searches only those and merges
// their hits in (useFullTextSearch.refine).
watch([catalog.selectionVersion, atFilterVersion], () => {
  // Nothing searched yet (also a tab restoring its rules before its search): nothing to redo.
  // A search starting right now (its '@' books just resolved) already runs in the new scope.
  if (!executedQuery.value || startingSearches.value > 0) return
  void refine()
})

function onSearch(q: string) {
  const { term, atFilters: tokens } = parseSearchQuery(q)
  setAtFilters(tokens)
  paneNavigation.updateActiveTab({ searchQuery: q, title: t('fullTextSearch.tabTitleQuery', { q: term || q }) })
  if (term) {
    resetScrollForNewSearch()
    handleSearch(term)
  }
}
/** The search mode (words / meaning) changed: the shown query runs again in the other mode. */
function onSemanticChanged() {
  if (searchQuery.value.trim()) onSearch(searchQuery.value)
}
// Words and meaning together, or meaning alone (the meaning tab's choice): the shown search runs again the new way.
watch(() => settings.searchCombined, () => { if (settings.searchSemantic) onSemanticChanged() })
function onClearSearch() {
  paneNavigation.updateActiveTab({ searchQuery: undefined, title: t('fullTextSearch.tabTitle') })
  handleClearSearch()
}

// The address bar (and anything else outside this page) launches a search by
// patching the tab's searchQuery. When the tab is already on /search the page
// doesn't remount and restoreFromTab never re-runs, so watch the tab's saved
// query and execute external changes here. The page's own onSearch also patches
// the tab, but by then the local input already holds that value — the equality
// guard skips those self-updates.
watch(
  () => paneNavigation.tabs.find((t) => t.id === tabId)?.searchQuery,
  (q) => {
    if (!q || q === searchQuery.value) return
    searchQuery.value = q
    const { term, atFilters: tokens } = parseSearchQuery(q)
    setAtFilters(tokens)
    paneNavigation.updateActiveTab({ title: t('fullTextSearch.tabTitleQuery', { q: term || q }) })
    if (term) {
      resetScrollForNewSearch()
      handleSearch(term)
    }
  },
)

// A /search → /search navigation that carries a position: picking a search row from the
// address-bar dropdown (or Back/Forward onto one). The page is keyed by tabId alone, so
// navigating in place does NOT remount it and none of the mount-time restore above runs.
// The tab patch carries the position instead (tabStore.applyLocationPosition), and this
// watcher is the consuming half — it seeds the same initialScrollIndex the mount path uses
// and re-arms the results list, whose restore watcher is one-shot.
//
// `searchRestore` and `searchQuery` arrive in the SAME patch, so this watcher and the
// searchQuery watcher above both fire for one navigation. We deliberately do NOT depend on
// which runs first: executeSearch is async and awaits cancelSearch() before clearing
// results, so there is no instant at which "results are already the new set" is guaranteed.
// Seeding the target is safe regardless — the child re-arms rather than restoring on the
// spot, and its watcher waits for the target row to actually arrive.
watch(
  () => paneNavigation.tabs.find((t) => t.id === tabId)?.searchRestore,
  (restore) => {
    if (!restore) return
    // Claim the navigation BEFORE consuming the field: resetScrollForNewSearch checks
    // `searchRestore` to detect a restore-navigation, but consuming it below makes that
    // check fail if this watcher happens to run FIRST. The nonce marks which navigation is
    // spoken for; the flag is cleared on the next tick, once both watchers have run.
    restoringNonce = restore.nonce
    nextTick(() => { restoringNonce = null })
    initialScrollIndex.value = restore.index
    initialScrollOffset.value = restore.offset
    // Consume it, like openTocLineIndex: the field describes ONE navigation, and leaving it
    // set would make an unrelated later patch (a title refresh) re-trigger this restore.
    paneNavigation.updateActiveTab({ searchRestore: undefined })
    // The query this navigation shows — the term the list's `searchQuery` will carry.
    const tabQuery = paneNavigation.tabs.find((t) => t.id === tabId)?.searchQuery ?? ''
    resultsListRef.value?.armRestore(parseSearchQuery(tabQuery).term || tabQuery, { index: restore.index, offsetPx: restore.offset })
  },
)

// Combobox model: the arrows move the results highlight and Enter opens the
// highlighted result — through the same openResult a click goes through. The
// bar forwards its keydown here, and the window handler below covers the rest of the
// page; the bar is a sibling of the list, so either hop goes through this parent.
function onResultsKeydown(event: KeyboardEvent): boolean {
  return resultsListRef.value?.onNavigationKeydown(event) ?? false
}

// The same keys from ANYWHERE on this page, not only from the search field (see useSearchResultsKeyboard).
useSearchResultsKeyboard(isSearchActive, onResultsKeydown)

// `searchQuery` is the field's LIVE text (v-model), so this fires on every keystroke:
// the results on screen are the previous query's until a search is actually run, and a
// highlight left over from them would swallow the Enter meant to search what was just
// typed. Editing the query therefore drops the highlight, and Enter searches again.
watch(searchQuery, () => resultsListRef.value?.clearHighlight())

function onSaveScroll(pos: { scrollIndex: number; scrollOffset: number }) {
  lastScrollIndex = pos.scrollIndex
  lastScrollOffset = pos.scrollOffset
}

function onNavigateToBook(bookId: number) {
  resultsListRef.value?.scrollToBook(bookId)
}

// `keepScrollCleared` is for the new-search reset: it has just nulled the scroll scalars on
// purpose, and recapturing the live position here would write the OUTGOING search's index
// straight back into both the mirror and IDB.
async function saveFilterState(keepScrollCleared = false) {
  // The saved state is still being read back: what the page holds now would overwrite it.
  if (restoringSavedState) return
  // A blank page that never searched must not overwrite the last search Back would return to.
  if (startFresh && !held.value) return
  const captured = keepScrollCleared ? null : resultsListRef.value?.captureScrollPos()
  if (captured) {
    lastScrollIndex = captured.scrollIndex
    lastScrollOffset = captured.scrollOffset
  }
  // The selection is a few rules (absent = everything checked), never a list of book ids.
  const rules = catalog.saveRules()
  const state = {
    searchFilterRules: rules.length ? rules : undefined,
    searchAtFilters: atFilters.value.length ? [...atFilters.value] : undefined,
    searchHeld: held.value ?? undefined,
    searchScrollIndex: lastScrollIndex,
    searchScrollOffset: lastScrollOffset,
    searchZoom: zoom.value !== defaultZoom ? zoom.value : undefined,
    // Persist the sort only when it's not the default — the index's own order (the streamed
    // order) is the reset-on-new-search default, so there's nothing to remember for it.
    searchSortOrder: sortOrder.value !== indexBookOrder.value ? sortOrder.value : undefined,
    searchPerWord: Object.keys(perWord.value).length ? perWord.value : undefined,
  }
  // Mirror the scroll scalars to localStorage FIRST — synchronous, so it lands even when
  // this runs during reload teardown and the async IDB write below never commits.
  if (state.searchScrollIndex != null) {
    lsSet(scrollMirrorKey, { i: state.searchScrollIndex, o: state.searchScrollOffset ?? 0 })
  }
  tabStore.setTabViewState(tabId, state)
}

/** The picked sort becomes the index's order: the service rebuilds the index in it. The
 *  status stream (ended once the index was ready) is reopened so the rebuild shows. */
async function onSetDefaultSortOrder(order: IndexBookOrder) {
  try {
    await setDefaultSortOrder(order)
  } catch (err) {
    console.error('[FullTextSearchPage] setting the default sort order failed:', err)
    return
  }
  watchFullTextSearchIndexStatus()
}

async function restoreFromTab(heldBefore?: HeldSearch) {
  const savedQuery = paneNavigation.activeTab.searchQuery
  if (!savedQuery) return
  searchQuery.value = savedDraft ?? savedQuery
  const { term, atFilters: tokens } = parseSearchQuery(savedQuery)
  setAtFilters(tokens)
  paneNavigation.updateActiveTab({ title: t('fullTextSearch.tabTitleQuery', { q: term || savedQuery }) })
  // The results were cached under the scope they were searched in (wider than the filter
  // when it only narrowed since); the page filters them to the current one as before.
  const fromCache = await loadCachedResults(term || savedQuery, heldBefore)
  if (!fromCache) handleSearch(term || savedQuery)
}

onMounted(async () => {
  // A fresh page is focused by the layout's barInCard (the bar is moved into the card after mount).
  if (startFresh) return
  try {
    await restoreSavedState()
  } finally {
    restoringSavedState = false
  }
  // Silent focus: place the cursor in the search field on restore without popping the
  // recent-searches popup. The restored query is often a prefix of a longer recent search, so a
  // non-silent focus would open the suggestion dropdown unbidden the moment the tab restores.
  // selectAll: the restored term is one the user has already searched, so the likely next
  // move is a NEW search — pre-selecting it means typing replaces it instead of appending.
  // Editing the old term is still one click or arrow key away.
  searchBarRef.value?.focus({ silent: true, selectAll: true })
})

async function restoreSavedState() {
  const saved = await tabStore.getTabViewState(tabId)

  // A tab saved with the old book-id list restores as "all" (no migration of persisted data).
  // Awaited: the selection is part of the search (and its cache key), so it must be in
  // place before restoreFromTab looks the results up.
  if (saved?.searchFilterRules?.length) await catalog.restoreRules(saved.searchFilterRules)

  if (saved?.searchPerWord) perWord.value = saved.searchPerWord

  if (saved?.searchAtFilters?.length) {
    setAtFilters(saved.searchAtFilters)
  }

  // Restore zoom BEFORE restoring scroll — zoom changes the rows' heights, so a scroll
  // restored before the zoom applies lands the list in the wrong place.
  if (saved?.searchZoom != null) {
    zoom.value = saved.searchZoom
  }

  // The saved scroll position was read from the localStorage mirror at setup - it is the
  // row the results scroller is created at. Nothing here restores it after the fact.

  // Restore search query and results from cache/session. The results list creates its
  // scroller AT the saved row once that row is among the results - nothing scrolls to it.
  await restoreFromTab(saved?.searchHeld)

  // Restore the per-tab sort AFTER restoreFromTab: executeSearch() resets sortOrder to
  // the streamed order synchronously at its start, so setting it here wins. For cache-restored
  // results the sortOrder watch re-sorts immediately; for a live re-search the value is
  // read by finalizeSort() when that search completes.
  if (saved?.searchSortOrder) sortOrder.value = saved.searchSortOrder
}

// Save filter state whenever the page goes hidden, the host closes, or the page unmounts.
// The shared flush (persistenceFlush) covers browser hide/unload AND the WebView2 host's
// close, which fires no browser event; unmount is handled below.
// /search is keyed by tabId so unmount = this tab's search instance is gone (tab switched or closed).
onScopeDispose(registerPositionCapture(() => { saveDraft(); return saveFilterState() }, tabId))
/** Keeps unsearched text in the box across a tab switch (issue #416) and a restart; close drops it, and so does
 *  in-place navigation - except where every page opens in the one tab (Word, dev) and the nav button returns here. */
function saveDraft() {
  const tabNow = tabStore.tabOrStandIn(tabId)
  if (!tabNow) return
  const here = tabNow.route === '/search'
  const searchedText = (here ? tabNow.searchQuery : tabNow.lastSearchQuery) ?? ''
  const draft = (here || navigatesDestinationsInPlace) && searchQuery.value !== searchedText ? searchQuery.value : undefined
  if (draft !== tabNow.searchDraft) tabStore.updateTab(tabId, { searchDraft: draft })
}
onBeforeUnmount(() => {
  // Stop the backend search. This page is NOT kept alive — it unmounts on a tab switch,
  // on a same-tab navigation to another route, and on tab close. Without this, the C#
  // search thread (or the dev service stream) keeps grinding through a full-corpus query
  // for a page nobody is looking at, and its batch events land on a dead component.
  // Fire-and-forget: cancelSearch tears down the local listeners synchronously and only
  // the FtsSearchCancel bridge round-trip is async, which unmount need not await.
  if (isSearching.value) void cancelSearch()

  // If the tab no longer exists in the store, it was closed — clear its cache entry
  // since the results are no longer needed for session restore or tab switching.
  // If the tab still exists, the user just switched away — keep the cache for restore.
  const tabStillExists = !!tabStore.tabOrStandIn(tabId)
  if (!tabStillExists && executedQuery.value) {
    clearCachedResults(executedQuery.value)
    lsDelete(scrollMirrorKey) // tab closed — drop its scroll mirror too
  }
  saveFilterState()
  saveDraft()
  if (overlayHideTimer) clearTimeout(overlayHideTimer)
})
</script>

<template>
  <FullTextSearchLayout
    ref="layoutRef"
    :show-options-card="showOptionsCard"
    :is-options-open="isOptionsOpen"
    :is-filter-open="isFilterOpen"
    :options-binding="optionsPanel"
    :card-filter-label="$t('fullTextSearch.bar.filterBooks')"
    :card-filter-active="filterActive || atFilters.length > 0"
    dock-filter-button
    :options-extra-tab-label="$t('fullTextSearch.semantic.tab')"
    @close-options="isOptionsOpen = false"
    @toggle-filter="isFilterOpen = !isFilterOpen"
    @bar-in-card="searchBarRef?.focus({ silent: true })"
    :instance-key="String(tabId)"
  >
    <template #options-extra>
      <SemanticSearchTab @removed="optionsPanel.on['update:searchByMeaning'](false)" />
    </template>
    <template #bar>
      <FullTextSearchBar
        suggest-at-books
        ref="searchBarRef"
        v-model:search-query="searchQuery"
        :is-searching="isSearching"
        :result-count="filteredCount"
        :total-result-count="resultCount"
        :filter-count="0"
        :filter-active="filterActive"
        :at-filter-count="atFilters.length"
        :is-options-open="isOptionsOpen"
        :is-options-active="isOptionsActive || settings.searchSemantic"
        :by-meaning="settings.searchSemantic"
        :show-options-toggle="!showOptionsCard"
        :show-filter-toggle="false"
        :results-keydown="onResultsKeydown"
        v-model:sort-order="sortOrder"
        :index-sort-order="indexBookOrder"
        offer-default-sort-order
        @set-default-sort-order="onSetDefaultSortOrder"
        @search="onSearch"
        @cancel="cancelSearch"
        @toggle-filter="isFilterOpen = !isFilterOpen"
        @toggle-options="isOptionsOpen = !isOptionsOpen"
        @clear="onClearSearch"
      />
    </template>
    <template #results>
      <!-- Results count at the search bar's side, books count at the filter toggle's side. -->
      <SearchStageRow split>
        <span v-if="isSearching">
          {{ stageLabel }}
          <span v-if="filteredCount" class="search-stage-count">{{ filteredCount.toLocaleString() }}</span>
        </span>
        <span v-else-if="resultCount" dir="auto">
          <span class="search-stage-count">{{ filteredCount.toLocaleString() }}<template v-if="filteredCount < resultCount"> / {{ resultCount.toLocaleString() }}</template></span>
          {{ $t('fullTextSearch.results') }}
        </span>
        <span v-else />
        <span v-if="filteredBookCount">{{ $t('fullTextSearch.booksCount', { n: filteredBookCount.toLocaleString() }, filteredBookCount) }}</span>
      </SearchStageRow>
      <!-- Rows the search could not decode were skipped (issue #13): say so, the results may be incomplete. -->
      <SearchBanner
        v-if="unreadableRowCount > 0"
        severity="warning"
        :message="$t('fullTextSearch.error.unreadableRows', { count: unreadableRowCount.toLocaleString() })"
        @dismiss="unreadableRowCount = 0"
      />
      <FullTextSearchResultsList
        ref="resultsListRef"
        :results="filteredResults"
        :results-version="filteredVersion"
        :results-generation="filteredGeneration"
        :search-query="executedQuery"
        :is-searching="isSearching"
        :has-searched="hasSearched"
        :search-error="searchError"
        :db-not-found="indexingState.dbNotFound"
        :index-build-failed="indexingState.buildFailed"
        :initial-scroll-index="initialScrollIndex"
        :initial-scroll-offset="initialScrollOffset"
        :zoom="zoom"
        @result-click="openResult"
        @save-scroll="onSaveScroll"
      />
    </template>
    <template #filter>
      <FullTextSearchFilterPanel
        ref="filterPanelRef"
        :catalog="catalog"
        :category-totals="categoryTotals"
        :result-counts="resultCounts"
        :has-searched="hasSearched"
        :at-filters="atFilters"
        @toggle-book="toggleBook"
        @toggle-category="toggleCategory"
        @check-all="checkAll"
        @uncheck-all="uncheckAll"
        @check-visible="checkVisible"
        @close="isFilterOpen = false"
        @update:at-filters="setAtFilters"
        @navigate-to-book="onNavigateToBook"
      />
    </template>
    <template #overlay>
      <FullTextSearchIndexingOverlay v-if="showIndexingOverlay" :state="indexingState" />
    </template>
  </FullTextSearchLayout>
</template>

