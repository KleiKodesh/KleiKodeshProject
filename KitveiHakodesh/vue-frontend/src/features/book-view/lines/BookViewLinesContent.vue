<script setup lang="ts">
import type { LinkPassage } from '@/utils/appDeepLink'
import { useStretchWeights } from './useStretchWeights'
import { useTextHitCursor } from '@/composables/useTextHitCursor'
import { computed, ref, watch, nextTick, onMounted, inject } from 'vue'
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
import { standsAsBlock } from './lineStandsAsBlock'
import { altTocBreakSources, isAltTocLabelVisible, type AltTocLineLabels } from '../toc/altTocTextLabels'
import type { BookViewLinesScrollProps } from './useBookViewLinesScroll'
import BookViewTextOverlays from './BookViewTextOverlays.vue'
import { paperSurface } from '@/components/pagedView/paperSurface'
import './bookTextDecorations.css'
import { useBookViewTextInteractions } from './useBookViewTextInteractions'
import { hasActiveTextSelection } from '@/composables/useContextMenuLongPress'
import { useZoomHandler } from '@/composables/useZoom'
import {
  useBookViewLineRenderer,
  setCurrentMark,
} from './useBookViewLineRenderer'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useBookViewLinesScroll } from './useBookViewLinesScroll'
import { useBookViewLinesNavigation } from './useBookViewLinesNavigation'
import { useBookViewLinesBookmarkPoint } from './useBookViewLinesBookmarkPoint'
import { markerForNote } from './lineNotes'
import type { Note } from './useBookViewNotes'
import BookViewScrollbarTocTooltip from './BookViewScrollbarTocTooltip.vue'
import { useBookViewScrollbarTocTooltip } from './useBookViewScrollbarTocTooltip'
import type { LineDecorations } from './useBookViewLinesTable'
import type { BookProtection } from '@/webview-host/queries.types'
import BookViewPublisherBanner from '../BookViewPublisherBanner.vue'
import { logged } from '@/utils/errorLog'


const emit = defineEmits<{
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  /** The lines scroller stopped moving (WindowedScroller's moveend). */
  moveend: []
  lineSelected: [lineId: number, isCtrlClick: boolean]
  'ctrl-f': []
  createBookmark: []
  showCommentator: [lineId: number, commentaryBookId: number]
  showAllCommentaries: [lineId: number]
  openLink: [bookId: number, lineIndex: number | undefined, title: string]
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
    /** The words a query language matched: marked instead of `searchQuery` (null: `searchQuery` as a substring). */
    searchWords?: readonly string[] | null
    currentMatchLineIndex?: number
    currentMatchOccurrence?: number
    /** The exact text a link opened: landed on, and lit briefly. */
    openPassage?: LinkPassage
    /** Raw-text position of the clicked result's snippet in its line: where the view lands. */
    searchHighlightOffset?: number
    searchHighlightMarks?: number[]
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
    /** The TOC has arrived (with or without entries): flow mode's stretches are final from then on. */
    tocLoaded?: boolean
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
    /** Pop this note of the opening line open on arrival (a search hit on a footnote, issue #13). */
    openNoteIndex?: number
    /** The paper (PaperDropdown): the text's background and colour; 'theme' keeps the view's own. */
    paper?: string
  }
>()

const tabStore = useTabStore()
const settingsStore = useSettingsStore()
const bookViewStore = useBookViewStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!
const bookTitle = paneNavigation.activeTab.title

// Read lines zoom directly by tabId+bookId — NOT via bookViewStore.zoom computed (gated on
// activeTab). If this tab is not active when savePos fires, the computed returns DEFAULT.
const zoom = computed({
  get: () => bookViewStore.getLinesZoom(tabId, bookId),
  set: (value: number) => bookViewStore.setLinesZoom(tabId, bookId, value),
})

const paperLook = computed(() => paperSurface(props.paper))
const cleanTextFlags = computed(() => cleanTextFlagsFor(bookViewStore.getCleanOptions(tabId, bookId), !!props.bookIsCommentary))
const fontPx = computed(() => (zoom.value / 100) * (bookViewStore.getBookFont(tabId, bookId).fontSize / 100) * 15)
const linesLayout = computed(() => settingsStore.linesLayout)
// Flow mode's stretch weights, read per stretch as the scroller lays it out (never the whole book),
// once the TOC (the stretches' landmarks) is in.
const { weight: stretchWeight, ensure: ensureStretchWeights, revision: stretchWeightsRevision } = useStretchWeights(bookId)
const usesStretchWeights = computed(() => linesLayout.value === 'flow' && !!props.tocLoaded)
// Before the TOC (the stretches' landmarks) is in, every stretch is unknown: a block per row, never
// a guessed flow, so the rows regroup once, when the TOC and its weights land.
const noStretchWeight = () => null

/**
 * Flow mode: whether a mounted line stands as a block or flows on with its
 * neighbours. Reads the lines revision, so a text swap re-groups the rows.
 */
function rowKind(index: number): WindowedScrollerRowKind {
  void props.linesRevision
  const content = props.lines.contentAt(index)
  return content == null || standsAsBlock(content) ? 'block' : 'inline'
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
onMounted(() => { scrollerEl.value = windowedScroller.value?.scrollerElement ?? null })
const scrollbarElement = computed(() => windowedScroller.value?.scrollbarElement ?? null)
// The TOC's section starts by level, coarse first: the scrollbar gives each a
// minimum span of track, taking as many levels as fit.
/** The scroller's ask before it mounts a range: the text, and in flow mode the weights of the
 *  stretches the range cuts, so the rows are first drawn in their final kind (flow or block). */
const landmarkRows = computed(() => [...new Set(tocLandmarkTiers.value.flat())]
  .filter((index) => index >= 0)
  .sort((first, second) => first - second))
function ensureRows(start: number, end: number): Promise<void> {
  const text = props.ensureLines(start, end)
  if (!usesStretchWeights.value) return text
  return Promise.all([text, ensureStretchWeights(landmarkRows.value, props.lines.length, start, end)]).then(() => undefined)
}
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
const interactions = useBookViewTextInteractions({
  bookId,
  bookTitle,
  container: scrollerEl,
  lines: () => props.lines,
  lineDecorations: props.lineDecorations,
  ensureLines: (start, end) => props.ensureLines(start, end),
  readLines: (start, end) => props.readLines(start, end),
  renderedLineContent: (raw, lineIndex, lineId) => lineContent(raw, lineIndex, lineId),
  // The version overlay keeps the line ids and the count but replaces every line's text, so the count alone would not notice it.
  selectionKey: () => `${props.activeVersionId ?? 0}:${props.lines.length}`,
  activeVersionId: () => props.activeVersionId ?? null,
  cleanTextFlags: () => cleanTextFlags.value,
  isCommentary: () => !!props.bookIsCommentary,
  protection: () => props.bookProtection ?? null,
  noteToolArmed: () => !!props.noteToolArmed,
  setNoteToolArmed: (armed) => emit('update:noteToolArmed', armed),
  searchHighlightLineIndex: () => props.searchHighlightLineIndex,
  searchHighlightTerms: () => props.searchHighlightTerms,
  getActiveTocEntry: props.getActiveTocEntry,
  getTocPath: props.getTocPath,
  onCtrlF: () => emit('ctrl-f'),
  onCreateBookmark: () => emit('createBookmark'),
  onShowCommentator: (lineId, commentaryBookId) => emit('showCommentator', lineId, commentaryBookId),
  onShowAllCommentaries: (lineId) => emit('showAllCommentaries', lineId),
  onOpenLink: (bookId, lineIndex, title) => emit('openLink', bookId, lineIndex, title),
})
const {
  contextMenuRef,
  pinnedRowIndexes,
  selectedRowIndexRange,
  getHighlightsForLine,
  getNotesForLine,
  getWordLinkAnchorsForLine,
  getLineNotesForLine,
  openLineNoteTooltip,
  onMarkerClick,
} = interactions

// Focus on open is onScrollerOpened's (the scroller's `opened`).
const { onScroll, onScrollerOpened, captureScrollPos, readCurrentPosition, cancelOpeningFollowUps } =
  useBookViewLinesScroll(
  scroller,
  props,
  { tabStore, bookViewStore, zoom, tabId, bookId },
  (event, firstVisible, firstFull, isUserScroll) =>
    emit(event, firstVisible, firstFull, isUserScroll),
)

const { lineContent, forgetLines: forgetRenderedLines } = useBookViewLineRenderer(settingsStore, cleanTextFlags, () => ({
  activeVersionId: props.activeVersionId,
  searchQuery: props.searchQuery,
  searchWords: props.searchWords,
  searchMatchLines: props.searchMatchLines,
  searchHighlightLineIndex: props.searchHighlightLineIndex,
  searchHighlightOffset: props.searchHighlightOffset,
  searchHighlightMarks: props.searchHighlightMarks,
  openPassage: props.openPassage,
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

// The publisher's credit line, shown above the text while the book's start is in view -
// Otzaria shows it above the first line, so it leaves once the reader moves on.
const publisherBanner = computed(() => props.publisherBanner ?? null)
const atBookStart = computed(() => (windowedScroller.value?.renderedRange?.start ?? 0) === 0)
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

function onLineClick(index: number, event: MouseEvent) {
  // A drag to select text ends with a `click` event too. Don't hijack it to change
  // the commentary line — the user only wants to select text. A plain click leaves
  // the selection collapsed; a drag-select leaves real (non-empty) text selected.
  if (hasActiveTextSelection()) return
  if (clickIsOffText(event)) return
  const line = props.lines.at(index)
  if (props.commentaryVisible && line) emit('lineSelected', line.id, event.ctrlKey || event.metaKey)
}

// Paragraph view (flow): a selected heading highlights only itself, not its whole section.
const selectedSectionLineIdSet = computed(() =>
  linesLayout.value !== 'flow' && props.selectedSectionLineIds ? new Set(props.selectedSectionLineIds) : null,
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
  interactions.forgetLines(lineIds)
}

/** The notes tab's edit: lands the note, then opens its editor on its marker. */
async function editNote(note: Note) {
  await scrollToNoteRange(note.lineId, note.startOffset, note.endOffset)
  interactions.openNoteEditor(note)
}

defineExpose({ editNote, deleteNote: interactions.deleteNoteFromList, pasteAllIntoWord: interactions.pasteAllIntoWord, scrollerElement: () => scrollerEl.value, scrollerApi: () => scroller(), scrollToLine, scrollToLineId, readBookmarkPoint, scrollToBookmarkPoint, scrollToNoteRange, focusScroller, captureScrollPos, readCurrentPosition, retainedLineRanges, onLinesTextEvicted })
</script>

<template>
  <div dir="rtl" class="lines-content book-text" :class="[{ 'note-tool-armed': noteToolArmed }, paperLook.class]" :style="paperLook.style">
    <BookViewTextOverlays
      :interactions="interactions"
      :container="scrollerEl"
      :book-id="bookId"
      :book-title="bookTitle"
      :note-tool-armed="noteToolArmed"
    />
    <BookViewScrollbarTocTooltip v-if="scrollbarTocTooltip" :data="scrollbarTocTooltip" />
    <BookViewPublisherBanner v-if="publisherBanner && atBookStart" :text="publisherBanner" />
    <WindowedScroller
      ref="windowedScroller"
      class="scroller reading-scroller"
      :count="lines.length"
      :end-padding-em="1"
      :initial-index="initialLineIndex ?? initialScrollIndex"
      :initial-offset-px="initialLineIndex == null ? initialScrollOffset : 0"
      :ensure-rows="ensureRows"
      :row-source-version="activeVersionId"
      :pinned-indexes="pinnedRowIndexes"
      :landmark-tiers="tocLandmarkTiers"
      :stretch-weight="linesLayout !== 'flow' ? undefined : usesStretchWeights ? stretchWeight : noStretchWeight"
      :stretch-weights-revision="stretchWeightsRevision"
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
</style>
