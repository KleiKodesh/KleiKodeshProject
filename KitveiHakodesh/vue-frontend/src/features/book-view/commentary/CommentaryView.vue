<script setup lang="ts">
import { ensureMultiBookCopyAllowed } from '../bookProtection'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useElementSize, useEventListener } from '@vueuse/core'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { awaitWithinActivationWindow, copyTextToClipboard } from '@/utils/clipboard'
import { buildLineLink, buildPassageLink, passageOf } from '@/utils/appDeepLink'
import { selectionTextEnds, sourcePosition } from '../lines/linkPassage'
import { updateBookBookmarks } from '@/stores/bookBookmarks'
import { SNIPPET_LENGTH, bookmarkFromPoint, rowOf, selectionPointInRow, snippetOf, type BookViewLinesBookmarkPoint } from '../lines/bookmarkPoint'
import { useContextMenuLongPress } from '@/composables/useContextMenuLongPress'
import { useScopedKeys } from '@/composables/useTextSelectionKeys'
import { useScopedCopy, triggerCopy } from '@/composables/useLineCopy'
import { WindowedScroller } from 'vue-windowed-scroller'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useZoomHandler, ZOOM_CONFIG } from '@/composables/useZoom'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import CommentaryHeader from './CommentaryHeader.vue'
import CommentaryHeaderNav from './CommentaryHeaderNav.vue'
import type { CommentarySyncMode } from '../useBookViewScrollSync'
import ContextMenu from '@/components/ContextMenu.vue'
import SelectionToolbar from '@/components/SelectionToolbar.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
import type { CommentaryGroup, CommentaryLine, CommentaryListState } from './useCommentary'
import { commentaryGroupKey, commentaryLayoutOf, groupIndexAtRow, loadedLines, ROWS_AFTER, ROWS_BEFORE, type CommentaryLayout } from './useCommentary'
import type { CommentarySlot, PinnedCommentaryGroup } from '../bookViewTypes'
import { useCommentaryScroll, type CommentaryRow } from './useCommentaryScroll'
import { useCommentaryCopy } from './useCommentaryCopy'
import { useCommentaryErrorReport } from '../errorReport/useCommentaryErrorReport'
import BookViewErrorReportDialog from '../errorReport/BookViewErrorReportDialog.vue'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import type { Highlight } from '../lines/useBookViewHighlights'
import type { Note } from '../lines/useBookViewNotes'
import BookViewNoteBubble from '../lines/BookViewNoteBubble.vue'
import WordLinkTooltip from '../lines/WordLinkTooltip.vue'
import { useWordLinkTooltip } from '../lines/useWordLinkTooltip'
import { useLineNotesTooltip } from '../lines/useLineNotes'
import type { LineNote } from '@/webview-host/queries.types'
import { useNoteHoverBubble } from '../lines/useNoteHoverBubble'
import type { WordLinkTarget } from '../lines/wordLinkAnchors'
import type { WordLinkTargetContent } from '../lines/wordLinkExport'
import BookViewAbbrevTooltip from '../lines/BookViewAbbrevTooltip.vue'
import BookViewScrollbarTocTooltip from '../lines/BookViewScrollbarTocTooltip.vue'
import { useBookViewScrollbarTocTooltip } from '../lines/useBookViewScrollbarTocTooltip'
import { useBookViewAbbrevTooltip } from '../lines/useBookViewAbbrevTooltip'
import { pasteIntoWord } from '@/webview-host/bridge'
import { teamimFontStyle } from '@/utils/teamimFont'
import { logged } from '@/utils/errorLog'
import { escapeHtml } from '@/utils/htmlText'

const props = defineProps<{
  /**
     * Which commentary panel this is. Stamped on the root so Ctrl+F can tell them
     * apart. Named slotName, not slot: `slot` is a reserved attribute in templates.
     */
  slotName: CommentarySlot
  selectedLineId: number | null
  /**
   * The line this panel's commentary is loaded for. Not always the selected line: the
   * scroll sync moves this one and leaves the selection where the reader put it.
   */
  commentaryLineId: number | null
  /**
   * The panel's list as Core built it (its check tree and scanned-daf rule applied). Do not
   * filter again here - the panel's search answers rows of this same list, and a second
   * filter would desync their flat indices.
   */
  groups: CommentaryGroup[]
  loading: boolean
  // True when the commentary load failed (DB/bridge error) — show an error
  // message instead of the misleading "no commentaries for this line".
  loadError?: boolean
  // Hoisted annotation & render state — initialized in useBookView, survive v-if toggle
  getHighlightsForLine: (lineId: number) => Highlight[]
  // Promise-returning: both persist to the settings database before mutating the
  // reactive state that re-renders the lines, and the selection restore has to wait
  // for that (see restoreSelectionAfterAnnotation in useCommentaryCopy).
  applyHighlight: (
    lineId: number,
    startOffset: number,
    endOffset: number,
    colorArgb: number,
  ) => Promise<void>
  clearHighlight: (lineId: number, startOffset: number, endOffset: number) => Promise<void>
  getNotesForLine: (lineId: number) => Note[]
  // Viewport-driven lazy load of word-level link anchors (link_anchor, schema v2+ DBs).
  scheduleWordLinkAnchorsLoad?: (lineIds: number[]) => void
  // Inline notes (line_note, Otzaria schema 7+) - hover preview of their markers.
  getLineNotesForLine?: (lineId: number) => LineNote[]
  scheduleLineNotesLoad?: (lineIds: number[]) => void
  // Copy-with-notes needs the notes and citations of lines never scrolled into view,
  // plus the target lines the citations point at — see useCopyExportData.
  prepareExportData?: (lineIds: number[]) => Promise<void>
  prepareExportTargets?: (html: string) => Promise<void>
  /** The lowest zoom of the panel's own Ctrl+wheel / pinch (default ZOOM_CONFIG.MIN). */
  minZoom?: number
  resolveWordLinkTarget?: (target: WordLinkTarget) => WordLinkTargetContent | undefined
  /** The list as installed, in ONE object (its groups, where Core opened it, its generation):
   *  each new object is one opening; an empty one clears the panel. */
  list: CommentaryListState
  /**
   * Resolves once rows [start, end) have their lines with text and their headers their details.
   * The windowed scroller asks for a range before mounting it, so a row is never on screen empty.
   */
  ensureRows: (start: number, end: number, direction?: 'down' | 'up') => Promise<void>
  /** Every group's title and path (the header's commentator picker lists them all). */
  ensureGroupDetails?: () => Promise<void>
  /** Every row with its text (a select-all copy: a full read by nature), in one read; resolves
   *  to a release - nothing is trimmed until it is called. */
  ensureAllRows: () => Promise<() => void>
  /** Releases the text of rows far from the window, keeping the rows `keep` names. */
  trimRows?: (panel: CommentarySlot, keep: ((row: number) => boolean) | null) => void
  createNote: (lineId: number, startOffset: number, endOffset: number, quote: string) => Promise<Note>
  updateNote: (note: Note, newText: string) => Promise<void>
  deleteNote: (note: Note) => Promise<void>
  commentaryFontPx: number
  renderContent: (content: string, flatIndex: number, lineId: number | undefined, searchQuery: string | undefined) => string
  /** Drops every rendered row `keep` rejects - keeps the render cache near the scroller's window. */
  trimRenderCache?: (keep: (flatIndex: number) => boolean) => void
  /**
   * How many annotation offsets a line's model content spans. Comes from the renderer
   * because the offset space is the text after its diacritics and censor transforms.
   */
  annotationOffsetLengthOf: (content: string) => number
  /** A line's content as the screen counts it (after the clean-text options and the censor). */
  shownContentOf: (content: string) => string
  setCurrentMark: (scroller: HTMLElement, flatIndex: number, occurrence: number) => void
  commentaryTocPaths: Map<string, string>
  searchQuery?: string
  /** The rows the panel search's results hold: only these are marked with `searchQuery`. */
  searchMatchFlatIndexes?: { has(flatIndex: number): boolean }
  currentMatchFlatIndex?: number
  currentMatchOccurrence?: number
  pinnedGroup?: PinnedCommentaryGroup | null
  filterVisible?: boolean
  /** The panel is shown in its own window, and whether it follows the book there. */
  detached?: boolean
  followsBook?: boolean
  /** How the panel follows the book's scroll (its toolbar's sync menu). */
  syncMode: CommentarySyncMode
  /**
   * The place this panel was last at (row + pixels into it), or null. Kept by the
   * panel's owner so it outlives this view. It is what a scroller is CREATED at when
   * the list coming up is the one that place belongs to — see "The scroller" below.
   */
  savedScrollIndex?: number | null
  savedScrollOffset?: number | null
}>()
const emit = defineEmits<{
  close: []
  'navigate-section': [direction: 'next' | 'prev', bookId: number]
  'open-book': [bookId: number, lineIndex: number]
  'toggle-filter-panel': []
  'toggle-search': []
  'toggle-detached': []
  'toggle-follows-book': []
  /** Show the commentator being read as a whole book. */
  'toggle-single': []
  'set-sync-mode': [mode: CommentarySyncMode]
  scroll: [scrollIndex: number, scrollOffset: number]
  /** The reader put this panel on a commentator (scrolled it there, or picked it). */
  commentator: [group: { bookId: number; sectionLabel: string; subSectionLabel: string }]
}>()

// ── Note bubble state ─────────────────────────────────────────────────────────

const activeBubbleNote = ref<Note | null>(null)
const activeBubbleAnchorRect = ref<DOMRect | null>(null)

function openNoteBubble(note: Note, markerEl: HTMLElement) {
  activeBubbleNote.value = note
  activeBubbleAnchorRect.value = markerEl.getBoundingClientRect()
}

function closeNoteBubble() {
  activeBubbleNote.value = null
  activeBubbleAnchorRect.value = null
}

// ── Rows (made on demand: the list is windowed) ──────────────────────────────

type HeaderItem = {
  type: 'header'
  readonly bookId: number
  readonly bookTitle: string
  readonly connectionTypes: string[]
  readonly sectionLabel?: string
  readonly subSectionLabel?: string
  readonly firstLineIndex?: number
  /** The group's canonical type (known before its details: its section when they have not arrived). */
  readonly groupType: string
  readonly detailsLoaded: boolean
  /** commentaryGroupKey of the group: its TOC path is looked up by it (tocPathOf), never copied in. */
  readonly groupKey: string
}
// The line object itself, not a copy of its text: text arriving in (or released from) a line
// re-renders that row alone.
type FlatItem = HeaderItem | { type: 'line'; line: CommentaryLine }

// One item object per group header and per line, for as long as they live: rows compare
// items by identity. The header reads its group live (details arrive by window).
const headerItems = new WeakMap<CommentaryGroup, HeaderItem>()
const lineItems = new WeakMap<CommentaryLine, FlatItem>()
function headerItemOf(group: CommentaryGroup): HeaderItem {
  let item = headerItems.get(group)
  if (!item) {
    item = {
      type: 'header',
      get bookId() { return group.bookId },
      get bookTitle() { return group.bookTitle },
      get connectionTypes() { return group.connectionTypes },
      get sectionLabel() { return group.sectionLabel },
      get subSectionLabel() { return group.subSectionLabel },
      get firstLineIndex() { return group.firstLineIndex },
      get groupType() { return group.type },
      get detailsLoaded() { return group.detailsLoaded },
      get groupKey() { return commentaryGroupKey(group) },
    }
    headerItems.set(group, item)
  }
  return item
}
function lineItemOf(line: CommentaryLine): FlatItem {
  let item = lineItems.get(line)
  if (!item) {
    item = { type: 'line', line }
    lineItems.set(line, item)
  }
  return item
}

const hostWindow = useHostWindow()

// The windowed scroller mounts only the rows around the viewport, fetched before
// they are mounted. Its viewport is the scroll element every listener below uses;
// it exists only while the list does (the v-if chain in the template).
const windowedScroller = ref<InstanceType<typeof WindowedScroller> | null>(null)
const scroller = (): WindowedScrollerApi | null => windowedScroller.value
const scrollerEl = computed<HTMLElement | null>(() => windowedScroller.value?.scrollerElement ?? null)
const headerNavRef = ref<InstanceType<typeof CommentaryHeaderNav> | null>(null)

// Zoom handler scoped to this scroller — Ctrl+scroll and pinch affect only the
// commentary panel. Keyboard Ctrl+±/0 fires on whichever element has focus, so it
// also stays scoped to the commentary panel when the scroller is focused.
const _tabStore = useTabStore()
const _bookViewStore = useBookViewStore()
const _paneNavigation = usePaneNavigation()
const _tabId = _paneNavigation.activeTabId
// A view with no library book of its own (the PDF viewer, FastDocView) keeps its zoom under 0.
const _bookId = _paneNavigation.activeTab.bookId ?? 0
const _commentaryZoom = computed({
  get: () => _bookViewStore.getCommentaryZoom(_tabId, _bookId, props.slotName),
  set: (value: number) => _bookViewStore.setCommentaryZoom(_tabId, _bookId, props.slotName, value),
})
useZoomHandler({ zoom: _commentaryZoom, target: scrollerEl, keyboard: true, min: computed(() => props.minZoom ?? ZOOM_CONFIG.MIN) })

// The list ON SCREEN. It follows `props.groups`, except while another line's list is
// on its way: the old list then stays on screen until the new one's first rows have
// their text, and is swapped for it in the same scroller (see openList) - no blank.
const shownGroups = shallowRef<CommentaryGroup[]>(props.groups)
/** A new list (another line's) was asked for and has not been swapped in yet: the panel is loading, though the old list is still shown. */
const isNewListPending = ref(false)
watch(() => props.loading, (busy) => { if (busy) isNewListPending.value = true }, { flush: 'sync', immediate: true })
watch(() => props.groups, (groups) => {
  // No scroller yet: nothing to keep on screen. A filter or a pin change of the
  // list on screen (no new list pending) applies at once, as always.
  if (!isNewListPending.value || !scrollerStart.value) shownGroups.value = groups
}, { flush: 'sync' })

const visibleGroups = computed(() => shownGroups.value)

/** Where each group's header row is, from the line counts (metadata). */
const layout = computed(() => commentaryLayoutOf(visibleGroups.value))
const rowCount = computed(() => layout.value.count)

/** The row at an index: its group's header, or its line once a window brought it. */
function itemAt(index: number): FlatItem | undefined {
  return itemIn(visibleGroups.value, layout.value, index)
}

/** The row `index` of a list (the one on screen, or one coming in). */
function itemIn(groups: CommentaryGroup[], rows: CommentaryLayout, index: number): FlatItem | undefined {
  if (index < 0 || index >= rows.count) return undefined
  const groupIndex = groupIndexAtRow(rows, index)
  const group = groups[groupIndex]
  if (!group) return undefined
  const position = index - rows.headerRows[groupIndex]! - 1
  if (position < 0) return headerItemOf(group)
  const line = group.lines[position]
  return line ? lineItemOf(line) : undefined
}

/**
 * This panel's own TOC paths, from its own groups. Not the book view's shared map: that one
 * is keyed by commentator across ALL panels, so a panel moved to another section (a TOC
 * pick in its filter) showed another panel's path for the same commentator.
 */
const ownTocPaths = computed(() => {
  const paths = new Map<string, string>()
  for (const group of props.groups) if (group.tocPath) paths.set(commentaryGroupKey(group), group.tocPath)
  return paths
})

/** A header row's TOC path: looked up per render, so the paths arriving re-render the headers only. */
function tocPathOf(header: { groupKey: string }): string | undefined {
  return ownTocPaths.value.get(header.groupKey) ?? props.commentaryTocPaths.get(header.groupKey)
}

/** Row index of every group header, ascending — the bar's landmarks and the label's lookup. */
const headerIndexes = computed(() => layout.value.headerRows)
const headerLandmarkTiers = computed(() => [headerIndexes.value])

/** The group a row belongs to: the last header at or above it. */
function headerAt(index: number): Extract<FlatItem, { type: 'header' }> | null {
  const headers = headerIndexes.value
  let low = 0
  let high = headers.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (headers[mid]! <= index) { found = mid; low = mid + 1 } else high = mid - 1
  }
  const item = found < 0 ? null : itemAt(headers[found]!)
  return item?.type === 'header' ? item : null
}

// ── Scroller ──────────────────────────────────────────────────────────────────

const { isSelectAll, selectAllInContainer } = useScopedKeys(scrollerEl, {
  onCtrlF: () => emit('toggle-search'),
  // Ctrl+C is intercepted so it takes the same path as the menu's copy: the export
  // warm-up has to be awaited before the clipboard event fires (see prepareAndCopy).
  onCtrlC: () => onCommentaryCopy(),
  onCtrlShiftV: () => triggerCopy(() => pasteIntoWord().catch(logged('CommentaryView: pasteIntoWord')), hostWindow.document),
  onCtrlShiftC: () => onCommentarySearchInRepository(),
})

const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
/** The pinned group header (see "Sticky group header"). */
const stickyHeaderRef = ref<HTMLElement | null>(null)

// The scrollbar is the scroller's own element beside its viewport, so a press on it
// never reaches the viewport's listeners: nothing to filter out here.
useContextMenuLongPress(scrollerEl, (event) => {
  contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
})
useContextMenuLongPress(stickyHeaderRef, (event) => {
  contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
})

// Keeps the rows holding a selection's two ends mounted however far they scroll
// away, so a drag past the viewport edge cannot break the selection.
const {
  pinnedRowIndexes,
  selectedRowIndexRange,
  restoreSelectionFromPinnedRows,
} = useVirtualizedTextSelection(
  scrollerEl,
  // Which groups are shown, not just how many rows they add up to: a filter change
  // that swaps one group for another of equal length leaves the count untouched while
  // every row index comes to mean a different line.
  () => visibleGroups.value.map((group) => `${group.bookId}:${group.type}`).join('|'),
)

/** Ids of the real lines (not headers, not the no-text rows) among rows [start, end) that have arrived. */
function lineIdsIn(start: number, end: number): number[] {
  const ids: number[] = []
  for (let index = Math.max(0, start); index < Math.min(end, rowCount.value); index++) {
    const item = itemAt(index)
    if (item?.type === 'line' && item.line.lineId > 0) ids.push(item.line.lineId)
  }
  return ids
}

/**
 * The scroller's row source: rows [start, end) with their text, fetched before they mount.
 * On a miss the read grows toward the side the window is extending to.
 */
function ensureRows(start: number, end: number): Promise<void> {
  const mounted = windowedScroller.value?.renderedRange
  // A list on its way out (the next one is held, its start rows being read): its rows are
  // not the held list's, and reading the held list by them would fetch the wrong rows.
  if (shownGroups.value !== props.groups) return Promise.resolve()
  const isGrowingUp = mounted != null && mounted.end > mounted.start && end <= mounted.start
  return props.ensureRows(start, end, isGrowingUp ? 'up' : 'down')
}

/** Every real line id the panel shows, in reading order: the select-all copy scope (after ensureAllRows). */
function allLineIds(): number[] {
  return lineIdsIn(0, rowCount.value)
}

// After the window moves, text far from it is released — never a mounted or pinned
// row's. The goal a landing is fetching for is covered by the cache's own rule (its
// newest batches are never released).
watch(
  () => [windowedScroller.value?.renderedRange, pinnedRowIndexes.value] as const,
  ([range, pinned]) => {
    if (!range || !props.trimRows) return
    const pinnedRows = new Set(pinned)
    props.trimRows(props.slotName, (row) => (row >= range.start && row < range.end) || pinnedRows.has(row))
  },
  { flush: 'post' },
)

// Rendered rows (display HTML) are kept for the window plus RENDER_CACHE_MARGIN rows on
// each side, and for the pinned rows; the rest are dropped as the window moves.
const RENDER_CACHE_MARGIN = 100
function trimRenderCacheToWindow() {
  const range = windowedScroller.value?.renderedRange
  if (!range || !props.trimRenderCache) return
  const from = range.start - RENDER_CACHE_MARGIN
  const to = range.end + RENDER_CACHE_MARGIN
  const pinned = new Set(pinnedRowIndexes.value)
  props.trimRenderCache((flatIndex) => (flatIndex >= from && flatIndex < to) || pinned.has(flatIndex))
}
watch(
  () => [windowedScroller.value?.renderedRange, pinnedRowIndexes.value] as const,
  trimRenderCacheToWindow,
  { flush: 'post' },
)
onBeforeUnmount(() => props.trimRows?.(props.slotName, null))

// ── Word links and inline notes — loaded for the mounted rows ────────────────
// The data layers live in useBookView (hoisted). Only the rows the scroller has mounted ask
// for theirs. The user's own notes and highlights need no loading here: they arrive with the
// rows' text (ensureRows -> getCommentaryRows).
watch(
  () => windowedScroller.value?.renderedRange,
  (range) => {
    if (!range) return
    const ids = lineIdsIn(range.start, range.end)
    props.scheduleWordLinkAnchorsLoad?.(ids)
    props.scheduleLineNotesLoad?.(ids)
  },
  { immediate: true },
)

// ── Rendering ─────────────────────────────────────────────────────────────────

// Apply .current class via DOM toggle — no re-render needed when only the
// active occurrence changes within an already-rendered commentary line.
watch(
  () => [props.currentMatchFlatIndex, props.currentMatchOccurrence] as const,
  ([flatIndex, occurrence]) => {
    if (!scrollerEl.value) return
    nextTick(() => {
      if (!scrollerEl.value) return
      props.setCurrentMark(scrollerEl.value, flatIndex ?? -1, occurrence ?? 0)
    })
  },
)

/**
 * The query a row is marked with: the panel search's, for a row in its result set only. A
 * row that is not a match is not searched, and keeps its cached render through a new search.
 */
function rowSearchQuery(flatIndex: number): string | undefined {
  const query = props.searchQuery
  if (!query?.trim()) return undefined
  if (props.searchMatchFlatIndexes && !props.searchMatchFlatIndexes.has(flatIndex)) return undefined
  return query
}

// ── Scroll ────────────────────────────────────────────────────────────────────

const {
  scrollTop,
  activeHeader,
  activePinnedGroup,
  isScrollerOpen,
  onMoveEnd,
  startRow,
  scrollerOpened,
  onScroll: handleScroll,
  scrollToGroup,
  scrollToGroupAt,
  scrollToFlatIndex,
  captureScrollPos,
  topVisibleFlatIndex,
  listChanging,
} = useCommentaryScroll(
  itemAt,
  () => rowCount.value,
  () => headerIndexes.value,
  scroller,
  (group) => emit('commentator', group),
)

// ── Sticky group header ───────────────────────────────────────────────────────
// The current group's header pinned in a strip the list's viewport leaves free at its
// top (it never covers lines); its own row in the list is hidden meanwhile.
// The pin moves to a group only once that group's own header row has scrolled fully under
// the strip (until then the row itself shows, so the hidden row never leaves a gap). While
// the next group's header row is passing under the strip, the strip shows it as far as it
// has gone under, pushing the current one out by as much: it moves with the scroll.
const stickyState = computed(() => {
  const api = scroller()
  const headers = headerIndexes.value
  if (!api) return null
  const top = scrollTop.value
  const { start, end } = api.renderedRange
  let found = -1
  for (let h = 0; h < headers.length && headers[h]! < end; h++) {
    const index = headers[h]!
    if (index < start) { found = h; continue }
    const row = api.rowElement(index)
    if (row && row.offsetTop + row.offsetHeight <= top) found = h
    else if (row) break
  }
  const at = Math.max(found, 0)
  // The next header's top against the viewport's top: negative while it passes under the strip.
  const nextIndex = headers[at + 1]
  const nextRow = nextIndex != null && found >= 0 ? api.rowElement(nextIndex) : null
  const nextTop = nextRow ? nextRow.offsetTop - top : 0
  return { index: headers[at], nextIndex: nextTop < 0 ? nextIndex : undefined, push: nextTop < 0 ? nextTop : 0 }
})
const stickyHeader = computed(() => {
  const state = stickyState.value
  const item = state ? itemAt(state.index ?? -1) : (activeHeader.value as FlatItem | null)
  return item?.type === 'header' ? item : null
})
const stickyIncoming = computed(() => {
  const index = stickyState.value?.nextIndex
  const item = index == null ? null : itemAt(index)
  return item?.type === 'header' ? item : null
})
const stickyPushPx = computed(() => (stickyIncoming.value ? stickyState.value?.push ?? 0 : 0))
// Its row index, as data-index: the context menu finds its row through it.
const stickyHeaderIndex = computed(() => stickyState.value?.index ?? headerIndexes.value.find((index) => itemAt(index) === stickyHeader.value))
const { height: stickyHeaderHeight } = useElementSize(stickyHeaderRef, undefined, { box: 'border-box' })
// The header spans the list's viewport only, beside the scroller's bar.
const { width: viewportWidth } = useElementSize(() => scroller()?.scrollerElement ?? null)


// ── The scroller: one per loaded list, created at its start row ───────────────
//
// A windowed scroller shows "the rows from index N", and N is an argument of its
// creation (WindowedScroller.vue, "THE MODEL"). So each commentary list that loads
// gets a NEW scroller, created AT the row that list opens on — never a scroller
// that opens at the top and is moved to the reader's commentator afterwards.
//
// `scrollerStart` is that row; null = no scroller. Core decides it with the list, in the
// same call (the list waits for the panel's commentator before it is asked for): the
// place the panel was at when the same list comes back, else the commentator, else the
// top. useCommentaryScroll.startRow puts a request the reader made meanwhile first.
const scrollerStart = shallowRef<CommentaryRow | null>(null)
const scrollerGeneration = ref(0)
let openToken = 0
// ONE source, three states: loading (null: the list on screen stays), a list with rows (opened
// once per installed object), or an empty one (no commentary on the line, an error, no line:
// the old list goes). Sync: the list going away and the next arriving can fall in one tick.
// The list last handled: `loading` and `list` are patched one by one, so the same list can
// come round again (loading went false before the new list arrived) - it is never opened twice.
let handledList: CommentaryListState | null = null
watch(() => (props.loading ? null : props.list), (list) => {
  if (list == null || list === handledList) return
  handledList = list
  if (list.groups.length && list.start) {
    void openList(list)
    return
  }
  openToken++
  isNewListPending.value = false
  shownGroups.value = list.groups
  scrollerStart.value = null
}, { flush: 'sync', immediate: true })

/**
 * Shows the list `props.groups` now holds, at the row Core opened it on - its window came with
 * it, text included. With no scroller yet, one is created there. With one on screen, the list
 * and the scroller's window change in the same tick (`restart`): the rows already mounted are
 * patched with the new text, never blanked or recreated.
 */
async function openList(list: CommentaryListState) {
  const token = ++openToken
  const next = list.groups
  const loadedStart = list.start!
  // The same list opened again (the panel remounted or reopened): where the reader left it, not
  // where it was loaded.
  const nextLayout = commentaryLayoutOf(next)
  const opening = loadedStart.opened && props.savedScrollIndex != null && props.savedScrollIndex < nextLayout.count
    ? { row: props.savedScrollIndex, reason: 'saved' as const }
    : loadedStart
  loadedStart.opened = true
  // Resolved against the INCOMING list (the one on screen is still the old one until the swap).
  const nextRows = {
    itemAt: (index: number) => itemIn(next, nextLayout, index),
    rowCount: () => nextLayout.count,
    headerIndexes: () => nextLayout.headerRows,
  }
  const startOf = () => startRow({
    row: opening.row,
    reason: opening.reason,
    savedOffsetPx: opening.reason === 'saved' && props.savedScrollIndex === opening.row ? props.savedScrollOffset ?? 0 : 0,
  }, nextRows)

  if (!scrollerStart.value || !windowedScroller.value) {
    isNewListPending.value = false
    shownGroups.value = next
    scrollerStart.value = startOf()
    scrollerGeneration.value++
    return
  }

  // From here the list on screen is on its way out: navigation waits for the new one.
  listChanging()
  const start = startOf()
  // A start the reader asked for meanwhile is not the window Core sent: its rows are read
  // before the swap, so the rows patched in place never show empty.
  if (start.index !== loadedStart.row) {
    await props.ensureRows(Math.max(0, start.index - ROWS_BEFORE), start.index + ROWS_AFTER).catch(logged('CommentaryView: start rows'))
    if (token !== openToken) return
  }
  // Another line may have started loading during that read: its list must wait for its own swap.
  isNewListPending.value = props.loading
  shownGroups.value = next
  await nextTick()
  if (token !== openToken) return
  const landed = await windowedScroller.value?.restart(start.index, start.offsetPx)
  // A restart that did not land (its rows could not be had) emits no `opened`: the panel
  // still has to leave the swap, or navigation would wait for it forever.
  if (landed === false && token === openToken) scrollerOpened()
}

// ── Context menu ──────────────────────────────────────────────────────────────

// Whole-document copy source for "בחר הכל" → copy. Built from the model (every
// visible group's lines), NOT the DOM, so a copy-all is not truncated to the
// mounted window's lines. Each line is a <div class="line" data-line-id> block with
// note markers rendered in; the copy builder strips markers when notes are off and
// flattens blocks when copyJoinLines is on.
function buildAllCommentaryContentHtml(): string {
  const parts: string[] = []
  // flatIndex must track the real row indexing (one header row per group,
  // then one entry per line) so renderContent's per-flatIndex cache is reused rather
  // than fought — both iterate visibleGroups in the same order.
  let flatIndex = 0
  for (const g of visibleGroups.value) {
    // Header line so the copied text keeps its per-commentary structure.
    parts.push(`<div class="line">${escapeHtml(g.bookTitle)}</div>`)
    flatIndex++
    for (let position = 0; position < g.lineCount; position++, flatIndex++) {
      const l = g.lines[position]
      if (!l) continue
      const rendered = props.renderContent(l.content, flatIndex, l.lineId, rowSearchQuery(flatIndex))
      parts.push(`<div class="line" data-line-id="${l.lineId}">${rendered}</div>`)
    }
  }
  // Rendering the whole document filled the cache with every row: bound it again.
  trimRenderCacheToWindow()
  return parts.join('')
}

/**
 * The same rendered markup as buildAllCommentaryContentHtml, but only for the flat
 * items in [firstIndex, lastIndex] — the rows a selection spans. Lets a copy include
 * the selected rows that scrolled out of the virtualized window (and so are not in
 * the DOM to be serialized), headers included, in their true reading order.
 */
function buildCommentaryContentHtmlForRange(firstIndex: number, lastIndex: number): string {
  const parts: string[] = []
  let flatIndex = 0
  for (const g of visibleGroups.value) {
    if (flatIndex >= firstIndex && flatIndex <= lastIndex) {
      parts.push(`<div class="line">${escapeHtml(g.bookTitle)}</div>`)
    }
    flatIndex++
    for (let position = 0; position < g.lineCount; position++, flatIndex++) {
      if (flatIndex > lastIndex) return parts.join('')
      const l = g.lines[position]
      if (l && flatIndex >= firstIndex) {
        const rendered = props.renderContent(l.content, flatIndex, l.lineId, rowSearchQuery(flatIndex))
        parts.push(`<div class="line" data-line-id="${l.lineId}">${rendered}</div>`)
      }
    }
  }
  return parts.join('')
}

// "Copy link to this passage" (the book view's line link): the commentary line the menu was
// opened on, or where the selection starts; it links into the commentary book itself.
let pressedLinkNode: Node | null = null
useEventListener(scrollerEl, 'pointerdown', (event: PointerEvent) => { pressedLinkNode = event.target as Node | null })
// The pinned header lies outside the scroller: a press on it names its group's header row too.
useEventListener(stickyHeaderRef, 'pointerdown', (event: PointerEvent) => { pressedLinkNode = event.target as Node | null })

function commentaryLinkTarget(node: Node | null): { bookId: number; lineIndex: number } | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  const row = element?.closest('[data-index]') as HTMLElement | null
  const index = row?.dataset['index'] == null ? -1 : parseInt(row.dataset['index'], 10)
  const item = itemAt(index)
  if (!item) return null
  const target = item.type === 'header'
    ? { bookId: item.bookId, lineIndex: item.firstLineIndex ?? -1 }
    : { bookId: headerAt(index)?.bookId ?? 0, lineIndex: item.line.lineIndex }
  return target.bookId > 0 && target.lineIndex >= 0 ? target : null
}

/**
 * A link to the selected commentary text, in its own book; null when there is none to name. A link
 * names one run of one book's lines, so a selection that goes on into another commentary, or skips
 * lines of this one, is linked as far as the run goes.
 */
function selectedPassageLink(): string | null {
  if (isSelectAll.value || !scrollerEl.value) return null
  const ends = selectionTextEnds(scrollerEl.value, hostWindow.getSelection())
  if (!ends) return null
  let row = ends.start.rowIndex
  let from = ends.start.offset
  // Started on a commentary's header: from its first line.
  while (row < ends.end.rowIndex && itemAt(row)?.type === 'header') { row++; from = 0 }
  const first = itemAt(row)
  const bookId = headerAt(row)?.bookId ?? 0
  if (first?.type !== 'line' || first.line.lineIndex < 0 || !first.line.content || bookId <= 0) return null
  let last = first
  while (row < ends.end.rowIndex) {
    const next = itemAt(row + 1)
    if (next?.type !== 'line' || next.line.lineIndex !== last.line.lineIndex + 1 || !next.line.content) break
    last = next
    row++
  }
  const start = sourcePosition(first.line.content, props.shownContentOf(first.line.content), from, 'start')
  const end = row === ends.end.rowIndex
    ? sourcePosition(last.line.content, props.shownContentOf(last.line.content), ends.end.offset, 'end')
    : last.line.content.length
  const passage = passageOf(first.line.lineIndex, start, last.line.lineIndex, end)
  return passage ? buildPassageLink(bookId, passage) : null
}

async function copyCommentaryLineLink(): Promise<void> {
  const pressed = pressedLinkNode
  const selected = isSelectAll.value ? null : selectedRowIndexRange()
  // The lines between the selection's ends may never have been drawn: their text is read first.
  if (selected && selected.lastRowIndex - selected.firstRowIndex > 1)
    await awaitWithinActivationWindow(props.ensureRows(selected.firstRowIndex, selected.lastRowIndex + 1)).catch(logged('CommentaryView: ensureRows'))
  const passageLink = selectedPassageLink()
  const selection = hostWindow.getSelection()
  const selectionStart = selection && selection.rangeCount > 0 && !selection.isCollapsed && scrollerEl.value?.contains(selection.anchorNode)
    ? selection.getRangeAt(0).startContainer
    : null
  const target = commentaryLinkTarget(selectionStart) ?? commentaryLinkTarget(pressed)
  if (!passageLink && !target) {
    showToast(t('bookView.link.noLine'), { variant: 'error' })
    return
  }
  const copied = await copyTextToClipboard(passageLink ?? buildLineLink(target!.bookId, target!.lineIndex))
  if (copied) showToast(t('bookView.link.copied'))
  else showToast(t('bookView.link.failed'), { variant: 'error' })
}

// "Open this book": the same as clicking the header of the commentary the menu was opened on
// (or where the selection starts): its group's book, at the group's first line.
function openPressedCommentaryBook(): void {
  const selection = hostWindow.getSelection()
  const selectionStart = selection && selection.rangeCount > 0 && !selection.isCollapsed && scrollerEl.value?.contains(selection.anchorNode)
    ? selection.getRangeAt(0).startContainer
    : null
  const node = selectionStart ?? pressedLinkNode
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  const row = element?.closest('[data-index]') as HTMLElement | null
  const index = row?.dataset['index'] == null ? -1 : parseInt(row.dataset['index'], 10)
  const item = itemAt(index)
  const header = item?.type === 'header' ? item : headerAt(index)
  if (header && header.bookId > 0 && header.firstLineIndex != null) emit('open-book', header.bookId, header.firstLineIndex)
}

// "Create bookmark": a bookmark in the COMMENTARY's own book (not the base book this pane is
// attached to), at the selection where it starts, else at the start of the pressed line. It
// shows in that book's bookmarks list when the book is opened.
function commentaryBookmarkAt(rowIndex: number, point: Omit<BookViewLinesBookmarkPoint, 'lineIndex'> | null) {
  let item = itemAt(rowIndex)
  // A header pressed: its group's first line.
  if (item?.type === 'header') { rowIndex++; item = itemAt(rowIndex); point = null }
  if (item?.type !== 'line') return null
  const header = headerAt(rowIndex)
  if (!header || header.bookId <= 0) return null
  if (!point) {
    const rowText = scrollerEl.value?.querySelector(`[data-index="${rowIndex}"]`)?.textContent ?? ''
    point = { letterOffset: 0, snippet: snippetOf(rowText.slice(0, SNIPPET_LENGTH * 2)) }
  }
  const bookmark = bookmarkFromPoint({ id: item.line.lineId, lineIndex: item.line.lineIndex }, point, tocPathOf(header))
  return bookmark ? { bookId: header.bookId, bookTitle: header.bookTitle, bookmark } : null
}

function createCommentaryBookmark(): void {
  const scrollerElement = scrollerEl.value
  const selection = hostWindow.getSelection()
  let target: ReturnType<typeof commentaryBookmarkAt> = null
  if (scrollerElement && selection && selection.rangeCount > 0 && !selection.isCollapsed && scrollerElement.contains(selection.anchorNode)) {
    const fromSelection = selectionPointInRow(selection.getRangeAt(0), scrollerElement)
    if (fromSelection) {
      const { lineIndex: rowIndex, ...point } = fromSelection.point
      target = commentaryBookmarkAt(rowIndex, point)
    }
  }
  if (!target && scrollerElement && pressedLinkNode) {
    const pressed = pressedLinkNode instanceof Element ? pressedLinkNode : pressedLinkNode.parentElement
    const row = rowOf(pressedLinkNode, scrollerElement)
      ?? (stickyHeaderRef.value?.contains(pressedLinkNode) ? pressed?.closest<HTMLElement>('[data-index]') ?? null : null)
    if (row) target = commentaryBookmarkAt(Number(row.dataset['index']), null)
  }
  if (!target) {
    showToast(t('bookView.link.noLine'), { variant: 'error' })
    return
  }
  const { bookId, bookTitle, bookmark } = target
  updateBookBookmarks(bookId, (stored) => [...stored, bookmark]).then(
    () => showToast(t('bookView.bookmarks.added', { title: bookTitle })),
    () => showToast(t('bookView.bookmarks.addFailed'), { variant: 'error' }),
  )
}

const { contextMenuItems, buildFormattedHtml: buildCommentaryFormattedHtml, onCopy: onCommentaryCopy, onPasteIntoWord: onCommentaryPasteIntoWord, onSearchInRepository: onCommentarySearchInRepository } = useCommentaryCopy(
  // The commentator the copied text belongs to: the selection's (its first row), not the one at the
  // top of the panel. A select-all has no one commentator: the panel's top one, as before.
  () => {
    const selectedRows = isSelectAll.value ? null : selectedRowIndexRange()
    if (selectedRows) return visibleGroups.value[groupIndexAtRow(layout.value, selectedRows.firstRowIndex)] ?? null
    const pinned = activePinnedGroup.value
    return pinned
      ? visibleGroups.value.find(
          (g) =>
            g.bookId === pinned.bookId &&
            (g.sectionLabel ?? '') === pinned.sectionLabel &&
            (g.subSectionLabel ?? '') === pinned.subSectionLabel,
        ) ?? null
      : null
  },
  (group) => tocPathOf({ groupKey: commentaryGroupKey(group) }),
  selectAllInContainer,
  scrollerEl,
  (lineId, startOffset, endOffset, colorArgb) =>
    props.applyHighlight(lineId, startOffset, endOffset, colorArgb),
  (lineId, startOffset, endOffset) => props.clearHighlight(lineId, startOffset, endOffset),
  // Returns the write's promise so the selection restore runs after the note has
  // landed and re-rendered its line, not before.
  (lineId, startOffset, endOffset, quote) =>
    props.createNote(lineId, startOffset, endOffset, quote).then((note) => {
      void nextTick(() => {
        const marker = scrollerEl.value?.querySelector(
          `[data-note-id="${note.id}"]`,
        ) as HTMLElement | null
        if (marker) openNoteBubble(note, marker)
      })
    }),
  props.getNotesForLine,
  isSelectAll,
  buildAllCommentaryContentHtml,
  props.prepareExportData && props.prepareExportTargets && props.resolveWordLinkTarget
    ? {
        getAllLineIds: allLineIds,
        prepareForLines: props.prepareExportData,
        prepareForRenderedHtml: props.prepareExportTargets,
        resolveWordLinkTarget: props.resolveWordLinkTarget,
      }
    : undefined,
  {
    selectedRowIndexRange,
    buildContentHtmlForRange: buildCommentaryContentHtmlForRange,
    restoreSelectionFromPinnedRows,
    lineAtRowIndex: (rowIndex) => {
      const item = itemAt(rowIndex)
      if (!item || item.type !== 'line') return null
      return { lineId: item.line.lineId, offsetLength: props.annotationOffsetLengthOf(item.line.content) }
    },
    // The rows a selection spans beyond the window, and the whole document for a
    // select-all, are built from the model — which only holds the text the scroller
    // has fetched. Fetch the rest before the copy reads it.
    ensureContentsForRange: (firstIndex, lastIndex) => props.ensureRows(firstIndex, lastIndex + 1),
    ensureAllContents: () => props.ensureAllRows(),
  },
  () => openCommentaryErrorReport(),
  () => { void copyCommentaryLineLink() },
  createCommentaryBookmark,
  openPressedCommentaryBook,
  selectedPassageLink,
)
// A commentary line belongs to the commentary book its group came from, never to the
// base book this pane is attached to — so the report's identity is looked up from the
// groups rather than taken from the surrounding view.
const {
  target: commentaryErrorReportTarget,
  openErrorReport: openCommentaryErrorReport,
  closeErrorReport: closeCommentaryErrorReport,
  awaitSourceResolution: awaitCommentaryErrorReportSource,
} = useCommentaryErrorReport({
  scrollerEl,
  findLine: (lineId) => {
    for (const group of visibleGroups.value) {
      const line = group.lines.find((l) => l?.lineId === lineId)
      if (line) {
        return {
          bookId: group.bookId,
          bookTitle: group.bookTitle,
          // The group's own path already reads "book · section · category"; the copy
          // menu flattens that separator for a citation, so the report does too.
          reference: (group.path ?? group.bookTitle).split(' · ').join(' '),
          line: { lineId: line.lineId, lineIndex: line.lineIndex, content: line.content },
        }
      }
    }
    return null
  },
})

/**
 * The commentary lines a copy would hold, each with its book: every visible line on
 * select-all, else the lines in the selected rows. Feeds the publisher's copy limit, which
 * counts each protected commentary book's lines separately (bookProtection.ts).
 */
function selectedCommentaryLines(): { bookId: number; lineId: number }[] {
  const range = isSelectAll.value
    ? { firstRowIndex: 0, lastRowIndex: rowCount.value - 1 }
    : selectedRowIndexRange()
  if (!range) return []
  const selected: { bookId: number; lineId: number }[] = []
  let flatIndex = 0
  for (const group of visibleGroups.value) {
    flatIndex++ // the group's header row
    for (let position = 0; position < group.lineCount; position++, flatIndex++) {
      if (flatIndex > range.lastRowIndex) return selected
      const line = group.lines[position]
      if (line && flatIndex >= range.firstRowIndex) selected.push({ bookId: group.bookId, lineId: line.lineId })
    }
  }
  return selected
}

useScopedCopy(
  scrollerEl,
  () => visibleGroups.value.flatMap((g) => [...loadedLines(g)].map(({ line }) => line.content)),
  isSelectAll,
  buildCommentaryFormattedHtml,
  () => ensureMultiBookCopyAllowed(selectedCommentaryLines(), (bookId) =>
    shownGroups.value.find((g) => g.bookId === bookId && g.detailsLoaded)?.protection ?? null),
)

function onScroll() {
  handleScroll((scrollIndex, scrollOffset) => {
    emit('scroll', scrollIndex, scrollOffset)
  })
}

function onMarkerClick(event: MouseEvent) {
  const marker = (event.target as HTMLElement).closest('[data-note-id]') as HTMLElement | null
  if (!marker) return
  const noteId = parseInt(marker.dataset['noteId'] ?? '', 10)
  if (isNaN(noteId)) return
  event.stopPropagation()
  const lineId = parseInt(
    (marker.closest('[data-line-id]') as HTMLElement | null)?.dataset['lineId'] ?? '',
    10,
  )
  const found = props.getNotesForLine(lineId).find((n) => n.id === noteId)
  if (found) openNoteBubble(found, marker)
}

/** The group the header toolbar's previous/next step from: the active header's, by place. */
const activeGroupIndex = computed(() => {
  const groups = visibleGroups.value
  if (isScrollerOpen.value) {
    const header = activeHeader.value
    return header ? groups.findIndex((group) => headerItemOf(group) === header) : -1
  }
  const pinned = props.pinnedGroup
  return pinned ? groups.findIndex((group) => group.bookId === pinned.bookId) : -1
})
function scrollToGroupIndex(index: number) {
  scrollToGroupAt(index)
}

const activeBookId = computed(() => activePinnedGroup.value?.bookId ?? null)

defineExpose({
  scrollToGroup,
  scrollToFlatIndex,
  topVisibleFlatIndex,
  activePinnedGroup,
  activeBookId,
  captureScrollPos,
  getFilterButtonEl: () => headerNavRef.value?.filterBtnRef ?? null,
})

/** Loading is shown by the thin bar at the top, over whatever is on screen: the old list stays until the new one swaps in. */
const isBusy = computed(() => props.loading || isNewListPending.value)

// ── Word-level links (hover preview + click-through) ─────────────────────────

const {
  wordLinkTooltip,
  closeWordLinkTooltip,
  keepOpen: keepWordLinkTooltipOpen,
  releaseOpen: releaseWordLinkTooltip,
  beginSelection: beginWordLinkTooltipSelection,
} = useWordLinkTooltip(scrollerEl, {
  onNavigate: (target) => emit('open-book', target.bookId, target.lineIndex),
})

// Hovering a user-note marker opens the note editor bubble itself.
const { hoverOpened: noteBubbleHoverOpened } = useNoteHoverBubble(scrollerEl, {
  open: (marker) => {
    const noteId = parseInt(marker.dataset['noteId'] ?? '', 10)
    const lineId = parseInt(
      (marker.closest('[data-line-id]') as HTMLElement | null)?.dataset['lineId'] ?? '',
      10,
    )
    const note = props.getNotesForLine(lineId).find((n) => n.id === noteId)
    if (note) openNoteBubble(note, marker)
  },
  close: () => closeNoteBubble(),
  isOpen: () => activeBubbleNote.value !== null,
})

// Inline notes (footnotes): hover preview of a marker's note, as in the lines view.
const {
  lineNoteTooltip,
  closeLineNoteTooltip,
  keepLineNoteTooltipOpen,
  releaseLineNoteTooltip,
  beginLineNoteTooltipSelection,
} = useLineNotesTooltip(
  scrollerEl,
  (marker) => {
    const row = marker.closest<HTMLElement>('[data-line-id]')
    return row ? { row, lineId: Number(row.dataset.lineId) } : null
  },
  (lineId) => props.getLineNotesForLine?.(lineId) ?? [],
)

const { abbrevTooltip } = useBookViewAbbrevTooltip(scrollerEl)

// Hovering the scrollbar names the commentary and section there, as the lines view
// does: on the thumb where the reader is, elsewhere where a drag there would land.
const scrollbarElement = computed(() => windowedScroller.value?.scrollbarElement ?? null)
const { scrollbarTocTooltip, onScrollerMove } = useBookViewScrollbarTocTooltip(scrollbarElement, {
  getCurrentLineIndex: () => null,
  getTargetLineIndex: (clientY) => scroller()?.barTargetAt(clientY) ?? null,
  getBookTitle: () => '',
  getLabelAt: (index) => {
    const header = headerAt(index)
    if (!header) return { bookTitle: '', path: '' }
    const path = tocPathOf(header) || [header.sectionLabel, header.subSectionLabel].filter(Boolean).join(' ')
    return { bookTitle: header.bookTitle, path }
  },
})
</script>

<template>
  <div class="commentary-view" :data-commentary-slot="slotName">
    <!--
      Nothing may sit between <template> and this root div - a comment there
      fragments the root and points $el at the comment node, silently breaking
      every $el.contains(focus) consumer (that regression double-zoomed the
      panels once). data-commentary-slot itself exists so Ctrl+F and text
      selection can tell the two panels apart; both carry .commentary-view.
    -->
    <ContextMenu ref="contextMenuRef" :items="contextMenuItems" pin-buttons />
    <SelectionToolbar :container="windowedScroller?.scrollerElement ?? null" :menu="contextMenuRef" />
    <BookViewErrorReportDialog
      v-if="commentaryErrorReportTarget"
      :selected-text="commentaryErrorReportTarget.selectedText"
      :original-line="commentaryErrorReportTarget.originalLine"
      :selection-offset="commentaryErrorReportTarget.selectionOffset"
      :book-title="commentaryErrorReportTarget.bookTitle"
      :current-ref="commentaryErrorReportTarget.reference"
      :line-index="commentaryErrorReportTarget.lineIndex"
      :book-id="commentaryErrorReportTarget.bookId"
      :source="commentaryErrorReportTarget.source"
      :await-source="awaitCommentaryErrorReportSource"
      @close="closeCommentaryErrorReport"
    />
    <BookViewNoteBubble
      v-if="activeBubbleNote && activeBubbleAnchorRect"
      :key="activeBubbleNote.id"
      :note="activeBubbleNote"
      :anchor-rect="activeBubbleAnchorRect"
      :preview="noteBubbleHoverOpened"
      :update-note="props.updateNote"
      :delete-note="props.deleteNote"
      @close="closeNoteBubble"
      @deleted="closeNoteBubble"
    />
    <WordLinkTooltip
      v-if="wordLinkTooltip"
      :key="wordLinkTooltip.id"
      :data="wordLinkTooltip"
      @pointer-enter="keepWordLinkTooltipOpen"
      @pointer-leave="releaseWordLinkTooltip"
      @select-start="beginWordLinkTooltipSelection"
      @close="closeWordLinkTooltip"
    />
    <WordLinkTooltip
      v-if="lineNoteTooltip"
      :key="`line-note-${lineNoteTooltip.id}`"
      :data="lineNoteTooltip"
      @pointer-enter="keepLineNoteTooltipOpen"
      @pointer-leave="releaseLineNoteTooltip"
      @select-start="beginLineNoteTooltipSelection"
      @close="closeLineNoteTooltip"
    />
    <BookViewAbbrevTooltip
      v-if="abbrevTooltip"
      :key="abbrevTooltip.id"
      :data="abbrevTooltip"
    />
    <BookViewScrollbarTocTooltip v-if="scrollbarTocTooltip" :data="scrollbarTocTooltip" />
    <div class="body">
      <div class="content-col" :style="{ fontSize: `${commentaryFontPx}px` }">
        <CommentaryHeaderNav
          ref="headerNavRef"
          class="sticky-nav"
          :groups="visibleGroups"
          :active-index="activeGroupIndex"
          :scroll-to-group-index="scrollToGroupIndex"
          :ensure-group-details="props.ensureGroupDetails"
          :filter-visible="props.filterVisible"
          :detached="props.detached"
          :follows-book="props.followsBook"
          @toggle-single="emit('toggle-single')"
          @toggle-detached="emit('toggle-detached')"
          @toggle-follows-book="emit('toggle-follows-book')"
          :sync-mode="props.syncMode"
          @set-sync-mode="(mode) => emit('set-sync-mode', mode)"
          @toggle-filter="emit('toggle-filter-panel')"
          @toggle-search="emit('toggle-search')"
          @close="emit('close')"
          @navigate-section="(d, id) => emit('navigate-section', d, id)"
        />
        <!-- Zero height, directly under the header bar: the loading bar lies along its lower edge. -->
        <div class="progress-anchor">
          <TopProgressBar v-if="isBusy" :label="$t('bookView.commentary.loading')" />
        </div>
        <div v-if="props.loading && !rowCount" class="state-overlay" />
        <div v-else-if="!rowCount" class="state-overlay">
          <div class="hint-container">
            <div class="hint-title">{{
              props.loadError
                ? $t('bookView.commentary.loadFailed')
                : props.selectedLineId == null ? $t('bookView.commentary.pickLine') : $t('bookView.commentary.noneForLine')
            }}</div>
            <div v-if="props.selectedLineId == null" class="hint-instructions">
              <div class="hint-row">{{ $t('bookView.commentary.hintClick') }}</div>
              <div class="hint-row">{{ $t('bookView.commentary.hintRange') }}</div>
              <div class="hint-row">{{ $t('bookView.commentary.hintHeading') }}</div>
            </div>
          </div>
        </div>
        <div
          v-if="rowCount"
          class="scroller-host"
          dir="rtl"
          :style="{
            // Before the header is measured: its fixed 36px (CommentaryHeader.vue), so no frame covers lines.
            '--sticky-header-h': `${stickyHeader ? stickyHeaderHeight || 36 : 0}px`,
            '--sticky-header-w': viewportWidth ? `${viewportWidth}px` : undefined,
          }"
        >
          <div
            v-if="stickyHeader"
            ref="stickyHeaderRef"
            class="sticky-group-header"
            :data-index="stickyHeaderIndex"
            @contextmenu="contextMenuRef?.show($event)"
          >
            <CommentaryHeader
              :style="stickyPushPx ? { transform: `translateY(${stickyPushPx}px)` } : undefined"
              :book-id="stickyHeader.bookId"
              :book-title="stickyHeader.bookTitle"
              :first-line-index="stickyHeader.firstLineIndex"
              :section-label="stickyHeader.sectionLabel"
              :sub-section-label="stickyHeader.subSectionLabel"
              :own-toc-path="tocPathOf(stickyHeader)"
              @navigate-section="(d, id) => emit('navigate-section', d, id)"
              @open-book="(bookId, lineIndex) => emit('open-book', bookId, lineIndex)"
            />
            <!-- The next group's header coming in under the current one as its row passes under the strip. -->
            <CommentaryHeader
              v-if="stickyIncoming"
              class="sticky-incoming"
              :style="{ transform: `translateY(calc(100% + ${stickyPushPx}px))` }"
              :book-id="stickyIncoming.bookId"
              :book-title="stickyIncoming.bookTitle"
              :first-line-index="stickyIncoming.firstLineIndex"
              :section-label="stickyIncoming.sectionLabel"
              :sub-section-label="stickyIncoming.subSectionLabel"
              :own-toc-path="tocPathOf(stickyIncoming)"
              @navigate-section="(d, id) => emit('navigate-section', d, id)"
              @open-book="(bookId, lineIndex) => emit('open-book', bookId, lineIndex)"
            />
          </div>
          <WindowedScroller
            v-if="scrollerStart"
            :key="scrollerGeneration"
            ref="windowedScroller"
            class="scroller reading-scroller"
            :count="rowCount"
            :end-padding-em="1"
            :initial-index="scrollerStart.index"
            :initial-offset-px="scrollerStart.offsetPx"
            :ensure-rows="ensureRows"
            :pinned-indexes="pinnedRowIndexes"
            :landmark-tiers="headerLandmarkTiers"
            tabindex="0"
            data-ctrlf-enabled
            @opened="scrollerOpened()"
            @moveend="onMoveEnd($event)"
            @move="onScrollerMove($event)"
            @scroll="onScroll"
            @click="onMarkerClick"
            @contextmenu="contextMenuRef?.show($event)"
          >
            <template #row="{ index }">
              <CommentaryHeader
                v-if="itemAt(index)?.type === 'header'"
                :style="index === 0 ? { display: 'none' } : itemAt(index) === stickyHeader ? { visibility: 'hidden' } : undefined"
                :book-id="(itemAt(index) as any).bookId"
                :book-title="(itemAt(index) as any).bookTitle"
                :first-line-index="(itemAt(index) as any).firstLineIndex"
                :section-label="(itemAt(index) as any).sectionLabel"
                :sub-section-label="(itemAt(index) as any).subSectionLabel"
                :own-toc-path="tocPathOf(itemAt(index) as any)"
                @navigate-section="(d, id) => emit('navigate-section', d, id)"
                @open-book="(bookId, lineIndex) => emit('open-book', bookId, lineIndex)"
              />
              <!-- Never a placeholder: the scroller fetched these lines' text before mounting them. -->
              <div
                v-else-if="itemAt(index)"
                class="line"
                :class="{ 'line-no-text': (itemAt(index) as any).line.lineId === -1 }"
                :data-line-id="(itemAt(index) as any).line.lineId"
                :style="teamimFontStyle((itemAt(index) as any).line.content)"
                v-html="renderContent((itemAt(index) as any).line.content, index, (itemAt(index) as any).line.lineId, rowSearchQuery(index))"
              />
            </template>
          </WindowedScroller>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.commentary-view {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* Named container so the reading column widens its side padding based on the
     commentary panel's OWN width, not the whole pane (it's usually a narrower
     side/split panel). */
  container: commentary-view / inline-size;
}
.body {
  flex: 1;
  display: flex;
  flex-direction: row;
  min-height: 0;
  position: relative;
  /* Side padding for everything in the reading column — headers and lines share
     the ONE value so their start edges line up. Custom properties inherit past
     scoped-style boundaries, so CommentaryHeader picks this up too. Declared on
     .body (not .commentary-view) because an element never matches a container
     query on its OWN container. */
  --commentary-pad-inline: calc(12px / var(--app-zoom, 1)); /* not scaled by the app zoom, as the lines view */
}
/* On a wide commentary panel give the text a bit more breathing room from the
   edges (רווח נוסף מהצדדים במסך רחב), matching the lines view. */
@container commentary-view (min-width: 600px) {
  .body {
    --commentary-pad-inline: calc(22px / var(--app-zoom, 1));
  }
}
.content-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.progress-anchor {
  position: relative;
  flex-shrink: 0;
  height: 0;
}
.sticky-nav {
  flex-shrink: 0;
  height: var(--toolbar-horizontal-height); /* the same height as the book toolbar */
  font-size: 13px;
}
.state-overlay {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
.hint {
  font-size: 13px;
  color: var(--text-secondary);
}
.hint-container {
  display: flex;
  flex-direction: column;
  gap: 14px;
  align-items: center;
  padding: 0 24px;
  max-width: 340px;
}
.hint-title {
  font-size: 13px;
  color: var(--text-secondary);
  font-weight: 500;
  text-align: center;
}
.hint-instructions {
  display: flex;
  flex-direction: column;
  gap: 0;
  width: 100%;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  overflow: hidden;
}
.hint-row {
  display: flex;
  align-items: center;
  padding: 8px 12px;
  font-size: 11.5px;
  color: var(--text-secondary);
  line-height: 1.4;
  border-block-end: 1px solid var(--border-color);
}
.hint-row:last-child {
  border-block-end: none;
}
/* The scroller's root fills this; its viewport (`.scroller`, attributes fall
   through) scrolls, with the drawn scrollbar beside it. */
.scroller-host {
  flex: 1;
  min-height: 0;
  position: relative;
  overflow: hidden;
}
/* The pinned header lies over a strip the list's viewport leaves free at its top; the
   scroller's own bar (its grid's second column) still runs the full height. */
.sticky-incoming {
  position: absolute;
  inset-inline: 0;
  top: 0;
}
.sticky-group-header {
  overflow: hidden;
  position: absolute;
  top: 0;
  inset-inline-start: 0;
  width: var(--sticky-header-w, 100%);
  z-index: 2;
  user-select: none;
}
/* Hidden scrollbars: moves with the list under it (main.css .reading-scroller). */
:root.scrollbars-hidden .sticky-group-header {
  margin-inline-start: var(--hidden-scrollbar-shift, 0px);
}
/* The bar always stays above the pinned header. */
.scroller-host :deep(.windowed-scroller-main-bar) {
  position: relative;
  z-index: 3;
}
.scroller-host :deep(.windowed-scroller-viewport) {
  margin-top: var(--sticky-header-h, 0px);
}
.line {
  padding-inline: var(--commentary-pad-inline, 12px);
  padding-block: 2px;
  max-width: var(--lines-content-max-width, none);
  margin-inline: auto;
  font-family: var(--commentary-text-font);
  font-size: var(--commentary-font-size, 100%);
  font-weight: var(--commentary-font-weight, 400);
  line-height: var(--commentary-line-height, 1.7);
  color: var(--text-primary);
  text-align: justify;
}
/* Exact line spacing — see the long note in BookViewLinesBase.vue, including
   why the attribute is matched via `html[...]` and never `:global()`. Same opt-in
   attribute drives the commentary column, so the two panes stay in step. */
html[data-fixed-line-height='true'] .line {
  line-height: calc(var(--commentary-line-height, 1.7) * 1em);
}
html[data-fixed-line-height='true'] .line :deep(b),
html[data-fixed-line-height='true'] .line :deep(strong),
html[data-fixed-line-height='true'] .line :deep(i),
html[data-fixed-line-height='true'] .line :deep(em),
html[data-fixed-line-height='true'] .line :deep(big),
html[data-fixed-line-height='true'] .line :deep(span),
html[data-fixed-line-height='true'] .line :deep(a),
html[data-fixed-line-height='true'] .line :deep(mark),
html[data-fixed-line-height='true'] .line :deep(font) {
  line-height: inherit;
}
/* The commentary column renders the same superscript markers as the lines view,
   so they need the same zero-height box here. */
html[data-fixed-line-height='true'] .line :deep(.user-note-marker),
html[data-fixed-line-height='true'] .line :deep(.word-link-marker) {
  line-height: 1;
}
/* Headings stay heavier than the body at every slider stop — see the matching rule
   in BookViewLinesBase.vue for why this is 800 and not bold. */
.line :deep(h1),
.line :deep(h2),
.line :deep(h3),
.line :deep(h4),
.line :deep(h5),
.line :deep(h6) {
  font-family: var(--commentary-header-font);
  font-weight: var(--commentary-header-font-weight, 800);
}
.line-no-text {
  color: var(--text-secondary);
}
.line :deep(mark.search-match),
.line :deep(mark.search-match-continued) {
  background: rgba(255, 165, 0, 0.4);
  color: inherit;
  border-radius: 2px;
}
.line :deep(mark.search-match.current),
.line :deep(mark.search-match-continued.current) {
  background: rgba(255, 165, 0, 0.9);
  color: #000;
}
.line :deep(mark.user-highlight) {
  color: inherit; /* a mark is black by default: unreadable in dark mode */
  border-radius: 2px;
}
.line :deep(.user-note-marker) {
  font-size: 0.72em;
  /* Zero width: the icon floats in the gap above the line, the text never moves. */
  position: relative;
  display: inline-block;
  width: 0;
  vertical-align: baseline;
  line-height: 1;
  color: var(--accent-color);
  cursor: pointer;
  font-style: normal;
  font-weight: normal;
  letter-spacing: 0;
  transition: color 100ms;
}
/* The mark is drawn by CSS so the marker holds no text — see applyUserNoteMarkers. */
/* Inline notes (lines/lineNotes.ts) - same look as the lines view. */
.line :deep(sup.footnote-marker),
.line :deep(.line-note-marker) {
  color: var(--accent-color);
  cursor: pointer;
}
.line :deep(.line-note-marker) {
  font-size: 0.72em;
  vertical-align: super;
  line-height: 1;
  font-style: normal;
}
.line :deep(.line-note-marker)::before {
  content: '*';
}
.line :deep(.user-note-marker)::before {
  /* A speech bubble (Fluent Comment20Regular), in the marker's colour. */
  content: '';
  display: block;
  position: absolute;
  bottom: 0.8em;
  /* The marker is a zero-width point between two letters (right after the note's last one).
     The bubble's tail tip is at x=6.2 of the icon's 20 units (0.31 of its 0.85em width =
     0.263em from its left edge), so this puts the tip exactly on that point. Physical left:
     the icon is not mirrored in RTL. */
  /* Nudged right of the calculated -0.263em to sit on the gap by eye (2026-11-26). */
  left: -0.2em;
  pointer-events: auto;
  width: 0.85em;
  height: 0.85em;
  background-color: currentColor;
  -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M10.48 13.842h4.92c.896 0 1.6-.713 1.6-1.566v-6.71C17 4.713 16.296 4 15.4 4H4.6C3.704 4 3 4.713 3 5.566v6.71c0 .853.704 1.566 1.6 1.566h1.6V17h.003l.002-.001zM6.8 17.803a1.01 1.01 0 0 1-1.4-.199a.98.98 0 0 1-.199-.59v-2.172h-.6c-1.436 0-2.6-1.149-2.6-2.566v-6.71C2 4.149 3.164 3 4.6 3h10.8C16.836 3 18 4.149 18 5.566v6.71c0 1.418-1.164 2.566-2.6 2.566h-4.59z'/%3E%3C/svg%3E") center / contain no-repeat;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 20 20'%3E%3Cpath d='M10.48 13.842h4.92c.896 0 1.6-.713 1.6-1.566v-6.71C17 4.713 16.296 4 15.4 4H4.6C3.704 4 3 4.713 3 5.566v6.71c0 .853.704 1.566 1.6 1.566h1.6V17h.003l.002-.001zM6.8 17.803a1.01 1.01 0 0 1-1.4-.199a.98.98 0 0 1-.199-.59v-2.172h-.6c-1.436 0-2.6-1.149-2.6-2.566v-6.71C2 4.149 3.164 3 4.6 3h10.8C16.836 3 18 4.149 18 5.566v6.71c0 1.418-1.164 2.566-2.6 2.566h-4.59z'/%3E%3C/svg%3E") center / contain no-repeat;
}
.line :deep(.user-note-marker:hover) {
  color: color-mix(in srgb, var(--accent-color) 70%, var(--text-primary));
}
.line :deep(.word-link) {
  color: var(--accent-color);
  cursor: pointer;
  text-decoration: underline dotted transparent;
  text-underline-offset: 3px;
  transition: text-decoration-color 100ms;
}
.line :deep(.word-link:hover) {
  text-decoration-color: currentColor;
}
/* Muted by opacity so the marks don't compete with the text; hover restores the
   affordance. All markers share the same color (--text-secondary fallback). */
.line :deep(.word-link-marker) {
  font-size: 0.6em;
  line-height: 1;
  color: var(--wl-marker-color, var(--text-secondary));
  opacity: 0.65;
  cursor: pointer;
  font-style: normal;
  font-weight: var(--wl-marker-weight, normal);
  text-decoration: var(--wl-marker-decoration, none);
  text-underline-offset: 2px;
  letter-spacing: 0;
  transition: color 100ms;
}
/* Label rendered via CSS so the marker contributes zero text characters —
   annotation offsets and selection extraction must not drift. */
.line :deep(.word-link-marker)::before {
  content: var(--wl-marker-open, '') attr(data-wl-label) var(--wl-marker-close, '');
}
.line :deep(.word-link-marker:hover) {
  color: color-mix(in srgb, var(--accent-color) 70%, var(--text-primary));
  opacity: 1;
}
</style>
