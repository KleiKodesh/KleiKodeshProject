<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useTextHitCursor } from '@/composables/useTextHitCursor'
import { computed, ref, watch, nextTick, onMounted, inject } from 'vue'
import { useEventListener } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { WindowedScrollerApi, WindowedScrollerRowKind } from 'vue-windowed-scroller'
import { useTabStore } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import type { LineItem, LinesTable } from './linesTable'
import type { TocEntry } from '@/webview-host/queries.types'
import { lineIsWhollyBold } from './lineIsWhollyBold'
import { altTocBreakSources, isAltTocLabelVisible, type AltTocLineLabels } from '../toc/altTocTextLabels'
import type { BookViewLinesScrollProps } from './useBookViewLinesScroll'
import ContextMenu from '@/components/ContextMenu.vue'
import SelectionToolbar from '@/components/SelectionToolbar.vue'
import { useContextMenuLongPress, hasActiveTextSelection } from '@/composables/useContextMenuLongPress'
import { useScopedKeys } from '@/composables/useTextSelectionKeys'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import { useScopedCopy, triggerCopy } from '@/composables/useLineCopy'
import { useZoomHandler } from '@/composables/useZoom'
import { bookViewPerf } from '@/utils/bookViewPerf'
import {
  useBookViewLineRenderer,
  setCurrentMark,
  annotationOffsetLength,
  contentInAnnotationOffsetSpace,
} from './useBookViewLineRenderer'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useBookViewLineCopyMenu } from './useBookViewLineCopyMenu'
import { useBookViewLineLink } from './useBookViewLineLink'
import BookViewErrorReportDialog from '../errorReport/BookViewErrorReportDialog.vue'
import { useBookViewErrorReport } from '../errorReport/useBookViewErrorReport'
import { useBookViewAnnotations } from './useBookViewAnnotations'
import { useBookViewLinesScroll } from './useBookViewLinesScroll'
import { useBookViewLinesNavigation } from './useBookViewLinesNavigation'
import { useBookViewLinesBookmarkPoint } from './useBookViewLinesBookmarkPoint'
import BookViewNoteBubble from './BookViewNoteBubble.vue'
import BookViewAbbrevTooltip from './BookViewAbbrevTooltip.vue'
import { useBookViewAbbrevTooltip } from './useBookViewAbbrevTooltip'
import WordLinkTooltip from './WordLinkTooltip.vue'
import { useWordLinkTooltip } from './useWordLinkTooltip'
import { useLineNotes, useLineNotesTooltip } from './useLineNotes'
import { markerForNote } from './lineNotes'
import type { Note } from './useBookViewNotes'
import { useNoteHoverBubble } from './useNoteHoverBubble'
import BookViewScrollbarTocTooltip from './BookViewScrollbarTocTooltip.vue'
import { useBookViewScrollbarTocTooltip } from './useBookViewScrollbarTocTooltip'
import { useWordLinkAnchors } from './useWordLinkAnchors'
import type { LineDecorations } from './useBookViewLinesTable'
import { createLineDecorationsBatch } from './lineDecorationsBatch'
import { useCopyExportData } from './useCopyExportData'
import { ensureCopyAllowed } from '../bookProtection'
import type { BookProtection } from '@/webview-host/queries.types'
import BookViewPublisherBanner from '../BookViewPublisherBanner.vue'
import { exportToWord, pasteIntoWord } from '@/webview-host/bridge'
import { showToast } from '@/composables/useToast'
import { useI18n } from 'vue-i18n'
import { logged } from '@/utils/errorLog'

const hostWindow = useHostWindow()

const { t } = useI18n()

const emit = defineEmits<{
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  /** The lines scroller stopped moving (WindowedScroller's moveend). */
  moveend: []
  lineSelected: [lineId: number, isShiftClick: boolean]
  'ctrl-f': []
  createBookmark: []
  /** The "add note" tool armed / disarmed (a note dropped, Esc). */
  'update:noteToolArmed': [armed: boolean]
}>()
// The scroll-related props come from useBookViewLinesScroll's own interface —
// never re-declare them here. The hand-copied list diverged once: all of those
// props are optional, so a renamed prop compiled clean while Vue silently
// dropped the page's binding into $attrs and saves went out empty.
const props = defineProps<
  BookViewLinesScrollProps & {
    lines: LinesTable
    /**
     * Bumped on every write to `lines`, which is a shallow store: the row slot reads it
     * so the mounted rows re-render when their text changes in place (a version swap).
     */
    linesRevision?: number
    /** The toolbar's "add note" tool is armed: the next click on a line drops a note there. */
    noteToolArmed?: boolean
    /** Resolves once the lines of [start, end) have their text — the scroller's row source. */
    ensureLines: (start: number, end: number) => Promise<void>
    /** What arrives with each window's text (useLines): anchors, inline notes, the user's notes and highlights. */
    lineDecorations: LineDecorations
    /** Reads the lines of [start, end) for a copy or export, without keeping them. */
    readLines: (start: number, end: number) => Promise<LineItem[]>
    altTocLabelMap?: Map<number, AltTocLineLabels>
    searchQuery?: string
    /** The lines the in-book search results hold: only these are marked with `searchQuery`. */
    searchMatchLines?: { has(lineIndex: number): boolean }
    currentMatchLineIndex?: number
    currentMatchOccurrence?: number
    searchHighlightQuery?: string
    searchHighlightSnippet?: string
    /** Raw-text position of the clicked result's snippet in its line: where the view lands. */
    searchHighlightOffset?: number
    searchHighlightTerms?: string[]
    /** The word being read aloud, marked in its line. */
    readAloudWord?: ReadAloudWordMark | null
    getActiveTocEntry?: (lineIndex: number) => TocEntry | null
    getActiveAltTocEntry?: (lineIndex: number) => TocEntry | null
    getTocPath?: (entry: TocEntry) => string
    /** Full path of every alt TOC covering a line — the scrollbar label. */
    getAltTocPaths?: (lineIndex: number) => string[]
    /** The book's TOC — the scrollbar's landmarks, one tier per level. */
    tocEntries?: TocEntry[]
    selectedSectionLineIds?: number[] | null
    multiSelectLineIds?: number[] | null
    /**
     * This book's text carries cantillation marks. Switches the body font to the
     * teamim family. Per book view rather than a global attribute, so two views showing
     * a teamim book beside a plain one renders each in its own font.
     */
    bookHasTeamim?: boolean
    /** The library marks this book a commentary: clean text accepts plain dibbur hamatchil headings. */
    bookIsCommentary?: boolean
    /** The publisher's limits, from the book's metadata; null = none. */
    bookProtection?: BookProtection | null
    /** The publisher's credit line, from the book's metadata; null = none. */
    publisherBanner?: string | null
    /**
     * Every line's character count by lineIndex, from the library — the scrollbar's
     * static per-row height estimate. null while loading, or for a library without
     * the column; the bar then estimates from the rows it measures.
     */
    lineCharacterCounts?: ArrayLike<number> | null
    /** Pop this note of the opening line open on arrival (a search hit on a footnote, issue #13). */
    openNoteIndex?: number
  }
>()

const tabStore = useTabStore()
const settingsStore = useSettingsStore()
const bookViewStore = useBookViewStore()
const paneNavigation = usePaneNavigation()
const { autoSelectTopLine } = storeToRefs(bookViewStore)
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!
const bookTitle = paneNavigation.activeTab.title

// Read lines zoom directly by tabId+bookId — NOT via bookViewStore.zoom computed (gated on
// activeTab). If this tab is not active when savePos fires, the computed returns DEFAULT.
const zoom = computed({
  get: () => bookViewStore.getLinesZoom(tabId, bookId),
  set: (value: number) => bookViewStore.setLinesZoom(tabId, bookId, value),
})

const cleanTextFlags = computed(() => cleanTextFlagsFor(bookViewStore.getCleanOptions(tabId, bookId), !!props.bookIsCommentary))
const fontPx = computed(() => (zoom.value / 100) * (settingsStore.fontSize / 100) * 15)
const linesLayout = computed(() => settingsStore.linesLayout)

/**
 * Block-level markup a line may carry. Such a line cannot run on inside a
 * paragraph — an empty line is a paragraph break, a centred or tabular line a block
 * of its own — so flow mode gives it a row to itself (measured 2026-11-03: under
 * 0.3% of lines; headings are the TOC's and already blocks).
 */
const BLOCK_MARKUP =
  /<(?:h[1-6]|p|div|center|table|ol|ul|li|dl|dt|dd|blockquote|details|summary|img|hr|pre|section|article|figure|header|footer|nav|aside|form|fieldset|address)\b|display\s*:\s*(?:block|flex|grid|table)/i

/**
 * Flow mode: whether a mounted line stands as a block or flows on with its
 * neighbours. Reads the lines revision, so a text swap re-groups the rows.
 */
function rowKind(index: number): WindowedScrollerRowKind {
  void props.linesRevision
  const content = props.lines.contentAt(index)
  if (content == null || content.trim() === '' || BLOCK_MARKUP.test(content) || lineIsWhollyBold(content)) return 'block'
  return 'inline'
}

/**
 * This line's alt-TOC labels of one type (see toc/altTocTextLabels), joined, minus any
 * label the text already shows at the start of its line or the one before or after.
 * Break labels may come from a line or two below, climbing over the headings between.
 */
function shownAltTocLabels(index: number, type: keyof AltTocLineLabels): string | undefined {
  void props.linesRevision
  const map = props.altTocLabelMap
  if (!map?.size) return undefined
  const contentAt = (i: number) => (i >= 0 ? props.lines.contentAt(i) : null)
  const sources = type === 'breaks' ? altTocBreakSources(index, contentAt) : [index]
  const shown: string[] = []
  for (const source of sources) {
    const labels = map.get(source)?.[type]
    if (!labels?.length) continue
    const near = [source, source - 1, source + 1, index].map(contentAt)
    for (const label of labels) if (!isAltTocLabelVisible(label, near) && !shown.includes(label)) shown.push(label)
  }
  return shown.length ? shown.join(' · ') : undefined
}

/**
 * A flowing line's inline alt-TOC label, its own spaces made fixed-width (four-per-em,
 * about a plain space): the gaps around an inline label are word-spacing on plain
 * spaces, which must not widen the label's own words — see the `.line-inline` label styles.
 */
function inlineAltTocLabel(index: number): string | undefined {
  return shownAltTocLabels(index, 'inlines')?.replace(/ /g, ' ')
}

// The windowed scroller mounts the rows around any target before it scrolls, so
// every position read here is a real DOM measurement — see WindowedScroller.vue.
const windowedScroller = ref<InstanceType<typeof WindowedScroller> | null>(null)
const scroller = (): WindowedScrollerApi | null => windowedScroller.value
// The native scroll container inside it: focus, keys and every pointer listener
// below go on this element. Filled once the child has mounted.
const scrollerEl = ref<HTMLElement | null>(null)
onMounted(() => {
  scrollerEl.value = windowedScroller.value?.scrollerElement ?? null
  // Perf: when the first line text reaches the DOM, and when the next frame has drawn it.
  const el = scrollerEl.value
  if (!el || !bookViewPerf.enabled) return
  const hasText = () => [...el.querySelectorAll('.line')].some((n) => (n.textContent ?? '').trim().length > 0)
  const noteFirstText = () => {
    bookViewPerf.mark('view:firstTextInDom')
    hostWindow.requestAnimationFrame(() => bookViewPerf.mark('view:firstTextPainted'))
  }
  if (hasText()) { noteFirstText(); return }
  const observer = new MutationObserver(() => {
    if (!hasText()) return
    observer.disconnect()
    noteFirstText()
  })
  observer.observe(el, { childList: true, subtree: true, characterData: true })
})
const scrollbarElement = computed(() => windowedScroller.value?.scrollbarElement ?? null)
// The TOC's section starts by level, coarse first: the scrollbar gives each a
// minimum span of track, taking as many levels as fit.
const tocLandmarkTiers = computed<number[][]>(() => {
  const byLevel = new Map<number, number[]>()
  for (const entry of props.tocEntries ?? []) {
    if (entry.lineIndex == null) continue
    let tier = byLevel.get(entry.level)
    if (!tier) byLevel.set(entry.level, (tier = []))
    tier.push(entry.lineIndex)
  }
  return [...byLevel.entries()]
    .sort(([first], [second]) => first - second)
    .map(([, tier]) => tier.sort((first, second) => first - second))
})
/** Ids of the lines mounted in the window — the viewport-driven loaders' input. */
const renderedLineIds = (): number[] => {
  const range = windowedScroller.value?.renderedRange
  if (!range) return []
  const ids: number[] = []
  for (let index = range.start; index < range.end; index++) {
    const id = props.lines.idAt(index)
    if (id > 0) ids.push(id)
  }
  return ids
}
useZoomHandler({ zoom, target: scrollerEl, keyboard: true })
const { isSelectAll, selectAllInContainer } = useScopedKeys(scrollerEl, {
  onCtrlF: () => emit('ctrl-f'),
  // Ctrl+C is intercepted so it takes the same path as the menu's copy: the export
  // warm-up has to be awaited before the clipboard event fires (see prepareAndCopy).
  onCtrlC: () => onCopy(),
  onCtrlV: () => triggerCopy(() => pasteIntoWord().catch(logged('BookViewLinesContent: pasteIntoWord'))),
  onCtrlShiftC: () => onSearchInRepository(),
})

// Keeps the rows holding a selection's two ends mounted however far they scroll
// away, so a drag past the viewport edge cannot break the selection.
const {
  pinnedRowIndexes,
  selectedRowIndexRange,
  restoreSelectionFromPinnedRows,
} = useVirtualizedTextSelection(
  scrollerEl,
  // The version overlay keeps the line ids and the count but replaces every line's
  // text, so the count alone would not notice it.
  () => `${props.activeVersionId ?? 0}:${props.lines.length}`,
)

// A selection dragged past the window spans lines the scroller never mounted: their
// text is fetched as the selection grows, so copy and annotations can read it.
watch(
  () => selectedRowIndexRange(),
  (range) => {
    if (range) void props.ensureLines(range.firstRowIndex, range.lastRowIndex + 1).catch(logged('BookViewLinesContent: props.ensureLines'))
  },
)

const {
  getHighlightsForLine,
  getNotesForLine,
  getNoteById,
  loadNotesForLines,
  updateNote,
  deleteNote,
  activeBubbleNote,
  activeBubbleAnchorRect,
  openNoteBubble,
  closeNoteBubble,
  onHighlight,
  onClearHighlight,
  onAddNote,
  onMarkerClick,
  forgetLines: forgetAnnotationLines,
} = useBookViewAnnotations(
  bookId,
  scrollerEl,
  () => props.lines,
  props.lineDecorations,
  restoreSelectionFromPinnedRows,
  selectedRowIndexRange,
  // Measured in the annotation offset space — after the diacritics and censor
  // transforms, which is the text the highlight walk addresses.
  (content) =>
    annotationOffsetLength(
      contentInAnnotationOffsetSpace(content, cleanTextFlags.value, settingsStore.censorOptions),
    ),
)

// Focus on open is onScrollerOpened's (the scroller's `opened`).
const { onScroll, onScrollerOpened, captureScrollPos, readCurrentPosition, cancelOpeningFollowUps } =
  useBookViewLinesScroll(
  scroller,
  props,
  { tabStore, bookViewStore, autoSelectTopLine, zoom, tabId, bookId },
  (event, firstVisible, firstFull, isUserScroll) =>
    emit(event, firstVisible, firstFull, isUserScroll),
)

// Word-level link anchors (link_anchor, schema v2+ DBs) — lazy, viewport-driven,
// a no-op on DBs without the table.
// Anchors and inline notes of a window come in ONE service call (lineDecorationsBatch).
const lineDecorations = createLineDecorationsBatch()
// With props.lineDecorations they come WITH the text (no viewport watch): a row is drawn once,
// at its final height. The id-based loader stays for exports of lines never loaded.
const withText = props.lineDecorations
const anchorLoader = useWordLinkAnchors(withText ? undefined : renderedLineIds, lineDecorations.anchorsFor)
const { loadWordLinkAnchorsForLines, evictWordLinkAnchorsForLines } = anchorLoader
// Inline notes (line_note, Otzaria schema 7+) - a no-op on DBs without the table.
const noteLoader = useLineNotes(withText ? undefined : renderedLineIds, lineDecorations.notesFor)
const { evictLineNotesForLines } = noteLoader
const getWordLinkAnchorsForLine = (lineId: number) => {
  const own = withText?.anchorsFor(lineId)
  return own?.length ? own : anchorLoader.getWordLinkAnchorsForLine(lineId)
}
const getLineNotesForLine = (lineId: number) => {
  const own = withText?.notesFor(lineId)
  return own?.length ? own : noteLoader.getLineNotesForLine(lineId)
}

const { lineContent, forgetLines: forgetRenderedLines } = useBookViewLineRenderer(settingsStore, cleanTextFlags, () => ({
  activeVersionId: props.activeVersionId,
  searchQuery: props.searchQuery,
  searchMatchLines: props.searchMatchLines,
  searchHighlightLineIndex: props.searchHighlightLineIndex,
  searchHighlightQuery: props.searchHighlightQuery,
  searchHighlightSnippet: props.searchHighlightSnippet,
  searchHighlightOffset: props.searchHighlightOffset,
  searchHighlightTerms: props.searchHighlightTerms,
  getHighlightsForLine,
  getNotesForLine,
  getWordLinkAnchorsForLine,
  getLineNotesForLine,
  readAloudWord: props.readAloudWord,
}))

// Apply .current class via DOM toggle — no re-render needed when only occurrence changes.
watch(
  () => [props.currentMatchLineIndex, props.currentMatchOccurrence] as const,
  ([lineIndex, occurrence]) => {
    if (!scrollerEl.value) return
    nextTick(() => {
      if (!scrollerEl.value) return
      setCurrentMark(scrollerEl.value, lineIndex ?? -1, occurrence ?? 0)
    })
  },
)

const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const { copyLineLink, pressedLineIndex } = useBookViewLineLink({ scrollerEl, lines: () => props.lines, bookId })
const {
  target: errorReportTarget,
  openErrorReport,
  closeErrorReport,
  awaitSourceResolution: awaitErrorReportSource,
} = useBookViewErrorReport({
  lines: () => props.lines,
  pressedLineIndex,
  scrollerEl,
  bookId,
  activeVersionId: () => props.activeVersionId ?? null,
})
// The publisher's copy limit (book protection): a copy of more lines than it allows is
// refused whole, with a message - every copy route (Ctrl+C, menu, into Word, drag) ends in
// the copy event useScopedCopy guards below.
const bookProtection = computed(() => props.bookProtection ?? null)
// The publisher's credit line, shown above the text while the book's start is in view -
// Otzaria shows it above the first line, so it leaves once the reader moves on.
const publisherBanner = computed(() => props.publisherBanner ?? null)
const atBookStart = computed(() => (windowedScroller.value?.renderedRange?.start ?? 0) === 0)
/** Lines the current copy would hold: the whole book on select-all, else the selected rows. */
function selectedLineCount(): number {
  if (isSelectAll.value) return props.lines.length
  const range = selectedRowIndexRange()
  if (range) return range.lastRowIndex - range.firstRowIndex + 1
  return 1
}
// What copy-with-notes needs beyond the rendered markup: the notes and citations of
// lines that were never scrolled into view, plus the target lines those citations
// point at (they become endnotes). Warmed by the copy actions, never on render.
const { prepareForLines, prepareForRenderedHtml, resolveWordLinkTarget } = useCopyExportData({
  loadNotes: loadNotesForLines,
  loadWordLinkAnchors: loadWordLinkAnchorsForLines,
  getWordLinkAnchorsForLine,
  getBookTitle: anchorLoader.getWordLinkTargetBookTitle,
})
const { items: contextMenuItems, buildFormattedHtml, wholeBookReady, onCopy, onPasteIntoWord, onSearchInRepository, buildSource } = useBookViewLineCopyMenu({
  scrollerEl,
  lines: () => props.lines,
  isSelectAll,
  selectAllInContainer,
  selectedRowIndexRange,
  bookTitle,
  bookId,
  tabStore,
  paneNavigation,
  getActiveTocEntry: props.getActiveTocEntry,
  getTocPath: props.getTocPath,
  getNoteById,
  getRenderedLineContent: lineContent,
  cleanTextFlags: () => cleanTextFlags.value,
  isCommentary: () => !!props.bookIsCommentary,
  onHighlight,
  onClearHighlight,
  onAddNote,
  onCopyLineLink: copyLineLink,
  onReportError: openErrorReport,
  onCreateBookmark: () => emit('createBookmark'),
  prepareForLines,
  prepareForRenderedHtml,
  resolveWordLinkTarget,
  readLines: (start, end) => props.readLines(start, end),
})
useScopedCopy(
  scrollerEl,
  () => [],
  isSelectAll,
  buildFormattedHtml,
  () => ensureCopyAllowed(bookProtection.value, selectedLineCount()),
)
useContextMenuLongPress(scrollerEl, (event) => {
  contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
})

const { abbrevTooltip } = useBookViewAbbrevTooltip(scrollerEl)

// Hovering a user-note marker opens the note editor bubble itself.
const { hoverOpened: noteBubbleHoverOpened } = useNoteHoverBubble(scrollerEl, {
  open: (marker) => {
    const note = getNoteById(parseInt(marker.dataset['noteId'] ?? '', 10))
    if (note) openNoteBubble(note, marker)
  },
  close: () => closeNoteBubble(),
  isOpen: () => activeBubbleNote.value !== null,
})

// Inline notes (footnotes): hover preview of a marker's note (useLineNotesTooltip).
const {
  lineNoteTooltip,
  closeLineNoteTooltip,
  keepLineNoteTooltipOpen,
  releaseLineNoteTooltip,
  beginLineNoteTooltipSelection,
  openLineNoteTooltip,
} = useLineNotesTooltip(
  scrollerEl,
  (marker) => {
    const row = marker.closest<HTMLElement>('[data-index]')
    return row ? { row, lineId: props.lines.idAt(Number(row.dataset.index)) } : null
  },
  getLineNotesForLine,
  // The line a search result opened: its matched words are marked in its notes too.
  (lineId) =>
    props.searchHighlightLineIndex != null && props.lines.idAt(props.searchHighlightLineIndex) === lineId
      ? props.searchHighlightTerms
      : undefined,
)

// A search hit on a footnote (issue #13) opens its source line (initialLineIndex) with that
// note popped open: once the line's notes have loaded and its row shows their markers, the
// note's marker opens its preview as a hover would. One-shot.
/** The scroller's first window is on screen (its `opened`): the start row is mounted. */
const isScrollerOpened = ref(false)
function onLinesScrollerOpened() {
  isScrollerOpened.value = true
  onScrollerOpened()
}
if (props.openNoteIndex != null && props.initialLineIndex != null) {
  const noteIndex = props.openNoteIndex
  const lineIndex = props.initialLineIndex
  let done = false
  let stop: (() => void) | null = null
  stop = watch(
    () => {
      if (!isScrollerOpened.value) return []
      void props.linesRevision
      const lineId = lineIndex < props.lines.length ? props.lines.idAt(lineIndex) : 0
      return lineId ? getLineNotesForLine(lineId) : []
    },
    // Post-flush: the row has rendered the loaded notes' markers.
    (notes) => {
      if (done || !notes.length) return
      done = true
      stop?.()
      const row = scroller()?.rowElement(lineIndex)
      const marker = row ? markerForNote(row, notes, noteIndex) : null
      if (marker) openLineNoteTooltip(marker)
    },
    { immediate: true, flush: 'post' },
  )
  if (done) stop()
}

// Hovering the scrollbar shows the reader's current book and TOC path — reaching
// for the scrollbar is when "where am I?" gets asked.
const { scrollbarTocTooltip, onScrollerMove } = useBookViewScrollbarTocTooltip(scrollbarElement, {
  getCurrentLineIndex: () => readCurrentPosition()?.lineIndex ?? null,
  getTargetLineIndex: (clientY) => scroller()?.barTargetAt(clientY) ?? null,
  getBookTitle: () => bookTitle,
  getActiveTocEntry: () => props.getActiveTocEntry,
  getActiveAltTocEntry: () => props.getActiveAltTocEntry,
  getTocPath: () => props.getTocPath,
  getAltTocPaths: () => props.getAltTocPaths,
})

const {
  wordLinkTooltip,
  closeWordLinkTooltip,
  keepOpen: keepWordLinkTooltipOpen,
  releaseOpen: releaseWordLinkTooltip,
  beginSelection: beginWordLinkTooltipSelection,
} = useWordLinkTooltip(scrollerEl, {
  onNavigate: (target, bookTitle) => {
    paneNavigation.openBookTarget({
      title: bookTitle,
      route: '/book-view',
      bookId: target.bookId,
      openTocLineIndex: target.lineIndex,
    })
  },
})

const { scrollToLine, scrollToLineId, lineIndexForId } = useBookViewLinesNavigation(
  scroller,
  () => props.lines,
  () => props.searchBarVisible ?? false,
  cancelOpeningFollowUps,
)

const { readBookmarkPoint, scrollToBookmarkPoint, scrollToNoteRange } = useBookViewLinesBookmarkPoint(
  scroller,
  () => props.searchBarVisible ?? false,
  scrollToLine,
  lineIndexForId,
)

/** Whether the row at `index` has its text — read in the row slot, with the lines revision so a text change under the same index re-renders the row. */
function rowHasText(index: number): boolean {
  void props.linesRevision
  return props.lines.contentAt(index) != null
}

const { isOffText: clickIsOffText, onMouseMove: onLineMouseMove } = useTextHitCursor(
  () => props.commentaryVisible,
  row => row.classList.contains('line-inline'),
)

// The toolbar's "add note" tool: armed, the reader selects text as usual; when the selection
// ends (mouse up) with text selected, a note is made on it (as the context menu's "add note")
// and its editor opens - one note per arming. A click with nothing selected leaves it armed.
// A note is on ONE line: while armed, once a selection starts every OTHER line is unselectable
// (CSS user-select, .note-select-line marks the one it started in) - the browser itself stops the
// selection at that line's edges. Released on mouse up, anywhere.
let noteSelectionLine: HTMLElement | null = null
/** Where the drag started (a text position in the line). */
let noteSelectionStart: { node: Node; offset: number } | null = null
function releaseNoteSelectionLine() {
  noteSelectionStart = null
  noteSelectionLine?.classList.remove('note-select-line')
  scrollerEl.value?.classList.remove('note-select-locked')
  noteSelectionLine = null
}
// pointerdown: a mouse and a finger alike (touch selects by long-press, then its handles).
let noteSelectionByTouch = false
useEventListener(scrollerEl, 'pointerdown', (event: PointerEvent) => {
  releaseNoteSelectionLine()
  if (!props.noteToolArmed || event.button !== 0) return
  noteSelectionByTouch = event.pointerType !== 'mouse'
  const line = (event.target as HTMLElement | null)?.closest<HTMLElement>('.line')
  if (!line) return
  noteSelectionLine = line
  noteSelectionStart = caretAtPoint(line.ownerDocument, event.clientX, event.clientY)
  line.classList.add('note-select-line')
  scrollerEl.value?.classList.add('note-select-locked')
})
// Mouse up ANYWHERE (a drag may end outside the text): once the browser has settled the selection,
// it is trimmed to exactly the line it started in - dragged to the line's start / end it can end
// just outside it, in a neighbour or a row wrapper - and the note is made from it.
// Capture phase (and pointerup too): before anything under the release point can stop the event -
// a drag released past the line's end lands on other elements than one released at its start.
function onNoteDragEnd(event: MouseEvent) {
  const line = noteSelectionLine
  const start = noteSelectionStart
  if (!line) return
  // Once per drag: pointerup and mouseup both come.
  noteSelectionLine = null
  void nextTick(() => {
    if (start && props.noteToolArmed && event.button === 0) {
      // A mouse: the range from the drag itself. Touch: the browser's selection (its handles end it,
      // not where the finger lifts), cut to the line.
      if (noteSelectionByTouch) clampSelectionToLine(line)
      else selectDragInLine(line, start, event.clientX, event.clientY)
      if (hasActiveTextSelection(hostWindow.document)) {
        // The note first (it reads, then clears, the selection), then disarm - so the selection
        // menu, back once the tool is off, finds no selection to show for.
        onAddNote(true)
        emit('update:noteToolArmed', false)
      }
    }
    line.classList.remove('note-select-line')
    scrollerEl.value?.classList.remove('note-select-locked')
    noteSelectionStart = null
  })
}
useEventListener(hostWindow, 'pointerup', onNoteDragEnd, { capture: true })
useEventListener(hostWindow, 'mouseup', onNoteDragEnd, { capture: true })
// A finger's long-press selection often ends the pointer with pointercancel (the browser took the
// gesture), then touchend: the note is made on touchend.
useEventListener(hostWindow, 'touchend', (event: TouchEvent) => {
  if (!noteSelectionLine) return
  const touch = event.changedTouches[0]
  onNoteDragEnd({ type: 'touchend', button: 0, clientX: touch?.clientX ?? 0, clientY: touch?.clientY ?? 0, target: event.target } as unknown as MouseEvent)
}, { capture: true })
/** The selection cut to `line`: its ends past the line's edges brought back to them. */
function clampSelectionToLine(line: HTMLElement) {
  const selection = hostWindow.getSelection()
  if (!selection || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const lineRange = line.ownerDocument.createRange()
  lineRange.selectNodeContents(line)
  if (range.compareBoundaryPoints(Range.END_TO_START, lineRange) >= 0 || range.compareBoundaryPoints(Range.START_TO_END, lineRange) <= 0) {
    selection.removeAllRanges()
    return
  }
  const clamped = range.cloneRange()
  if (clamped.compareBoundaryPoints(Range.START_TO_START, lineRange) < 0) clamped.setStart(lineRange.startContainer, lineRange.startOffset)
  if (clamped.compareBoundaryPoints(Range.END_TO_END, lineRange) > 0) clamped.setEnd(lineRange.endContainer, lineRange.endOffset)
  selection.removeAllRanges()
  selection.addRange(clamped)
}
/**
 * The selection made from the drag itself, not the browser's: from where it started to the text
 * position under the release point - past the line's end (or start) it runs to that edge. The
 * browser's own selection is unreliable once the drag leaves the line (the other lines are
 * unselectable; Chromium can drop it).
 */
function selectDragInLine(line: HTMLElement, start: { node: Node; offset: number }, x: number, y: number) {
  const doc = line.ownerDocument
  const lineRange = doc.createRange()
  lineRange.selectNodeContents(line)
  const startRange = doc.createRange()
  startRange.setStart(start.node, start.offset)
  startRange.collapse(true)
  // The release point: a text position in the line, else the line edge it is beyond.
  const caret = caretAtPoint(doc, x, y)
  const endRange = doc.createRange()
  if (caret && line.contains(caret.node)) {
    endRange.setStart(caret.node, caret.offset)
  } else {
    const box = line.getBoundingClientRect()
    const beyondEnd = caret
      ? !!(line.compareDocumentPosition(caret.node) & Node.DOCUMENT_POSITION_FOLLOWING)
      : y > box.bottom || (y >= box.top && (hostWindow.getComputedStyle(line).direction === 'rtl' ? x < box.left : x > box.right))
    if (beyondEnd) endRange.setStart(lineRange.endContainer, lineRange.endOffset)
    else endRange.setStart(lineRange.startContainer, lineRange.startOffset)
  }
  endRange.collapse(true)
  const range = doc.createRange()
  if (startRange.compareBoundaryPoints(Range.START_TO_START, endRange) <= 0) {
    range.setStart(startRange.startContainer, startRange.startOffset)
    range.setEnd(endRange.startContainer, endRange.startOffset)
  } else {
    range.setStart(endRange.startContainer, endRange.startOffset)
    range.setEnd(startRange.startContainer, startRange.startOffset)
  }
  const selection = hostWindow.getSelection()
  selection?.removeAllRanges()
  if (!range.collapsed) selection?.addRange(range)
}
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (event.key !== 'Escape' || !props.noteToolArmed) return
  event.preventDefault()
  emit('update:noteToolArmed', false)
})
// Armed, a click anywhere outside the text area disarms (the drop is only on the lines); a
// right-click anywhere disarms. The click that armed it (the toolbar button / "more" row) is
// still bubbling when the tool turns on - skipped for that frame.
let armedThisFrame = false
watch(() => props.noteToolArmed, (on) => {
  if (!on) return
  armedThisFrame = true
  hostWindow.requestAnimationFrame(() => { armedThisFrame = false })
})
useEventListener(hostWindow, 'click', (event: MouseEvent) => {
  if (!props.noteToolArmed || armedThisFrame) return
  const target = event.target as Node | null
  if (target && scrollerEl.value?.contains(target)) return
  emit('update:noteToolArmed', false)
})
useEventListener(hostWindow, 'contextmenu', () => {
  if (props.noteToolArmed) emit('update:noteToolArmed', false)
}, { capture: true })

/** The DOM text position under a point of the window this pane is drawn in. */
function caretAtPoint(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const withPosition = doc as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}

function onLineClick(index: number, event: MouseEvent) {
  // A drag to select text ends with a `click` event too. Don't hijack it to change
  // the commentary line — the user only wants to select text. A plain click leaves
  // the selection collapsed; a drag-select leaves real (non-empty) text selected.
  if (hasActiveTextSelection()) return
  if (clickIsOffText(event)) return
  const line = props.lines.at(index)
  if (props.commentaryVisible && line) emit('lineSelected', line.id, event.ctrlKey || event.metaKey)
}

const selectedSectionLineIdSet = computed(() =>
  props.selectedSectionLineIds ? new Set(props.selectedSectionLineIds) : null,
)

const multiSelectLineIdSet = computed(() =>
  props.multiSelectLineIds ? new Set(props.multiSelectLineIds) : null,
)

function isInActiveSection(lineIndex: number): boolean {
  const set = selectedSectionLineIdSet.value
  if (!set) return false
  return set.has(props.lines.idAt(lineIndex))
}

function isMultiSelected(lineIndex: number): boolean {
  const set = multiSelectLineIdSet.value
  if (!set) return false
  return set.has(props.lines.idAt(lineIndex))
}

function focusScroller() {
  scrollerEl.value?.focus({ preventScroll: true })
}

// Toolbar export to Word: the custom copy + paste-into-Word path, over the whole book
// (as if the user had pressed Ctrl+A first) rather than writing a new document.
//
// Unlike Ctrl+C, the notes warm-up is awaited IN FULL, so a cold book cannot lose
// endnotes. If that outlasts the click's clipboard activation, execCommand('copy')
// does nothing — the warm-up is cached by then, so a second click goes through
// instantly; the toast says so. The select-all is dropped afterwards either way.
/**
 * Above this much HTML on the clipboard the export goes to Word as a file (exportToWord) instead of
 * a paste. Measured 2026-10-29 (Chromium copy event -> OS clipboard -> Word 16 Selection.Paste of
 * CF_HTML, a private Word instance): the clipboard always held the whole payload (10 MB in, 10 MB
 * on the clipboard - nothing is clipped there); Word pasted 1 / 3 / 6 / 8 MB whole (every paragraph
 * arrived; 5 / 10 / 32 / 24 s) and died mid-paste at 10 MB (RPC 0x800706BE). 6 MB keeps a margin.
 */
const PASTE_INTO_WORD_MAX_HTML_CHARS = 6_000_000

/** Resolves to the book's HTML when Word could not take it (the caller offers to save it as a file). */
async function pasteAllIntoWord(requestId?: string, isCancelled: () => boolean = () => false): Promise<{ failedHtml?: string }> {
  // The whole book is exported, and lines are kept only near the reader: read it now.
  let rows: LineItem[] = []
  try { rows = await wholeBookReady() } catch { /* export what is loaded */ }
  // Cancelled while the book loaded: nothing reached Word yet, so nothing is sent.
  if (isCancelled()) return {}
  selectAllInContainer()
  if (settingsStore.copyWithNotes) {
    try { await prepareForLines(rows.map((l) => l.id)) } catch { /* export degrades; proceed */ }
  }
  if (isCancelled()) {
    hostWindow.getSelection()?.removeAllRanges()
    return {}
  }
  let failedHtml: string | undefined
  // Held so the caller's progress spinner lasts until Word has the paste.
  let pasting: Promise<unknown> = Promise.resolve()
  const copied = triggerCopy((html) => {
    if (html.length > PASTE_INTO_WORD_MAX_HTML_CHARS) {
      showToast(t('bookView.exportLargeAsFile'))
      pasting = exportToWord(html, bookTitle, requestId)
        .then((result) => { if (result.error && !result.cancelled) failedHtml = html })
        .catch(() => { failedHtml = html })
    } else {
      pasting = pasteIntoWord(requestId)
        .then((result) => { if (result.error && !result.cancelled) failedHtml = html })
        .catch(() => { failedHtml = html })
    }
  })
  hostWindow.getSelection()?.removeAllRanges()
  await pasting
  if (!copied) showToast(t('bookView.exportReady'))
  return isCancelled() ? {} : { failedHtml }
}

/**
 * The line ranges whose text the lines store must keep whatever its budget: the
 * mounted window, the pinned selection ends and the selected rows (a select-all
 * is the whole book, so a copy never reads an evicted line).
 */
function retainedLineRanges(): ReadonlyArray<readonly [number, number]> {
  const ranges: (readonly [number, number])[] = []
  const window = windowedScroller.value?.renderedRange
  if (window) ranges.push([window.start, window.end])
  for (const index of pinnedRowIndexes.value) ranges.push([index, index + 1])
  const selection = selectedRowIndexRange()
  if (selection) ranges.push([selection.firstRowIndex, selection.lastRowIndex + 1])
  return ranges
}

/** Lines whose text the store just released: their per-line annotation caches go with it. */
function onLinesTextEvicted(lineIds: number[]) {
  forgetRenderedLines(lineIds)
  evictWordLinkAnchorsForLines(lineIds)
  evictLineNotesForLines(lineIds)
  forgetAnnotationLines(lineIds)
}

/** The notes tab's edit: lands the note, then opens its editor on its marker (once drawn - a few frames). */
async function editNote(note: Note) {
  await scrollToNoteRange(note.lineId, note.startOffset, note.endOffset)
  let framesLeft = 10
  const open = () => {
    const marker = scrollerEl.value?.querySelector(`[data-note-id="${note.id}"]`) as HTMLElement | null
    if (marker) return openNoteBubble(note, marker)
    if (--framesLeft > 0) hostWindow.requestAnimationFrame(open)
  }
  open()
}

/** The notes tab's delete: through the lines' own notes, so the text drops its marker at once. */
function deleteNoteFromList(note: Note) {
  if (activeBubbleNote.value?.id === note.id) closeNoteBubble()
  return deleteNote(note)
}

defineExpose({ editNote, deleteNote: deleteNoteFromList, scrollerElement: () => scrollerEl.value, scrollerApi: () => scroller(), pasteAllIntoWord, scrollToLine, scrollToLineId, readBookmarkPoint, scrollToBookmarkPoint, scrollToNoteRange, focusScroller, captureScrollPos, readCurrentPosition, retainedLineRanges, onLinesTextEvicted })
</script>

<template>
  <div dir="rtl" class="lines-content" :class="{ 'note-tool-armed': noteToolArmed }">
    <ContextMenu ref="contextMenuRef" :items="contextMenuItems" />
    <!-- Not while the add-note tool is armed: its selection makes a note, not a menu. -->
    <SelectionToolbar v-if="!noteToolArmed" :container="windowedScroller?.scrollerElement ?? null" :items="contextMenuItems" :menu="contextMenuRef" :max-buttons="7" />
    <BookViewErrorReportDialog
      v-if="errorReportTarget"
      :selected-text="errorReportTarget.selectedText"
      :original-line="errorReportTarget.originalLine"
      :selection-offset="errorReportTarget.selectionOffset"
      :book-title="bookTitle"
      :current-ref="buildSource(errorReportTarget.lineIndex >= 0 ? errorReportTarget.lineIndex : null)"
      :line-index="errorReportTarget.lineIndex"
      :book-id="bookId"
      :source="errorReportTarget.source"
      :await-source="awaitErrorReportSource"
      @close="closeErrorReport"
    />
    <BookViewNoteBubble
      v-if="activeBubbleNote && activeBubbleAnchorRect"
      :key="activeBubbleNote.id"
      :note="activeBubbleNote"
      :anchor-rect="activeBubbleAnchorRect"
      :preview="noteBubbleHoverOpened"
      :backdrop-area="scrollerEl?.closest<HTMLElement>('.book-view') ?? null"
      :update-note="updateNote"
      :delete-note="deleteNote"
      @close="closeNoteBubble"
      @deleted="closeNoteBubble"
    />
    <BookViewAbbrevTooltip
      v-if="abbrevTooltip"
      :key="abbrevTooltip.id"
      :data="abbrevTooltip"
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
    <BookViewScrollbarTocTooltip v-if="scrollbarTocTooltip" :data="scrollbarTocTooltip" />
    <BookViewPublisherBanner v-if="publisherBanner && atBookStart" :text="publisherBanner" />
    <WindowedScroller
      ref="windowedScroller"
      class="scroller"
      :count="lines.length"
      :end-padding-em="1"
      :initial-index="initialLineIndex ?? initialScrollIndex"
      :initial-offset-px="initialLineIndex == null ? initialScrollOffset : 0"
      :ensure-rows="ensureLines"
      :row-source-version="activeVersionId"
      :pinned-indexes="pinnedRowIndexes"
      :landmark-tiers="tocLandmarkTiers"
      :row-weights="lineCharacterCounts ?? undefined"
      :mode="linesLayout"
      :row-kind="rowKind"
      paragraph-class="reading-column-line"
      tabindex="0"
      data-ctrlf-enabled
      :style="{ fontSize: `${fontPx}px` }"
      :data-teamim="bookHasTeamim ? 'true' : 'false'"
      @scroll="onScroll()"
      @move="onScrollerMove"
      @opened="onLinesScrollerOpened"
      @moveend="emit('moveend')"
      @click="onMarkerClick"
      @contextmenu="contextMenuRef?.show($event)"
    >
      <template #row="{ index, kind }">
        <!-- A parent alt-TOC entry (a parasha, "hilchot X"): its own line above the text.
             Drawn by CSS from the attribute, so it holds no text to copy or search. -->
        <span
          v-if="rowHasText(index) && shownAltTocLabels(index, 'breaks')"
          class="alt-toc-break-label"
          :class="{ 'reading-column-line': kind !== 'inline' }"
          :data-alt-toc="shownAltTocLabels(index, 'breaks')"
          aria-hidden="true"
        />
        <!-- Never a placeholder: the scroller asked for these lines before mounting them. -->
        <!-- An inline row flows inside the scroller's paragraph, which carries the column look. -->
        <component
          :is="kind === 'inline' ? 'span' : 'div'"
          v-if="rowHasText(index)"
          class="line"
          :class="{
            'reading-column-line': kind !== 'inline',
            'line-inline': kind === 'inline',
            selected: props.commentaryVisible && !multiSelectLineIdSet && selectedLineId === lines.idAt(index),
            'toc-section': props.commentaryVisible && !multiSelectLineIdSet && isInActiveSection(index),
            'multi-selected': props.commentaryVisible && isMultiSelected(index),
            'before-inline-label': kind === 'inline' && inlineAltTocLabel(index + 1) != null,
          }"
          :data-alt-toc="kind === 'inline' ? inlineAltTocLabel(index) : shownAltTocLabels(index, 'inlines')"
          v-html="lineContent(lines.contentAt(index)!, index, lines.idAt(index))"
          @click="onLineClick(index, $event)"
          @mousemove="onLineMouseMove"
        />
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.lines-content {
  height: 100%;
  position: relative;
  /* A column so the publisher banner (when shown) takes its height from the scroller. */
  display: flex;
  flex-direction: column;
}
.scroller {
  flex: 1 1 auto;
  min-height: 0;
}
/* `.scroller` lands on the WindowedScroller's viewport (attributes fall through). */
.scroller :deep(.windowed-scroller-content) {
  padding-block-end: 24px;
}
/* Typography, exact line spacing, wide-pane padding, headings and search marks come
   from the shared reading-column stylesheet (assets/styles/readingColumn.css) through
   the row's `reading-column-line` class. Only the book view's own decorations live here. */
/* Books whose text carries cantillation marks get their own body font — set on the
   scroller so each book view follows its own book, not a global flag. */
.scroller[data-teamim='true'] .line {
  font-family: var(--teamim-text-font);
}
/* Markers keep their zero-height box even in exact line-spacing mode.
   The attribute is matched on a bare `html[...]` ancestor, NOT via `:global()`:
   Vue's scoped-CSS compiler replaces the whole selector with the `:global()`
   argument and discards the rest. */
html[data-fixed-line-height='true'] .line :deep(.user-note-marker),
html[data-fixed-line-height='true'] .line :deep(.line-note-marker),
html[data-fixed-line-height='true'] .line :deep(.word-link-marker) {
  line-height: 1;
}
.line::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  inset-inline-start: 4px;
  width: 3px;
  background: var(--accent-color);
  opacity: 0;
  transition: opacity 150ms ease;
}
.line.toc-section::after {
  opacity: 0.2;
}
.line.selected::after {
  opacity: 1;
}
.line.multi-selected {
  background: color-mix(in srgb, var(--accent-color) 8%, transparent);
}
/* Flowing lines have no row edge for the accent bar: the selection and the active
   section tint the text's own background instead, and the alt-TOC label sits in
   the running text. */
.line-inline::after {
  content: none;
}
.line-inline.toc-section {
  background: color-mix(in srgb, var(--accent-color) 6%, transparent);
}
.line-inline.selected {
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
/* Inside running text the label is a marker between two sentences: a clear gap on
   both sides, so it reads as a break point, not as a word. The gaps are PLAIN SPACES
   widened by word-spacing, never margins: a collapsible space at a line's edge is
   dropped, so a label that wraps to a new line starts flush, with no indent. The gap
   before it ends the previous line's text; the gap after is the label's own trailing
   space (its inner spaces are fixed-width, see inlineAltTocLabel). */
.line.line-inline[data-alt-toc]::before {
  display: inline;
  content: attr(data-alt-toc) ' ';
  word-spacing: 0.6em;
}
.line.line-inline.before-inline-label::after {
  content: ' ';
  position: static;
  width: auto;
  background: none;
  opacity: 1;
  transition: none;
  word-spacing: 1em;
}
/* A label on a paragraph's FIRST line marks a section start (it follows a heading,
   or a TOC line) — on its own line above the text, as in rows mode. Only a label
   inside running text (an aliyah, a daf marker) stays inline. */
:deep(.windowed-scroller-paragraph > .windowed-scroller-row:first-child) > .line.line-inline[data-alt-toc]::before {
  display: block;
  content: attr(data-alt-toc);
}
/* Momentary flash when the line is opened from a deep link (otzaria:// / zayit://).
   A soft, light orange that eases in, holds briefly, then fades through several
   gradient stops to transparent for a gentle finish. One-shot animation; the class
   is removed imperatively. */
.line.flash-open {
  border-radius: 6px;
  animation: line-flash-open 3.5s cubic-bezier(0.33, 0, 0.2, 1);
}
@keyframes line-flash-open {
  0%   { background: rgba(255, 190, 90, 0); }
  12%  { background: rgba(255, 190, 90, 0.28); }
  40%  { background: rgba(255, 190, 90, 0.28); }
  60%  { background: rgba(255, 196, 105, 0.2); }
  78%  { background: rgba(255, 205, 125, 0.11); }
  92%  { background: rgba(255, 215, 150, 0.04); }
  100% { background: rgba(255, 215, 150, 0); }
}
@media (prefers-reduced-motion: reduce) {
  .line.flash-open { animation-duration: 1.5s; }
}
.line.multi-selected::after {
  opacity: 1;
}
/* Outside a paragraph the label is a row of its own, in the same reading column as the
   line below it (width, margins); inside one the paragraph already is that column. */
.alt-toc-break-label.reading-column-line {
  display: block;
}
.line[data-alt-toc]::before,
.alt-toc-break-label::before {
  content: attr(data-alt-toc);
  display: block;
  font-size: 0.85rem;
  font-weight: 600;
  opacity: 0.35;
  padding-block-end: 2px;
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
/* Inline notes (lineNotes.ts): the text's own footnote markers preview their note on hover;
   notes without a marker get one empty end-of-line marker, its glyph drawn here. */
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
.line :deep(sup.footnote-marker:hover),
.line :deep(.line-note-marker:hover) {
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
/* The add-note tool's selection, started: only its own line can be selected. */
.lines-content :deep(.note-select-locked .line:not(.note-select-line)),
.lines-content :deep(.note-select-locked .line:not(.note-select-line) *) {
  user-select: none;
}
/* The "add note" tool armed: select text to make a note - the text cursor in the accent colour
   (--note-select-cursor, themes.ts) over the lines. */
.lines-content.note-tool-armed .line,
.lines-content.note-tool-armed .line * {
  cursor: var(--note-select-cursor, text) !important;
}
</style>
