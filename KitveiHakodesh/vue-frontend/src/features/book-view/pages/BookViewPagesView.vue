<script setup lang="ts">
// The book view's Pages view: the book's lines laid out as pages by the shared Pages view
// (components/pagedView/PagedViewHost.vue), shown in the lines view's slot instead of it. The commentary panels and every
// other part of the book view stay as they are: the top line drives them as the lines view's does.
//
// Each line is drawn by the lines view's own renderer (useBookViewLineRenderer: word-link markers, inline notes, clean
// text, censor, the user's highlights and note markers), fetched a window at a time with its decorations
// (getBookLineWindow). In-book search marks are added at draw time (markForDisplay), so they never move a page start.
// Not here yet: clicking / selecting into notes, tooltips, the context menu, and a saved page index per book.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { PagedDocumentSource, PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import PagedViewHost from '@/components/pagedView/PagedViewHost.vue'
import { getBookLineWindow } from '@/webview-host/seforimApi'
import type { LineNote, WordLinkAnchor } from '@/webview-host/queries.types'
import type { UserHighlightRow, UserNoteRow } from '@/webview-host/userSettingsDb'
import { useSettingsStore } from '@/stores/settingsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'
import { peekBookViewState } from '@/stores/tabStatePersistence'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { highlightSearchMatches } from '@/utils/searchMatchHighlight'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useBookViewLineRenderer } from '../lines/useBookViewLineRenderer'
import { applyWordLinkTreatments, createWordLinkTreatments } from '../lines/useWordLinkAnchors'
import { injectBookWordLinkTargets } from '../lines/bookWordLinkTargets'
import type { LinesTable } from '../lines/linesTable'
import type { ScrollToLineOptions } from '../lines/useBookViewLinesNavigation'

const props = defineProps<{
  /** The book's lines (ids and count): a line id found by a jump is turned into its index here. */
  lines: LinesTable
  /** Every line's character count (the paginator's estimate of each line's length), null until it arrives. */
  lineCharacterCounts: Uint16Array | Int32Array | null
  activeVersionId: number | null
  bookIsCommentary?: boolean
  bookHasTeamim?: boolean
  /** Where to open: a requested line, else the saved place. */
  initialLineIndex?: number
  initialScrollIndex?: number
  /** The in-book search: its query, and the match the search bar is on. */
  searchQuery?: string
  currentMatchLineIndex?: number
  currentMatchOccurrence?: number
  readAloudWord?: ReadAloudWordMark | null
  /** The zoom follows the window (null = the book's own zoom), the paper, and how the pages are arranged. */
  fit?: PagedFit | null
  paper?: string
  scrollMode?: PagedScrollMode
  spread?: PagedSpreadMode
}>()

const emit = defineEmits<{
  /** The top line changed (the lines view's `scrolled`: the TOC, the commentary and the breadcrumb follow it). */
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  /** The page at the top and the page count (the toolbar's page box). */
  pageInfo: [info: { page: number; total: number; laidOut: number }]
}>()

const settingsStore = useSettingsStore()
const bookViewStore = useBookViewStore()
const tabStore = useTabStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!

const cleanTextFlags = computed(() => cleanTextFlagsFor(bookViewStore.getCleanOptions(tabId, bookId), !!props.bookIsCommentary))
/** The text's size at 100 %: the lines view's font size; the zoom scales the pages, nothing is laid out again. */
const fontPx = computed(() => (settingsStore.fontSize / 100) * 15)
/** The book's zoom (shared with the lines view); a fit sets its own, kept here only (the lines keep their size). */
const bookZoom = computed(() => bookViewStore.getLinesZoom(tabId, bookId))
const fitZoom = ref<number | null>(null)
const zoom = computed(() => (props.fit && fitZoom.value != null ? fitZoom.value : bookZoom.value))
watch(() => props.fit, (fit) => { if (!fit) fitZoom.value = null })

// ── One window of lines with what is drawn on them, held only while that window is rendered ──
const treatments = createWordLinkTreatments(injectBookWordLinkTargets())
let anchorsByLine = new Map<number, WordLinkAnchor[]>()
let notesByLine = new Map<number, LineNote[]>()
let userNotesByLine = new Map<number, UserNoteRow[]>()
let userHighlightsByLine = new Map<number, UserHighlightRow[]>()
function byLine<T extends { lineId: number }>(rows: readonly T[]): Map<number, T[]> {
  const map = new Map<number, T[]>()
  for (const row of rows) {
    const list = map.get(row.lineId)
    if (list) list.push(row)
    else map.set(row.lineId, [row])
  }
  return map
}

const { lineContent, forgetLines } = useBookViewLineRenderer(settingsStore, cleanTextFlags, () => ({
  activeVersionId: props.activeVersionId,
  getHighlightsForLine: (lineId) => userHighlightsByLine.get(lineId) ?? [],
  getNotesForLine: (lineId) => userNotesByLine.get(lineId) ?? [],
  getWordLinkAnchorsForLine: (lineId) => anchorsByLine.get(lineId) ?? [],
  getLineNotesForLine: (lineId) => notesByLine.get(lineId) ?? [],
}))

/** Lines per request (the lines view's own largest window). */
const MAX_PER_CALL = 2000

async function renderLines(first: number, count: number) {
  const blocks: { index: number; html: string }[] = []
  for (let at = first; at < first + count; at += MAX_PER_CALL) {
    const [window] = await Promise.all([
      getBookLineWindow(bookId, Math.min(MAX_PER_CALL, first + count - at), at, props.activeVersionId ?? 0, true),
      treatments(bookId),
    ])
    if (window.notes instanceof Error) throw window.notes
    await applyWordLinkTreatments(window.anchors, treatments)
    anchorsByLine = byLine(window.anchors)
    notesByLine = byLine(window.notes)
    userNotesByLine = byLine(window.userNotes)
    userHighlightsByLine = byLine(window.userHighlights)
    for (const row of window.rows) {
      blocks.push({ index: row.lineIndex, html: `<div class="reading-column-line book-page-line">${lineContent(row.content, row.lineIndex, row.id)}</div>` })
    }
    // the pages keep the HTML they measured: the renderer's own cache would only grow with every page read
    forgetLines(window.rows.map(row => row.id))
  }
  anchorsByLine = new Map(); notesByLine = new Map(); userNotesByLine = new Map(); userHighlightsByLine = new Map()
  return blocks
}

async function openSource(): Promise<PagedDocumentSource> {
  const counts = props.lineCharacterCounts
  return {
    knownBlockCount: () => props.lines.length,
    isIndexComplete: () => true,
    scan: async () => props.lines.length,
    stylesheet: '',
    isRightToLeft: true,
    sections: [],
    anchors: [],
    weights: counts ? Int32Array.from(counts) : new Int32Array(0),
    renderBlocks: renderLines,
    markForDisplay: (_block, html) => props.searchQuery?.trim() ? highlightSearchMatches(html, props.searchQuery) : html,
  }
}

/** Anything that changes the text or where lines break lays the book out again (a new view). */
const layoutKey = computed(() => `${bookId}|${props.activeVersionId ?? 0}|${cleanTextFlags.value}|${settingsStore.censorCacheKey}|${fontPx.value}|${props.bookHasTeamim ? 1 : 0}`)

const highlight = computed(() => props.searchQuery?.trim() ? { query: props.searchQuery, words: null } : null)
const currentMatch = computed(() => props.currentMatchLineIndex != null && highlight.value
  ? { block: props.currentMatchLineIndex, occurrence: props.currentMatchOccurrence ?? 0 }
  : null)

// ── The reading position ──
const host = ref<InstanceType<typeof PagedViewHost> | null>(null)
const startLine = props.initialLineIndex ?? props.initialScrollIndex ?? 0
let topLine = startLine
function onTopBlock(line: number) {
  topLine = line
  emit('scrolled', line, line, true)
}

/** Saves the top line as the tab's place and the book's last read place, keeping everything else the lines view saved. */
function savePos(): Promise<void> | undefined {
  const saved = peekBookViewState(tabId, bookId)
  const position = { scrollIndex: topLine, scrollOffset: 0 }
  tabStore.setBookViewState(tabId, bookId, { ...saved, ...position, zoom: bookZoom.value, pagesView: true })
  return tabStore.setLastReadPos(bookId, { ...saved, ...position, zoom: bookZoom.value })
}
const unregisterHostFlush = registerPositionCapture(() => savePos(), tabId)
onBeforeUnmount(() => {
  unregisterHostFlush()
  if (tabStore.isOpenTab(tabId)) void savePos()
})

function lineIndexOfId(lineId: number, lineIndex?: number): number | undefined {
  return lineIndex ?? props.lines.indexOfId(lineId)
}

defineExpose({
  /** The page box and the thumbnails. */
  goToPage: (page: number) => host.value?.goToPage(page),
  thumbnailSource: () => host.value?.thumbnailSource(),
  /** The lines view's navigation calls, answered by the pages: the TOC, search, links, bookmarks and notes use them. */
  scrollToLine: (lineIndex: number, _options?: ScrollToLineOptions) => host.value?.jumpToBlock(lineIndex),
  scrollToLineId: (lineId: number, lineIndex?: number, _options?: ScrollToLineOptions) => {
    const index = lineIndexOfId(lineId, lineIndex)
    if (index != null) void host.value?.jumpToBlock(index)
  },
  /** A bookmark or a note from the side bar: its line at the top (the exact letter is not marked on the pages yet). */
  scrollToBookmarkPoint: async (lineId: number, lineIndex: number, _letterOffset?: number, _selectionLetterCount?: number) => {
    await host.value?.jumpToBlock(lineIndexOfId(lineId) ?? lineIndex)
  },
  scrollToNoteRange: async (lineId: number, _startOffset?: number, _endOffset?: number) => {
    const index = lineIndexOfId(lineId)
    if (index != null) await host.value?.jumpToBlock(index)
  },
  /** No selection point on the pages yet: a new bookmark takes the top line. */
  readBookmarkPoint: () => null,
  readCurrentPosition: () => ({ lineIndex: topLine, fullLineIndex: topLine }),
  captureScrollPos: () => ({ scrollIndex: topLine, scrollOffset: 0 }),
  focusScroller: () => host.value?.hostElement()?.focus({ preventScroll: true }),
  scrollerElement: () => host.value?.hostElement() ?? null,
  /** The pages fetch their own windows: no lines-table text needs to stay for them. */
  retainedLineRanges: (): ReadonlyArray<readonly [number, number]> => [],
  onLinesTextEvicted: (_lineIds: number[]) => {},
  scrollerApi: () => null,
})
</script>

<template>
  <PagedViewHost
    :key="layoutKey"
    ref="host"
    class="book-view-pages"
    :data-teamim="bookHasTeamim ? 'true' : 'false'"
    :style="{ fontSize: `${fontPx}px` }"
    :document-key="layoutKey"
    :open-source="openSource"
    :zoom="zoom"
    :fit="fit"
    :paper="paper"
    :scroll-mode="scrollMode"
    :spread="spread"
    :initial-block="topLine"
    :highlight="highlight"
    :current-match="currentMatch"
    :read-aloud-word="readAloudWord"
    @top-block="onTopBlock"
    @page-info="emit('pageInfo', $event)"
    @zoom-change="(percent: number) => (fitZoom = percent)"
  />
</template>

<style scoped>
/* the page's own width is the column: no reading-column padding or max width inside a page */
.book-view-pages :deep(.book-page-line) {
  padding-inline: 0;
  max-width: none;
}
.book-view-pages[data-teamim='true'] :deep(.book-page-line) {
  font-family: var(--teamim-text-font);
}
.book-view-pages :deep(mark.user-highlight) {
  border-radius: 2px;
}
</style>
