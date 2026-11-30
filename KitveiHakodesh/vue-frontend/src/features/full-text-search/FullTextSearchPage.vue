<script setup lang="ts">
import { useFocusSearchOnClick } from '@/composables/useFocusSearchOnClick'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { t } from '@/i18n'
import { ref, computed, inject, watch, onMounted, onBeforeUnmount, onScopeDispose, nextTick } from 'vue'
import { useEventListener } from '@vueuse/core'
import { IconFilter20Regular } from '@iconify-prerendered/vue-fluent'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import { useFullTextSearch, searchScopeKey, WHOLE_LIBRARY, type SearchScope } from './useFullTextSearch'
import { isSelectionWithin } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { useFullTextSearchPanelsClose } from './useFullTextSearchPanelsClose'
import { useFullTextSearchFilters, parseSearchQuery } from './useFullTextSearchFilters'
import { useFullTextSearchIndexingStatus, watchFullTextSearchIndexStatus, type IndexBookOrder } from './useFullTextSearchIndexingStatus'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { searchCachePinOwner } from '@/stores/tabStatePersistence'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { lsGet, lsSet, lsDelete } from '@/utils/persistence'
import FullTextSearchBar from './FullTextSearchBar.vue'
import FullTextSearchResultsList from './FullTextSearchResultsList.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import FullTextSearchFilterPanel from './FullTextSearchFilterPanel.vue'
import FullTextSearchOptionsPanel from './FullTextSearchOptionsPanel.vue'
import FullTextSearchIndexingOverlay from './FullTextSearchIndexingOverlay.vue'
import FullTextSearchLayout from './FullTextSearchLayout.vue'

const hostWindow = useHostWindow()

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
const scrollMirrorKey = `search.scroll:${tabId}`

// In the rail's side panel the results start smaller: a narrow companion column beside the
// book. Still the reader's to change (Ctrl+wheel / Ctrl+±).
const SIDE_PANEL_RESULTS_ZOOM = 85
const zoom = ref<number>(useIsInNavSidePanel() ? SIDE_PANEL_RESULTS_ZOOM : ZOOM_CONFIG.DEFAULT)
const isSearchActive = computed(() => paneNavigation.activeTab?.route === '/search')
useZoomHandler({ zoom, enabled: isSearchActive })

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
  searchedScope,
  startingSearches,
} = useFullTextSearch(
  () => indexingState.value.isIndexing,
  searchCachePinOwner(tabId),
  // The filter runs inside the search (FTS5 looks only in those books). Read at search time
  // only, after setup, so the filter state (declared below) exists by then.
  async () => ({ rules: catalog.coreRules(), atBookIds: await atScopeBookIds() }),
)

const {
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
)

const searchBarRef = ref<InstanceType<typeof FullTextSearchBar> | null>(null)
// A click anywhere in the page focuses the search field (silently: no recents popup), so the
// results' keyboard navigation works after a click - in a tab and in the rail's side panel.
const layoutRef = ref<{ $el: HTMLElement } | null>(null)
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
const _scrollMirror = lsGet<{ i: number; o: number }>(scrollMirrorKey)
const initialScrollIndex = ref<number | undefined>(_scrollMirror?.i)
const initialScrollOffset = ref<number | undefined>(_scrollMirror?.o)
const isOptionsOpen = ref(false)
const optionsPanelRef = ref<HTMLElement | null>(null)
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
const cardFilterBtnRef = ref<HTMLElement | null>(null)
const panelToggles = computed(() => ({
  filterBtnRef: showOptionsCard.value ? cardFilterBtnRef.value : searchBarRef.value?.filterBtnRef ?? null,
  optionsBtnRef: searchBarRef.value?.optionsBtnRef ?? null,
}))
useFullTextSearchPanelsClose({ searchBarRef: panelToggles, filterPanelRef, optionsPanelRef, isFilterOpen, isOptionsOpen })

// A search on screen re-runs when an option changes (its results are stale), once per user action.
let rerunScheduled = false
function scheduleRerun() {
  if (rerunScheduled) return
  rerunScheduled = true
  void nextTick(() => {
    rerunScheduled = false
    if (hasSearched.value && executedQuery.value) handleSearch(executedQuery.value)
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

// The results hold only the books the search ran in. A filter change that only NARROWS keeps
// them (the page hides the rest, as before); one that reaches books outside them searches again.
let scopeCheck = 0
watch([catalog.selectionVersion, atFilterVersion], async () => {
  // Nothing searched yet (also a tab restoring its rules before its search): nothing to redo.
  // A search starting right now (its '@' books just resolved) already runs in the new scope.
  if (!executedQuery.value || startingSearches.value > 0) return
  const check = ++scopeCheck
  const searched = searchedScope.value
  const now = { rules: catalog.coreRules(), atBookIds: atScopeBookIdsNow() }
  if (searchScopeKey(now) === searchScopeKey(searched)) return
  const atWithin = !searched.atBookIds
    || (now.atBookIds != null && now.atBookIds.every((id) => searched.atBookIds!.includes(id)))
  const within = atWithin && await isSelectionWithin(now.rules, searched.rules)
    .catch(logged('FullTextSearchPage: isSelectionWithin', false))
  if (within || check !== scopeCheck) return
  resetScrollForNewSearch()
  void handleSearch(executedQuery.value)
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
// highlighted result — through the same handleResultClick a click goes through. The
// bar forwards its keydown here, and the window handler below covers the rest of the
// page; the bar is a sibling of the list, so either hop goes through this parent.
function onResultsKeydown(event: KeyboardEvent): boolean {
  return resultsListRef.value?.onNavigationKeydown(event) ?? false
}

/**
 * A focused field that owns EVERY one of these keys: the search field, where the
 * forwarding above runs anyway with the recent-searches dropdown ahead of it, any
 * other text input on the page, and `select`, whose options the arrows pick.
 */
function focusedElementOwnsTheseKeys(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
}

/**
 * A focused control that Enter ACTIVATES: taking Enter there would open a result
 * instead of pressing the filter button. The arrows mean nothing to these, so they
 * keep only the one key — deliberately, and not as tidiness.
 *
 * Caret browsing is the reason. With it on, Chromium moves DOM focus to focusable
 * elements as the caret travels through the text, and every result row carries two
 * icon buttons. Were these to keep the arrows too, the list would stop responding
 * to them for as long as the caret happened to rest on a button: the bug this whole
 * change is about, back intermittently and nearly impossible to describe.
 */
function focusedElementOwnsEnter(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false
  return element.getAttribute('role') === 'button' || ['BUTTON', 'A'].includes(element.tagName)
}

// The same keys from ANYWHERE on this page, not only from the search field.
//
// Bound to the field alone the feature was unreachable in practice, because focus is
// usually not in the field by the time the reader wants the arrows:
//
//   · Running the first search teleports the bar out of the empty page's card into
//     the dock. A Teleport MOVES the DOM node, and Chromium blurs a focused element
//     that leaves the document even for an instant — so focus is on <body> exactly
//     when the results appear.
//   · The results scroller carries tabindex="0", so a click anywhere in the list —
//     to scroll it, to select a word — focuses the scroller.
//
// From either state the field's keydown never fired and the arrows fell through to
// whatever Chromium does with them on the focused scroller. For this app's readers
// that is usually CARET BROWSING (F7): it is their normal working mode, not an edge
// case — it is how they walk a book line by line — so with it on the arrows drag the
// document caret through the result text while the highlight never moves and Enter
// never arrives. That is the Word task pane's normal state, which is where it was
// reported.
//
// Guarded like the title bar's and the book view's shortcuts: the active tab
// actually being the search page. That guard IS the rule for
// where the caret keeps the arrows and where the list takes them: the book view's
// lines pane is another route, where this page is not mounted at all and the caret
// goes on being driven by the arrows exactly as before. Caret browsing is never
// turned off and no key is taken outside this page.
//
// CAPTURE phase, as those two also use: arrow scrolling, the caret-browsing caret
// move and the scroller's own Home/End are all DEFAULT actions, which Blink runs
// after dispatch and only for a key nobody cancelled — so preventDefault settles
// the precedence, and capture gets there before any of the page's own handlers.
// stopPropagation as well, so a key taken here never reaches the scroller's
// viewport: a keydown there is what marks a scroll as the reader's own for the
// scrollbar's position label, and the landing this handler performs would otherwise
// raise that label's bubble over the bar for a keystroke that scrolled nothing by
// hand. (The label is upstream's and is untouched; it still shows for real
// scrolling — wheel, drag, hover.)
useEventListener(
  window,
  'keydown',
  (event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    if (!isSearchActive.value) return
    if (focusedElementOwnsTheseKeys(hostWindow.document.activeElement)) return
    // Space activates a focused button just as Enter does.
    if ((event.code === 'Enter' || event.code === 'Space') && focusedElementOwnsEnter(hostWindow.document.activeElement)) return
    // A dialog sits above the whole page: its own Enter must not open a result too.
    if (hostWindow.document.querySelector('.confirm-backdrop, .alert-backdrop')) return
    if (!onResultsKeydown(event)) return
    event.preventDefault()
    event.stopPropagation()
  },
  { capture: true },
)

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
    searchScope: searchScopeKey(searchedScope.value) ? searchedScope.value : undefined,
    searchScrollIndex: lastScrollIndex,
    searchScrollOffset: lastScrollOffset,
    searchZoom: zoom.value !== ZOOM_CONFIG.DEFAULT ? zoom.value : undefined,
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

async function restoreFromTab(searchedIn?: SearchScope) {
  const savedQuery = paneNavigation.activeTab.searchQuery
  if (!savedQuery) return
  searchQuery.value = savedQuery
  const { term, atFilters: tokens } = parseSearchQuery(savedQuery)
  setAtFilters(tokens)
  paneNavigation.updateActiveTab({ title: t('fullTextSearch.tabTitleQuery', { q: term || savedQuery }) })
  // The results were cached under the scope they were searched in (wider than the filter
  // when it only narrowed since); the page filters them to the current one as before.
  const fromCache = await loadCachedResults(term || savedQuery, searchedIn ?? WHOLE_LIBRARY)
  if (!fromCache) handleSearch(term || savedQuery)
}

onMounted(async () => {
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
  await restoreFromTab(saved?.searchScope)

  // Restore the per-tab sort AFTER restoreFromTab: executeSearch() resets sortOrder to
  // the streamed order synchronously at its start, so setting it here wins. For cache-restored
  // results the sortOrder watch re-sorts immediately; for a live re-search the value is
  // read by finalizeSort() when that search completes.
  if (saved?.searchSortOrder) sortOrder.value = saved.searchSortOrder

  // Silent focus: place the cursor in the search field on restore without popping the
  // recent-searches popup. The restored query is often a prefix of a longer recent search, so a
  // non-silent focus would open the suggestion dropdown unbidden the moment the tab restores.
  // selectAll: the restored term is one the user has already searched, so the likely next
  // move is a NEW search — pre-selecting it means typing replaces it instead of appending.
  // Editing the old term is still one click or arrow key away.
  searchBarRef.value?.focus({ silent: true, selectAll: true })
})

// Save filter state whenever the page goes hidden, the host closes, or the page unmounts.
// The shared flush (persistenceFlush) covers browser hide/unload AND the WebView2 host's
// close, which fires no browser event; unmount is handled below.
// /search is keyed by tabId so unmount = this tab's search instance is gone (tab switched or closed).
onScopeDispose(registerPositionCapture(() => saveFilterState(), tabId))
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
  const tabStillExists = tabStore.tabs.some((t) => t.id === tabId)
  if (!tabStillExists && executedQuery.value) {
    clearCachedResults(executedQuery.value)
    lsDelete(scrollMirrorKey) // tab closed — drop its scroll mirror too
  }
  saveFilterState()
  if (overlayHideTimer) clearTimeout(overlayHideTimer)
})
</script>

<template>
  <FullTextSearchLayout
    ref="layoutRef"
    :show-options-card="showOptionsCard"
    :is-options-open="isOptionsOpen"
    :is-filter-open="isFilterOpen"
    :card-filter-anchor="cardFilterBtnRef"
    :instance-key="String(tabId)"
  >
    <template #bar>
      <FullTextSearchBar
        ref="searchBarRef"
        v-model:search-query="searchQuery"
        :is-searching="isSearching"
        :result-count="filteredCount"
        :total-result-count="resultCount"
        :filter-count="0"
        :filter-active="filterActive"
        :at-filter-count="atFilters.length"
        :is-options-open="isOptionsOpen"
        :is-options-active="isOptionsActive"
        :show-options-toggle="!showOptionsCard"
        :show-filter-toggle="!showOptionsCard"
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
    <template #options>
      <FullTextSearchOptionsPanel
        v-if="isOptionsOpen"
        ref="optionsPanelRef"
        :max-word-distance="maxWordDistance"
        :require-ordered="requireOrdered"
        :context-words="settings.searchContextMarginWords"
        :all-words="allWords"
        :per-word="perWord"
        :query="searchQuery"
        @update:max-word-distance="maxWordDistance = $event"
        @update:require-ordered="requireOrdered = $event"
        @update:context-words="settings.searchContextMarginWords = $event"
        @set-all-words="setAllWords"
        @update:per-word="perWord = $event"
        @close="isOptionsOpen = false"
      />
    </template>
    <template #card-options>
      <FullTextSearchOptionsPanel
        as-card
        :max-word-distance="maxWordDistance"
        :require-ordered="requireOrdered"
        :context-words="settings.searchContextMarginWords"
        :all-words="allWords"
        :per-word="perWord"
        :query="searchQuery"
        @update:max-word-distance="maxWordDistance = $event"
        @update:require-ordered="requireOrdered = $event"
        @update:context-words="settings.searchContextMarginWords = $event"
        @set-all-words="setAllWords"
        @update:per-word="perWord = $event"
      />
    </template>
    <template #card-bar-end>
      <button
        ref="cardFilterBtnRef"
        class="card-filter-btn c-pointer hover-bg"
        :class="{ 'filter-active': filterActive || atFilters.length > 0 }"
        :aria-expanded="isFilterOpen"
        @click.stop="isFilterOpen = !isFilterOpen"
      >
        <IconFilter20Regular />
        <span class="card-filter-label">{{ $t('fullTextSearch.bar.filterBooks') }}</span>
      </button>
    </template>
    <template #results>
      <!-- Always reserved (fixed height) so the results never jump when the text hides. -->
      <div class="search-stage-row" aria-live="polite">
        <template v-if="isSearching">
          {{ stageLabel }}
          <span v-if="filteredCount" class="search-stage-count">{{ filteredCount.toLocaleString() }}</span>
        </template>
        <span v-else-if="resultCount" dir="auto">
          <span class="search-stage-count">{{ filteredCount.toLocaleString() }}<template v-if="filteredCount < resultCount"> / {{ resultCount.toLocaleString() }}</template></span>
          {{ $t('fullTextSearch.results') }}
        </span>
      </div>
      <!-- Rows the search could not decode were skipped (issue #13): say so, the results may be incomplete. -->
      <MessageBanner
        v-if="unreadableRowCount > 0"
        class="unreadable-banner"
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
        @result-click="handleResultClick"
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

<style scoped>
/* The card's filter dropdown, beside the search bar: the app's dropdown look (AppSelect). */
.card-filter-btn {
  display: flex;
  align-items: center;
  align-self: center;
  gap: 6px;
  /* Same size as the search bar's pill (TopSearchBar). */
  height: var(--page-search-height, 28px);
  /* The bar's padding is 10px above, 4px below: its pill sits 3px under the row's middle. */
  margin-top: 6px;
  /* Outer edge lines up with the search bar's pill (TopSearchBar's 12px inline padding). */
  margin-inline: 0 12px;
  padding: 0 8px;
  box-sizing: border-box;
  /* Flat with a hairline frame; hover fill only, no chevron. */
  background: none;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  font-size: var(--page-search-font, 13px);
  color: var(--text-primary);
  white-space: nowrap;
  cursor: pointer;
  /* Shrinks beside the bar (the label ellipsizes) instead of running off the card. */
  flex: 0 1 auto;
  min-width: 0;
  max-width: 40%;
  overflow: hidden;
}
.card-filter-btn:hover {
  /* The app's hover fill (.hover-bg); this rule's own background would hide it. */
  background: var(--hover-bg);
}
.card-filter-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-filter-btn :deep(svg) {
  flex-shrink: 0;
}
.card-filter-btn :deep(svg) {
  width: 14px;
  height: 14px;
  color: var(--text-secondary);
}
.card-filter-btn.filter-active :deep(svg:first-child) {
  color: var(--accent-color);
}
.unreadable-banner {
  flex: none;
  margin: 4px 8px;
}
.search-stage-row {
  /* Text sits at the left edge (the row is RTL, so `end` = left). */
  text-align: end;
  height: 14px;
  flex-shrink: 0;
  line-height: 14px;
  /* Physical: extra inset on the left nudges the left-aligned text rightward. */
  padding: 0 12px 0 18px;
  font-size: 11px;
  color: var(--text-secondary);
  opacity: 0.75;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.search-stage-count {
  unicode-bidi: isolate;
  direction: ltr;
}
</style>
