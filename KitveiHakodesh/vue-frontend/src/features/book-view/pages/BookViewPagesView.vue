<script setup lang="ts">
// The book view's Pages view: the book's lines laid out as pages by the shared Pages view
// (components/pagedView/PagedViewHost.vue), shown in the lines view's slot instead of it. The commentary panels and every
// other part of the book view stay as they are: the top line drives them as the lines view's does.
//
// Each line is drawn by the lines view's own renderer (useBookViewLineRenderer: word-link markers, inline notes, clean
// text, censor, the user's highlights and note markers), fetched a window at a time with its decorations
// (getBookLineWindow). In-book search marks are added at draw time (markForDisplay), so they never move a page start.
// Reading on the pages is the lines view's own (useBookViewTextInteractions + BookViewTextOverlays): select, copy,
// highlights, notes, tooltips, the context menu, export. Each page line is a `[data-index]` row holding a `.line`, as they expect.
// The page index is saved per book (bookPageLayoutStore); bookmarks and notes land on their exact word (usePagesBookmarkPoint).
import type { LinkPassage } from '@/utils/appDeepLink'
import { claimPassageLanding, flashPassage } from '../lines/linkPassage'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { watchDebounced } from '@vueuse/core'
import type { PagedDocumentSource, PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import PagedViewHost from '@/components/pagedView/PagedViewHost.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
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
import { highlightSearchPhrase, highlightSearchWords } from '@/utils/searchMatchHighlight'
import { ZOOM_CONFIG, PAGES_ZOOM_MIN, useZoomHandler } from '@/composables/useZoom'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useBookViewLineRenderer } from '../lines/useBookViewLineRenderer'
import { applyWordLinkTreatments, createWordLinkTreatments } from '../lines/useWordLinkAnchors'
import { shownAltTocLabels as shownLabels, type AltTocLineLabels } from '../toc/altTocTextLabels'
import { SEIF_LABEL_CLASS, SEIF_LABEL_OWN_LINE_CLASS, seifLabelHtml } from '../lines/seifLabel'
import { escapeHtml } from '@/utils/htmlText'
import { injectBookWordLinkTargets } from '../lines/bookWordLinkTargets'
import type { LineItem, LinesTable } from '../lines/linesTable'
import type { LineDecorations } from '../lines/useBookViewLinesTable'
import type { BookProtection, TocEntry } from '@/webview-host/queries.types'
import { useBookViewTextInteractions } from '../lines/useBookViewTextInteractions'
import BookViewTextOverlays from '../lines/BookViewTextOverlays.vue'
import { bookPageLayoutStore } from './bookPageLayoutStore'
import { standsAsBlock } from '../lines/lineStandsAsBlock'
import { bookPageSections, columnSpanAttribute, createBookPageDecorator, wrapOpeningWord } from './pagesTextLayout'
import { usePagesBookmarkPoint } from './usePagesBookmarkPoint'
import '../lines/bookTextDecorations.css'
import type { ScrollToLineOptions } from '../lines/useBookViewLinesNavigation'
import type { Note } from '../lines/useBookViewNotes'
import type { TocPersistState } from '../bookViewTypes'

const props = defineProps<{
  /** The side panel's state (open, TOC tree), saved with the place as the lines view does. */
  tocPersistState?: () => TocPersistState
  /** The side panel is open: saved as soon as it opens or closes. */
  tocVisible?: boolean
  /** The book's lines (ids and count): a line id found by a jump is turned into its index here. */
  lines: LinesTable
  activeVersionId: number | null
  bookIsCommentary?: boolean
  bookHasTeamim?: boolean
  /** Where to open: a requested line, else the saved place. */
  initialLineIndex?: number
  initialScrollIndex?: number
  /** The in-book search: its query, and the match the search bar is on. */
  searchQuery?: string
  /** The words a query language matched: marked instead of `searchQuery` (null: `searchQuery` as a substring). */
  searchWords?: readonly string[] | null
  currentMatchLineIndex?: number
  currentMatchOccurrence?: number
  readAloudWord?: ReadAloudWordMark | null
  /** The zoom follows the window (null = the book's own zoom), the paper, and how the pages are arranged. */
  fit?: PagedFit | null
  paper?: string
  scrollMode?: PagedScrollMode
  spread?: PagedSpreadMode
  /** The lines table's text source (a selection's lines, copies and exports read through them). */
  ensureLines: (start: number, end: number) => Promise<void>
  readLines: (start: number, end: number) => Promise<LineItem[]>
  bookProtection?: BookProtection | null
  noteToolArmed?: boolean
  /** The exact text a link opened: landed on, and lit briefly. */
  openPassage?: LinkPassage
  searchHighlightLineIndex?: number
  searchHighlightTerms?: string[]
  getActiveTocEntry?: (lineIndex: number) => TocEntry | null
  getTocPath?: (entry: TocEntry) => string
  /** The headings (the TOC's lines, in order), null until the TOC is in: two columns can set them across both. */
  headingLines?: readonly number[] | null
  /** The alt-TOC labels by line (the lines view's): drawn in the text as it draws them. */
  altTocLabelMap?: Map<number, AltTocLineLabels>
  /** The alt TOCs' full paths at a line (the page header). */
  getAltTocPaths?: (lineIndex: number) => string[]
}>()

const emit = defineEmits<{
  /** The top line changed (the lines view's `scrolled`: the TOC, the commentary and the breadcrumb follow it). */
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  /** The page at the top and the page count (the toolbar's page box). */
  pageInfo: [info: { page: number; total: number; laidOut: number }]
  'ctrl-f': []
  createBookmark: []
  showCommentator: [lineId: number, commentaryBookId: number]
  showAllCommentaries: [lineId: number]
  openLink: [bookId: number, lineIndex: number | undefined, title: string]
  'update:noteToolArmed': [armed: boolean]
}>()

const settingsStore = useSettingsStore()
const hostWindow = useHostWindow()
const bookViewStore = useBookViewStore()
const tabStore = useTabStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!

const cleanTextFlags = computed(() => cleanTextFlagsFor(bookViewStore.getCleanOptions(tabId, bookId), !!props.bookIsCommentary))
/** The text's size at 100 %: the lines view's font size; the zoom scales the pages, nothing is laid out again. */
const fontPx = computed(() => (bookViewStore.getBookFont(tabId, bookId).fontSize / 100) * 15)
/** On the Pages view and on each thumbnail drawing (a thumbnail is drawn in the side panel): the page text's size, font and rules. */
const pageScope = computed(() => ({
  'data-book-pages': '',
  'data-teamim': props.bookHasTeamim ? 'true' : 'false',
  'data-two-columns': textLayout.value.twoColumns ? 'true' : 'false',
  'data-center-last': textLayout.value.centerLastLine ? 'true' : 'false',
  'data-opening-word': textLayout.value.openingWord ? 'true' : 'false',
  class: 'book-text',
  style: `font-size: ${fontPx.value}px`,
}))
/** The book's zoom (shared with the lines view); a fit sets its own, kept here only (the lines keep their size). */
const bookZoom = computed(() => bookViewStore.getLinesZoom(tabId, bookId))
const fitZoom = ref<number | null>(null)
const zoom = computed({
  get: () => (props.fit && fitZoom.value != null ? fitZoom.value : bookZoom.value),
  // Ctrl+wheel, a trackpad pinch, Ctrl +/-: the book's zoom (a fit then turns off - BookViewPage's watch).
  set: (value: number) => bookViewStore.setLinesZoom(tabId, bookId, value),
})
watch(() => props.fit, (fit) => { if (!fit) fitZoom.value = null })

// ── What is drawn on the lines: kept for the lines of the latest windows only (a bounded cache, oldest dropped) ──
const treatments = createWordLinkTreatments(injectBookWordLinkTargets())
/** Lines whose decorations are kept: a few windows' worth, never the whole book. */
const KEPT_LINES = 6000
interface PageLineDecorations { anchors: WordLinkAnchor[]; notes: LineNote[]; userNotes: UserNoteRow[]; userHighlights: UserHighlightRow[] }
const decorationsByLine = new Map<number, PageLineDecorations>()
function keepWindow(window: Awaited<ReturnType<typeof getBookLineWindow>>, notes: readonly LineNote[]) {
  const fresh = new Map<number, PageLineDecorations>()
  for (const row of window.rows) fresh.set(row.id, { anchors: [], notes: [], userNotes: [], userHighlights: [] })
  for (const a of window.anchors) fresh.get(a.lineId)?.anchors.push(a)
  for (const n of notes) fresh.get(n.lineId)?.notes.push(n)
  for (const n of window.userNotes) fresh.get(n.lineId)?.userNotes.push(n)
  for (const h of window.userHighlights) fresh.get(h.lineId)?.userHighlights.push(h)
  for (const [id, entry] of fresh) {
    decorationsByLine.delete(id)
    decorationsByLine.set(id, entry)
  }
  const dropped: number[] = []
  for (const id of decorationsByLine.keys()) {
    if (decorationsByLine.size - dropped.length <= KEPT_LINES) break
    dropped.push(id)
  }
  for (const id of dropped) decorationsByLine.delete(id)
  if (dropped.length) interactions.forgetLines(dropped)
}
const lineDecorations: LineDecorations = {
  anchorsFor: (lineId) => decorationsByLine.get(lineId)?.anchors ?? [],
  notesFor: (lineId) => decorationsByLine.get(lineId)?.notes ?? [],
  hasUserAnnotations: (lineId) => decorationsByLine.has(lineId),
  userNotesFor: (lineId) => decorationsByLine.get(lineId)?.userNotes ?? [],
  userHighlightsFor: (lineId) => decorationsByLine.get(lineId)?.userHighlights ?? [],
  userNoteById: (noteId) => {
    for (const entry of decorationsByLine.values()) for (const note of entry.userNotes) if (note.id === noteId) return note
    return undefined
  },
}

// ── Reading on the pages: the lines view's own select / copy / highlight / note / tooltip / menu wiring ──
const host = ref<InstanceType<typeof PagedViewHost> | null>(null)
/** The pages' scrolling element: there once the Pages view opened (its scroller is made at the reading position). */
const pagesElement = computed(() => host.value?.hostElement() ?? null)
/** Bumped by a highlight or note edit: the pages are drawn again from fresh HTML, the layout kept (same document key). */
const annotationsRevision = ref(0)
const bookTitle = paneNavigation.activeTab.title
const interactions = useBookViewTextInteractions({
  bookId,
  bookTitle,
  container: pagesElement,
  lines: () => props.lines,
  lineDecorations,
  ensureLines: (start, end) => props.ensureLines(start, end),
  readLines: (start, end) => props.readLines(start, end),
  renderedLineContent: (raw, lineIndex, lineId) => lineContent(raw, lineIndex, lineId),
  seifLabel: (lineIndex, contentAt) => shownLabels(props.altTocLabelMap, lineIndex, 'seifim', contentAt),
  selectionKey: () => `${props.activeVersionId ?? 0}:${props.lines.length}`,
  activeVersionId: () => props.activeVersionId,
  cleanTextFlags: () => cleanTextFlags.value,
  isCommentary: () => !!props.bookIsCommentary,
  protection: () => props.bookProtection ?? null,
  noteToolArmed: () => !!props.noteToolArmed,
  setNoteToolArmed: (armed) => emit('update:noteToolArmed', armed),
  searchHighlightLineIndex: () => props.searchHighlightLineIndex,
  searchHighlightTerms: () => props.searchHighlightTerms,
  getActiveTocEntry: props.getActiveTocEntry,
  getTocPath: props.getTocPath,
  currentTocPath: () => tabStore.activeTab.tocPath,
  onCtrlF: () => emit('ctrl-f'),
  onCreateBookmark: () => emit('createBookmark'),
  onShowCommentator: (lineId, commentaryBookId) => emit('showCommentator', lineId, commentaryBookId),
  onShowAllCommentaries: (lineId) => emit('showAllCommentaries', lineId),
  onOpenLink: (bookId, lineIndex, title) => emit('openLink', bookId, lineIndex, title),
  onAnnotationsChanged: () => { annotationsRevision.value++ },
})

const { lineContent, forgetLines, withOpenPassage } = useBookViewLineRenderer(settingsStore, cleanTextFlags, () => ({
  activeVersionId: props.activeVersionId,
  getHighlightsForLine: interactions.getHighlightsForLine,
  getNotesForLine: interactions.getNotesForLine,
  getWordLinkAnchorsForLine: interactions.getWordLinkAnchorsForLine,
  getLineNotesForLine: interactions.getLineNotesForLine,
}))

/** Lines per request (the lines view's own largest window). */
const MAX_PER_CALL = 2000

/** Paragraph view (the lines layout setting): lines run on in paragraphs, on the pages too. */
const isParagraphView = computed(() => settingsStore.linesLayout === 'flow')

/** The headings: a page never ends with one - it moves to the next page with the text under it (the engine's keep-with-next). */
const headingSet = computed(() => new Set(props.headingLines ?? []))
/** How the pages set the text (the page layout dropdown). */
const textLayout = computed(() => settingsStore.pagesTextLayout)
// one per layout: it keeps the measuring pass's decisions for the pages drawn after it
const pageDecorator = computed(() => createBookPageDecorator(layoutKey.value, textLayout.value.openingWord, props.getAltTocPaths))

/** A line's alt-TOC labels of one type, as the lines view shows them. */
function shownAltTocLabels(index: number, type: keyof AltTocLineLabels): string | undefined {
  return shownLabels(props.altTocLabelMap, index, type, (i) => props.lines.contentAt(i))
}
const attributeText = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

async function renderLines(first: number, count: number) {
  const blocks: { index: number; html: string }[] = []
  const hostDocument = pagesElement.value?.ownerDocument ?? hostWindow.document
  // the opening word marks a paragraph's first line: in paragraph view the line before tells (a line that runs on after a
  // line that runs on continues its paragraph), so the first request starts a line early
  const needsLineBefore = textLayout.value.openingWord && isParagraphView.value && first > 0
  let previousRunsOn = false
  for (let at = needsLineBefore ? first - 1 : first; at < first + count; at += MAX_PER_CALL) {
    const [window] = await Promise.all([
      getBookLineWindow(bookId, Math.min(MAX_PER_CALL, first + count - at), at, props.activeVersionId ?? 0, true),
      treatments(bookId),
    ])
    if (window.notes instanceof Error) throw window.notes
    await applyWordLinkTreatments(window.anchors, treatments)
    keepWindow(window, window.notes)
    // These lines' own text: the table may not hold it yet, and a number the text prints must be seen.
    const drawnContents = new Map(window.rows.map(row => [row.lineIndex, row.content]))
    // The two lines beside the window, read when a seif stands at its edge.
    const firstRow = window.rows[0]?.lineIndex, lastRow = window.rows[window.rows.length - 1]?.lineIndex
    for (const [edge, beside] of [[firstRow, (firstRow ?? 0) - 1], [lastRow, (lastRow ?? 0) + 1]] as const) {
      if (edge == null || !props.altTocLabelMap?.get(edge)?.seifim || beside < 0 || beside >= props.lines.length) continue
      if (props.lines.contentAt(beside) != null) continue
      for (const line of await props.readLines(beside, beside + 1)) if (line.content != null) drawnContents.set(line.lineIndex, line.content)
    }
    const contentNear = (i: number) => drawnContents.get(i) ?? props.lines.contentAt(i)
    for (const row of window.rows) {
      // a heading (a TOC line) stands as a block even without heading markup: kept with the next line, never an opening word
      const isBlock = standsAsBlock(row.content) || headingSet.value.has(row.lineIndex)
      const runsOn = isParagraphView.value && !isBlock
      const startsParagraph = !isBlock && !(runsOn && previousRunsOn)
      previousRunsOn = runsOn
      if (row.lineIndex < first) continue                                    // the line before, read for the paragraph only
      let content = lineContent(row.content, row.lineIndex, row.id)
      if (textLayout.value.openingWord && startsParagraph) content = wrapOpeningWord(content, hostDocument)
      // after the opening word, which is found inside one text node: a passage may start or end inside it
      if (props.openPassage && props.activeVersionId == null) content = withOpenPassage(content, row.content, row.lineIndex, props.openPassage)
      // Paragraph view: a line that runs on is an inline block (the paging engine flows a run of them as one paragraph); the
      // space after it parts it from the next line, outside the line's own text
      const keepNext = (headingSet.value.has(row.lineIndex) ? ' data-keep-next' : '') + columnSpanAttribute(textLayout.value, row.content)
      // a label before a line that starts a block, or a paragraph's first line, stands on a line of its own; inside running text it is inline
      const startsBlock = !runsOn || startsParagraph
      const breakLabel = startsBlock ? shownAltTocLabels(row.lineIndex, 'breaks') : undefined
      const inlineLabel = !startsBlock ? shownAltTocLabels(row.lineIndex, 'inlines') : undefined
      const labelAttribute = (breakLabel ?? inlineLabel) ? ` data-alt-toc="${attributeText((breakLabel ?? inlineLabel)!)}"` : ''
      // the seif it opens: real text beside the line, not in it (seifLabel.ts)
      const seif = shownLabels(props.altTocLabelMap, row.lineIndex, 'seifim', contentNear)
      blocks.push({
        index: row.lineIndex,
        html: runsOn
          ? `<span class="book-page-line" data-index="${row.lineIndex}" data-paged-inline="reading-column-line book-page-line">${seif ? `<span class="${SEIF_LABEL_CLASS}${startsParagraph ? ` ${SEIF_LABEL_OWN_LINE_CLASS}` : ''}"><b>${escapeHtml(seif)}</b> </span>` : ''}<span class="line"${labelAttribute}>${content}</span> </span>`
          : `<div class="reading-column-line book-page-line" data-index="${row.lineIndex}"${keepNext}>${seifLabelHtml(seif)}<div class="line"${labelAttribute}>${content}</div></div>`,
      })
    }
    // the pages keep the HTML they measured: the renderer's own cache would only grow with every page read
    forgetLines(window.rows.map(row => row.id))
  }
  return blocks
}

async function openSource(): Promise<PagedDocumentSource> {
  return {
    knownBlockCount: () => props.lines.length,
    isIndexComplete: () => true,
    scan: async () => props.lines.length,
    stylesheet: '',
    isRightToLeft: true,
    sections: bookPageSections(textLayout.value),
    // No per-line weights (the book's whole char-count list is not read): every line weighs the average.
    weights: new Int32Array(0),
    renderBlocks: renderLines,
    markForDisplay: (_block, html) => !props.searchQuery?.trim() ? html
      : props.searchWords ? highlightSearchWords(html, props.searchWords) : highlightSearchPhrase(html, props.searchQuery),
  }
}

/** Anything that changes the text or where lines break lays the book out again (a new view). */
const layoutKey = computed(() => `${bookId}|${props.activeVersionId ?? 0}|${cleanTextFlags.value}|${settingsStore.censorCacheKey}|${fontPx.value}|${props.bookHasTeamim ? 1 : 0}|${isParagraphView.value ? 'p' : 'l'}|${textLayoutKey.value}`)
/** The text layout's part of the layout key: what changes where lines and pages break (a centred last line does not). */
/** Bump when the pages' text rules change (spacing, kept paragraphs, levelling): page indexes saved under older rules are not used. */
const PAGES_TEXT_RULES_VERSION = 8
const textLayoutKey = computed(() => {
  const layout = textLayout.value
  const columns = !layout.twoColumns ? 1 : layout.headingsSpan ? 'h2' : 2
  // the alt-TOC labels add lines before some blocks: a map that arrives after the first layout lays the pages out again
  return `${columns}${layout.openingWord ? 'w' : ''}m${layout.margins}v${PAGES_TEXT_RULES_VERSION}h${props.headingLines?.length ?? 0}a${props.altTocLabelMap?.size ?? 0}`
})
/** The pages wait for the TOC (laid out once, with the headings: kept with the text under them, across two columns). */
const isReadyToLayOut = computed(() => props.headingLines != null)
/** The page index saved per layout key: a reopened book shows its page count and jumps at once. */
// The line count too: a library update that changes the book drops its old index.
// Two columns too: the measuring pass only finds page starts; levelling the column ends is done on each drawn page.
const layoutStore = computed(() => bookPageLayoutStore(`${layoutKey.value}|${props.lines.length}`))

const highlight = computed(() => props.searchQuery?.trim() ? { query: props.searchQuery, words: props.searchWords ?? null } : null)
const currentMatch = computed(() => props.currentMatchLineIndex != null && highlight.value
  ? { block: props.currentMatchLineIndex, occurrence: props.currentMatchOccurrence ?? 0 }
  : null)

// ── The reading position ──
const startLine = props.initialLineIndex ?? props.initialScrollIndex ?? 0
let topLine = startLine
function onTopBlock(line: number, byJump = false) {
  topLine = line
  // a jump (search step, TOC) is not a reader scroll: the search keeps stepping from its match
  emit('scrolled', line, line, !byJump)
}

/** Saves the top line as the tab's place and the book's last read place, keeping everything else the lines view saved. */
function savePos(): Promise<void> | undefined {
  const saved = peekBookViewState(tabId, bookId)
  const position = { scrollIndex: topLine, scrollOffset: 0 }
  const fontOverrides = bookViewStore.ownBookFont(tabId, bookId)
  const toc = props.tocPersistState?.() ?? saved?.toc
  tabStore.setBookViewState(tabId, bookId, { ...saved, ...position, zoom: bookZoom.value, fontOverrides, toc, pagesView: true })
  return tabStore.setLastReadPos(bookId, { ...saved, ...position, zoom: bookZoom.value, fontOverrides, toc, pagesView: true })
}
// The side panel opened or closed: saved now (no scroll may follow before a tab switch).
watch(() => props.tocVisible, () => { void savePos() })
// The book's own font choices are saved when they change (the font dropdown is no scroll).
watchDebounced(() => bookViewStore.ownBookFont(tabId, bookId), () => { void savePos() }, { debounce: 300 })
const unregisterHostFlush = registerPositionCapture(() => savePos(), tabId)
onBeforeUnmount(() => {
  unregisterHostFlush()
  if (tabStore.isOpenTab(tabId)) void savePos()
})

// Ctrl+wheel and a trackpad pinch (Ctrl +/- is the book view's own shortcut). Whole pages go lower than the text views.
useZoomHandler({ zoom, target: pagesElement, keyboard: false, min: PAGES_ZOOM_MIN })

const bookmarkPoint = usePagesBookmarkPoint({
  container: () => pagesElement.value,
  jumpToLine: (lineIndex) => host.value?.jumpToBlock(lineIndex),
  revealRect: (rect) => host.value?.revealRect(rect),
})

let stopPassageFlash: (() => void) | null = null
onBeforeUnmount(() => stopPassageFlash?.())
// A link's exact text: its line opens at the top of the view, then the text itself, lit briefly, once its page is drawn.
if (props.openPassage && props.initialLineIndex === props.openPassage.index && claimPassageLanding(props.openPassage)) {
  const { index } = props.openPassage
  const stop = watch(pagesElement, (element) => {
    if (!element) return
    stop()
    void bookmarkPoint.scrollToLinkPassage(index).then(() => { stopPassageFlash = flashPassage(element) })
  }, { flush: 'post' })
}

function lineIndexOfId(lineId: number, lineIndex?: number): number | undefined {
  return lineIndex ?? props.lines.indexOfId(lineId)
}

defineExpose({
  /** The page box and the thumbnails. */
  goToPage: (page: number) => host.value?.goToPage(page),
  thumbnailSource: () => host.value?.thumbnailSource(),
  /** The lines view's navigation calls, answered by the pages: the TOC, search, links, bookmarks and notes use them. */
  // a search step names its occurrence: the match is shown with its mark centred (the current mark follows the props)
  scrollToLine: (lineIndex: number, options?: ScrollToLineOptions) => options?.occurrence != null
    ? host.value?.revealCurrentMatch(lineIndex)
    : host.value?.jumpToBlock(lineIndex),
  scrollToLineId: (lineId: number, lineIndex?: number, _options?: ScrollToLineOptions) => {
    const index = lineIndexOfId(lineId, lineIndex)
    if (index != null) void host.value?.jumpToBlock(index)
  },
  /** A bookmark or a note from the side bar: its line at the top (the exact letter is not marked on the pages yet). */
  /** A bookmark or a note from the side bar: its exact word at the top, a bookmarked selection selected again. */
  scrollToBookmarkPoint: (lineId: number, lineIndex: number, letterOffset = 0, selectionLetterCount = 0) =>
    bookmarkPoint.scrollToBookmarkPoint(lineIndexOfId(lineId) ?? lineIndex, letterOffset, selectionLetterCount),
  scrollToNoteRange: async (lineId: number, startOffset = 0, endOffset = 0) => {
    const index = lineIndexOfId(lineId)
    if (index != null) await bookmarkPoint.scrollToNoteRange(index, startOffset, endOffset)
  },
  /** Where a new bookmark points: the selection, else the first word at the top of the view. */
  readBookmarkPoint: bookmarkPoint.readBookmarkPoint,
  readCurrentPosition: () => ({ lineIndex: topLine, fullLineIndex: topLine }),
  captureScrollPos: () => ({ scrollIndex: topLine, scrollOffset: 0 }),
  focusScroller: () => host.value?.hostElement()?.focus({ preventScroll: true }),
  scrollerElement: () => host.value?.hostElement() ?? null,
  /** The pages fetch their own windows: no lines-table text needs to stay for them. */
  /** The selection's lines keep their text (copy and annotations read it); the pages fetch their own windows. */
  retainedLineRanges: (): ReadonlyArray<readonly [number, number]> => {
    const ranges: (readonly [number, number])[] = []
    for (const index of interactions.pinnedRowIndexes.value) ranges.push([index, index + 1])
    const selection = interactions.selectedRowIndexRange()
    if (selection) ranges.push([selection.firstRowIndex, selection.lastRowIndex + 1])
    return ranges
  },
  onLinesTextEvicted: (_lineIds: number[]) => {},
  editNote: async (note: Note) => {
    const index = lineIndexOfId(note.lineId)
    if (index != null) await bookmarkPoint.scrollToNoteRange(index, note.startOffset, note.endOffset)
    interactions.openNoteEditor(note)
  },
  deleteNote: interactions.deleteNoteFromList,
  pasteAllIntoWord: interactions.pasteAllIntoWord,
  scrollerApi: () => null,
})
</script>

<template>
  <div class="book-view-pages-root book-text" :class="{ 'note-tool-armed': noteToolArmed }">
  <BookViewTextOverlays
    :interactions="interactions"
    :container="pagesElement"
    :book-id="bookId"
    :book-title="bookTitle"
    :note-tool-armed="noteToolArmed"
  />
  <PagedViewHost
    v-if="isReadyToLayOut"
    :key="`${layoutKey}#${annotationsRevision}`"
    ref="host"
    class="book-view-pages"
    :scope-attributes="pageScope"
    :decorate="pageDecorator"
    :level-column-ends="textLayout.twoColumns"
    :open-source="openSource"
    :layout-store="layoutStore"
    :zoom="zoom"
    :fit="fit"
    :paper="paper"
    :flat="settingsStore.bookFlatPages"
    :scroll-mode="scrollMode"
    :spread="spread"
    :initial-block="topLine"
    :highlight="highlight"
    :current-match="currentMatch"
    :read-aloud-word="readAloudWord"
    @top-block="onTopBlock"
    @page-info="emit('pageInfo', $event)"
    @zoom-change="(percent: number) => (fitZoom = percent)"
    @click="interactions.onMarkerClick"
    @contextmenu="interactions.contextMenuRef.value?.show($event)"
  />
  </div>
</template>

<style>
/* on the Pages view AND on each thumbnail drawing (scope-attributes): a thumbnail sits in the side panel, outside this view */
[data-book-pages] .book-page-line {
  /* the page's own width is the column: no reading-column padding or max width inside a page */
  padding-inline: 0;
  max-width: none;
}
[data-book-pages][data-teamim='true'] .book-page-line {
  font-family: var(--teamim-text-font);
}
/* two columns end level: every line is one line tall: a larger letter (<big>) or a character from a fallback font (the maqaf) made its line a
   fraction taller, and the column with more of them ended lower; inline text never grows the line (the opening word's box
   is two lines exactly; its notch keeps the line's height: its 1lh / 2lh are counted from it) */
:is([data-book-pages][data-two-columns='true'] .book-page-line .line) :not(.book-opening-word, .book-opening-notch, h1, h2, h3, h4, h5, h6, div, p, table, tbody, thead, tr, td, th, ul, ol, li, center, blockquote, pre, img, hr, dl, dt, dd, section, article, figure, figcaption, caption, header, footer, aside, nav, details, summary) {
  line-height: 0;
}
/* a heading inside the columns (one the TOC does not list) keeps the text's line pitch: its lines and gaps whole lines */
:is([data-book-pages][data-two-columns='true'] .book-page-line .line) :is(h1, h2, h3, h4, h5, h6) {
  line-height: inherit;
  margin-block: 0;
}
/* h1 and h2 are centred across the page, h3 within its column (the line rows justify their text by default) */
[data-book-pages] .book-page-line :is(h1, h2, h3) {
  text-align: center;
  text-align-last: center;
}
/* two columns: h1 and h2 run across both columns, set to the right (a centred title over two columns reads as a banner) */
[data-book-pages][data-two-columns='true'] .book-page-line :is(h1, h2) {
  text-align: start;
  text-align-last: start;
}
/* paragraphs stand apart: half a line after each (a line row, or a paragraph of lines in paragraph view) */
[data-book-pages] :is(div.book-page-line, .paged-paragraph) {
  margin-block-end: 0.5lh;
}
/* a heading (a TOC line) stands apart from the text: half a line above and below - one whole line in all, so the lines of
   a column keep their pitch and two columns still end level */
[data-book-pages] .book-page-line[data-keep-next] {
  margin-block: 0.5lh;
}
/* h1 and h2 stand further apart: a whole line above and below (whole lines, so two columns still end level); h3 and the TOC's
   plain lines keep the half line */
[data-book-pages] .book-page-line[data-keep-next]:has(h1, h2) {
  margin-block: 1lh;
}
/* a paragraph of up to three lines stays whole (the page decorator marks it): cut, its last line would stand alone at the
   head of the next column or page */
[data-book-pages] .is-short-paragraph {
  break-inside: avoid;
}
/* a page's running header: the alt-TOC path in the top margin, centred on the page number's header line, in the
   headers' font, sized with the text, faded like the labels */
.book-page-header {
  text-align: center;
  font-family: var(--header-font);
  font-size: 0.85em;
  line-height: 1;
  transform: translateY(-50%);
  padding-inline: 3em; /* room for the page number at either end of the line */
  box-sizing: border-box;
  font-weight: 600;
  opacity: 0.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* the page number in the headers' font, as the running header beside it */
[data-book-pages] .paged-page-number {
  font-family: var(--header-font);
  font-weight: 600;
}
/* the alt-TOC labels as the lines view draws them (small, bold, faded): on a line of their own before a block, inline in running text */
[data-book-pages] .line[data-alt-toc]::before {
  content: attr(data-alt-toc);
  display: block;
  font-size: 0.85rem;
  font-weight: 600;
  opacity: 0.35;
  padding-block-end: 2px;
}
[data-book-pages] span.line[data-alt-toc]::before {
  display: inline;
  content: attr(data-alt-toc) ' ';
  word-spacing: 0.6em;
}
/* a seif label: the same look, as real text that is selected and copied */
[data-book-pages] .seif-label > b {
  font-size: 0.85rem;
  font-weight: 600;
  opacity: 0.35;
}
[data-book-pages] div.seif-label {
  text-align-last: start;
  padding-block-end: 2px;
  break-after: avoid; /* never at the foot of a page or column without its seif */
}
[data-book-pages] span.seif-label {
  line-height: 0;
  word-spacing: 0.6em;
}
[data-book-pages] span.seif-label-own-line {
  display: block;
  line-height: inherit;
  text-align-last: start;
  break-after: avoid;
}
[data-book-pages] span.seif-label > b {
  word-spacing: normal;
}
/* the page layout dropdown: each paragraph's last line centred (a line row, or a paragraph of lines in paragraph view); a
   paragraph of one line keeps its alignment (the page decorator marks it) */
[data-book-pages][data-center-last='true'] .book-page-line:not(.is-one-line) {
  text-align-last: center;
}
/* the opening word: bold and larger, inline in the paragraph's first row (no box of its own, so it never leaves its row). It adds
   no height to the row (line-height 0) and sits on the row's own baseline, as the Talmud Bavli daf sets it. The line
   under it starts after the notch: an empty float two rows tall whose shape starts at the second row (shape-outside), as wide
   as the word and the space after it (set by the page decorator) */
[data-book-pages][data-opening-word='true'] .book-opening-word > span:not(.book-opening-notch) {
  font-weight: bold;
  font-size: 1.3em;
  line-height: 0;
}
/* the notch counts rows in the line's own row height, fixed in px on the line (a registered length): an element around the
   word (a <b>) has line-height 0 in two columns, and the notch's own lh would follow it to 0 */
@property --book-row-height {
  syntax: '<length>';
  inherits: true;
  initial-value: 0px;
}
[data-book-pages] .book-page-line .line {
  --book-row-height: 1lh;
}
[data-book-pages][data-opening-word='true'] .book-opening-notch {
  float: inline-start;
  width: 0;
  height: calc(2 * var(--book-row-height));
  /* 1px into the second row: exactly at the row's end, a fractional row height (levelled columns) rounded the shape into
     the first row, and the opening word moved off the margin */
  shape-outside: inset(calc(var(--book-row-height) + 1px) 0 0 0);
  user-select: none;
  pointer-events: none;
}
[data-book-pages][data-opening-word='true'] .book-opening-word.is-single-line > .book-opening-notch {
  display: none;
}
/* the opening word only on a paragraph of two lines or more; with the centred last line, of three or more (the page decorator
   marks the paragraph's line count) */
[data-book-pages][data-opening-word='true'] .is-one-line .book-opening-word > span:not(.book-opening-notch),
[data-book-pages][data-opening-word='true'][data-center-last='true'] .is-two-lines .book-opening-word > span:not(.book-opening-notch) {
  font-weight: inherit;
  font-size: inherit;
  line-height: inherit;
  vertical-align: baseline;
}
[data-book-pages][data-opening-word='true'] .is-one-line .book-opening-word > .book-opening-notch,
[data-book-pages][data-opening-word='true'][data-center-last='true'] .is-two-lines .book-opening-word > .book-opening-notch {
  display: none;
}
</style>

<style scoped>
.book-view-pages-root {
  height: 100%;
  position: relative;
  /* a column: the Pages view takes the height left, so IT scrolls (a plain block let it grow to all pages' height) */
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.book-view-pages-root > .book-view-pages {
  flex: 1 1 auto;
  min-height: 0;
}
</style>
