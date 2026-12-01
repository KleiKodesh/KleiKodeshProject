<script setup lang="ts">
// The FastDocView page's Pages view: the paginator of the FastDocView repo (KitveiHakodesh/FastDocView/paged-view,
// docs/paged-view/PAGED-VIEW-DESIGN.md there) over the same windowed service calls as the continuous view. Only pages near
// the viewport are measured and drawn; blocks come a window at a time. Footnotes sit at each page's foot, endnotes after
// the text, headers and footers on every page.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isPaperColor, readableTextOn } from '@/utils/paperColor'
import { PAGED_LAYOUT_VERSION, PagedView, decodePagedLayout, encodePagedLayout, withEndnotes, type PagedAnchor, type PagedDocumentSource, type PagedSection, type PagedViewSnapshot, type ReadingAnchor, type PagedFit, type PagedScrollMode, type PagedSpreadMode } from '@fast-doc-view-paged'
import TopProgressBar from '@/components/TopProgressBar.vue'
import type { FastDocViewApi, FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import { logged } from '@/utils/errorLog'
import { FAST_DOC_VIEW_PICTURE_ATTRIBUTE } from './useFastDocViewPictures'
import { layoutTabs } from './fastDocViewTabs'
import type { FastDocViewThumbnailSource } from './FastDocViewThumbImage.vue'
import { layoutMath } from './fastDocViewMath'
import { layoutFontwork } from './fastDocViewFontwork'
import { layoutShapeText } from './fastDocViewShapeText'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'
import { SEARCH_MATCH_CONTINUED_CLASS } from '@/utils/searchMatchHighlight'
import { readAloudWordRange, type ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'

import { useSelectAllInContainer } from '@/composables/useSelectAllInContainer'

const props = defineProps<{
  api: FastDocViewApi
  summary: FastDocViewSummary
  /** The file's path: .docx keeps 5 % of a page for its text under footnotes, the other formats 20 % (LibreOffice). */
  filePath: string | null
  /** The page's zoom (ZOOM_CONFIG percent); applied as a transform, nothing is laid out again. */
  zoom: number
  /** Where to start (the reading position of the tab, shared with the continuous view). */
  initialBlock: number
  /** The exact reading position saved with it (used when its block is `initialBlock`). */
  initialAnchor?: ReadingAnchor | null
  /** The zoom follows the window (fit width / page / text / actual / auto); null = the reader's own zoom. */
  fit?: PagedFit | null
  /** How the pages are arranged: one column / as many per row as fit / snapping to page tops; one page or two side by side. */
  scrollMode?: PagedScrollMode
  spread?: PagedSpreadMode
  /** The paper: the theme's colours, white with black text, or a custom colour ("#rrggbb") with text readable on it. */
  paper?: string
  /** The in-document search to mark in the text (null = none): the typed text, and the words a query language matched. */
  highlight?: { query: string; words: readonly string[] | null } | null
  /** The match the search bar is on (null = none): its block and which of that block's matches. */
  currentMatch?: { block: number; occurrence: number } | null
  /** The word being read aloud (null = none): its block and its letters - coloured on the page, followed. */
  readAloudWord?: ReadAloudWordMark | null
  /** The page's stylesheet scope (data-fast-doc-view-root): the document's CSS applies inside it only. */
  scopeId: string
  /** A call that failed because the document was closed or changed on disk: the page reopens it (a new document id remounts this view). */
  reopenIfSourceChanged?: (caught: unknown, documentId: string) => Promise<boolean>
}>()

const emit = defineEmits<{
  /** The block at the top changed: the tab's reading position. */
  topBlock: [block: number]
  /** The exact reading position (page start + px below it), saved with the tab. */
  position: [anchor: ReadingAnchor]
  /** The view changed the zoom itself (a fit): the page's zoom percent. */
  zoomChange: [percent: number]
  /** The page at the top and the page count (the toolbar's page box). */
  pageInfo: [info: { page: number; total: number; laidOut: number }]
  /** Select all started / ended on the pages (a copy then covers the whole document). */
  selectAll: [on: boolean]
}>()

/** A custom paper colour: the page and its text (black or white, whichever reads on it) take it, with none of the theme's adjustments. */
const customPaperStyle = computed(() => {
  const background = props.paper
  if (!isPaperColor(background)) return undefined
  const text = readableTextOn(background)
  return {
    '--paged-page-background': background,
    '--paged-page-color': text,
    // the document's explicit colours take the variant made for a light / dark ground
    colorScheme: text === '#000' ? 'light' : 'dark',
    '--fdv-text': text,
    '--fdv-muted': `color-mix(in srgb, ${text} 65%, ${background})`,
    '--fdv-muted-strong': `color-mix(in srgb, ${text} 80%, ${background})`,
    '--fdv-rule': `color-mix(in srgb, ${text} 25%, ${background})`,
    '--fdv-frame-border': `color-mix(in srgb, ${text} 25%, ${background})`,
    '--fdv-table-border': `color-mix(in srgb, ${text} 45%, ${background})`,
  }
})

/** Blocks / notes per service call: the service answers at most 100 (FastDocViewOpenDocuments.MaxBlocksPerRequest). */
const MAX_PER_CALL = 100

/**
 * The pages measured so far and the reading position, per open document: leaving the tab and coming back shows the same
 * pages at the same place at once (the page index is data, not a live view), instead of measuring again from the block
 * the reader was at - which cuts the pages elsewhere.
 */
const SNAPSHOT_LIMIT = 12
const snapshots = new Map<string, PagedViewSnapshot>()
function rememberSnapshot(documentId: string, snapshot: PagedViewSnapshot) {
  snapshots.delete(documentId)
  snapshots.set(documentId, snapshot)
  if (snapshots.size > SNAPSHOT_LIMIT) snapshots.delete(snapshots.keys().next().value!)
}

/**
 * The finished page index is saved beside the document's lines index (the service's cache folder, a compact binary: about 6 bytes a page): opening the file again -
 * after a reload or a restart - shows the same pages at once, with no layout pass. A file that changed has another path /
 * size / write time, so its old index is not found; a paginator of another version has another key.
 */
const LAYOUT_KEY = `v${PAGED_LAYOUT_VERSION}`
async function loadSavedLayout(documentId: string): Promise<PagedViewSnapshot | undefined> {
  if (!props.api.pagedLayout) return undefined
  const data = await props.api.pagedLayout(documentId, LAYOUT_KEY)
  return data.length > 0 ? { layout: decodePagedLayout(data), anchor: null } : undefined
}
async function saveLayout(documentId: string, snapshot: PagedViewSnapshot) {
  if (!props.api.savePagedLayout) return
  await props.api.savePagedLayout(documentId, LAYOUT_KEY, encodePagedLayout(snapshot.layout))
}

const host = ref<HTMLElement | null>(null)
// Ctrl+A selects the pages only, never the toolbar and panels around them (the continuous view's scoped select-all).
const { selectAll, isSelectAll } = useSelectAllInContainer(host)
watch(isSelectAll, (on) => emit('selectAll', on))
function onSelectAllKey(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.code !== 'KeyA') return
  if ((event.target as HTMLElement | null)?.closest('input, textarea')) return
  event.preventDefault()
  selectAll()
}
/** The document is being laid out into pages: 0-100, NaN while the index is still growing, null once all is laid out. */
const layoutPercent = ref<number | null>(null)
let view: PagedView | null = null
let disposed = false

// ── Pictures: the pages keep their HTML (measured once), so each picture keeps its source while the view is open ──
const pictureSources = new Map<string, Promise<string | null>>()
const PICTURE_PATTERN = new RegExp(`${FAST_DOC_VIEW_PICTURE_ATTRIBUTE}="([^"]*)"`, 'g')
const decodeAttribute = (value: string) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const encodeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
/** The HTML with every picture's source in it, loaded first: a page is measured with its pictures at their size. */
async function withPictures(html: string): Promise<string> {
  if (!html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
  const documentId = props.summary.documentId
  const ids = [...html.matchAll(PICTURE_PATTERN)].map(match => decodeAttribute(match[1]!))
  for (const id of ids) {
    if (!pictureSources.has(id)) pictureSources.set(id, props.api.pictureSource(documentId, id).catch(() => null))
  }
  const sources = new Map<string, string | null>()
  for (const id of ids) sources.set(id, await pictureSources.get(id)!)
  return html.replace(PICTURE_PATTERN, (attribute, encoded: string) => {
    const source = sources.get(decodeAttribute(encoded))
    return source ? `${attribute} src="${encodeAttribute(source)}"` : attribute
  })
}

// ── The service as the paginator's source ─────────────────────────────────────
// The page builds the index in the background (useFastDocViewDocument); the count, the completion and the index data
// follow its summary, so the paginator never scans itself.
let indexChanged: (() => void) | null = null
const indexChange = () => new Promise<void>(resolve => { indexChanged = resolve })

/** A failed service call: a closed or changed document is reopened by the page; the error still reaches the caller. */
function reopenOnFailure<T>(documentId: string, call: () => Promise<T>): Promise<T> {
  return call().catch((caught: unknown) => { void props.reopenIfSourceChanged?.(caught, documentId); throw caught })
}

function createSource(): PagedDocumentSource & { refresh(): Promise<void> } {
  const documentId = props.summary.documentId
  const source = {
    markForDisplay: (_block: number, html: string) => props.highlight?.query.trim() ? highlightFastDocViewSearchMatches(html, props.highlight.query, props.highlight.words) : html,
    stylesheet: '',                                            // the page's own scoped stylesheet applies (scopeId)
    isRightToLeft: props.summary.isRightToLeft,
    sections: [] as PagedSection[],
    anchors: [] as PagedAnchor[],
    weights: new Int32Array(0) as Int32Array,
    footnoteBodyMinimum: /\.(docx|docm|dotx|dotm)$/i.test(props.filePath ?? '') ? 0.05 : 0.2,
    knownBlockCount: () => props.summary.knownBlockCount,
    isIndexComplete: () => props.summary.isIndexComplete,
    /** Waits for the page's index build to go on (at most 2 s), then reads its new index data. */
    async scan() {
      if (!props.summary.isIndexComplete) await Promise.race([indexChange(), new Promise(resolve => setTimeout(resolve, 2000))])
      return props.summary.knownBlockCount
    },
    async renderBlocks(first: number, count: number) {
      const blocks = []
      for (let at = first; at < first + count; at += MAX_PER_CALL) blocks.push(...await reopenOnFailure(documentId, () => props.api.blocks(documentId, at, Math.min(MAX_PER_CALL, first + count - at))))
      return Promise.all(blocks.map(async block => ({
        index: block.index,
        html: await withPictures(block.html),
        notes: block.notes && await Promise.all(block.notes.map(async note => ({
          kind: note.kind as 'footnote' | 'endnote', number: note.number, label: note.label, html: await withPictures(note.html),
        }))),
      })))
    },
    renderHeaderFooter: props.api.headerFooter ? async (story: number) => withPictures(await props.api.headerFooter!(documentId, story)) : undefined,
    findBookmark: (name: string) => props.api.bookmark(documentId, name),
    /** Index data that grows with the index: weights, sections, saved page breaks. */
    async refresh() {
      const [weights, sections, anchors] = await reopenOnFailure(documentId, () => Promise.all([
        props.api.weights(documentId),
        props.api.pageSections ? props.api.pageSections(documentId) : Promise.resolve([]),
        props.api.pageAnchors ? props.api.pageAnchors(documentId) : Promise.resolve([]),
      ]))
      source.weights = weights as Int32Array
      source.sections = sections as PagedSection[]
      source.anchors = anchors
    },
  }
  return source
}

/** The endnotes after the text: endnote k is the k-th note of kind endnote among the note references (index data). */
function createEndnotes(documentId: string) {
  let positions: number[] = []
  return {
    /** Reads which notes are endnotes (again once the index is complete: it lists every note then). */
    async load() {
      if (!props.api.noteKinds) return
      const kinds = await reopenOnFailure(documentId, () => props.api.noteKinds!(documentId))
      positions = [...kinds].map((kind, index) => kind === 1 ? index : -1).filter(index => index >= 0)
    },
    count: () => positions.length,
    async render(first: number, count: number) {
      const wanted = positions.slice(first, first + count)
      const result: { label: string; html: string }[] = []
      for (let i = 0; i < wanted.length;) {
        let j = i + 1
        while (j < wanted.length && j - i < MAX_PER_CALL && wanted[j] === wanted[j - 1]! + 1) j++
        for (const note of await props.api.notes(documentId, wanted[i]!, j - i)) result.push({ label: note.label, html: await withPictures(note.html) })
        i = j
      }
      return result
    },
  }
}

/** The page's own layout of tab stops, equations, Fontwork and shape text: on every measured flow and every page shown. */
function decorate(root: HTMLElement) {
  layoutTabs(root)
  layoutMath(root)
  layoutFontwork(root)
  layoutShapeText(root)
}

let layoutSaved = false
let lastPage = -1, lastTotal = -1, lastLaidOut = -1
function reportPage() {
  const info = view?.pageInfo()
  const laidOut = view?.laidOutPageCount() ?? 0
  if (!info || (info.page === lastPage && info.total === lastTotal && laidOut === lastLaidOut)) return
  lastPage = info.page; lastTotal = info.total; lastLaidOut = laidOut
  emit('pageInfo', { page: info.page, total: info.total, laidOut })
}

/** The thumbnails panel's source: the paginator's own page drawing, scaled; a bounded cache of drawn pages (per view). */
const thumbnailSource: FastDocViewThumbnailSource = {
  draw: (page, container, width) => view ? view.drawThumbnail(page, container, width) : Promise.resolve(false),
  aspect: page => view?.pageAspect(page) ?? 1 / Math.SQRT2,
  label: page => view?.pageLabel(page) ?? null,
  cache: new Map(),
  scopeId: props.scopeId,
}

let lastTop = -1
/** False until the saved position is restored (it waits for the layout): the top at that time is not the reader's position. */
let positionReady = false
const onScroll = () => {
  if (!view) return
  reportPage()
  if (!positionReady) return
  const top = view.topBlock()
  if (top !== lastTop) { lastTop = top; emit('topBlock', top) }
  const anchor = view.position()
  if (anchor) emit('position', anchor)
}

let source: ReturnType<typeof createSource> | null = null
let endnotes: ReturnType<typeof createEndnotes> | null = null
// the index grows: its data again, at most every 2 s, and once more when it completes (every note is listed then)
let lastRefresh = 0
watch(() => [props.summary.knownBlockCount, props.summary.isIndexComplete] as const, async ([, complete], [, wasComplete]) => {
  if (!source) return
  const now = Date.now()
  if (complete && !wasComplete) await Promise.all([source.refresh(), endnotes?.load()]).catch(logged('FastDocViewPagedView: refresh'))
  else if (now - lastRefresh > 2000) { lastRefresh = now; await source.refresh().catch(logged('FastDocViewPagedView: refresh')) }
  indexChanged?.()
})

onMounted(async () => {
  try {
    source = createSource()
    endnotes = createEndnotes(props.summary.documentId)
    const documentId = props.summary.documentId
    const [, , saved] = await Promise.all([source.refresh(), endnotes.load(), snapshots.has(documentId) ? undefined : loadSavedLayout(documentId).catch(logged('FastDocViewPagedView: saved layout'))])
    if (disposed || !host.value) return
    // a finished layout (from the disk or from this session) is not saved again; a part-finished one is, once it completes
    const startSnapshot = snapshots.get(documentId) ?? saved
    layoutSaved = startSnapshot !== undefined && startSnapshot.layout.regions.every(region => region.kind === 'run') && startSnapshot.layout.regions.at(-1)?.kind === 'run'
      && (startSnapshot.layout.regions.at(-1) as { run: { next: unknown } }).run.next === null
    view = new PagedView(host.value, withEndnotes(source, endnotes), {
      zoom: props.zoom / ZOOM_CONFIG.DEFAULT, decorate,
      fit: props.fit ?? null,
      scrollMode: props.scrollMode ?? 'vertical',
      spread: props.spread ?? 'none',
      onZoomChange: zoom => emit('zoomChange', zoom * ZOOM_CONFIG.DEFAULT),
      snapshot: startSnapshot,
      layoutWholeDocument: true,
      onPageFilled: (page) => { markCurrentMatch(page); paintReadAloudWord() },
      onLayoutProgress: percent => {
        layoutPercent.value = percent
        reportPage()
        // the whole document is laid out: save it (once per view) for the next opening
        if (percent === null && !layoutSaved && view) { layoutSaved = true; void saveLayout(documentId, view.snapshot()).catch(logged('FastDocViewPagedView: save layout')) }
      },
    })
    host.value.addEventListener('scroll', onScroll, { passive: true })
    // the kept position is used only when the tab still is where it was left (a toggle to the continuous view and back, or a jump from
    // elsewhere, opens at its block); the kept pages are used either way
    if (view.hasSnapshotPosition && view.snapshotPositionBlock !== props.initialBlock) view.clearSnapshotPosition()
    if (view.hasSnapshotPosition) await view.restorePosition()
    else if (props.initialAnchor && props.initialAnchor.block === props.initialBlock) await view.jumpToPosition(props.initialAnchor)
    else if (props.initialBlock > 0) await view.jumpToBlock(props.initialBlock)
    else await view.ready
    positionReady = true
    reportPage()
  } catch (caught) {
    logged('FastDocViewPagedView: open')(caught)
    void props.reopenIfSourceChanged?.(caught, props.summary.documentId)
  }
})

// ── Search marks: the text is marked when a page is drawn; the current match is the nth mark of its block ──
let scrollToCurrent = false
/** Puts `current` on the current match's mark in a page (and in every page the block is drawn on), then brings it into view once. */
function markCurrentMatch(page: HTMLElement) {
  page.querySelectorAll<HTMLElement>('mark.search-match.current, mark.' + SEARCH_MATCH_CONTINUED_CLASS + '.current').forEach(mark => mark.classList.remove('current'))
  const match = props.currentMatch
  if (!match || !props.highlight?.query.trim()) return
  const rows = page.querySelectorAll<HTMLElement>(`.paged-block[data-block="${match.block}"]`)
  let first: HTMLElement | null = null
  for (const row of rows) {
    const numbered = row.querySelector<HTMLElement>(`mark.search-match[data-search-part="${match.occurrence}"]`)
    const mark = numbered ?? row.querySelectorAll<HTMLElement>('mark.search-match')[match.occurrence]
    if (!mark) continue
    mark.classList.add('current')
    if (numbered) row.querySelectorAll<HTMLElement>(`mark.${SEARCH_MATCH_CONTINUED_CLASS}[data-search-part="${match.occurrence}"]`).forEach(part => part.classList.add('current'))
    first ??= mark
  }
  if (first && scrollToCurrent && isOnShownPage(first, page)) { scrollToCurrent = false; first.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' }) }
}
/** A block cut by a page edge is drawn on two pages: the mark to scroll to is the one the page shows (not clipped away). */
function isOnShownPage(mark: HTMLElement, page: HTMLElement): boolean {
  const body = page.querySelector<HTMLElement>('.paged-page-body')
  if (!body) return false
  const rect = mark.getBoundingClientRect(), bodyRect = body.getBoundingClientRect()
  return rect.bottom > bodyRect.top && rect.top < bodyRect.bottom && rect.right > bodyRect.left && rect.left < bodyRect.right
}
// a new search or a new query: the pages are drawn again with the marks
watch(() => [props.highlight?.query, props.highlight?.words] as const, () => view?.redraw())
// the search bar moved to another match: show it (the page holding it is drawn first, if it is not shown)
watch(() => props.currentMatch, async match => {
  if (!view || !match) { for (const page of view?.shownPages() ?? []) markCurrentMatch(page); return }
  scrollToCurrent = true
  await view.jumpToBlock(match.block).catch(logged('FastDocViewPagedView: jump to match'))
  for (const page of view.shownPages()) markCurrentMatch(page)
  scrollToCurrent = false                       // not found on a shown page: a later page fill must not pull the reader there
})

// the zoom the view set itself (a fit) comes back through the page: not applied again (it would undo the text column's centring)
watch(() => props.zoom, zoom => { if (view && Math.abs(view.getZoom() - zoom / ZOOM_CONFIG.DEFAULT) > 0.0005) view.setZoom(zoom / ZOOM_CONFIG.DEFAULT) })
watch(() => props.fit, fit => view?.setFit(fit ?? null))
watch(() => [props.scrollMode, props.spread] as const, ([scrollMode, spread]) => view?.setArrangement(scrollMode ?? 'vertical', spread ?? 'none'))

// ── Read aloud: the spoken word is coloured with the CSS Highlight API - the pages are measured once, so their HTML
// is never changed for it - and kept in view as the reading goes on (the continuous view's following) ──
const READ_ALOUD_HIGHLIGHT = 'kh-read-aloud'
type HighlightWindow = Window & { CSS: { highlights?: Map<string, unknown> }; Highlight?: new (...ranges: Range[]) => unknown }
function highlightWindow(): HighlightWindow | null {
  const win = host.value?.ownerDocument.defaultView as HighlightWindow | null | undefined
  return win?.CSS?.highlights && win.Highlight ? win : null
}
/** The word on the pages shown now: one range per drawn copy of its block (a block cut by a page edge is drawn twice). */
function readAloudRanges(): Range[] {
  const word = props.readAloudWord
  if (!view || !word) return []
  const ranges: Range[] = []
  for (const page of view.shownPages()) {
    for (const row of page.querySelectorAll<HTMLElement>(`.paged-block[data-block="${word.lineIndex}"]`)) {
      const range = readAloudWordRange(row, word)
      if (range) ranges.push(range)
    }
  }
  return ranges
}
function paintReadAloudWord(): Range[] {
  const win = highlightWindow()
  const ranges = readAloudRanges()
  if (!win) return ranges
  if (ranges.length) win.CSS.highlights!.set(READ_ALOUD_HIGHLIGHT, new win.Highlight!(...ranges))
  else win.CSS.highlights!.delete(READ_ALOUD_HIGHLIGHT)
  return ranges
}
/**
 * The copy of the word a page shows, else null. Every page holds its blocks whole, laid out in CSS
 * columns: the page shows its own column and the text before / after it sits in columns far to the
 * side, clipped - so a copy counts only inside its page body on both axes (as isOnShownPage).
 */
function shownRange(ranges: Range[]): Range | null {
  for (const range of ranges) {
    const page = (range.startContainer.parentElement)?.closest<HTMLElement>('.paged-page')
    const body = page?.querySelector<HTMLElement>('.paged-page-body')
    if (!body) return range
    const r = range.getBoundingClientRect(), b = body.getBoundingClientRect()
    if (r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right) return range
  }
  return null
}
/** Scrolls the word into view (a third down the view) when it is out of it. */
function bringIntoView(range: Range) {
  const scroller = host.value
  if (!scroller) return
  const r = range.getBoundingClientRect(), v = scroller.getBoundingClientRect()
  if (r.top >= v.top && r.bottom <= v.bottom) return
  scroller.scrollTop += Math.round(r.top - (v.top + v.height / 3))
}
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
/**
 * Colours the word and keeps it in view. A word on a page not drawn yet (the reading went on to the
 * next page): the view scrolls on, as a reader would, and the page is drawn - a few steps at most.
 * Only a word far away (the reader scrolled elsewhere) is jumped to: jumpToBlock shows the block's
 * START at the top, which for a block running over a page break is back on the page before.
 */
async function followReadAloudWord() {
  const word = props.readAloudWord
  if (!view || !word) { paintReadAloudWord(); return }
  let range = shownRange(paintReadAloudWord())
  for (let step = 0; !range && step < 3 && host.value; step++) {
    const forward = word.lineIndex >= view.topBlock()
    host.value.scrollTop += Math.round(host.value.clientHeight * 0.8) * (forward ? 1 : -1)
    await nextFrame(); await nextFrame()
    if (props.readAloudWord !== word || !view) return
    range = shownRange(paintReadAloudWord())
  }
  if (!range) {
    await view.jumpToBlock(word.lineIndex).catch(logged('FastDocViewPagedView: read-aloud jump'))
    if (props.readAloudWord !== word) return
    range = shownRange(paintReadAloudWord())
  }
  if (range) bringIntoView(range)
}
watch(() => props.readAloudWord, () => { void followReadAloudWord() })

onBeforeUnmount(() => {
  disposed = true
  if (view) {
    // left before the saved position was restored (the layout was still running): the pages are kept, the position is not the top
    const snapshot = view.snapshot()
    if (!positionReady) snapshot.anchor = snapshots.get(props.summary.documentId)?.anchor ?? null
    rememberSnapshot(props.summary.documentId, snapshot)
  }
  host.value?.removeEventListener('scroll', onScroll)
  highlightWindow()?.CSS.highlights!.delete(READ_ALOUD_HIGHLIGHT)
  view?.dispose()
  view = null
  // the pictures' object URLs end with the view
  for (const request of pictureSources.values()) void request.then(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url) })
  pictureSources.clear()
})

defineExpose({
  /** Shows block `block` at the top (the TOC, search, links, line and section steps). */
  jumpToBlock: (block: number) => view?.jumpToBlock(block).catch(logged('FastDocViewPagedView: jumpToBlock')),
  goToPage: (page: number) => view?.goToPage(page).catch(logged('FastDocViewPagedView: goToPage')),
  /** The thumbnails panel's source (drawing, page sizes, labels, the drawn-thumbnail cache). */
  thumbnailSource: () => thumbnailSource,
  topBlock: () => view?.topBlock() ?? props.initialBlock,
  /** The scrolling element (the page's Ctrl+wheel zoom listens on it). */
  hostElement: () => host.value,
  state: () => view?.state(),
})
</script>

<template>
  <div class="fast-doc-view-pages-frame">
    <!-- the PDF reader's loading bar: the document is laid out into pages first (jumps wait for it, pages never change after) -->
    <TopProgressBar v-if="layoutPercent !== null" :label="$t('fastDocView.pagesLoading')" :percent="layoutPercent" :delay-ms="0" />
    <div ref="host" class="fast-doc-view-pages" :class="{ 'paper-white': paper === 'white' }" :style="customPaperStyle" :data-fast-doc-view-root="scopeId" data-fast-doc-view-pages tabindex="0" @keydown="onSelectAllKey" />
  </div>
</template>

<style scoped>
.fast-doc-view-pages-frame {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.fast-doc-view-pages {
  /* fills the page's main column as the continuous view's split pane does (SplitPane.vue: flex 1, min-height 0) */
  flex: 1;
  min-height: 0;
  overflow: auto;
  /* the view keeps its own reading position: no browser scroll anchoring while pages are added below */
  overflow-anchor: none;
  background: var(--bg-secondary);
  /* the paper follows the theme (block colours are theme-aware, as in the continuous view) */
  --paged-page-background: var(--bg-primary);
  --paged-page-color: var(--text-primary);
}
.fast-doc-view-pages:focus { outline: none; }
/* white paper whatever the theme: dark text on it */
.fast-doc-view-pages.paper-white {
  --paged-page-background: #fff;
  --paged-page-color: #000;
  /* and none of the theme's adjustments on the document: light-dark() colours take their light (Word's own)
     value, and the page's --fdv-* theme colours fall back to the library stylesheet's own (Word's) values */
  color-scheme: light;
  --fdv-text: initial;
  --fdv-link: initial;
  --fdv-muted: initial;
  --fdv-muted-strong: initial;
  --fdv-rule: initial;
  --fdv-table-border: initial;
  --fdv-frame-border: initial;
}
/* a reference in the text is clickable (its footnote at the page's foot is flashed); the note it landed on is marked */
.fast-doc-view-pages :deep(.note-reference) { cursor: pointer; color: var(--accent-color); }
.fast-doc-view-pages :deep(mark.search-match),
.fast-doc-view-pages :deep(mark.search-match-continued) {
  background: rgba(255, 165, 0, 0.4);
  color: inherit;
  border-radius: 2px;
}
.fast-doc-view-pages :deep(mark.search-match.current),
.fast-doc-view-pages :deep(mark.search-match-continued.current) {
  background: rgba(255, 165, 0, 0.9);
  color: #000;
}
.fast-doc-view-pages :deep(.note-reference--current) {
  background: color-mix(in srgb, var(--accent-color) 25%, transparent);
  border-radius: 2px;
}
</style>
