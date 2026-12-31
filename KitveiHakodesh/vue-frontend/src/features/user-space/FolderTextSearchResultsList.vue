<script setup lang="ts">
import { computed, onBeforeUnmount, onScopeDispose, ref, shallowRef, watch } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import SearchResultsScroller from '@/features/full-text-search/SearchResultsScroller.vue'
import { buildSelectedResultsHtml, resultReference } from '@/features/full-text-search/fullTextSearchResultsCopy'
import { censorDivineNames } from '@/utils/censorDivineNames'
import { teamimFontStyle } from '@/utils/teamimFont'
import SearchResultRow from '@/features/full-text-search/SearchResultRow.vue'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import FullTextSearchSnippet, { shownSnippetHtml } from '@/features/full-text-search/FullTextSearchSnippet.vue'
import { highlightFastDocViewSearchMatches } from '@/features/fast-doc-view/fastDocViewSearchHighlight'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import { logError } from '@/utils/errorLog'
import { showToast } from '@/composables/useToast'
import { openFileInDefaultApp } from '@/webview-host/bridge'
import type { FolderSearchResults } from './folderSearchResults'
import PdfHitCropView from './PdfHitCropView.vue'
import { IconDismiss24Regular, IconDocumentHeader24Regular, IconEye24Regular, IconTextT24Regular, IconImage24Regular, IconWindowArrowUp24Regular } from '@iconify-prerendered/vue-fluent'
import PdfPagePreviewDialog from './PdfPagePreviewDialog.vue'
import PdfPageTopTip from './PdfPageTopTip.vue'
import { createTocPaths } from './pdfTocPaths'
import { useFolderFilePreview } from './useFolderFilePreview'
import FullTextSearchResultPreview from '@/features/full-text-search/FullTextSearchResultPreview.vue'
import { useI18n } from 'vue-i18n'
import FullTextSearchBookInfo from '@/features/full-text-search/FullTextSearchBookInfo.vue'
import { bookLibraryOf, bookTitleOf, tocPathOf } from '@/features/full-text-search/fullTextSearchReferences'
import { ensureSnippets, snippetHtmlOf } from '@/features/full-text-search/fullTextSearchSnippets'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'
import { sourceBookOf } from '@/features/full-text-search/noteIds'
import { useFullTextSearchPreview } from '@/features/full-text-search/useFullTextSearchPreview'
import { bookCategoryPath } from '@/stores/bookSummaries'

/**
 * The folder search's results, drawn like the library search's list (FullTextSearchResultsList): a windowed
 * list (only the rows on screen exist) with ONE ROW PER HIT - every hit paragraph and note of every file,
 * each with its file as the header and the text around the hit as a justified snippet. A catalog folder's hit (`bookHitOf`) is
 * drawn from the library search's own parts: its book and TOC path, its line's snippet, its preview.
 *
 * The rows are not objects: the hits are packed chunks (folderSearchResults.ts) and a row's text is decoded from its chunk
 * when the scroller asks for the window (`ensureRows`), together with the chunks the reader is scrolling toward.
 */
const props = defineProps<{
  results: FolderSearchResults
  /** Bumped when `results` grows in place. */
  version: number
  /** Bumped when the rows are REBUILT (a new search, a restore, a filter change): the highlight and the scroller start over. */
  generation: number
  /** The generation whose rows took the shown ones' place (a restored search brought up to date): the list stays where the reader is. */
  placeKeptIn?: number
  query: string
  zoom?: number
  isSearching?: boolean
  /** The row to open the scroller at (a restored tab's saved place). */
  initialIndex?: number
  initialOffsetPx?: number
}>()
const emit = defineEmits<{
  open: [path: string, blockIndex: number, isNote: boolean, isPdfPage: boolean, openInNewTab: boolean]
  saveScroll: [pos: { scrollIndex: number; scrollOffset: number }]
  /** A catalog book's hit was opened. */
  openBook: [hit: FullTextSearchResult, openInNewTab: boolean]
  /** The reader asks for the search again, from a row whose file (`path`) changed since. */
  searchAgain: [path: string]
}>()

/** Chunks decoded ahead of the window, in the direction the reader scrolls (the next window then mounts at once). */
const CHUNKS_AHEAD = 2
/** Rows past the window whose snippets (an indexed search's pending hits) are asked for with it, in the scroll direction. */
const SNIPPET_ROWS_AHEAD = 40

const settingsStore = useSettingsStore()
const i18n = useI18n()
const shell = ref<InstanceType<typeof SearchResultsScroller> | null>(null)

const rowCount = computed(() => { void props.version; return props.results.rowCount })
/** Bumped when pending rows' snippets arrive: the rows on screen draw them. */
const snippetsVersion = ref(0)

/** Where the scroller is created: the saved row once, then the top. */
const TOP = { index: 0, offsetPx: 0 }
const scrollerStart = shallowRef(props.initialIndex == null ? TOP : { index: props.initialIndex, offsetPx: props.initialOffsetPx ?? 0 })
function onScrollerOpened() {
  scrollerStart.value = TOP
}
// before the rebuilt list is drawn: the scroller still shows the old rows
watch(() => props.generation, (generation) => {
  const place = generation === props.placeKeptIn ? captureScrollPos() : null
  if (place) scrollerStart.value = { index: place.scrollIndex, offsetPx: place.scrollOffset }
})

// Torat Emet files and folders show their Hebrew names (Core LocalPathDisplay), as everywhere else; display only.
const pathDisplay = useLocalPathDisplayStore()
const askedPaths = new Set<string>()
function askNames(first: number, last: number) {
  const names: { path: string; isFolder: boolean }[] = []
  for (let row = first; row <= last; row++) {
    if (props.results.bookHitOf(row)) continue
    const path = props.results.pathOf(row)
    if (askedPaths.has(path)) continue
    askedPaths.add(path)
    names.push({ path, isFolder: false })
    const folder = folderOf(path)
    if (!askedPaths.has(folder)) {
      askedPaths.add(folder)
      names.push({ path: folder, isFolder: true })
    }
  }
  if (names.length) void pathDisplay.request(names)
}

let lastStart = 0
/** This list's TOC paths (cleared with its rows). */
const toc = createTocPaths()
/** The catalog hits among `[start, end)`. */
function bookHits(start: number, end: number): FullTextSearchResult[] {
  const hits: FullTextSearchResult[] = []
  for (let row = Math.max(0, start); row < Math.min(end, rowCount.value); row++) {
    const hit = props.results.bookHitOf(row)
    if (hit) hits.push(hit)
  }
  return hits
}
/**
 * The scroller asks for rows before it shows them (the library list's model): the chunks they touch are decoded now, so the
 * rows mount with their text, and the chunks ahead in the scroll direction are decoded with them.
 */
async function ensureRows(start: number, end: number): Promise<void> {
  const last = Math.min(end, rowCount.value) - 1
  if (last < start) return
  const forward = start >= lastStart
  props.results.prepare(start, last + 1, CHUNKS_AHEAD, forward ? 1 : -1)
  lastStart = start
  askNames(start, last)
  // a DT search's hits: their pages come one by one, nothing waits on them
  props.results.wantPages(start, last + 1, onDtPage)
  // an indexed search's rows come without their text: the window's first (the rows mount with them), then the next rows'.
  // FAST: a PDF row shown as its page strip needs no snippet - its place (page + the index's matched word positions) is enough,
  // the service boxes those words as it draws. A PDF snippet costs the page's text (~0.1 s a page, under the same PDFium lock
  // the strips draw under), so it is read only for a row switched to its text (the T button), opened, or without a place
  const stripOnly = (row: number) => isPdfRow(row) && !showsText(row) && !props.results.pdfPlaceMissing(row)
  // their places (no text), with the window's other rows' snippets
  const pages = props.results.loadPdfPlaces(start, last + 1, stripOnly)
    .catch((e) => { logError('folder search: pages of the PDF rows shown', e); return false })
  const books = bookHits(start, last + 1)
  const bookLines = books.length ? ensureSnippets(books).catch((e) => logError('folder search: the lines of the catalog rows shown', e)) : undefined
  try {
    const [gotPages, gotSnippets] = await Promise.all([pages, props.results.loadSnippets(start, last + 1, stripOnly), bookLines])
    if (gotPages || gotSnippets) snippetsVersion.value++
    askTocPaths(start, last + 1)
    // rows the index had no place for (their line is gone) need their snippet after all
    if (gotPages && (await props.results.loadSnippets(start, last + 1, stripOnly))) snippetsVersion.value++
  } catch (e) {
    logError('folder search: snippets of the rows shown', e)
  }
  const ahead = forward ? [last + 1, last + 1 + SNIPPET_ROWS_AHEAD] : [Math.max(0, start - SNIPPET_ROWS_AHEAD), start]
  const nextBooks = bookHits(ahead[0]!, ahead[1]!)
  if (nextBooks.length) ensureSnippets(nextBooks, { lookahead: true }).catch(() => { /* asked again when they are shown */ })
  void props.results.loadPdfPlaces(ahead[0]!, ahead[1]!, stripOnly)
    .then(async (gotPlaces) => (await props.results.loadSnippets(ahead[0]!, ahead[1]!, stripOnly)) || gotPlaces)
    .then((got) => { if (got) snippetsVersion.value++ })
    .catch((e) => logError('folder search: snippets of the next rows', e))
}

/** A DT hit's page came: its row draws it, and its header asks for the TOC over it. */
function onDtPage(global: number) {
  snippetsVersion.value++
  for (let row = lastStart; row < rowCount.value && row < lastStart + 100; row++) {
    if (props.results.globalRow(row) === global) { askTocPaths(row, row + 1); return }
  }
}

/** The TOC paths of the rows among `[start, end)` - the window on screen only, never the rows ahead - whose places are known: a
 *  PDF row's page (read from the file itself), an indexed file's block (the folder index serves those; the no-index scan's rows
 *  have none). Their headers show them; nothing waits on them. */
function askTocPaths(start: number, end: number) {
  const pages: { path: string; page: number }[] = []
  const blocks: { path: string; block: number }[] = []
  for (let row = start; row < Math.min(end, rowCount.value); row++) {
    if (props.results.isFileChanged(row)) continue   // its place was one in the file as it was
    const at = props.results.blockOf(row)
    if (isPdfRow(row)) { if (at > 0) pages.push({ path: props.results.pathOf(row), page: at }) }
    else if (props.results.isIndexed(row) && !props.results.isPending(row) && at >= 0) blocks.push({ path: props.results.pathOf(row), block: at })
  }
  toc.requestTocPaths(pages)
  toc.requestBlockTocPaths(blocks)
}
/** A row's header path: a PDF row's TOC or page number (pdfHeaderPath), another file's TOC over its block ('' = none). */
function headerPath(index: number): string {
  if (props.results.isFileChanged(index)) return ''
  if (isPdfRow(index)) return pdfHeaderPath(index)
  const block = props.results.blockOf(index)
  return !props.results.isIndexed(index) || props.results.isPending(index) || block < 0 ? '' : toc.blockTocPathOf(props.results.pathOf(index), block) ?? ''
}

/** The eye button of a non-PDF row: the library's live preview over the file's blocks, around the hit's. */
const filePreview = useFolderFilePreview()
const bookPreview = useFullTextSearchPreview()
const renderBookHtml = (html: string) => censorDivineNames(html, settingsStore.censorOptions)
function toggleBookPreview(index: number, hit: FullTextSearchResult) {
  if (isCollapsed(index)) {
    flipRow(index)
    if (bookPreview.previewOf(hit)) return
  }
  void bookPreview.togglePreview(hit)
}
/** A catalog hit's citation: its book and TOC path. */
function bookReference(hit: FullTextSearchResult): string {
  return resultReference(bookTitleOf(hit), tocPathOf(hit) ?? '')
}
function bookTooltip(hit: FullTextSearchResult): string {
  const library = bookLibraryOf(hit)
  return library ? `${bookReference(hit)}\n${library}` : bookReference(hit)
}
watch(() => props.generation, () => { bookPreview.clearPreviews(); filePreview.clearPreviews(); toc.clear(); pageTop.value = null })
function fileTarget(index: number) {
  // the words a query language matched in this hit (null: a plain word, marked by the typed text)
  const matched = props.results.markedWordsOf(index)
  const words = matched.length ? matched : null
  return {
    key: props.results.globalRow(index),
    path: props.results.pathOf(index),
    block: props.results.blockOf(index),
    indexed: props.results.isIndexed(index),
    hitHtml: hitHtml(index),
    toHtml: (text: string) => censorDivineNames(highlightFastDocViewSearchMatches(escapeHtml(text), props.query, words), settingsStore.censorOptions),
  }
}
function toggleFilePreview(index: number) {
  // a collapsed row (headers only) has no room for the preview: it opens with it
  if (isCollapsed(index)) {
    flipRow(index)
    if (filePreview.previewOf(props.results.globalRow(index))) return
  }
  void filePreview.togglePreview(fileTarget(index)).catch((e) => logError('folder search: the file preview', e))
}
/** Hands the row's file to the computer's default program for its type. */
async function openInDefaultApp(index: number) {
  if (!(await openFileInDefaultApp(props.results.pathOf(index)))) showToast(i18n.t('fastDocView.openInDefaultAppFailed'), { variant: 'error', duration: 6000 })
}
const renderPreviewHtml = (html: string) => html
/** A PDF row's header path: the file's TOC over its page, else its page number (until the TOC is known: the page number). */
function pdfHeaderPath(index: number): string {
  const page = props.results.blockOf(index)
  if (page < 1) return ''
  return toc.tocPathOf(props.results.pathOf(index), page) || i18n.t('userSpace.folderSearchPdfPage', { page })
}

/** A PDF hit (a pending hit is known by its file's extension until its snippet says so). Not one whose file changed: there is no page to show. */
function isPdfRow(index: number): boolean {
  if (props.results.isFileChanged(index)) return false
  return props.results.isPdfPage(index) || (props.results.isPending(index) && /\.pdf$/i.test(props.results.pathOf(index)))
}
/** PDF rows the reader switched to their text (the T button); the others show the page strip. */
const textRows = ref(new Set<number>())
function showsText(index: number): boolean { return textRows.value.has(props.results.globalRow(index)) }
function toggleText(index: number) {
  const global = props.results.globalRow(index)
  const next = new Set(textRows.value)
  if (!next.delete(global)) next.add(global)
  textRows.value = next
  if (next.has(global)) {
    void props.results.loadSnippets(index, index + 1)
      .then((got) => { if (got) snippetsVersion.value++ })
      .catch((e) => logError('folder search: the row switched to its text', e))
  }
}
// rows are rebuilt (a new search, a filter): the switched rows were other hits
watch(() => props.generation, () => { textRows.value = new Set() })

/** Headers only (the bar's toggle) with per-row flips; the flips start over on a new list or a new global choice. */
const flippedRows = ref(new Set<number>())
watch(() => [settingsStore.searchHeadersOnly, props.generation] as const, () => { flippedRows.value = new Set() })
function isCollapsed(index: number): boolean { return settingsStore.searchHeadersOnly !== flippedRows.value.has(props.results.globalRow(index)) }
function flipRow(index: number) {
  const global = props.results.globalRow(index)
  const next = new Set(flippedRows.value)
  if (!next.delete(global)) next.add(global)
  flippedRows.value = next
}

/** A strip its page could not be drawn for (the file moved, locked, unreadable): the row shows its text instead, so its
 *  snippet is read now (strip rows skip theirs). */
function onStripBroken(index: number) {
  if (!props.results.isPending(index)) return
  void props.results.loadSnippets(index, index + 1)
    .then((got) => { if (got) snippetsVersion.value++ })
    .catch((e) => logError('folder search: the text of a row whose page could not be drawn', e))
}

/** The words a PDF row's strip is centred on: the ones the query language marked, else (a plain word) the query's own words. */
function wordsToBox(index: number): string[] {
  const marked = props.results.markedWordsOf(index)
  return marked.length ? marked : queryWords.value
}
/** The query's plain words (the strip's fallback): its operators, outer quotes (a gershayim inside a word stays), wildcards, brackets and field prefixes left out. */
const queryWords = computed(() => props.query
  .replace(/[()[\]{}]/g, ' ')
  .split(/\s+/)
  .map((w) => w.replace(/^[+\-!"']+|["']+$/g, '').replace(/[*?~^].*$/, '').replace(/^[^:]*:/, ''))
  .filter((w) => w && !/^(AND|OR|NOT|&&|\|\|)$/.test(w)))

/** The strips' zoom: the list's zoom and text size, as the text's (1 = the strip as wide as the row). */
const stripScale = computed(() => ((props.zoom ?? 100) / 100) * (settingsStore.fontSize / 100))

/** The PDF row whose page top (its running head) shows in a bubble under its button; null = none. */
const pageTop = shallowRef<{ key: string; path: string; page: number; anchor: DOMRect; button: HTMLElement } | null>(null)
function togglePageTop(index: number, event: MouseEvent) {
  const path = props.results.pathOf(index)
  const page = props.results.blockOf(index)
  const key = `${page}|${path}`
  if (pageTop.value?.key === key) { pageTop.value = null; return }
  const button = event.currentTarget as HTMLElement
  pageTop.value = { key, path, page, anchor: button.getBoundingClientRect(), button }
}

/** The PDF row whose whole page shows in the preview dialog (the eye button); null = none. */
const preview = ref<{ path: string; page: number; words: string[]; positions: number[]; title: string } | null>(null)
function openPreview(index: number) {
  const path = props.results.pathOf(index)
  preview.value = { path, page: props.results.blockOf(index), words: wordsToBox(index), positions: props.results.pdfPositionsOf(index), title: fileName(path) }
}

/** The DT hit (global row) that opens once its page comes. */
let openingRow: number | null = null
async function openRow(index: number, openInNewTab = false) {
  if (index >= rowCount.value) return
  shell.value?.setActive(index)
  const book = props.results.bookHitOf(index)
  if (book) { emit('openBook', book, openInNewTab); return }
  // a pending PDF row whose page is known opens there at once (no wait for its snippet behind the strips' PDFium lock)
  if (props.results.isPending(index) && isPdfRow(index) && props.results.blockOf(index) > 0) {
    emit('open', props.results.pathOf(index), props.results.blockOf(index), false, true, openInNewTab)
    return
  }
  // a DT hit opens at its page, asked for now when it is not known yet; the rows may be others by the time it comes
  if (props.results.isPageAskedApart(index)) {
    const path = props.results.pathOf(index)
    const mine = props.results.globalRow(index)
    if (openingRow === mine) return
    // a new tab opens beside whatever else opens
    const isWanted = () => openInNewTab || openingRow === mine
    openingRow = mine
    try {
      const page = await props.results.loadPage(index)
      // another row was clicked meanwhile: that one opens
      if (page !== null && isWanted()) emit('open', path, page, false, true, openInNewTab)
    } finally {
      if (openingRow === mine) openingRow = null
    }
    return
  }
  // another pending row knows its place only once its snippet came
  if (props.results.isPending(index)) {
    try { await props.results.loadSnippets(index, index + 1) } catch (e) { logError('folder search: the opened row', e) }
    if (props.results.isPending(index)) return
  }
  if (props.results.isFileChanged(index)) {
    // the hit's place is not known in the file as it is now: it opens at its start
    const path = props.results.pathOf(index)
    const isPdf = /\.pdf$/i.test(path)
    emit('open', path, isPdf ? 1 : 0, false, isPdf, openInNewTab)
    return
  }
  emit('open', props.results.pathOf(index), props.results.blockOf(index), props.results.isNote(index), props.results.isPdfPage(index), openInNewTab)
}
/** The scrollbar tooltip's label for a row. */
function labelAt(index: number): { bookTitle: string; path: string } {
  if (index >= rowCount.value) return { bookTitle: '', path: '' }
  const book = props.results.bookHitOf(index)
  if (book) return { bookTitle: `${(index + 1).toLocaleString()}. ${bookTitleOf(book)}`, path: tocPathOf(book) ?? '' }
  const path = props.results.pathOf(index)
  return { bookTitle: `${(index + 1).toLocaleString()}. ${fileName(path)}`, path: folderText(path) }
}
/** The scrollbar label of a catalog row that is not drawn: its title and path are read now. */
async function requestLabelAt(index: number): Promise<void> {
  const hits = bookHits(index, index + 1)
  if (hits.length) await ensureSnippets(hits).catch(() => { /* the label shows what there is */ })
}
/** A selection over several rows copies each hit with its file reference, like the library list. */
function buildCopyHtml(range: { firstRowIndex: number; lastRowIndex: number } | null): string | null {
  if (!range) return null
  const last = Math.min(range.lastRowIndex, rowCount.value - 1)
  if (last < 0) return null
  props.results.prepare(range.firstRowIndex, last + 1)
  return buildSelectedResultsHtml(
    Array.from({ length: last + 1 }, (_, row) => row),
    range,
    (row) => {
      const book = props.results.bookHitOf(row)
      return book ? shownSnippetHtml(renderBookHtml(snippetHtmlOf(book) ?? '')) : hitHtml(row) || escapeHtml(headerPath(row))
    },
    (row) => bookHits(row, row + 1).map(bookReference)[0] ?? resultReference(fileName(props.results.pathOf(row)), folderText(props.results.pathOf(row))),
    settingsStore.copyCleanFlags,
  )
}

// ── Scroll position ───────────────────────────────────────────────────────────
// Saved with the tab (as the library list does), so a tab switched back to, a reload or a restart opens where the reader was.
function captureScrollPos() {
  const first = shell.value?.scroller?.readFirstVisible(0)
  if (!first) return null
  return { scrollIndex: first.index, scrollOffset: Math.max(0, first.offsetWithinRow) }
}
function savePos() {
  const pos = captureScrollPos()
  if (pos) emit('saveScroll', pos)
}
// Browser hide/unload and the host's close all run through the shared flush.
onScopeDispose(registerPositionCapture(() => savePos()))
onBeforeUnmount(() => savePos())

defineExpose({
  onNavigationKeydown: (event: KeyboardEvent) => shell.value?.onKeydown(event) ?? false,
  clearHighlight: () => shell.value?.clearHighlight(),
  captureScrollPos,
})

function fileName(path: string): string {
  return pathDisplay.titleOf(path, false) || rawFileName(path)
}
function folderText(path: string): string {
  const folder = folderOf(path)
  // the same small chevron the row puts between title and path; the full raw path stays in the row's tooltip
  return (pathDisplay.pathOf(folder, true) || folder).replace(/\s*[\\/]+\s*/g, ' › ')
}
/** The hover tooltip: the full path, broken into lines of at most TOOLTIP_LINE_CHARS at its folder separators (the native tooltip has no width limit of its own). */
const TOOLTIP_LINE_CHARS = 60
function tooltipOf(path: string): string {
  const lines: string[] = []
  let line = ''
  for (const part of path.split(/(?<=[\\/])/)) {
    if (line && line.length + part.length > TOOLTIP_LINE_CHARS) {
      lines.push(line)
      line = ''
    }
    line += part
  }
  if (line) lines.push(line)
  return lines.join('\n')
}
function rawFileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}
function folderOf(path: string): string {
  return path.substring(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')))
}
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function hitHtml(row: number): string {
  return censorDivineNames(markedHtml(row), settingsStore.censorOptions)
}
/** The hit's text with its matched words marked: a query language names them (marks); a plain word is marked by its own text. */
function markedHtml(row: number): string {
  const text = props.results.textOf(row)
  const marks = props.results.marksOf(row)
  if (!marks.length) return highlightFastDocViewSearchMatches(escapeHtml(text), props.query)
  let html = ''
  let at = 0
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const start = marks[i]!
    const end = start + marks[i + 1]!
    if (start < at || end > text.length) continue
    html += escapeHtml(text.slice(at, start)) + '<mark class="search-match">' + escapeHtml(text.slice(start, end)) + '</mark>'
    at = end
  }
  return html + escapeHtml(text.slice(at))
}
</script>

<template>
  <div dir="rtl" class="results-wrap">
    <SearchResultsScroller
      ref="shell"
      :key="generation"
      :count="rowCount"
      :row-source-version="generation"
      :generation="generation"
      :is-searching="isSearching"
      :ensure-rows="ensureRows"
      :initial-index="scrollerStart.index"
      :initial-offset-px="scrollerStart.offsetPx"
      :zoom="zoom"
      :label-at="labelAt"
      :request-label-at="requestLabelAt"
      :build-copy-html="buildCopyHtml"
      @activate="openRow"
      @opened="onScrollerOpened"
    >
      <template #row="{ index, focused }">
        <template v-if="index < rowCount && results.bookHitOf(index)">
          <SearchResultRow
            v-for="hit in [results.bookHitOf(index)!]"
            :key="hit.lineId"
            :title="bookTitleOf(hit)"
            :path="tocPathOf(hit) ?? ''"
            :tooltip="bookTooltip(hit)"
            :subtitle="bookCategoryPath(sourceBookOf(hit.bookId)).join(' › ')"
            :focused="focused"
            :collapsed="isCollapsed(index)"
            @open="openRow(index, wantsNewTab($event))"
            @toggle-collapsed="flipRow(index)"
          >
            <template #actions>
              <button
                class="row-mode-btn"
                :title="bookPreview.previewOf(hit) ? $t('fullTextSearch.list.closePreview') : $t('fullTextSearch.list.showMore')"
                @click.stop="toggleBookPreview(index, hit)"
              >
                <IconDismiss24Regular v-if="bookPreview.previewOf(hit)" />
                <IconEye24Regular v-else />
              </button>
              <FullTextSearchBookInfo :book-id="sourceBookOf(hit.bookId)" />
            </template>
            <FullTextSearchResultPreview
              v-if="bookPreview.previewOf(hit)"
              :state="bookPreview.previewOf(hit)!"
              :render-html="renderBookHtml"
              :load-above="() => bookPreview.loadAbove(hit)"
              :load-below="() => bookPreview.loadBelow(hit)"
              :reseed="() => bookPreview.reseedPreview(hit)"
            />
            <FullTextSearchSnippet v-else :style="teamimFontStyle(snippetHtmlOf(hit) ?? '')" :html="renderBookHtml(snippetHtmlOf(hit) ?? '')" />
          </SearchResultRow>
        </template>
        <SearchResultRow
          v-else-if="index < rowCount && snippetsVersion >= 0"
          :title="fileName(results.pathOf(index))"
          :path="headerPath(index)"
          :subtitle="folderText(results.pathOf(index))"
          :tooltip="tooltipOf(results.pathOf(index))"
          subtitle-is-file-path
          :focused="focused"
          :collapsed="isCollapsed(index)"
          @open="openRow(index, wantsNewTab($event))"
          @toggle-collapsed="flipRow(index)"
        >
          <span v-if="results.isNote(index)" class="note-label">{{
            $t(results.isEndnote(index) ? 'userSpace.folderSearchEndnote' : 'userSpace.folderSearchFootnote', { label: results.labelOf(index) })
          }}</span>
          <template #actions>
            <button
              class="row-mode-btn"
              :title="$t('localFileSearch.openInDefaultApp')"
              @click.stop="openInDefaultApp(index)"
              @auxclick.stop
            >
              <IconWindowArrowUp24Regular />
            </button>
            <template v-if="isPdfRow(index)">
              <button
                class="row-mode-btn row-mode-btn--next"
                :title="$t('userSpace.folderSearchShowPageTop')"
                :disabled="results.blockOf(index) < 1"
                @click.stop="togglePageTop(index, $event)"
              >
                <IconDocumentHeader24Regular />
              </button>
              <button
                class="row-mode-btn row-mode-btn--next"
                :title="$t('userSpace.folderSearchShowWholePage')"
                :disabled="results.blockOf(index) < 1"
                @click.stop="openPreview(index)"
              >
                <IconEye24Regular />
              </button>
              <button
                v-if="!results.isPageAskedApart(index)"
                class="row-mode-btn row-mode-btn--next"
                :title="showsText(index) ? $t('userSpace.folderSearchShowPage') : $t('userSpace.folderSearchShowText')"
                @click.stop="toggleText(index)"
              >
                <IconImage24Regular v-if="showsText(index)" />
                <IconTextT24Regular v-else />
              </button>
            </template>
            <button
              v-else-if="!results.isNote(index) && !results.isFileChanged(index)"
              class="row-mode-btn row-mode-btn--next"
              :title="filePreview.previewOf(results.globalRow(index)) ? $t('fullTextSearch.list.closePreview') : $t('fullTextSearch.list.showMore')"
              :disabled="results.isPending(index) || results.blockOf(index) < 0"
              @click.stop="toggleFilePreview(index)"
            >
              <IconDismiss24Regular v-if="filePreview.previewOf(results.globalRow(index))" />
              <IconEye24Regular v-else />
            </button>
          </template>
          <button v-if="results.isFileChanged(index)" class="file-changed-btn" type="button" @click.stop="emit('searchAgain', results.pathOf(index))" @auxclick.stop>
            {{ $t('userSpace.folderSearchFileChanged') }}
          </button>
          <FullTextSearchResultPreview
            v-else-if="!isPdfRow(index) && filePreview.previewOf(results.globalRow(index))"
            :state="filePreview.previewOf(results.globalRow(index))!"
            :render-html="renderPreviewHtml"
            :load-above="() => filePreview.loadAbove(results.globalRow(index))"
            :load-below="() => filePreview.loadBelow(results.globalRow(index))"
            :reseed="() => filePreview.reseedPreview(results.globalRow(index))"
          />
          <PdfHitCropView
            v-else-if="isPdfRow(index) && !showsText(index)"
            :path="results.pathOf(index)"
            :page="results.blockOf(index)"
            :center="results.pdfCenterOf(index)"
            :words="wordsToBox(index)"
            :positions="results.pdfPositionsOf(index)"
            :failed="!results.isPending(index) && (!results.isPdfPage(index) || results.pdfPlaceMissing(index))"
            :scale="stripScale"
            @broken="onStripBroken(index)"
          >
            <FullTextSearchSnippet :style="teamimFontStyle(results.textOf(index))" :html="hitHtml(index)" />
          </PdfHitCropView>
          <FullTextSearchSnippet v-else :style="teamimFontStyle(results.textOf(index))" :html="hitHtml(index)" />
        </SearchResultRow>
      </template>
    </SearchResultsScroller>
    <PdfPagePreviewDialog v-if="preview" v-bind="preview" @close="preview = null" />
    <PdfPageTopTip v-if="pageTop" :key="pageTop.key" :path="pageTop.path" :page="pageTop.page" :anchor="pageTop.anchor" :ignore="pageTop.button" @close="pageTop = null" />
  </div>
</template>

<style scoped>
.results-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.row-mode-btn {
  flex-shrink: 0;
  margin-inline-start: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
  opacity: 0.55;
  transition: color 120ms, opacity 120ms;
}
.row-mode-btn--next {
  margin-inline-start: 0;
}
.row-mode-btn:disabled {
  opacity: 0.25;
  cursor: default;
}
.row-mode-btn:not(:disabled):hover {
  color: var(--accent-color);
  opacity: 1;
}
.row-mode-btn svg {
  width: 1.1em;
  height: 1.1em;
  display: block;
  color: inherit;
}
.file-changed-btn {
  border: none;
  background: none;
  padding: 0;
  font: inherit;
  color: var(--accent-color);
  cursor: pointer;
}
.file-changed-btn:hover {
  text-decoration: underline;
}
.note-label {
  display: block;
  font-size: 0.8em;
  color: var(--text-secondary);
}
</style>
