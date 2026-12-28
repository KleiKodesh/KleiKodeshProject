<script setup lang="ts">
import { t } from '@/i18n'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import {
  IconSearch20Regular,
  IconDismiss20Regular,
  IconFilter20Regular,
  IconOptions20Regular,
  IconArrowSort20Regular,
  IconCheckmark20Regular,
  IconFolderSearch20Regular,
  IconArrowMinimizeVertical20Regular,
  IconArrowMaximizeVertical20Regular,
} from '@iconify-prerendered/vue-fluent'
import TopSearchBar from '@/components/TopSearchBar.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import RecentSearchesDropdown from '@/components/common/RecentSearchesDropdown.vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useSettingsStore } from '@/stores/settingsStore'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import { useRecentSearches } from '@/composables/useRecentSearches'
import { atPartAtCaret, useAtBookSuggestions } from './useAtBookSuggestions'
import type { FullTextSearchSortOrder } from './fullTextSearchTypes'
import type { IndexBookOrder } from './useFullTextSearchIndexingStatus'

const props = withDefaults(defineProps<{
  searchQuery: string
  isSearching: boolean
  resultCount: number
  totalResultCount: number
  filterCount: number
  /** The filter narrows the books though no count is known (the catalog's rule-based selection). */
  filterActive?: boolean
  atFilterCount: number
  isOptionsOpen: boolean
  isOptionsActive: boolean
  /** The box searches by meaning: a plain placeholder saying so (no word-syntax examples). */
  byMeaning?: boolean
  /** False while the options show as the empty page's card: a dropdown of them is redundant. */
  showOptionsToggle?: boolean
  /** False while the empty page's card shows its own filter dropdown beside its tabs. */
  showFilterToggle?: boolean
  sortOrder: FullTextSearchSortOrder
  /** The order results stream in (the index's book order) - the one with no sort step.
   *  Pages whose results are not the library index (user space) leave it at catalog order. */
  indexSortOrder?: IndexBookOrder
  /** Offer "set as default" (rebuild the library index in the picked order) - the library
   *  search page only. */
  offerDefaultSortOrder?: boolean
  disabled?: boolean
  /**
   * The results list's combobox keydown handler, forwarded by the page (the list is
   * this bar's sibling, so it cannot be reached from here). Returns true when it
   * consumed the key — see onInputKeydown for where in the order it runs.
   */
  resultsKeydown?: (event: KeyboardEvent) => boolean
  /** Shows the folder-search button: searches the files in the page's folders without an index. */
  showFolderSearch?: boolean
  /** Storage name of the recent-searches list (חיפושים אחרונים); pages that must not share the library search's list pass their own. */
  historyKey?: string
  /** The sort menu's choices; absent = the library's (book orders and relevance). */
  sortOptions?: { value: FullTextSearchSortOrder; label: string }[]
  /** Show the sort menu while results still stream in (the page keeps the order stable itself). */
  sortWhileSearching?: boolean
  /** Suggest library book names for the '@' part being typed (the library search only). */
  suggestAtBooks?: boolean
}>(), { indexSortOrder: 'catalogOrder', historyKey: 'fts-search' })
const emit = defineEmits<{
  search: [string]
  folderSearch: [string]
  cancel: []
  toggleFilter: []
  toggleOptions: []
  clear: []
  'update:searchQuery': [string]
  'update:sortOrder': [FullTextSearchSortOrder]
  /** Make this order the index's: the index is rebuilt in it. */
  setDefaultSortOrder: [IndexBookOrder]
}>()

/** Results show only their headers (every search page shares it); each row can still be flipped on its own. */
const settingsStore = useSettingsStore()

/** The tab icon's cut-out mask id (unique per bar). */
const tabMaskId = `tab-plus-cut-${useId()}`

const filterBtnRef = ref<HTMLElement | null>(null)
const optionsBtnRef = ref<HTMLElement | null>(null)

// The app's own recent-searches list (works in WebView2, unlike the browser's native
// form autofill). recents.query IS the input's model. Committing a suggestion
// (click / Enter) runs the search immediately.
const recents = useRecentSearches({ key: props.historyKey, onSelect: () => handleSearch() })
const localQuery = recents.query
localQuery.value = props.searchQuery
// Book names for the '@' part being typed; while they show, the recent searches stay closed.
const atBooks = useAtBookSuggestions(localQuery, recents.inputEl)
watch(atBooks.open, (isOpen) => { if (isOpen) recents.onBlur() })
/** The caret completes an '@' part: book names, not past queries, are the suggestions. */
function completingAtPart() {
  const el = recents.inputEl.value
  return !!props.suggestAtBooks && !!el && atPartAtCaret(localQuery.value, el.selectionStart) !== null
}
function onFieldInput() {
  if (completingAtPart()) recents.onBlur()
  else recents.onInput()
}
/** With results on screen a click into the field must leave the arrows and Enter to them: the recent searches open on typing only. */
function onFieldFocus() {
  if (props.resultCount > 0) return
  recents.onFocus()
}
function onFieldCaretMove() {
  if (props.suggestAtBooks) atBooks.onCaretMove()
}

// ── Sort dropdown ─────────────────────────────────────────────────────────────
const LIBRARY_SORT_OPTIONS: { value: FullTextSearchSortOrder; label: string }[] = [
  { value: 'catalogOrder', label: t('fullTextSearch.bar.sortCatalogOrder') },
  { value: 'relevance', label: t('fullTextSearch.bar.sortRelevance') },
  { value: 'bookName', label: t('fullTextSearch.bar.sortBookName') },
  { value: 'authorName', label: t('fullTextSearch.bar.sortAuthorName') },
  { value: 'chronological', label: t('fullTextSearch.bar.sortChronological') },
]
const SORT_OPTIONS = computed(() => props.sortOptions ?? LIBRARY_SORT_OPTIONS)
const isSortDropdownOpen = ref(false)
const sortToggleButtonRef = ref<HTMLElement | null>(null)
const sortControlRef = ref<HTMLElement | null>(null)

const { justClosed } = useDropdownClose(
  sortControlRef,
  () => { isSortDropdownOpen.value = false },
  { toggleButton: sortToggleButtonRef },
)

function toggleSortDropdown() {
  if (justClosed.value) return
  isSortDropdownOpen.value = !isSortDropdownOpen.value
}
// The menu stays open on a pick: the user sees the results re-sort behind it and can then
// make the order the default without reopening it. A click outside closes it.
function selectSortOrder(value: FullTextSearchSortOrder) {
  emit('update:sortOrder', value)
}

// ── Default order ─────────────────────────────────────────────────────────────
// Results stream in the order the index is built in. Making the picked sort the default
// rebuilds the index in it, so later searches arrive in that order with no sort step.
// Relevance depends on the query and can never be an index order.
function isIndexOrder(order: FullTextSearchSortOrder): order is IndexBookOrder {
  return order !== 'relevance' && order !== 'printPlace'
}
/** Shown always (library search page); usable only for a book order that is not already the index's. */
const canSetDefaultSortOrder = computed(() => isIndexOrder(props.sortOrder) && props.sortOrder !== props.indexSortOrder)
const setDefaultSortTitle = computed(() =>
  !isIndexOrder(props.sortOrder) ? t('fullTextSearch.bar.setDefaultSortRelevance')
  : props.sortOrder === props.indexSortOrder ? t('fullTextSearch.bar.setDefaultSortAlready')
  : t('fullTextSearch.bar.setDefaultSortHint'))
const confirmDefaultOrder = ref<IndexBookOrder | null>(null)
function askSetDefaultSortOrder() {
  if (!isIndexOrder(props.sortOrder)) return
  confirmDefaultOrder.value = props.sortOrder
  isSortDropdownOpen.value = false
}
function confirmSetDefaultSortOrder() {
  const order = confirmDefaultOrder.value
  confirmDefaultOrder.value = null
  if (order) emit('setDefaultSortOrder', order)
}
const sortLabel = (order: FullTextSearchSortOrder) => (SORT_OPTIONS.value.find((o) => o.value === order) ?? SORT_OPTIONS.value[0]!).label

watch(
  () => props.searchQuery,
  (v) => { localQuery.value = v },
)
watch(localQuery, (v) => emit('update:searchQuery', v))

// ── Animated placeholder ──────────────────────────────────────────────────────

const PLACEHOLDERS = [
  t('fullTextSearch.bar.placeholderEnter'),
  t('fullTextSearch.bar.placeholderFilterHint'),
  'שויתי לנגדי תמיד',
  'כי ביצחק @רשי @רמבן',
  'קיש קיש קריא @בבלי בבא מציעא',
]
const { placeholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => localQuery.value)

// ── Actions ───────────────────────────────────────────────────────────────────

function handleSearch() {
  if (localQuery.value.trim()) {
    recents.record() // commit the query to recent-searches history
    emit('search', localQuery.value)
  }
}
function handleFolderSearch() {
  // Works without a query too: the page then only picks the folder.
  if (localQuery.value.trim()) recents.record()
  emit('folderSearch', localQuery.value)
}
function handleClear() {
  localQuery.value = ''
  emit('clear')
  recents.inputEl.value?.focus()
  // The page may switch to its options card and move the bar (Teleport) in the next render, which drops the focus: put it back after.
  void nextTick(() => recents.focus({ silent: true }))
}

// The native search field's clear button empties the text and fires `search`; clear the
// results with it, as Esc does. (Enter fires `search` too; keydown already handled it.)
function onNativeSearch() {
  if (!localQuery.value) handleClear()
}

// Three handlers want the arrows and Enter, in this order:
//
//   1. the recent-searches dropdown, while it is OPEN — the list the user can SEE
//      under the field wins its own keys; it preventDefaults what it consumed.
//      A plain Enter closes it and falls through, so running a search hands the
//      arrows straight to the results.
//   2. the results list (combobox model, useInputListNavigation): the arrows move
//      its highlight without moving the caret, and Enter WITH a highlight opens
//      that result. Left/Right are never taken — they are the caret's.
//   3. this field's own Enter (run the search) and Esc (clear), for keys nobody
//      above claimed.
//
// "While it is open" is the whole reason this is not one straight call chain.
// CLOSED, the dropdown still claims ArrowDown — to open itself, which is right for a
// bar with nothing under it. On a page of results it is not: the first ArrowDown
// after a search would raise a list of past queries instead of stepping into the
// results just found, and the Enter after it would re-run one of those queries
// rather than open a result. The suggestions are a PREFIX match, so the field
// holding the query that was searched usually hides them — the exact match is
// excluded — and the dropdown stays silent; with history that shares the prefix it
// does not, which is how this reached a user with a real search history and not the
// browser tests. So closed, the results get first refusal and the dropdown keeps
// whatever they leave.
function onInputKeydown(e: KeyboardEvent) {
  // Read before anything runs: the dropdown's own handler closes it as it goes, and
  // the order must be decided by the state the key ARRIVED in.
  if (props.suggestAtBooks && atBooks.open.value) {
    atBooks.onKeydown(e)
    if (e.defaultPrevented) return
  }
  const dropdownWasOpen = recents.open.value
  if (dropdownWasOpen) {
    recents.onKeydown(e)
    if (e.defaultPrevented) return
  }
  if (props.resultsKeydown?.(e)) return
  if (!dropdownWasOpen) {
    recents.onKeydown(e)
    if (e.defaultPrevented) return
  }
  if (e.key === 'Enter') handleSearch()
  else if (e.key === 'Escape') handleClear()
}

defineExpose({ focus: recents.focus, filterBtnRef, optionsBtnRef })
</script>

<template>
  <TopSearchBar>
    <template #left>
      <button
        v-if="showFilterToggle !== false"
        ref="filterBtnRef"
        class="bar-btn"
        :class="{ 'filter-active': filterActive || filterCount > 0 || atFilterCount > 0 }"
        :title="filterCount > 0 ? $t('fullTextSearch.bar.filterCount', { n: filterCount }, filterCount) : $t('fullTextSearch.bar.filterResults')"
        @click.stop="$emit('toggleFilter')"
      >
        <IconFilter20Regular />
      </button>
      <button
        v-if="showOptionsToggle !== false"
        ref="optionsBtnRef"
        class="bar-btn"
        :class="{ 'filter-active': isOptionsOpen || isOptionsActive }"
        :title="$t('fullTextSearch.bar.searchOptions')"
        @click.stop="$emit('toggleOptions')"
      >
        <IconOptions20Regular />
      </button>
      <button
        class="bar-btn"
        type="button"
        :class="{ 'filter-active': settingsStore.searchHeadersOnly }"
        :title="settingsStore.searchHeadersOnly ? $t('fullTextSearch.bar.showFull') : $t('fullTextSearch.bar.headersOnly')"
        @click.stop="settingsStore.searchHeadersOnly = !settingsStore.searchHeadersOnly"
      >
        <IconArrowMaximizeVertical20Regular v-if="settingsStore.searchHeadersOnly" />
        <IconArrowMinimizeVertical20Regular v-else />
      </button>
      <!-- Where a plain click on a result opens (Ctrl/middle-click: the other); only the desktop app has tabs. -->
      <button
        v-if="hasNativeChromeTabs"
        class="bar-btn"
        type="button"
        :title="settingsStore.searchOpenInNewTab ? $t('fullTextSearch.bar.opensNewTab') : $t('fullTextSearch.bar.opensCurrentTab')"
        @click.stop="settingsStore.searchOpenInNewTab = !settingsStore.searchOpenInNewTab"
      >
        <!-- Fluent's TabDesktop; in new-tab mode it gets TabAdd's circled plus at its bottom-right, cut out of the tab as TabAdd draws it. -->
        <svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden="true">
          <mask :id="tabMaskId">
            <rect width="20" height="20" fill="white" />
            <circle cx="14.5" cy="14.5" r="5.5" fill="black" />
          </mask>
          <path
            fill="currentColor"
            :mask="settingsStore.searchOpenInNewTab ? `url(#${tabMaskId})` : undefined"
            d="M2.997 5.5a2.5 2.5 0 0 1 2.5-2.5h9a2.5 2.5 0 0 1 2.5 2.5v9a2.5 2.5 0 0 1-2.5 2.5h-9a2.5 2.5 0 0 1-2.5-2.5zm13 .5v-.5a1.5 1.5 0 0 0-1.5-1.5h-5.5v1.5a.5.5 0 0 0 .5.5zm-8-2h-2.5a1.5 1.5 0 0 0-1.5 1.5v9a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V7h-6.5a1.5 1.5 0 0 1-1.5-1.5z"
          />
          <path
            v-if="settingsStore.searchOpenInNewTab"
            fill="currentColor"
            d="M19 14.5a4.5 4.5 0 1 1-9 0a4.5 4.5 0 0 1 9 0m-4-2a.5.5 0 0 0-1 0V14h-1.5a.5.5 0 0 0 0 1H14v1.5a.5.5 0 0 0 1 0V15h1.5a.5.5 0 0 0 0-1H15z"
          />
        </svg>
      </button>
    </template>
    <div class="query-field">
      <input
        :ref="recents.setInput"
        v-model="localQuery"
        type="search"
        class="search-input"
        :placeholder="props.byMeaning ? t('fullTextSearch.bar.placeholderMeaning') : placeholder"
        :disabled="disabled"
        spellcheck="true"
        autocomplete="off"
        @focus="onFieldFocus"
        @input="onFieldInput"
        @click="onFieldCaretMove"
        @keyup="onFieldCaretMove"
        @blur="recents.onBlur(); atBooks.onBlur()"
        @keydown="onInputKeydown"
        @search="onNativeSearch"
      />
    </div>

    <RecentSearchesDropdown :controller="recents" />
    <RecentSearchesDropdown v-if="suggestAtBooks" :controller="atBooks" :title="$t('fullTextSearch.bar.atBookSuggestions')" :typed="atBooks.typed.value" />
    <template #right>
      <!-- Sort dropdown — shown only after results finish streaming in (hidden while
           searching / when there are no results), so it never reorders a partial set. -->
      <div v-if="(sortWhileSearching || !isSearching) && resultCount > 0" ref="sortControlRef" class="sort-control">
        <button
          ref="sortToggleButtonRef"
          class="bar-btn"
          :class="{ 'filter-active': sortOrder !== indexSortOrder }"
          :title="$t('fullTextSearch.sortTitle', { label: sortLabel(sortOrder) })"
          @click.stop="toggleSortDropdown"
        >
          <IconArrowSort20Regular />
        </button>
        <div v-if="isSortDropdownOpen" class="sort-dropdown">
          <div
            v-for="option in SORT_OPTIONS"
            :key="option.value"
            role="option"
            class="sort-dropdown__item"
            :class="{ 'is-selected': sortOrder === option.value }"
            @click="selectSortOrder(option.value)"
          >
            <IconCheckmark20Regular
              class="sort-dropdown__checkmark"
              :class="{ 'is-visible': sortOrder === option.value }"
            />
            <span>{{ option.label }}</span>
          </div>
          <template v-if="offerDefaultSortOrder">
            <div class="sort-dropdown__divider" />
            <div
              role="option"
              class="sort-dropdown__item"
              :class="{ 'is-disabled': !canSetDefaultSortOrder }"
              :aria-disabled="!canSetDefaultSortOrder"
              :title="setDefaultSortTitle"
              @click="canSetDefaultSortOrder && askSetDefaultSortOrder()"
            >
              <span class="sort-dropdown__checkmark" />
              <span>{{ $t('fullTextSearch.bar.setDefaultSort') }}</span>
            </div>
          </template>
        </div>
      </div>
      <ConfirmDialog
        v-if="confirmDefaultOrder"
        :title="$t('fullTextSearch.bar.setDefaultSortConfirmTitle', { label: sortLabel(confirmDefaultOrder) })"
        :desc="$t('fullTextSearch.bar.setDefaultSortConfirmDesc')"
        :confirm-label="$t('fullTextSearch.bar.setDefaultSortConfirmOk')"
        @confirm="confirmSetDefaultSortOrder"
        @cancel="confirmDefaultOrder = null"
      />
      <button
        v-if="showFolderSearch"
        class="bar-btn"
        type="button"
        :disabled="disabled"
        :title="$t('fullTextSearch.bar.folderSearch')"
        @click="handleFolderSearch"
      >
        <IconFolderSearch20Regular />
      </button>
      <!-- A running search shows as a ring with a small cancel X inside, in place of the search icon. -->
      <button
        class="bar-btn search-btn"
        :class="{ searching: isSearching }"
        type="button"
        :disabled="disabled || (!isSearching && !localQuery.trim())"
        :title="isSearching ? $t('fullTextSearch.bar.cancelSearch') : $t('fullTextSearch.bar.search')"
        @click="isSearching ? $emit('cancel') : handleSearch()"
      >
        <IconSearch20Regular class="search-idle" />
        <template v-if="isSearching">
          <InputSpinner class="search-ring" />
          <IconDismiss20Regular class="search-cancel" />
        </template>
      </button>
    </template>
  </TopSearchBar>
</template>

<style scoped>
/* While searching the icons stack in one cell: the search icon stays until the ring fades in
   (its 250 ms delay), so a fast search never leaves the button blank. Hover shows cancel. */
.search-btn.searching {
  display: grid;
  place-items: center;
}
.search-btn.searching > * {
  grid-area: 1 / 1;
}
.search-btn .search-ring {
  margin: 0;
  width: 18px;
  height: 18px;
}
/* The X inside the ring fades in with it (same 250 ms delay), so a fast search never flashes. */
.search-btn .search-cancel {
  width: 10px;
  height: 10px;
  opacity: 0;
  animation: search-cancel-show 0s linear 250ms forwards;
}
@keyframes search-cancel-show {
  to {
    opacity: 1;
  }
}
.search-btn.searching .search-idle {
  animation: search-idle-hide 0s linear 250ms forwards;
}
@keyframes search-idle-hide {
  to {
    visibility: hidden;
  }
}
.query-field {
  position: relative;
  display: flex;
  flex: 1;
  /* Text inputs have an intrinsic minimum width (default size attribute), so in
     a tight bar the input refuses to shrink and pushes the buttons and the
     count badge out of the pill. Let it shrink instead. */
  min-width: 40px;
  /* TopSearchBar's type size reaches only a directly slotted input. */
  font-size: 13px;
}
.search-input {
  flex: 1;
  min-width: 0;
  padding: 0;
  font-size: inherit;
}
/* Box, hover, press, disabled and the .active state come from the global .bar-btn
   rule (main.css). Only the size differs: these sit inside the search pill, which
   is shorter than a title-bar row, so they cannot take the title-bar button size. */
.bar-btn {
  width: 20px;
  height: 20px;
  padding: 0;
}
.filter-active {
  color: var(--accent-color);
}
/* Sort control */
.sort-control {
  position: relative;
  display: flex;
  align-items: center;
}
.sort-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  /* The sort toggle sits at the far-left corner of the (RTL) bar, so anchoring the
     dropdown's right edge would push it off the left of the screen. Anchor its left
     edge to the toggle's left edge instead, so it opens rightward into the viewport. */
  inset-inline-end: 0;
  min-width: 140px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
  overflow: hidden;
  z-index: 100;
}
.sort-dropdown__item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
}
.sort-dropdown__item:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.sort-dropdown__item:active {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.sort-dropdown__item.is-selected {
  color: var(--accent-color);
}
.sort-dropdown__item.is-disabled {
  opacity: 0.45;
  cursor: default;
}
.sort-dropdown__item.is-disabled:hover,
.sort-dropdown__item.is-disabled:active {
  background: transparent;
}
.sort-dropdown__divider {
  height: 1px;
  margin: 2px 0;
  background: var(--border-color);
}
.sort-dropdown__checkmark {
  flex-shrink: 0;
  width: 20px;
  opacity: 0;
  color: var(--accent-color);
}
.sort-dropdown__checkmark.is-visible {
  opacity: 1;
}
</style>
