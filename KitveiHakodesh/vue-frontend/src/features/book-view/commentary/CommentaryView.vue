<script setup lang="ts">
import { ensureMultiBookCopyAllowed } from '../bookProtection'
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { copyTextToClipboard } from '@/utils/clipboard'
import { buildLineLink } from '@/utils/appDeepLink'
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
import type { CommentaryGroup, CommentaryLine } from './useCommentary'
import { commentaryGroupKey } from './useCommentary'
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
   * The rows to draw, already filtered by this panel's check-tree and filter-tree
   * search (see filterVisibleGroups). Do not filter again here - the panel's search
   * scans this same list, and a second filter would desync their flat indices.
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
  /**
   * Resolves once these lines have their text. The windowed scroller asks for a
   * range's lines before mounting it, so a line is never on screen without its text.
   */
  ensureLineContents: (lineIds: number[], growFirst?: number[], growThen?: number[]) => Promise<void>
  /**
   * Releases the text of lines far from the window, keeping the ones `keep` names
   * (see useCommentary's bounded text cache). Called after the window moves.
   */
  trimLineContents?: (panel: CommentarySlot, keep: ((lineId: number) => boolean) | null) => void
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
  /** The pinned commentator is the one for the list in `groups` (not still the previous line's). */
  pinSettled: boolean
}>()
const emit = defineEmits<{
  close: []
  'navigate-section': [direction: 'next' | 'prev', bookId: number]
  'open-book': [bookId: number, lineIndex: number]
  'toggle-filter-panel': []
  'toggle-search': []
  'toggle-detached': []
  'toggle-follows-book': []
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

// ── Flat item list ────────────────────────────────────────────────────────────

type FlatItem =
  | {
      type: 'header'
      bookId: number
      bookTitle: string
      connectionTypes: string[]
      sectionLabel?: string
      subSectionLabel?: string
      firstLineIndex?: number
      /** commentaryGroupKey of the group: its TOC path is looked up by it (tocPathOf), never copied in. */
      groupKey: string
    }
  // The line object itself, not a copy of its text: the list is STRUCTURAL and is
  // rebuilt only when the groups change - TOC paths arriving do not touch it. Text arriving in (or
  // released from) a line re-renders that row alone, not the whole list.
  | { type: 'line'; line: CommentaryLine }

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
const _bookId = _paneNavigation.activeTab.bookId!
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

function flattenGroups(groups: CommentaryGroup[]): FlatItem[] {
  const items: FlatItem[] = []
  for (const g of groups) {
    items.push({
      type: 'header',
      bookId: g.bookId,
      bookTitle: g.bookTitle,
      connectionTypes: g.connectionTypes,
      sectionLabel: g.sectionLabel,
      subSectionLabel: g.subSectionLabel,
      firstLineIndex: g.lines[0]?.lineIndex,
      groupKey: commentaryGroupKey(g),
    })
    for (const l of g.lines) items.push({ type: 'line', line: l })
  }
  return items
}

function headerIndexesOf(items: FlatItem[]): number[] {
  const indexes: number[] = []
  items.forEach((item, index) => { if (item.type === 'header') indexes.push(index) })
  return indexes
}

const flatItems = computed<FlatItem[]>(() => flattenGroups(visibleGroups.value))

/** The list being staged (openList): where it opens is decided over it, before it is shown. */
let staged: { items: FlatItem[]; headers: number[] } | null = null

/**
 * A plain click on a stuck header goes to its commentator's start. Not Ctrl+click (it opens
 * the book, CommentaryHeader), nor a double-click's second click (the first one has scrolled).
 */
function onStickyHeaderClick(event: MouseEvent, header: { bookId: number; sectionLabel?: string; subSectionLabel?: string }) {
  if (event.ctrlKey || event.metaKey || event.detail > 1) return
  scrollToGroup(header.bookId, header.sectionLabel, header.subSectionLabel)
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
const headerIndexes = computed(() => headerIndexesOf(flatItems.value))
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
  const item = found < 0 ? null : flatItems.value[headers[found]!]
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

// The scrollbar is the scroller's own element beside its viewport, so a press on it
// never reaches the viewport's listeners: nothing to filter out here.
useContextMenuLongPress(scrollerEl, (event) => {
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
  () => visibleGroups.value.map(commentaryGroupKey).join('|'),
)

/** Ids of the real lines (not headers, not the no-text rows) among flat items [start, end). */
function lineIdsIn(start: number, end: number, items: FlatItem[] = flatItems.value): number[] {
  const ids: number[] = []
  for (let index = Math.max(0, start); index < Math.min(end, items.length); index++) {
    const item = items[index]
    if (item?.type === 'line' && item.line.lineId > 0) ids.push(item.line.lineId)
  }
  return ids
}

// Rows on each side a miss may grow into (ensureLineContents stops at its own minimum).
const GROW_ROWS = 360

/**
 * The scroller's row source: the text of the range it is about to mount, fetched before it
 * mounts. On a miss the request grows toward the side the window is extending to first.
 */
function ensureRows(start: number, end: number): Promise<void> {
  const mounted = windowedScroller.value?.renderedRange
  const isGrowingUp = mounted != null && mounted.end > mounted.start && end <= mounted.start
  const below = lineIdsIn(end, end + GROW_ROWS)
  const above = lineIdsIn(start - GROW_ROWS, start).reverse()
  return isGrowingUp
    ? props.ensureLineContents(lineIdsIn(start, end), above, below)
    : props.ensureLineContents(lineIdsIn(start, end), below, above)
}

/** Every real line id the panel shows, in reading order: the select-all copy scope. */
function allLineIds(): number[] {
  return lineIdsIn(0, flatItems.value.length)
}

// After the window moves, text far from it is released — never a mounted or pinned
// row's. The goal a landing is fetching for is covered by the cache's own rule (its
// newest batches are never released).
watch(
  () => [windowedScroller.value?.renderedRange, pinnedRowIndexes.value] as const,
  ([range, pinned]) => {
    if (!range || !props.trimLineContents) return
    const keep = new Set(lineIdsIn(range.start, range.end))
    const items = flatItems.value
    for (const index of pinned) {
      const item = items[index]
      if (item?.type === 'line') keep.add(item.line.lineId)
    }
    props.trimLineContents(props.slotName, (lineId) => keep.has(lineId) || swapKeepIds.has(lineId))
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
onBeforeUnmount(() => props.trimLineContents?.(props.slotName, null))

// ── Word links and inline notes — loaded for the mounted rows ────────────────
// The data layers live in useBookView (hoisted). Only the rows the scroller has mounted ask
// for theirs. The user's own notes and highlights need no loading here: they arrive with the
// rows' text (ensureLineContents -> getCommentaryLineContents).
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
  activeHeader,
  activePinnedGroup,
  isScrollerOpen,
  onMoveEnd,
  startRow,
  scrollerOpened,
  onScroll: handleScroll,
  scrollToGroup,
  scrollToFlatIndex,
  captureScrollPos,
  topVisibleFlatIndex,
  listChanging,
  stickyBoxes,
  contentResized,
} = useCommentaryScroll(
  () => staged?.items ?? flatItems.value,
  () => staged?.headers ?? headerIndexes.value,
  scroller,
  (group) => emit('commentator', group),
)

// The sticky boxes sit at row offsets: re-place them whenever the scrolled content
// changes size (rows measured, a new list laid out), not only on scroll.
// (Through the host window's observer: one from the page's own window freezes in app windows.)
useHostResizeObserver(
  () => scroller()?.scrollerElement?.firstElementChild as HTMLElement | null | undefined,
  () => contentResized(),
)

// ── The scroller: one per loaded list, created at its start row ───────────────
//
// A windowed scroller shows "the rows from index N", and N is an argument of its
// creation (WindowedScroller.vue, "THE MODEL"). So each commentary list that loads
// gets a NEW scroller, created AT the row that list opens on — never a scroller
// that opens at the top and is moved to the reader's commentator afterwards.
//
// `scrollerStart` is that row; null = no scroller. It is decided ONCE per list, at
// the moment the list is ready: loaded, non-empty, and its commentator settled (the
// panel's pin is written a moment after a line change and after the list arrives —
// `pinSettled` says the pin now belongs to THIS list). Where it opens is
// useCommentaryScroll.startRow: the place the panel was at when it is the same
// line's list coming back, else the panel's commentator, else the top.
const scrollerStart = shallowRef<CommentaryRow | null>(null)
const scrollerGeneration = ref(0)
/** The line whose list the last scroller showed: the saved place belongs to that list only. */
let lastShownAnchor: number | null | undefined
let openToken = 0
/** The staged list's start rows (openList): their text is not trimmed until the swap is done. */
let swapKeepIds = new Set<number>()
/** Rows around the start row whose text is fetched before a list is swapped in: the scroller's first window (12 above, 36 below). */
const SWAP_ROWS_ABOVE = 12
const SWAP_ROWS_BELOW = 36
const isListReady = computed(() => !props.loading && props.groups.length > 0 && props.pinSettled)
// Sync: the list going away and the next one arriving can fall in one tick, and each
// list must get its own decision.
watch(isListReady, (ready) => {
  if (ready) {
    void openList()
    return
  }
  // Loading, or the pin not settled yet: the list on screen stays. Settled with nothing
  // to show (no commentary on the line, an error, no line): the old list goes.
  if (!props.loading && !props.groups.length) {
    openToken++
    swapKeepIds = new Set()
    isNewListPending.value = false
    shownGroups.value = props.groups
    scrollerStart.value = null
  }
}, { flush: 'sync', immediate: true })

/**
 * Shows the list `props.groups` now holds. With no scroller yet, one is created at its
 * start row. With one on screen, the new list is STAGED: its start row is decided over
 * it, the text of the rows there is fetched while the old list stays on screen, and
 * then the list and the scroller's window change in the same tick (`restart`): the
 * rows already mounted are patched with the new text, never blanked or recreated.
 */
async function openList() {
  const token = ++openToken
  const next = props.groups
  const anchor = props.commentaryLineId
  // The saved place is where this panel was — in the list of the line it was showing.
  // The first scroller of this view takes it as given (a reopened or remounted panel,
  // a restored session); a later one only when the same line's list is coming back.
  // Keyed by the COMMENTARY line, not the selected one: the scroll sync loads other
  // lines' lists while the selection stays put, and each of those is a new list that
  // opens at the pinned commentator - not at the old list's scroll row.
  const isSameList = lastShownAnchor === undefined || lastShownAnchor === anchor
  const samePlace = isSameList && props.savedScrollIndex != null
    ? { scrollIndex: props.savedScrollIndex, scrollOffset: props.savedScrollOffset ?? 0 }
    : null

  if (!scrollerStart.value || !windowedScroller.value) {
    swapKeepIds = new Set()
    isNewListPending.value = false
    shownGroups.value = next
    lastShownAnchor = anchor
    scrollerStart.value = startRow(samePlace, props.pinnedGroup)
    scrollerGeneration.value++
    return
  }

  // From here the list on screen is on its way out: navigation waits for the new one.
  listChanging()
  const items = flattenGroups(next)
  const stagedList = { items, headers: headerIndexesOf(items) }
  /** The row the new list opens on, decided over the staged list with the pin as it is NOW. */
  const decideStart = () => {
    staged = stagedList
    const row = startRow(samePlace, props.pinnedGroup)
    staged = null
    return row
  }
  // The start rows' text must still be there when `restart` mounts them. A trim in between
  // (this panel's, as the new list renders at the old window's indexes, or the other
  // panel's) released it when it was fetched long ago: the restart then waited on a new
  // request, and the new headers showed with no text under them for that wait.
  const fetchAround = (row: CommentaryRow) => {
    const ids = lineIdsIn(row.index - SWAP_ROWS_ABOVE, row.index + SWAP_ROWS_BELOW, items)
    swapKeepIds = new Set(ids)
    return props.ensureLineContents(ids).catch(logged('CommentaryView: lineIdsIn'))
  }
  let start = decideStart()
  await fetchAround(start)
  if (token !== openToken) return
  // The pin can change while the text is coming (the reader picks another commentator): the
  // list must open where that is now, with the text of that place already fetched.
  const latestStart = decideStart()
  if (latestStart.index !== start.index) {
    start = latestStart
    await fetchAround(start)
    if (token !== openToken) return
  }
  if (props.groups !== next) {
    // A filter or pin change rebuilt the groups while the text was coming: open the newer list.
    void openList()
    return
  }

  isNewListPending.value = false
  lastShownAnchor = anchor
  shownGroups.value = next
  // The scroller reads its new `count` after this render; it is all microtasks from
  // here to the new window (its rows' text is in), so nothing in between is painted.
  await nextTick()
  if (token !== openToken) return
  let landed: boolean | undefined
  try {
    landed = await windowedScroller.value?.restart(start.index, start.offsetPx)
  } finally {
    if (token === openToken) swapKeepIds = new Set()
  }
  // A restart that did not land (its rows could not be had) emits no `opened`: the panel
  // still has to leave the swap, or navigation would wait for it forever.
  if (landed === false && token === openToken) {
    scrollerOpened()
  }
}

// ── Context menu ──────────────────────────────────────────────────────────────

// Whole-document copy source for "בחר הכל" → copy. Built from the model (every
// visible group's lines), NOT the DOM, so a copy-all is not truncated to the
// mounted window's lines. Each line is a <div class="line" data-line-id> block with
// note markers rendered in; the copy builder strips markers when notes are off and
// flattens blocks when copyJoinLines is on.
function buildAllCommentaryContentHtml(): string {
  const parts: string[] = []
  // flatIndex must track the real flatItems indexing (one header entry per group,
  // then one entry per line) so renderContent's per-flatIndex cache is reused rather
  // than fought — both iterate visibleGroups in the same order.
  let flatIndex = 0
  for (const g of visibleGroups.value) {
    // Header line so the copied text keeps its per-commentary structure.
    parts.push(`<div class="line">${g.bookTitle}</div>`)
    flatIndex++
    for (const l of g.lines) {
      const rendered = props.renderContent(l.content, flatIndex, l.lineId, rowSearchQuery(flatIndex))
      parts.push(`<div class="line" data-line-id="${l.lineId}">${rendered}</div>`)
      flatIndex++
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
      parts.push(`<div class="line">${g.bookTitle}</div>`)
    }
    flatIndex++
    for (const l of g.lines) {
      if (flatIndex > lastIndex) return parts.join('')
      if (flatIndex >= firstIndex) {
        const rendered = props.renderContent(l.content, flatIndex, l.lineId, rowSearchQuery(flatIndex))
        parts.push(`<div class="line" data-line-id="${l.lineId}">${rendered}</div>`)
      }
      flatIndex++
    }
  }
  return parts.join('')
}

// "Copy link to this passage" (the book view's line link): the commentary line the menu was
// opened on, or where the selection starts; it links into the commentary book itself.
let pressedLinkNode: Node | null = null
useEventListener(scrollerEl, 'pointerdown', (event: PointerEvent) => { pressedLinkNode = event.target as Node | null })

function commentaryLinkTarget(node: Node | null): { bookId: number; lineIndex: number } | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null)
  const row = element?.closest('[data-index]') as HTMLElement | null
  const index = row?.dataset['index'] == null ? -1 : parseInt(row.dataset['index'], 10)
  const item = flatItems.value[index]
  if (!item) return null
  const target = item.type === 'header'
    ? { bookId: item.bookId, lineIndex: item.firstLineIndex ?? -1 }
    : { bookId: headerAt(index)?.bookId ?? 0, lineIndex: item.line.lineIndex }
  return target.bookId > 0 && target.lineIndex >= 0 ? target : null
}

function copyCommentaryLineLink(): void {
  const selection = hostWindow.getSelection()
  const selectionStart = selection && selection.rangeCount > 0 && !selection.isCollapsed && scrollerEl.value?.contains(selection.anchorNode)
    ? selection.getRangeAt(0).startContainer
    : null
  const target = commentaryLinkTarget(selectionStart) ?? commentaryLinkTarget(pressedLinkNode)
  if (!target) {
    showToast(t('bookView.link.noLine'), { variant: 'error' })
    return
  }
  copyTextToClipboard(buildLineLink(target.bookId, target.lineIndex)).then((copied) => {
    if (copied) showToast(t('bookView.link.copied'))
    else showToast(t('bookView.link.failed'), { variant: 'error' })
  })
}

// "Create bookmark": a bookmark in the COMMENTARY's own book (not the base book this pane is
// attached to), at the selection where it starts, else at the start of the pressed line. It
// shows in that book's bookmarks list when the book is opened.
function commentaryBookmarkAt(rowIndex: number, point: Omit<BookViewLinesBookmarkPoint, 'lineIndex'> | null) {
  let item = flatItems.value[rowIndex]
  // A header pressed: its group's first line.
  if (item?.type === 'header') { rowIndex++; item = flatItems.value[rowIndex]; point = null }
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
    const row = rowOf(pressedLinkNode, scrollerElement)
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
  () => {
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
      const item = flatItems.value[rowIndex]
      if (!item || item.type !== 'line') return null
      return { lineId: item.line.lineId, offsetLength: props.annotationOffsetLengthOf(item.line.content) }
    },
    // The rows a selection spans beyond the window, and the whole document for a
    // select-all, are built from the model — which only holds the text the scroller
    // has fetched. Fetch the rest before the copy reads it.
    ensureContentsForRange: (firstIndex, lastIndex) => props.ensureLineContents(lineIdsIn(firstIndex, lastIndex + 1)),
    ensureAllContents: () => props.ensureLineContents(allLineIds()),
  },
  () => openCommentaryErrorReport(),
  copyCommentaryLineLink,
  createCommentaryBookmark,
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
      const line = group.lines.find((l) => l.lineId === lineId)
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
    ? { firstRowIndex: 0, lastRowIndex: flatItems.value.length - 1 }
    : selectedRowIndexRange()
  if (!range) return []
  const selected: { bookId: number; lineId: number }[] = []
  let flatIndex = 0
  for (const group of visibleGroups.value) {
    flatIndex++ // the group's header row
    for (const line of group.lines) {
      if (flatIndex > range.lastRowIndex) return selected
      if (flatIndex >= range.firstRowIndex) selected.push({ bookId: group.bookId, lineId: line.lineId })
      flatIndex++
    }
  }
  return selected
}

useScopedCopy(
  scrollerEl,
  () => visibleGroups.value.flatMap((g) => g.lines.map((l) => l.content)),
  isSelectAll,
  buildCommentaryFormattedHtml,
  () => ensureMultiBookCopyAllowed(selectedCommentaryLines(), (bookId) =>
    shownGroups.value.find((g) => g.bookId === bookId)?.protection ?? null),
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
    <ContextMenu ref="contextMenuRef" :items="contextMenuItems" />
    <SelectionToolbar :container="windowedScroller?.scrollerElement ?? null" :items="contextMenuItems" :menu="contextMenuRef" :max-buttons="8" />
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
          :scroll-to-group="scrollToGroup"
          :active-pinned-group="isScrollerOpen ? activePinnedGroup : (props.pinnedGroup ?? null)"
          :filter-visible="props.filterVisible"
          :detached="props.detached"
          :follows-book="props.followsBook"
          @toggle-detached="emit('toggle-detached')"
          @toggle-follows-book="emit('toggle-follows-book')"
          :sync-mode="props.syncMode"
          @set-sync-mode="(mode) => emit('set-sync-mode', mode)"
          @toggle-filter="emit('toggle-filter-panel')"
          @toggle-search="emit('toggle-search')"
          @close="emit('close')"
        />
        <!-- Zero height, directly under the header bar: the loading bar lies along its lower edge. -->
        <div class="progress-anchor">
          <TopProgressBar v-if="isBusy" :label="$t('bookView.commentary.loading')" />
        </div>
        <div v-if="props.loading && !flatItems.length" class="state-overlay" />
        <div v-else-if="!flatItems.length" class="state-overlay">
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
        <div v-else class="scroller-host" dir="rtl">
          <WindowedScroller
            v-if="scrollerStart"
            :key="scrollerGeneration"
            ref="windowedScroller"
            class="scroller"
            :count="flatItems.length"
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
                v-if="flatItems[index]?.type === 'header'"
                :book-id="(flatItems[index] as any).bookId"
                :book-title="(flatItems[index] as any).bookTitle"
                :first-line-index="(flatItems[index] as any).firstLineIndex"
                :section-label="(flatItems[index] as any).sectionLabel"
                :sub-section-label="(flatItems[index] as any).subSectionLabel"
                :own-toc-path="tocPathOf(flatItems[index] as any)"
                @navigate-section="(d, id) => emit('navigate-section', d, id)"
                @open-book="(bookId, lineIndex) => emit('open-book', bookId, lineIndex)"
              />
              <!-- Never a placeholder: the scroller fetched these lines' text before mounting them. -->
              <div
                v-else-if="flatItems[index]"
                class="line"
                :class="{ 'line-no-text': (flatItems[index] as any).line.lineId === -1 }"
                :data-line-id="(flatItems[index] as any).line.lineId"
                :style="teamimFontStyle((flatItems[index] as any).line.content)"
                v-html="renderContent((flatItems[index] as any).line.content, index, (flatItems[index] as any).line.lineId, rowSearchQuery(index))"
              />
            </template>
            <!-- Sticky headers: a box per group, in the scrolled content, each holding a
                 position: sticky header - the browser moves them with the scroll (useCommentaryScroll). -->
            <template #content>
              <div
                v-for="box in stickyBoxes"
                :key="box.flatIndex"
                class="sticky-group-box"
                :style="{ top: `${box.topPx}px`, ...(box.heightPx == null ? { bottom: '0' } : { height: `${box.heightPx}px` }) }"
              >
                <!-- data-index: the header's row, for what reads the row under a click (copy link, bookmark);
                     the real row comes first in the DOM, so lookups by index still find it. -->
                <div class="sticky-group-header" :data-index="box.flatIndex" @click="onStickyHeaderClick($event, box.item)">
                  <CommentaryHeader
                    :book-id="box.item.bookId"
                    :book-title="box.item.bookTitle"
                    :first-line-index="box.item.firstLineIndex"
                    :section-label="box.item.sectionLabel"
                    :sub-section-label="box.item.subSectionLabel"
                    :own-toc-path="tocPathOf(box.item)"
                    @navigate-section="(d, id) => emit('navigate-section', d, id)"
                    @open-book="(bookId, lineIndex) => emit('open-book', bookId, lineIndex)"
                  />
                </div>
              </div>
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
  --commentary-pad-inline: 12px;
}
/* On a wide commentary panel give the text a bit more breathing room from the
   edges (רווח נוסף מהצדדים במסך רחב), matching the lines view. */
@container commentary-view (min-width: 600px) {
  .body {
    --commentary-pad-inline: 22px;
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
}
/* Spans the active group in the scrolled content; clicks pass through to the text. */
.sticky-group-box {
  position: absolute;
  inset-inline: 0;
  pointer-events: none;
  z-index: 2;
}
.sticky-group-header {
  position: sticky;
  top: 0;
  pointer-events: auto;
  cursor: pointer;
  /* Opaque base: the header's hover fill is translucent and would show the text below. */
  background: var(--bg-primary);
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
/* Exact line spacing — see the long note in BookViewLinesContent.vue, including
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
   in BookViewLinesContent.vue for why this is 800 and not bold. */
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
.line :deep(mark.search-match) {
  background: rgba(255, 165, 0, 0.4);
  color: inherit;
  border-radius: 2px;
}
.line :deep(mark.search-match.current) {
  background: rgba(255, 165, 0, 0.9);
  color: #000;
}
.line :deep(mark.user-highlight) {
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
