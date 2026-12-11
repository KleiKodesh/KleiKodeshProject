<script setup lang="ts">
/**
 * One pane of the book's TOC (the main TOC, or every alt structure in one tree), read by
 * window from the service: the page never holds the book's TOC. TreeView's behaviour,
 * with its rows asked for as the scroller mounts them (`ensureRows`):
 * - the shown rows are the service's (TreeView's flattenVisible rule, ported), for the
 *   expand state kept here;
 * - an expand / collapse comes back with its changed runs of rows, told to the scroller
 *   (`replaceRows`) before it renders, so the reader's row stays still;
 * - the active entry is revealed (ancestors opened, row centred) as the reader scrolls;
 * - the sticky header shows the top row's ancestors scrolled above the viewport.
 */
import { ref, computed, watch, onMounted, shallowRef, nextTick } from 'vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import TreeNode from '@/components/TreeNode.vue'
import type { TreeNodeItem } from '@/components/treeTypes'
import type { TreeViewScrollPosition } from '@/components/treeViewRows'
import { useListKeys } from '@/composables/useListKeyNav'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import {
  getBookTocRows, revealBookTocEntry, getBookTocHeaderPath,
  type BookTocPane, type BookTocTitles,
} from '@/webview-host/seforimApi'
import type { TocEntry } from '@/webview-host/queries.types'

const props = withDefaults(defineProps<{
  bookId: number
  pane: BookTocPane
  titles?: BookTocTitles
  activeNodeId?: number
  /** Added to every row's level when indenting (see TreeNode). */
  levelOffset?: number
  rowHeight?: number
  /** Expanded ids the tree is CREATED with (a restored session). Read once, at mount. */
  initialExpanded?: readonly number[]
  /** The row the tree is created at (a restored session). Read once, at mount. */
  initialPosition?: TreeViewScrollPosition | null
}>(), { rowHeight: 28 })

const emit = defineEmits<{
  select: [node: TocEntry, event?: MouseEvent | KeyboardEvent]
  toggle: [node: TocEntry, expanded: boolean]
}>()

/** Rows asked of the service at a time. */
const WINDOW = 200

const expanded = ref<Set<number>>(new Set())
const total = ref(0)
/** Loaded rows by index, for the current expand state; replaced on every change. */
const rows = shallowRef(new Map<number, { entry: TocEntry; expanded: boolean }>())
const rowsVersion = ref(0)
/** Bumped on each expand change: a reply for an older state lands nowhere. */
let generation = 0

const rootRef = ref<HTMLElement | null>(null)
const scrollerRef = ref<InstanceType<typeof WindowedScroller> | null>(null)
const containerRef = computed<HTMLElement | null>(() => scrollerRef.value?.scrollerElement ?? null)

function rowAt(index: number) {
  void rowsVersion.value
  return rows.value.get(index)
}

function store(from: number, list: { entry: TocEntry; expanded: boolean }[]) {
  const next = rows.value
  list.forEach((row, i) => next.set(from + i, row))
  rowsVersion.value++
}

/** Fetches [start, end) (in whole windows) unless loaded; the scroller's ensureRows. */
const inFlight = new Map<number, Promise<void>>()
function ensureRows(start: number, end: number): Promise<void> {
  const waits: Promise<void>[] = []
  for (let from = Math.floor(start / WINDOW) * WINDOW; from < end; from += WINDOW) {
    let missing = false
    for (let i = from; i < Math.min(from + WINDOW, total.value); i++) if (!rows.value.has(i)) { missing = true; break }
    if (!missing) continue
    const key = from
    let pending = inFlight.get(key)
    if (!pending) {
      const asked = generation
      pending = getBookTocRows(props.bookId, props.pane, [...expanded.value], from, from + WINDOW, props.titles)
        .then((r) => {
          if (asked !== generation) return
          total.value = r.total
          store(from, r.rows)
        })
        .finally(() => inFlight.delete(key))
      inFlight.set(key, pending)
    }
    waits.push(pending)
  }
  // Resolved after Vue's flush, so a new count has reached the scroller (its contract).
  return Promise.all(waits).then(() => nextTick())
}

/** A new expand state: the changed runs go to the scroller before the new count renders. */
async function applyExpanded(next: Set<number>, then?: () => void) {
  const previous = [...expanded.value]
  const asked = ++generation
  const top = scrollerRef.value?.readFirstVisible()
  const from = Math.max(0, (top?.index ?? 0) - WINDOW / 2)
  const r = await getBookTocRows(props.bookId, props.pane, [...next], from, from + WINDOW, props.titles, previous)
  if (asked !== generation) return
  expanded.value = next
  rows.value = new Map()
  inFlight.clear()
  for (const span of r.spans ?? []) scrollerRef.value?.replaceRows(span.at, span.removed, span.inserted)
  const countChanges = total.value !== r.total
  total.value = r.total
  // The window asked for was in the OLD indexes; it is re-read where the scroller asks.
  rowsVersion.value++
  if (!then) return
  if (countChanges) afterRender = then
  else void nextTick(then)
}

let afterRender: (() => void) | null = null
watch(total, () => {
  const then = afterRender
  afterRender = null
  if (then) queueMicrotask(then)
}, { flush: 'post' })

function toggle(entry: TocEntry) {
  const opening = !expanded.value.has(entry.id)
  const next = new Set(expanded.value)
  if (opening) next.add(entry.id)
  else next.delete(entry.id)
  emit('toggle', entry, opening)
  void applyExpanded(next)
}

// ── Where it opens, and following the active entry ─────────────────────────

const opening = ref<TreeViewScrollPosition | null>(null)
const scrollerKey = ref(0)
let positionedNodeId: number | undefined

function centringOffset(rowHeight: number) {
  const height = containerRef.value?.clientHeight ?? rootRef.value?.clientHeight ?? 0
  return -Math.max(0, height / 2 - rowHeight / 2)
}

/** Opens the active entry's ancestors; the row index of the entry (or null). */
async function revealActive(id: number): Promise<{ index: number; expanded: Set<number> } | null> {
  const r = await revealBookTocEntry(props.bookId, props.pane, [...expanded.value], id, WINDOW, props.titles)
  if (r.index < 0) return null
  return { index: r.index, expanded: new Set(r.expanded) }
}

onMounted(async () => {
  if (props.initialExpanded?.length) expanded.value = new Set(props.initialExpanded)
  const asked = generation
  if (props.initialPosition) {
    positionedNodeId = props.activeNodeId
    const r = await getBookTocRows(props.bookId, props.pane, [...expanded.value], 0, 0, props.titles)
    if (asked !== generation) return
    total.value = r.total
    opening.value = props.initialPosition
    return
  }
  const id = props.activeNodeId
  positionedNodeId = id
  if (id != null) {
    const revealed = await revealActive(id)
    if (asked !== generation) return
    if (revealed) {
      expanded.value = revealed.expanded
      const r = await getBookTocRows(props.bookId, props.pane, [...expanded.value], 0, 0, props.titles)
      total.value = r.total
      opening.value = { index: revealed.index, offsetPx: centringOffset(props.rowHeight) }
      return
    }
  }
  const r = await getBookTocRows(props.bookId, props.pane, [...expanded.value], 0, WINDOW, props.titles)
  if (asked !== generation) return
  total.value = r.total
  store(0, r.rows)
  opening.value = { index: 0, offsetPx: 0 }
})

function revealCentred(index: number) {
  const scroller = scrollerRef.value
  if (!scroller) return
  if (scroller.isRowFullyVisible(index, { topInsetPx: headerHeight.value })) return
  const rowHeight = scroller.rowElement(index)?.offsetHeight ?? props.rowHeight
  void scroller.scrollToIndex(index, { offsetPx: centringOffset(rowHeight) })
}

async function syncToNode(id: number | undefined) {
  if (id === positionedNodeId) return
  positionedNodeId = id
  if (!opening.value) return
  if (id == null) {
    void scrollerRef.value?.scrollToIndex(0)
    return
  }
  const asked = generation
  const revealed = await revealActive(id)
  if (!revealed || asked !== generation || positionedNodeId !== id) return
  const sameShape = revealed.expanded.size === expanded.value.size
    && [...revealed.expanded].every((x) => expanded.value.has(x))
  if (sameShape) revealCentred(revealed.index)
  else await applyExpanded(revealed.expanded, () => revealCentred(revealed.index))
}

watch(() => props.activeNodeId, (id) => { void syncToNode(id) })

/** Collapse everything and go back to the top. */
function reset() {
  void applyExpanded(new Set(), () => { void scrollerRef.value?.scrollToIndex(0) })
}

function getExpanded(): number[] {
  return [...expanded.value]
}

function getScrollPosition(): TreeViewScrollPosition | null {
  const visible = scrollerRef.value?.readFirstVisible()
  return visible ? { index: visible.index, offsetPx: visible.offsetWithinRow } : null
}

async function setExpanded(ids: readonly number[], position?: TreeViewScrollPosition | null) {
  const asked = ++generation
  const r = await getBookTocRows(props.bookId, props.pane, [...ids], 0, 0, props.titles)
  if (asked !== generation) return
  expanded.value = new Set(ids)
  rows.value = new Map()
  inFlight.clear()
  total.value = r.total
  opening.value = position ?? { index: 0, offsetPx: 0 }
  scrollerKey.value++
}

function focusedNode(): TocEntry | null {
  return containerFocused.value ? (rowAt(focusedIndex.value)?.entry ?? null) : null
}

defineExpose({ containerRef, getExpanded, setExpanded, getScrollPosition, reset, focusedNode })

// ── Sticky header ───────────────────────────────────────────────────────────

const headerRef = ref<HTMLElement | null>(null)
const headerPath = ref<TocEntry[]>([])
const scrollbarWidth = ref(0)
const { height: headerHeight } = useHostElementSize(headerRef, undefined, { box: 'border-box' })
let headerAsk = 0

async function updateHeader() {
  const scroller = scrollerRef.value
  if (!scroller) { headerPath.value = []; return }
  const inset = headerPath.value.length * props.rowHeight
  const top = scroller.readFirstVisible(inset)
  const edge = scroller.readFirstVisible(0)
  if (!top || !edge) { headerPath.value = []; return }
  const firstShowing = edge.offsetWithinRow > 0 ? edge.index + 1 : edge.index
  const asked = ++headerAsk
  const askedGeneration = generation
  const path = await getBookTocHeaderPath(props.bookId, props.pane, [...expanded.value], top.index, props.titles)
  if (asked !== headerAsk || askedGeneration !== generation) return
  const shown = path.filter((p) => p.index >= 0 && p.index < firstShowing).map((p) => p.entry)
  scrollbarWidth.value = scroller.scrollbarElement?.offsetWidth ?? 0
  const same = shown.length === headerPath.value.length && shown.every((n, i) => n.id === headerPath.value[i]!.id)
  if (!same) headerPath.value = shown
}

function collapseFromHeader(entry: TocEntry) {
  const shownAt = headerPath.value.findIndex((n) => n.id === entry.id)
  const insetPx = Math.max(0, shownAt) * props.rowHeight
  const next = new Set(expanded.value)
  next.delete(entry.id)
  emit('toggle', entry, false)
  void applyExpanded(next, async () => {
    const r = await revealBookTocEntry(props.bookId, props.pane, [...expanded.value], entry.id, 0, props.titles)
    if (r.index >= 0) void scrollerRef.value?.scrollToIndex(r.index, { offsetPx: -insetPx })
  })
}

function selectFromHeader(entry: TocEntry, event?: MouseEvent | KeyboardEvent) {
  positionedNodeId = entry.id
  emit('select', entry, event)
}

// ── Keys and clicks ─────────────────────────────────────────────────────────

const { focusedIndex, containerFocused } = useListKeys(
  containerRef,
  () => total.value,
  (i, _openInNewTab, event) => {
    const row = rowAt(i)
    if (row) emit('select', row.entry, event)
  },
  { reveal: (index) => scrollerRef.value?.revealIndex(index, { topInsetPx: headerHeight.value, landMounted: true }) },
)

function selectRow(i: number, entry: TocEntry, event?: MouseEvent | KeyboardEvent) {
  focusedIndex.value = i
  positionedNodeId = entry.id
  emit('select', entry, event)
}

const asItem = (entry: TocEntry) => entry as unknown as TreeNodeItem
</script>

<template>
  <div ref="rootRef" class="tree-view">
    <div v-if="headerPath.length" ref="headerRef" class="tree-sticky-header" :style="{ insetInlineEnd: `${scrollbarWidth}px` }">
      <TreeNode
        v-for="entry in headerPath"
        :key="entry.id"
        :node="asItem(entry)"
        :expanded="true"
        :active="entry.id === activeNodeId"
        :focused="false"
        :filtered="false"
        :level-offset="levelOffset"
        :row-height="rowHeight"
        @toggle="collapseFromHeader(entry)"
        @select="selectFromHeader(entry, $event)"
      />
    </div>
    <WindowedScroller
      v-if="opening"
      :key="scrollerKey"
      ref="scrollerRef"
      class="tree-entries"
      thin
      tabindex="0"
      :count="total"
      :initial-index="opening.index"
      :initial-offset-px="opening.offsetPx"
      :ensure-rows="ensureRows"
      :row-source-version="rowsVersion"
      :style="{ scrollPaddingTop: `${headerPath.length ? headerHeight : 0}px` }"
      @move="updateHeader"
      @moveend="updateHeader"
      @opened="updateHeader"
    >
      <template #row="{ index }">
        <TreeNode
          v-if="rowAt(index)"
          :node="asItem(rowAt(index)!.entry)"
          :expanded="rowAt(index)!.expanded"
          :active="rowAt(index)!.entry.id === activeNodeId"
          :focused="containerFocused && focusedIndex === index"
          :filtered="false"
          :level-offset="levelOffset"
          :row-height="rowHeight"
          @toggle="toggle(rowAt(index)!.entry)"
          @select="selectRow(index, rowAt(index)!.entry, $event)"
        >
          {{ rowAt(index)!.entry.text }}
        </TreeNode>
        <div v-else class="tree-row-pending" :style="{ height: `${rowHeight}px` }" />
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.tree-view {
  position: relative;
  flex: 1;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--tree-bg, var(--bg-primary));
}
.tree-view > .windowed-scroller {
  flex: 1;
  min-height: 0;
}
.tree-sticky-header {
  position: absolute;
  inset-inline-start: 0;
  top: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  background: var(--tree-bg, var(--bg-primary));
}
</style>
