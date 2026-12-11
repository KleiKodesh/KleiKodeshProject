<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TocPersistState } from '../bookViewTypes'
import type { TocEntry } from '@/webview-host/queries.types'
import type { TreeSearcher } from '@/utils/segmentSearchTree'
import { searchBookToc, type BookTocOutline, type BookTocTitles, type BookTocSearchHit } from '@/webview-host/seforimApi'
import TocTreeSection from '@/components/TocTreeSection.vue'
import TocTreeLayout from '@/components/TocTreeLayout.vue'
import SplitPane from '@/components/SplitPane.vue'
import BookTocLazyTree from './BookTocLazyTree.vue'

const props = defineProps<{
  bookId: number
  /** The panes' sizes and alt structures; null until loaded. */
  outline: BookTocOutline | null
  /** The alt structures' pane titles, sent with every TOC call. */
  titles?: BookTocTitles
  activeTocEntryId?: number
  activeAltTocEntryId?: number
  loading: boolean
  error: string | null
  /**
   * The saved state of a restored session, given BEFORE the trees exist: each tree
   * is created at its saved row with its saved expanded ids, the search box with its query.
   */
  initialState?: TocPersistState | null
}>()

const emit = defineEmits<{ select: [TocEntry]; altSelect: [TocEntry] }>()

const tocSectionRef = ref<InstanceType<typeof BookTocLazyTree> | null>(null)
const altSectionRef = ref<InstanceType<typeof BookTocLazyTree> | null>(null)
const resultsSectionRef = ref<InstanceType<typeof TocTreeSection> | null>(null)
const searchQuery = ref(props.initialState?.searchQuery ?? '')

function focusTocList() {
  const el = resultsSectionRef.value?.containerRef?.() ?? tocSectionRef.value?.containerRef ?? altSectionRef.value?.containerRef
  el?.focus()
}

const hasToc = computed(() => (props.outline?.mainCount ?? 0) > 0)
const hasAlt = computed(() => (props.outline?.altCount ?? 0) > 0)
/** Changes when the book's alt structures change - keys the alt tree. */
const altKey = computed(() => props.outline?.structures.map((s) => s.id).join(',') ?? '')

// ── Search: in the service, over both panes as one list (at most 100 rows) ──
// Alt ids may collide with main TOC ids, so alt result rows get negative ids and are
// mapped back to their own entry on select.

const { t } = useI18n()
const altId = (id: number) => -id - 1
const results = ref<{ query: string; ready: boolean; entries: TocEntry[]; hits: Map<number, BookTocSearchHit> } | null>(null)
let searchAsk = 0
/** Bumped every 2 s while the catalog index is still being built, to search again. */
const indexRetry = ref(0)
let indexRetryTimer: ReturnType<typeof setTimeout> | undefined
onBeforeUnmount(() => clearTimeout(indexRetryTimer))

watch(
  () => [searchQuery.value, props.bookId, props.outline, indexRetry.value] as const,
  async ([query]) => {
    const asked = ++searchAsk
    if (!query.trim() || !props.outline) { results.value = null; return }
    const found = await searchBookToc(props.bookId, query, 100, props.titles).catch(() => ({ ready: true, hits: [] as BookTocSearchHit[] }))
    if (asked !== searchAsk || !found) return
    const hits = found.hits
    const byId = new Map<number, BookTocSearchHit>()
    const entries = hits.map((h) => {
      const id = h.pane === 1 ? altId(h.entry.id) : h.entry.id
      byId.set(id, h)
      return { ...h.entry, id, parentId: null }
    })
    results.value = { query, ready: found.ready, entries, hits: byId }
    clearTimeout(indexRetryTimer)
    if (!found.ready) indexRetryTimer = setTimeout(() => { indexRetry.value++ }, 2000)
  },
  { immediate: true },
)

/** The service already ranked the rows; the tree shows them as they are, with their paths. */
const resultsSearcher = computed<TreeSearcher>(() => ({
  search: (nodes) => nodes,
  displayPaths: { get: (id) => results.value?.hits.get(id)?.path },
}))

function onResultSelect(entry: TocEntry) {
  const hit = results.value?.hits.get(entry.id)
  if (!hit) return
  if (hit.pane === 1) emit('altSelect', hit.entry)
  else emit('select', hit.entry)
}

// ── Persistence ─────────────────────────────────────────────────────────────
// This whole subtree is v-if'd away when the panel closes and rebuilt on every
// tab switch, so none of the state below survives on its own. The book view
// snapshots it on save and hands it back as `initialState` at creation.

function snapshotState(): Omit<TocPersistState, 'visible'> {
  return {
    searchQuery: searchQuery.value,
    expanded: tocSectionRef.value?.getExpanded() ?? props.initialState?.expanded ?? [],
    altExpanded: altSectionRef.value?.getExpanded() ?? props.initialState?.altExpanded ?? [],
    scroll: tocSectionRef.value?.getScrollPosition() ?? null,
    altScroll: altSectionRef.value?.getScrollPosition() ?? null,
  }
}

/** The search box's reset button: clear the query, collapse both trees, back to the top. */
function resetTrees() {
  searchQuery.value = ''
  tocSectionRef.value?.reset()
  altSectionRef.value?.reset()
}

defineExpose({ snapshotState })
</script>

<template>
  <TocTreeLayout
    v-model:query="searchQuery"
    :loading="loading"
    :error="error"
    resettable
    @focus-list="focusTocList"
    @reset="resetTrees"
  >
    <div v-if="searchQuery && results && !results.ready" class="toc-body toc-search-indexing">{{ t('bookView.toc.searchIndexing') }}</div>
    <TocTreeSection
      v-else-if="searchQuery && results"
      ref="resultsSectionRef"
      class="toc-body"
      :title="null"
      :entries="results.entries"
      :filter="results.query"
      :search-tree="resultsSearcher"
      @select="onResultSelect($event as TocEntry)"
    />
    <SplitPane v-show="!searchQuery" :bottom-visible="hasToc && hasAlt" class="toc-body">
      <template #top>
        <BookTocLazyTree
          v-if="hasToc"
          ref="tocSectionRef"
          :book-id="bookId"
          :pane="0"
          :titles="titles"
          :active-node-id="activeTocEntryId"
          :initial-expanded="initialState?.expanded"
          :initial-position="initialState?.scroll"
          @select="$emit('select', $event)"
        />
      </template>
      <template #bottom>
        <BookTocLazyTree
          v-if="hasAlt"
          :key="altKey"
          ref="altSectionRef"
          :book-id="bookId"
          :pane="1"
          :titles="titles"
          :active-node-id="activeAltTocEntryId"
          :initial-expanded="initialState?.altExpanded"
          :initial-position="initialState?.altScroll"
          :level-offset="outline?.altLevelOffset ?? 0"
          @select="$emit('altSelect', $event)"
        />
      </template>
    </SplitPane>
  </TocTreeLayout>
</template>

<style scoped>
.toc-search-indexing {
  padding: 12px;
  opacity: 0.75;
}
.toc-body {
  flex: 1;
  min-height: 0;
}
</style>
