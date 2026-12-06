<script setup lang="ts">
// A Pages view over any windowed text source: the paginator of the FastDocView repo (KitveiHakodesh/FastDocView/paged-view,
// docs/paged-view/PAGED-VIEW-DESIGN.md there), its scroll box, the layout progress bar, the reading position, the kept and
// saved page index, search marks, read-aloud, Ctrl+A and the thumbnails' source. What a document type adds (its service
// calls, pictures, notes, own layout of tabs and the like, its stylesheet scope) comes in through the props.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { isPaperColor, readableTextOn } from '@/utils/paperColor'
import { PAGED_LAYOUT_VERSION, PagedView, decodePagedLayout, encodePagedLayout, type PagedDocumentSource, type PagedViewSnapshot, type ReadingAnchor, type PagedFit, type PagedScrollMode, type PagedSpreadMode } from '@fast-doc-view-paged'
import TopProgressBar from '@/components/TopProgressBar.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import { logged } from '@/utils/errorLog'
import { SEARCH_MATCH_CONTINUED_CLASS } from '@/utils/searchMatchHighlight'
import { readAloudWordRange, type ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useSelectAllInContainer } from '@/composables/useSelectAllInContainer'
import type { PagedThumbnailSource } from './PagedThumbImage.vue'

/** Where a document's finished page index is kept between openings (a compact binary, about 6 bytes a page). */
export interface PagedLayoutStore {
  /** The saved index for this paginator version (`key`), empty when there is none. */
  load(key: string): Promise<Uint8Array>
  save(key: string, data: Uint8Array): Promise<void>
}

const props = defineProps<{
  /** The document: the pages kept in memory between openings of the view are kept per key. */
  documentKey: string
  /** Builds the paginator's source (its data read before the first page is laid out). */
  openSource: () => Promise<PagedDocumentSource>
  /** Where the finished page index is saved (none = laid out again on every opening). */
  layoutStore?: PagedLayoutStore
  /** The document type's own layout on every measured flow and every page shown (tab stops, equations and the like). */
  decorate?: (root: HTMLElement) => void
  /** Balanced columns' last lines drawn level (the engine's levelColumnEnds). */
  levelColumnEnds?: boolean
  /** The zoom (ZOOM_CONFIG percent); applied as a transform, nothing is laid out again. */
  zoom: number
  /** Where to start (the tab's reading position). */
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
  /** Flat pages: no shadow around each page (the gap between pages stays). */
  flat?: boolean
  /** Extra style for a custom paper colour (the document type's own colour variables), from its colour and its text colour. */
  customPaperExtras?: (background: string, text: string) => Record<string, string>
  /** Attributes on the scroll box and on thumbnail drawings (a document stylesheet's scope). */
  scopeAttributes?: Record<string, string>
  /** The in-document search marked in the text (the source's markForDisplay marks it; a change draws the pages again). */
  highlight?: { query: string; words: readonly string[] | null } | null
  /** The match the search bar is on (null = none): its block and which of that block's matches. */
  currentMatch?: { block: number; occurrence: number } | null
  /** The word being read aloud (null = none): its block and its letters - coloured on the page, followed. */
  readAloudWord?: ReadAloudWordMark | null
  /** Opening failed (the error is logged first). */
  onOpenError?: (caught: unknown) => void
}>()
/** Where the page number goes (settingsStore pagesNumberPlace): bound on the scroll host, paperSurface.css places it. */
const settings = useSettingsStore()

const emit = defineEmits<{
  /** The block at the top changed: the tab's reading position. */
  /** byJump: the top moved because the view jumped (search step, TOC, link), not because the reader scrolled. */
  topBlock: [block: number, byJump: boolean]
  /** The exact reading position (page start + px below it), saved with the tab. */
  position: [anchor: ReadingAnchor]
  /** The view changed the zoom itself (a fit): the zoom percent. */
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
    ...props.customPaperExtras?.(background, text),
  }
})

/**
 * The pages measured so far and the reading position, per document: leaving the tab and coming back shows the same
 * pages at the same place at once (the page index is data, not a live view), instead of measuring again from the block
 * the reader was at - which cuts the pages elsewhere.
 */
const SNAPSHOT_LIMIT = 12
const snapshots = new Map<string, PagedViewSnapshot>()
function rememberSnapshot(key: string, snapshot: PagedViewSnapshot) {
  snapshots.delete(key)
  snapshots.set(key, snapshot)
  if (snapshots.size > SNAPSHOT_LIMIT) snapshots.delete(snapshots.keys().next().value!)
}

/** A paginator of another version has another key: its saved index is not used. */
const LAYOUT_KEY = `v${PAGED_LAYOUT_VERSION}`
async function loadSavedLayout(): Promise<PagedViewSnapshot | undefined> {
  if (!props.layoutStore) return undefined
  const data = await props.layoutStore.load(LAYOUT_KEY)
  return data.length > 0 ? { layout: decodePagedLayout(data), anchor: null } : undefined
}
async function saveLayout(snapshot: PagedViewSnapshot) {
  await props.layoutStore?.save(LAYOUT_KEY, encodePagedLayout(snapshot.layout))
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
const thumbnailSource: PagedThumbnailSource = {
  draw: (page, container, width) => view ? view.drawThumbnail(page, container, width) : Promise.resolve(false),
  aspect: page => view?.pageAspect(page) ?? 1 / Math.SQRT2,
  label: page => view?.pageLabel(page) ?? null,
  cache: new Map(),
  drawingAttributes: props.scopeAttributes,
}

let lastTop = -1
/** Jumps in flight: the scrolls they cause (and the frames after, when their last scroll event lands) are not the reader's. */
let jumpsInFlight = 0
async function asJump<T>(run: () => Promise<T>): Promise<T> {
  jumpsInFlight++
  try { return await run() } finally {
    requestAnimationFrame(() => requestAnimationFrame(() => { jumpsInFlight-- }))
  }
}
/** False until the saved position is restored (it waits for the layout): the top at that time is not the reader's position. */
let positionReady = false
const onScroll = () => {
  if (!view) return
  reportPage()
  if (!positionReady) return
  const top = view.topBlock()
  if (top !== lastTop) { lastTop = top; emit('topBlock', top, jumpsInFlight > 0) }
  const anchor = view.position()
  if (anchor) emit('position', anchor)
}

onMounted(async () => {
  try {
    const key = props.documentKey
    const [source, saved] = await Promise.all([props.openSource(), snapshots.has(key) ? undefined : loadSavedLayout().catch(logged('PagedViewHost: saved layout'))])
    if (disposed || !host.value) return
    // a finished layout (from the disk or from this session) is not saved again; a part-finished one is, once it completes
    const startSnapshot = snapshots.get(key) ?? saved
    layoutSaved = startSnapshot !== undefined && startSnapshot.layout.regions.every(region => region.kind === 'run') && startSnapshot.layout.regions.at(-1)?.kind === 'run'
      && (startSnapshot.layout.regions.at(-1) as { run: { next: unknown } }).run.next === null
    view = new PagedView(host.value, source, {
      zoom: props.zoom / ZOOM_CONFIG.DEFAULT, decorate: props.decorate, levelColumnEnds: props.levelColumnEnds,
      fit: props.fit ?? null,
      // the page number in Hebrew numerals (gematria), as a sefer is numbered, whatever the document's own format
      markerNumberFormat: 'hebrew1',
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
        if (percent === null && !layoutSaved && view) { layoutSaved = true; void saveLayout(view.snapshot()).catch(logged('PagedViewHost: save layout')) }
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
    logged('PagedViewHost: open')(caught)
    props.onOpenError?.(caught)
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
    // a block cut by a page edge is drawn whole on both pages, each clipped to its part: only the copy the page shows is current
    if (!mark || !isOnShownPage(mark, page)) continue
    mark.classList.add('current')
    if (numbered) row.querySelectorAll<HTMLElement>(`mark.${SEARCH_MATCH_CONTINUED_CLASS}[data-search-part="${match.occurrence}"]`).forEach(part => part.classList.add('current'))
    first ??= mark
  }
  if (first && scrollToCurrent) { scrollToCurrent = false; first.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' }) }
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
// the current match changed (new results, or a step): marked where it is drawn. The pages move only on a step (revealCurrentMatch),
// as the lines view does: new results while typing leave the reader's place - and so the match the next step starts from - alone
watch(() => props.currentMatch, () => { for (const page of view?.shownPages() ?? []) markCurrentMatch(page) })
/** A search step: shows the current match (the page holding it is drawn first, if it is not shown) and centres its mark. */
async function revealCurrentMatch(block: number) {
  if (!view) return
  scrollToCurrent = true
  const shown = view
  await asJump(() => shown.jumpToBlock(block)).catch(logged('PagedViewHost: jump to match'))
  for (const page of view?.shownPages() ?? []) markCurrentMatch(page)
  scrollToCurrent = false                       // not found on a shown page: a later page fill must not pull the reader there
}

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
    await view.jumpToBlock(word.lineIndex).catch(logged('PagedViewHost: read-aloud jump'))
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
    if (!positionReady) snapshot.anchor = snapshots.get(props.documentKey)?.anchor ?? null
    rememberSnapshot(props.documentKey, snapshot)
  }
  host.value?.removeEventListener('scroll', onScroll)
  highlightWindow()?.CSS.highlights!.delete(READ_ALOUD_HIGHLIGHT)
  view?.dispose()
  view = null
})

defineExpose({
  /** Shows block `block` at the top (the TOC, search, links, line and section steps). */
  jumpToBlock: (block: number) => { const shown = view; return shown ? asJump(() => shown.jumpToBlock(block)).catch(logged('PagedViewHost: jumpToBlock')) : undefined },
  /** A search step: the current match shown, its mark centred. */
  revealCurrentMatch,
  goToPage: (page: number) => view?.goToPage(page).catch(logged('PagedViewHost: goToPage')),
  /** The thumbnails panel's source (drawing, page sizes, labels, the drawn-thumbnail cache). */
  thumbnailSource: () => thumbnailSource,
  topBlock: () => view?.topBlock() ?? props.initialBlock,
  /** The scrolling element (Ctrl+wheel zoom listens on it). */
  hostElement: () => host.value,
  state: () => view?.state(),
  /**
   * Brings a point of the shown pages (its screen rectangle, e.g. a bookmarked word) to the top of the view: scrolled
   * there along the strip, or, one page at a time, the page turned to it. `gap`: the space kept above it (CSS px).
   */
  revealRect: (rect: DOMRect, gap = 12) => {
    const scroller = host.value
    if (!scroller) return
    // the jump would put its block's start back at the top on its next pass
    view?.releaseJumpAnchor()
    const box = scroller.getBoundingClientRect()
    const mode = props.scrollMode ?? 'vertical'
    if (mode === 'vertical' || mode === 'wrapped') scroller.scrollTop += rect.top - box.top - gap
    else if (mode === 'horizontal-rtl' || mode === 'horizontal-ltr') {
      const page = pageAt(rect)
      if (page) scroller.scrollLeft += page.getBoundingClientRect().left - box.left
    } else if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) {
      view?.turnPage(rect.top >= box.bottom || (mode === 'page' && rect.left >= box.right) ? 1 : -1)
    }
  },
})

/** The drawn page holding a screen point. */
function pageAt(rect: DOMRect): HTMLElement | null {
  for (const page of host.value?.querySelectorAll<HTMLElement>('.paged-page') ?? []) {
    const box = page.getBoundingClientRect()
    if (rect.left >= box.left && rect.left <= box.right && rect.top >= box.top && rect.top <= box.bottom) return page
  }
  return null
}
</script>

<template>
  <div class="paged-view-frame">
    <!-- the PDF reader's loading bar: the document is laid out into pages first (jumps wait for it, pages never change after) -->
    <TopProgressBar v-if="layoutPercent !== null" :label="$t('components.pagedView.pagesLoading')" :percent="layoutPercent" :delay-ms="0" />
    <div ref="host" class="paged-view-scroll" :class="{ 'paper-white': paper === 'white', 'flat-pages': flat }" :style="customPaperStyle" :data-pages-number-place="settings.pagesNumberPlace" v-bind="scopeAttributes ?? {}" tabindex="0" @keydown="onSelectAllKey" />
  </div>
</template>

<style scoped>
.paged-view-frame {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.paged-view-scroll {
  /* fills its column as a split pane does (SplitPane.vue: flex 1, min-height 0) */
  flex: 1;
  min-height: 0;
  overflow: auto;
  /* the view keeps its own reading position: no browser scroll anchoring while pages are added below */
  overflow-anchor: none;
  /* the scrollbar's room kept from the start: it appears once the laid-out pages outgrow the window, and the pages (and a fit
     zoom) would shift sideways each time it comes or goes while the layout runs */
  scrollbar-gutter: stable;
  background: var(--bg-secondary);
  /* the paper follows the theme */
  --paged-page-background: var(--bg-primary);
  --paged-page-color: var(--text-primary);
}
.paged-view-scroll:focus { outline: none; }
/* white paper whatever the theme: dark text on it */
.paged-view-scroll.paper-white {
  --paged-page-background: #fff;
  --paged-page-color: #000;
  color-scheme: light;
}
/* flat pages: the paginator's own shadow around each page (pagedView.ts VIEW_CSS) off */
.paged-view-scroll.flat-pages :deep(.paged-page) {
  box-shadow: none;
}
.paged-view-scroll :deep(mark.search-match),
.paged-view-scroll :deep(mark.search-match-continued) {
  background: rgba(255, 165, 0, 0.4);
  color: inherit;
  border-radius: 2px;
}
.paged-view-scroll :deep(mark.search-match.current),
.paged-view-scroll :deep(mark.search-match-continued.current) {
  background: rgba(255, 165, 0, 0.9);
  color: #000;
}
</style>
