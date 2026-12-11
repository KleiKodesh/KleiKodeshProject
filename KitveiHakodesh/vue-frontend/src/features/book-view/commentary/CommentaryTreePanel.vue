<script setup lang="ts">
import { computed, nextTick, provide, onMounted, ref, watch } from 'vue'
import { commentaryLiveBookIdsKey } from './commentaryLiveBooks'
import CommentaryTreeRow from './CommentaryTreeRow.vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { isTreeNode } from './commentaryTreeTypes'
import type { CommentaryTreeNode, CommentaryTreeRow as TreeRow } from './commentaryTreeTypes'
// Dismiss12 removes a search token.
import { IconDismiss12Regular } from '@iconify-prerendered/vue-fluent'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import type { CommentaryGroup } from './useCommentary'
import type { CommentaryTreeState, CommentaryVisibilityItem } from '../bookViewTypes'
import { useCommentaryTreeSearch } from './useCommentaryTreeSearch'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import {
  setCommentaryBookChecked,
  setCommentaryNodeChecked,
  setCommentaryAllChecked,
  isCommentaryBookUnchecked,
  isCommentaryNodeExpanded,
  setCommentaryNodeExpanded,
} from './uncheckedCommentaryBooks'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps<{
  groups: CommentaryGroup[]
  treeState: CommentaryTreeState // reactive object owned by one commentary panel, mutated directly
  /** Check-tree scope of the panel this tree is filtering (see commentaryScopeKey). */
  scopeKey: string
  scrollToBook: (bookId: number) => void
  /** Books with content on the line the panel shows; others are greyed. null = no line. */
  liveBookIds?: Set<number> | null
}>()

const liveBookIds = computed(() => props.liveBookIds ?? null)
provide(commentaryLiveBookIdsKey, liveBookIds)
const searchInputRef = ref<HTMLInputElement | null>(null)
onMounted(() => nextTick(() => searchInputRef.value?.focus({ preventScroll: true })))

// ── Animated placeholder ──────────────────────────────────────────────────────
const PLACEHOLDERS = ['\u05E8\u05E9\u05D9', '\u05E8\u05E9\u05D1\u05DD @ \u05E8\u05E9\u05D9', '\u05DE\u05E4\u05E8\u05E9\u05D9\u05DD \u05E8\u05D0\u05E9\u05D5\u05E0\u05D9\u05DD']
const { placeholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => props.treeState.searchQuery || props.treeState.tokens.length)

// ── Search / tree logic ───────────────────────────────────────────────────────
// One tree instance per commentary panel, so scopeKey is fixed by construction:
// it is commentaryScopeKey(tabId, slot) and neither part can change under a live
// instance. Read once rather than reactively - it used to be a shared instance
// re-pointed between panels, and only a `key` kept that honest.
const scopeKey = props.scopeKey
const { syncVisibilityList, applyFilter, isSearching, tree, searchResults } =
  useCommentaryTreeSearch(() => props.groups, props.treeState, scopeKey)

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
  // Enter navigates (the panel is how the reader picks a commentator): to the
  // highlighted book above, else to the first search result. '@' adds a token.
  if (event.key === 'Enter') {
    event.preventDefault()
    if (isSearching.value && rowCount.value) navigateRow(0)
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

// ── Rows (windowed) ────────────────────────────────────────────────────────────
// The tree is flattened into rows - only those under expanded nodes - so tree and search
// results are both one windowed list: only the rows near the viewport exist.
function collectLeaves(node: CommentaryTreeNode): CommentaryVisibilityItem[] {
  return node.children.flatMap((child) => (isTreeNode(child) ? collectLeaves(child) : [child]))
}
const treeRows = computed<TreeRow[]>(() => {
  const rows: TreeRow[] = []
  const walk = (node: CommentaryTreeNode, depth: number) => {
    const leaves = collectLeaves(node)
    const first = leaves[0]
    // Stable store key from the first leaf's path: section (depth 0) -> sectionLabel,
    // subsection -> 'section::sub'. Expansion survives line changes and tab switches.
    const nodeKey = !first ? node.label : depth >= 1 ? `${first.sectionLabel}::${first.subSectionLabel}` : first.sectionLabel
    const expanded = isCommentaryNodeExpanded(scopeKey, nodeKey)
    const checkedCount = leaves.filter((item) => item.isChecked).length
    const state = !leaves.length || checkedCount === leaves.length ? 'checked' : checkedCount === 0 ? 'unchecked' : 'indeterminate'
    rows.push({ kind: 'section', label: node.label, depth, nodeKey, expanded, state, leaves })
    if (!expanded) return
    for (const child of node.children) {
      if (isTreeNode(child)) walk(child, depth + 1)
      else rows.push({ kind: 'book', item: child })
    }
  }
  for (const node of tree.value) walk(node, 0)
  return rows
})

const rowCount = computed(() => (isSearching.value ? searchResults.value.length : treeRows.value.length))

/** The book a row stands for: a section row's first book on the selected line (the first at all when none). */
function rowBookId(index: number): number | null {
  if (isSearching.value) return searchResults.value[index]?.item.bookId ?? null
  const row = treeRows.value[index]
  if (!row) return null
  if (row.kind === 'book') return row.item.bookId
  const live = liveBookIds.value
  return (row.leaves.find((item) => !live || live.has(item.bookId)) ?? row.leaves[0])?.bookId ?? null
}
function navigateRow(index: number) {
  activeIndex.value = index
  const bookId = rowBookId(index)
  if (bookId != null) props.scrollToBook(bookId)
}

function toggleSection(row: Extract<TreeRow, { kind: 'section' }>) {
  const first = row.leaves[0]
  if (!first) return
  // The node-level rule covers FUTURE children of this category too, not just current ones.
  toggleNode({
    sectionLabel: first.sectionLabel,
    subSectionLabel: row.depth >= 1 ? first.subSectionLabel : null,
    shouldCheck: row.state !== 'checked',
  })
}
function toggleExpanded(row: Extract<TreeRow, { kind: 'section' }>) {
  const at = treeRows.value.indexOf(row) + 1
  const before = treeRows.value.length
  setCommentaryNodeExpanded(scopeKey, row.nodeKey, !row.expanded)
  // The rows under the node come or go at once: the scroller is told before the new count renders.
  const change = treeRows.value.length - before
  if (change > 0) scroller.value?.replaceRows(at, 0, change)
  else if (change < 0) scroller.value?.replaceRows(at, -change, 0)
}

// ── Keyboard list (input + list pair, like the catalog and TOC searches) ───────
// The caret stays in the input while the arrows move a highlight; Enter navigates.
const scroller = ref<WindowedScrollerApi | null>(null)
const { activeIndex, onKeydown: onListKeydown } = useInputListNavigation({
  getCount: () => rowCount.value,
  onActivate: (index) => navigateRow(index),
  scrollIntoView: (index) => scroller.value?.revealIndex(index),
})
// A new query is a new list: the highlight drops and the scroller starts at the top.
const generation = ref(0)
watch(() => [props.treeState.searchQuery, props.treeState.tokens] as const, () => {
  activeIndex.value = -1
  generation.value++
})
watch(() => props.groups, () => { activeIndex.value = -1 })

// ── "הצג הכל" row ─────────────────────────────────────────────────────────────
// Always the whole tree, also while searching: search results only navigate.
const allState = computed<'checked' | 'unchecked' | 'indeterminate'>(() => {
  const items = props.treeState.visibilityList
  if (!items.length) return 'unchecked'
  const checkedCount = items.filter((item) => item.isChecked).length
  if (checkedCount === items.length) return 'checked'
  if (checkedCount === 0) return 'unchecked'
  return 'indeterminate'
})

// After any store write, re-derive isChecked for the current visibility list
// so the tree reflects the virtual check-tree (defaults + overrides).
function syncCheckedFromStore() {
  for (const item of props.treeState.visibilityList) {
    item.isChecked = !isCommentaryBookUnchecked(scopeKey, item.sectionLabel, item.subSectionLabel, item.bookId)
  }
}

function toggleAll() {
  const shouldCheck = allState.value !== 'checked'
  setCommentaryAllChecked(scopeKey, shouldCheck)
  syncCheckedFromStore()
}

function toggleNode(payload: { sectionLabel: string; subSectionLabel: string | null; shouldCheck: boolean }) {
  // Toggling a category cascades to all its children — present and future.
  setCommentaryNodeChecked(scopeKey, payload.sectionLabel, payload.subSectionLabel, payload.shouldCheck)
  syncCheckedFromStore()
}

function toggleItem(item: CommentaryVisibilityItem) {
  // A book override persists across lines regardless of its parent's state —
  // e.g. re-checking one book inside an unchecked category keeps it visible.
  setCommentaryBookChecked(scopeKey, item.sectionLabel, item.subSectionLabel, item.bookId, !item.isChecked)
  syncCheckedFromStore()
}
</script>

<template>
  <div dir="rtl" class="filter-panel">
    <div
      class="all-row"
      :class="{ checked: allState === 'checked', indeterminate: allState === 'indeterminate' }"
      @click="toggleAll"
    >
      <span class="check-col">
        <span class="check-mark">&#10003;</span>
        <span class="dash-mark">&#8211;</span>
      </span>
      <span class="row-label ui-chrome">{{ $t('bookView.commentary.showAll') }}</span>
    </div>

    <div v-if="isSearching && !searchResults.length" class="tree-scroll">
      <div class="no-results ui-chrome">{{ $t('components.notFound') }}</div>
    </div>
    <div v-else class="tree-scroll">
      <WindowedScroller ref="scroller" :key="`${isSearching}:${generation}`" :count="rowCount" thin>
        <template #row="{ index }">
          <!-- Search results mode: flat list with path subtitle -->
          <div
            v-if="isSearching && searchResults[index]"
            class="result-row"
            :class="{
              unchecked: !searchResults[index]!.item.isChecked,
              absent: liveBookIds != null && !liveBookIds.has(searchResults[index]!.item.bookId),
              'nav-active': activeIndex === index,
            }"
          >
            <button class="result-title-btn" @click="navigateRow(index)">
              <span class="result-title">{{ searchResults[index]!.item.bookTitle }}</span>
              <span class="result-path">{{ searchResults[index]!.displayPath }}</span>
            </button>
            <button class="result-check-btn" @click="activeIndex = index; toggleItem(searchResults[index]!.item)">
              <span class="check-mark">&#10003;</span>
            </button>
          </div>
          <!-- Tree mode -->
          <CommentaryTreeRow
            v-else-if="!isSearching && treeRows[index]"
            :row="treeRows[index]!"
            :highlighted="activeIndex === index"
            @navigate="navigateRow(index)"
            @toggle-expanded="(row) => { activeIndex = index; toggleExpanded(row) }"
            @toggle-section="(row) => { activeIndex = index; toggleSection(row) }"
            @toggle-book="(item) => { activeIndex = index; toggleItem(item) }"
          />
        </template>
      </WindowedScroller>
    </div>

    <div class="panel-search">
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
      </div>
    </div>
  </div>
</template>

<style scoped>
.filter-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  /* Fixed: a windowed list has only some rows in the DOM, so fit-content would change on scroll. */
  width: var(--commentary-filter-width, 180px);
  max-width: 100%;
  background: var(--tree-bg, var(--bg-secondary));
  direction: rtl;
}

.tree-scroll {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.all-row {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  flex-shrink: 0;
  padding-inline: 6px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  border-bottom: 1px solid var(--border-color);
}

.all-row:hover { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }

.check-col {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  color: var(--accent-color);
}

.check-mark { display: none; }
.dash-mark  { display: none; }

.all-row.checked       .check-mark { display: block; }
.all-row.indeterminate .dash-mark  { display: block; }

.row-label { flex: 1; white-space: nowrap; }

.no-results {
  padding: 8px 10px;
  font-size: 11px;
  color: var(--text-secondary);
  text-align: center;
}

.result-row {
  display: flex;
  flex-direction: row-reverse;
  align-items: stretch;
  flex-shrink: 0;
}

.result-row.absent .result-title-btn { opacity: 0.38; }
.result-row:hover,
.result-row.nav-active { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }

.result-title-btn {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding-block: 2px;
  padding-inline: 8px;
  gap: 0;
  text-align: start;
  background: none;
  border: none;
  cursor: pointer;
  border-radius: 0;
}

.result-title-btn:hover { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }

.result-check-btn {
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

.result-check-btn:hover  { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.result-check-btn:active { transform: none !important; }

.result-row .check-mark { display: none; }
.result-row:not(.unchecked) .check-mark { display: block; }

.result-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.result-path {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.panel-search {
  flex-shrink: 0;
  /* On top, like the side panels' search bar (SidePanelSearchBar); not that component because
     the token pills wrap the box onto more lines. */
  order: -1;
  padding: 6px 8px;
  box-sizing: border-box;
  background: var(--tree-bg, var(--bg-secondary));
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
</style>
