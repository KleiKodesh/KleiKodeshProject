<script setup lang="ts">
/**
 * A commentary panel's filter: the category / subcategory / custom group pills
 * (CommentaryScopePills) over one flat list of the panel's books. An unpicked category pill hides
 * its books from the list AND the panel; a book's own check hides it in the panel. The + pill
 * button opens a search over the list: Enter saves the books it lists as a custom group (a pill
 * that checks or unchecks them at once), Escape closes it.
 */
import { computed, nextTick, provide, ref, watch } from 'vue'
import { commentaryLiveBookIdsKey } from './commentaryLiveBooks'
import CommentaryScopePills from './CommentaryScopePills.vue'
import type { CommentaryGroupPill, CommentaryScopeSection } from './CommentaryScopePills.vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
// Dismiss12 removes a search token, and closes the + search.
import { IconDismiss12Regular } from '@iconify-prerendered/vue-fluent'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import { useI18n } from 'vue-i18n'
import type { CommentaryGroup } from './useCommentary'
import type { CommentaryTreeState, CommentaryVisibilityItem } from '../bookViewTypes'
import { useCommentaryFilterSearch } from './useCommentaryFilterSearch'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import {
  setCommentaryBookChecked,
  isCommentaryBookUnchecked,
  isCommentaryBookInScope,
  commentaryHiddenOf,
  setCommentaryPill,
} from './uncheckedCommentaryBooks'

const props = defineProps<{
  groups: CommentaryGroup[]
  treeState: CommentaryTreeState // reactive object owned by one commentary panel, mutated directly
  /** Check-tree scope of the panel this filter is for (see commentaryScopeKey). */
  scopeKey: string
  scrollToBook: (bookId: number) => void
  /** Books with content on the line the panel shows; others are greyed. null = no line. */
  liveBookIds?: Set<number> | null
}>()

const { t } = useI18n()
const liveBookIds = computed(() => props.liveBookIds ?? null)
provide(commentaryLiveBookIdsKey, liveBookIds)
const searchInputRef = ref<HTMLInputElement | null>(null)
/** The + search is open (it starts closed; its text is never saved). */
const searchOpen = ref(false)
function openSearch() {
  searchOpen.value = true
  nextTick(() => searchInputRef.value?.focus({ preventScroll: true }))
}
function closeSearch() {
  props.treeState.searchQuery = ''
  props.treeState.tokens = []
  searchOpen.value = false
}

// ── Animated placeholder ──────────────────────────────────────────────────────
// Says what the search is for (a new filter), then gives examples: one phrase after another.
const PLACEHOLDERS = t('bookView.commentary.groupSearchPlaceholder').split('\n')
const { placeholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => props.treeState.searchQuery || props.treeState.tokens.length)

// ── Search ────────────────────────────────────────────────────────────────────
// One filter instance per commentary panel, so scopeKey is fixed by construction:
// it is commentaryScopeKey(tabId, slot) and neither part can change under a live instance.
const scopeKey = props.scopeKey
const { syncVisibilityList, applyFilter, isSearching, sections, listRows } =
  useCommentaryFilterSearch(() => props.groups, props.treeState, scopeKey)

watch(() => props.groups, syncVisibilityList, { immediate: true })
watch(() => props.treeState.visibilityList, () => { if (isSearching.value) applyFilter() })
watch(() => [props.treeState.searchQuery, props.treeState.tokens] as const, applyFilter)

// ── Token management ──────────────────────────────────────────────────────────
function commitToken() {
  const text = props.treeState.searchQuery.trim()
  if (!text) return
  props.treeState.tokens = [...props.treeState.tokens, text]
  props.treeState.searchQuery = ''
}

function removeToken(index: number) {
  props.treeState.tokens = props.treeState.tokens.filter((_, i) => i !== index)
  nextTick(() => searchInputRef.value?.focus())
}

function onKeydown(event: KeyboardEvent) {
  if (onListKeydown(event)) return
  // Enter saves the listed books as a custom group; Escape closes the search. '@' adds a token.
  if (event.key === 'Enter') {
    event.preventDefault()
    saveGroup()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    closeSearch()
    return
  }
  if (event.key === '@') {
    event.preventDefault()
    commitToken()
    return
  }
  if (event.key === 'Backspace' && props.treeState.searchQuery === '' && props.treeState.tokens.length > 0) {
    event.preventDefault()
    removeToken(props.treeState.tokens.length - 1)
  }
}

// ── Pills ─────────────────────────────────────────────────────────────────────
const hidden = computed(() => commentaryHiddenOf(scopeKey))
/** The line's sections, plus any hidden one the line lacks - so it can be picked again. */
const pillSections = computed<CommentaryScopeSection[]>(() => {
  const list = sections.value.map((s) => ({ label: s.label, subsections: [...s.subsections] }))
  for (const hiddenKey of hidden.value) {
    const key = hiddenKey.startsWith('+') ? hiddenKey.slice(1) : hiddenKey
    const at = key.indexOf('::')
    const label = at < 0 ? key : key.slice(0, at)
    let section = list.find((s) => s.label === label)
    if (!section) list.push((section = { label, subsections: [] }))
    if (at >= 0 && !section.subsections.includes(key.slice(at + 2))) section.subsections.push(key.slice(at + 2))
  }
  return list
})
function onPillSet(sectionLabel: string, subSectionLabel: string | null, picked: boolean) {
  setCommentaryPill(scopeKey, sectionLabel, subSectionLabel, picked)
}

// ── Custom groups ─────────────────────────────────────────────────────────────
/** A book counts as checked when the panel shows it: checked and under a picked pill. */
function isShown(book: BookPath): boolean {
  return !isCommentaryBookUnchecked(scopeKey, book.sectionLabel, book.subSectionLabel, book.bookId)
    && isCommentaryBookInScope(scopeKey, book.sectionLabel, book.subSectionLabel)
}
const groupPills = computed<CommentaryGroupPill[]>(() =>
  props.treeState.groups.map((group) => ({
    name: group.name,
    books: group.books.map((book) => ({ bookId: book.bookId, label: book.bookTitle, checked: isShown(book) })),
  })),
)
/** Enter in the + search: the books it lists now become a group named after the search. */
function saveGroup() {
  if (!isSearching.value || !rows.value.length) return
  const name = [...props.treeState.tokens, props.treeState.searchQuery.trim()].filter(Boolean).join(' @ ')
  const seen = new Set<number>()
  const books = rows.value
    .map(({ item }) => item)
    .filter((item) => !seen.has(item.bookId) && seen.add(item.bookId))
    .map((item) => ({ bookId: item.bookId, sectionLabel: item.sectionLabel, subSectionLabel: item.subSectionLabel, bookTitle: item.bookTitle }))
  props.treeState.groups = [...props.treeState.groups, { name, books }]
  closeSearch()
}
function onGroupBooks(groupIndex: number, bookIds: number[], checked: boolean) {
  const group = props.treeState.groups[groupIndex]
  if (!group) return
  const ids = new Set(bookIds)
  for (const book of group.books) {
    if (ids.has(book.bookId)) setItem(book, isCommentaryBookInScope(scopeKey, book.sectionLabel, book.subSectionLabel), checked)
  }
  syncCheckedFromStore()
}
function onDeleteGroup(groupIndex: number) {
  props.treeState.groups = props.treeState.groups.filter((_, i) => i !== groupIndex)
}

// ── Rows (windowed) ────────────────────────────────────────────────────────────
// One flat list, each book with its section path: the pills and the search both filter it.
// The pills filter the list; a search looks through every book, unchecked categories too, so
// a hidden commentator can be found (it shows unchecked: the panel does not show it).
const rows = computed(() => {
  const withScope = listRows.value.map((row) => ({
    ...row,
    inScope: isCommentaryBookInScope(scopeKey, row.item.sectionLabel, row.item.subSectionLabel),
  }))
  return isSearching.value ? withScope : withScope.filter((row) => row.inScope)
})

function navigateRow(index: number) {
  activeIndex.value = index
  const bookId = rows.value[index]?.item.bookId
  if (bookId != null) props.scrollToBook(bookId)
}

// ── Keyboard list (input + list pair, like the catalog and TOC searches) ───────
// The caret stays in the input while the arrows move a highlight; Enter navigates.
const scroller = ref<WindowedScrollerApi | null>(null)
const { activeIndex, onKeydown: onListKeydown } = useInputListNavigation({
  getCount: () => rows.value.length,
  onActivate: (index) => navigateRow(index),
  scrollIntoView: (index) => scroller.value?.revealIndex(index),
})
// A new query or pill pick is a new list: the highlight drops and the scroller starts at the top.
const generation = ref(0)
watch(() => [props.treeState.searchQuery, props.treeState.tokens, [...hidden.value].join('|')] as const, () => {
  activeIndex.value = -1
  generation.value++
})
watch(() => props.groups, () => { activeIndex.value = -1 })

// After any store write, re-derive isChecked for the current visibility list
// so the list reflects the virtual check-tree (defaults + overrides).
function syncCheckedFromStore() {
  for (const item of props.treeState.visibilityList) {
    item.isChecked = !isCommentaryBookUnchecked(scopeKey, item.sectionLabel, item.subSectionLabel, item.bookId)
  }
}

type BookPath = Pick<CommentaryVisibilityItem, 'bookId' | 'sectionLabel' | 'subSectionLabel'>

/** One book's store write (no sync): checked under its pill, or picked back when outside it. */
function setItem(item: BookPath, inScope: boolean, checked: boolean) {
  if (!inScope && checked) {
    // A search result under an unchecked pill: its subcategory (else its category) is picked
    // back, and the book checked.
    const sub = item.subSectionLabel && item.subSectionLabel !== item.sectionLabel ? item.subSectionLabel : null
    setCommentaryPill(scopeKey, item.sectionLabel, sub, true)
  }
  // A book override persists across lines regardless of its parent's state.
  setCommentaryBookChecked(scopeKey, item.sectionLabel, item.subSectionLabel, item.bookId, checked)
}
function toggleItem(item: CommentaryVisibilityItem, inScope: boolean) {
  setItem(item, inScope, !(item.isChecked && inScope))
  syncCheckedFromStore()
}
</script>

<template>
  <div dir="rtl" class="filter-panel">
    <!-- The filter rows, and the + search under them while it is open. -->
    <div class="top-row">
      <CommentaryScopePills
        :sections="pillSections"
        :hidden="hidden"
        :groups="groupPills"
        @set="onPillSet"
        @set-group-books="onGroupBooks"
        @delete-group="onDeleteGroup"
        @add="searchOpen ? closeSearch() : openSearch()"
      />
      <div v-if="searchOpen" class="panel-search">
        <div class="search-inner">
          <span v-for="(token, i) in treeState.tokens" :key="i" class="token-pill">
            {{ token }}
            <button class="pill-remove" @click.stop="removeToken(i)">
              <IconDismiss12Regular />
            </button>
          </span>
          <input
            ref="searchInputRef"
            v-model="treeState.searchQuery"
            type="text"
            class="search-input"
            :placeholder="treeState.tokens.length ? '' : placeholder"
            @keydown="onKeydown"
          />
          <button
            type="button"
            class="pill-remove search-close"
            :title="$t('components.close')"
            :aria-label="$t('components.close')"
            @click.stop="closeSearch"
          >
            <IconDismiss12Regular />
          </button>
        </div>
      </div>
    </div>

    <!-- "Not found" only answers a search; everything unchecked is just an empty list. -->
    <div v-if="!rows.length" class="list-scroll">
      <div v-if="isSearching" class="no-results ui-chrome">{{ $t('components.notFound') }}</div>
    </div>
    <div v-else class="list-scroll">
      <WindowedScroller ref="scroller" :key="generation" :count="rows.length" thin>
        <template #row="{ index }">
          <div
            v-if="rows[index]"
            class="book-row"
            :class="{
              unchecked: !rows[index]!.item.isChecked || !rows[index]!.inScope,
              absent: liveBookIds != null && !liveBookIds.has(rows[index]!.item.bookId),
              'nav-active': activeIndex === index,
            }"
          >
            <button class="book-title-btn" @click="navigateRow(index)">
              <span class="book-title">{{ rows[index]!.item.bookTitle }}</span>
              <span v-if="rows[index]!.displayPath" class="book-path">{{ rows[index]!.displayPath }}</span>
            </button>
            <button class="book-check-btn" @click="activeIndex = index; toggleItem(rows[index]!.item, rows[index]!.inScope)">
              <span class="check-mark">&#10003;</span>
            </button>
          </div>
        </template>
      </WindowedScroller>
    </div>

  </div>
</template>

<style scoped>
.filter-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  /* Grows to its rows, like the TOC tab (rows in the window only). */
  width: max-content;
  min-width: var(--commentary-filter-width, 180px);
  max-width: 100%;
  background: var(--tree-bg, var(--bg-secondary));
  direction: rtl;
}

.list-scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.no-results {
  padding: 8px 10px;
  font-size: 11px;
  color: var(--text-secondary);
  text-align: center;
}

.book-row {
  display: flex;
  flex-direction: row-reverse;
  align-items: stretch;
  flex-shrink: 0;
}

.book-row.absent .book-title-btn { opacity: 0.38; }
.book-row:hover,
.book-row.nav-active { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }

.book-title-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 26px;
  padding-block: 2px;
  padding-inline: 8px;
  gap: 0;
  text-align: start;
  background: none;
  border: none;
  cursor: pointer;
  border-radius: 0;
}

.book-title-btn:hover { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }

.book-check-btn {
  width: 28px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--accent-color);
  padding: 0;
  background: none;
  border: none;
  cursor: pointer;
  border-radius: 0;
}

.book-check-btn:hover  { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.book-check-btn:active { transform: none !important; }

.book-row .check-mark { display: none; }
.book-row:not(.unchecked) .check-mark { display: block; }

.book-title {
  font-size: 12px;
  font-weight: 400;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.book-path {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.top-row {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  /* The filter rows take at most half the dropdown's height; past that they scroll. */
  max-height: 50%;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

.panel-search {
  flex-shrink: 0;
  /* A row under the filter rows; not SidePanelSearchBar because the token pills wrap the box
     onto more lines. The input adds no width (width 0, flex 1), so the panel keeps its width. */
  padding: 6px 8px;
  box-sizing: border-box;
  contain: inline-size;
  /* Part of the filter section above it: the same slightly darker fill. */
  background: color-mix(in srgb, var(--text-primary) 1%, var(--tree-bg, var(--bg-secondary)));
  border-bottom: 1px solid var(--border-color);
}

.search-inner {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 2px 8px;
  /* SidePanelSearchBar's look: button-hover fill, no outline. */
  border-radius: 8px;
  background: var(--hover-bg);
  border: 1px solid transparent;
  min-height: 24px;
  box-sizing: border-box;
  font-size: 11.5px;
  cursor: text;
}

.token-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px 0 4px;
  height: 18px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent-color) 18%, transparent);
  color: var(--accent-color);
  font-size: 11px;
  white-space: nowrap;
  flex-shrink: 0;
}

.pill-remove {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  color: var(--accent-color);
  opacity: 0.7;
  padding: 0;
}

.pill-remove:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--accent-color) 25%, transparent);
}

.search-input {
  flex: 1;
  min-width: 60px;
  width: 0;
  background: none;
  border: none;
  outline: none;
  font-size: 12px;
  color: var(--text-primary);
  padding: 0;
}

.search-input::placeholder { color: var(--text-secondary); }
.search-close { color: var(--text-secondary); }
.search-close:hover { background: var(--hover-bg); }
</style>
