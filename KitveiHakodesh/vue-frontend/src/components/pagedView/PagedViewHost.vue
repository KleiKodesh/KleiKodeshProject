<script setup lang="ts">
// A Pages view over any windowed text source: the paginator of the FastDocView repo (KitveiHakodesh/FastDocView/paged-view,
// docs/paged-view/PAGED-VIEW-DESIGN.md there), shown in the app's WindowedScroller (one row per page, pair or wrapped row of
// pages: the paginator draws a row's pages into the row's element), the layout progress bar, the reading position, the kept and
// saved page index, search marks, read-aloud, Ctrl+A and the thumbnails' source. What a document type adds (its service
// calls, pictures, notes, own layout of tabs and the like, its stylesheet scope) comes in through the props.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { until, useDebounceFn, useEventListener } from '@vueuse/core'
import { WindowedScroller, WindowedScrollerRowSizes, type WindowedScrollerApi, type WindowedScrollerMoveSource } from 'vue-windowed-scroller'
import { isPaperColor, readableTextOn } from '@/utils/paperColor'
import { PAGED_LAYOUT_VERSION, PagedView, decodePagedLayout, encodePagedLayout, type PagedDocumentSource, type PagedEditReach, type PagedViewSnapshot, type ReadingAnchor, type PagedFit, type PagedScrollMode, type PagedSpreadMode, type PagedViewport } from '@fast-doc-view-paged'
import TopProgressBar from '@/components/TopProgressBar.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import { logged } from '@/utils/errorLog'
import { editTrail } from '@/features/fast-doc-view/editTrail'
import { SEARCH_MATCH_CONTINUED_CLASS } from '@/utils/searchMatchHighlight'
import { readAloudWordRange, type ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'
import { useSelectAllInContainer } from '@/composables/useSelectAllInContainer'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'
import PagedViewRow from './PagedViewRow.vue'
import { usePagedArrowKeys } from './usePagedArrowKeys'
import type { PagedThumbnailSource } from './PagedThumbImage.vue'

/** Where a document's finished page index is kept between openings (a compact binary, about 6 bytes a page). */
export interface PagedLayoutStore {
  /** The saved index for this paginator version (`key`), empty when there is none. */
  load(key: string): Promise<Uint8Array>
  save(key: string, data: Uint8Array): Promise<void>
}

const props = defineProps<{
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
  /** Attributes around the pages (the scroller and the paginator's measurer) and on thumbnail drawings (a document stylesheet's scope). */
  scopeAttributes?: Record<string, string>
  /** The in-document search marked in the text (the source's markForDisplay marks it; a change draws the pages again). */
  highlight?: { query: string; words: readonly string[] | null } | null
  /** The match the search bar is on (null = none): its block and which of that block's matches. */
  currentMatch?: { block: number; occurrence: number } | null
  /** The word being read aloud (null = none): its block and its letters - coloured on the page, followed. */
  readAloudWord?: ReadAloudWordMark | null
  /** Opening failed (the error is logged first). */
  onOpenError?: (caught: unknown) => void
  /**
   * Editing (a notebook): the pages are the one contenteditable host, as the continuous view's scroller is; the rows holding
   * the selection stay mounted, and Ctrl+A is the editor's.
   */
  editable?: boolean
  /** Another view of the document is open: its edits leave the reader's text here where it is, unless the focus is here. */
  isEditedElsewhere?: () => boolean
  /** The text read stays at its height whoever has the focus: a file written by another program is read again. */
  holdsReader?: () => boolean
  /** A page was drawn (its text is in): the document type's own work on it (editing locks, the caret put back). */
  pageFilled?: (page: HTMLElement) => void
  /** Told before a page's text is drawn, what it takes the place of still standing. */
  beforePageFilled?: () => void
  /** A row's pages were drawn or its row taken out (PagedViewRow): pages may have gone or moved to another row. */
  rowDrawn?: () => void
}>()
/** Where the page number goes (settingsStore pagesNumberPlace): bound on the scroller's viewport, paperSurface.css places it. */
const settings = useSettingsStore()

const emit = defineEmits<{
  /** The block at the top changed: the tab's reading position. */
  /** byJump: the top moved because the view jumped (search step, TOC, link), not because the reader scrolled. */
  topBlock: [block: number, byJump: boolean]
  /** The reader scrolled (wheel, touch, keys, the bar), one per scroll event; a landing or the view keeping its place is not that. */
  readerMove: []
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

const hostWindow = useHostWindow()
/** Holds the paginator's stylesheet and measurer (nothing visible), inside the document's stylesheet scope as the pages are. */
const engineHost = ref<HTMLElement | null>(null)
/** The scope element around the scroller: its size is the view's until the scroller exists. */
const scope = ref<HTMLElement | null>(null)
const scroller = ref<WindowedScrollerApi | null>(null)
/** The scroller's viewport: the scrolling element (Ctrl+wheel zoom, selection, keys). */
const host = computed(() => scroller.value?.scrollerElement ?? null)
// Ctrl+A selects the pages only, never the toolbar and panels around them (the continuous view's scoped select-all).
const { selectAll, isSelectAll } = useSelectAllInContainer(host)
watch(isSelectAll, (on) => emit('selectAll', on))
function onSelectAllKey(event: KeyboardEvent) {
  if (props.editable) return                                    // the editor's own select all
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.code !== 'KeyA') return
  if ((event.target as HTMLElement | null)?.closest('input, textarea')) return
  event.preventDefault()
  selectAll()
}
/** The document is being laid out into pages: 0-100, NaN while the index is still growing, null once all is laid out. */
const layoutPercent = ref<number | null>(null)
const view = shallowRef<PagedView | null>(null)
let disposed = false

// ── The rows the scroller lists (PagedView rows: they grow as the layout goes) ──
const rowCount = ref(0)
/** Their sizes, as told: whole once (rowsReplaced), then a change at a time (rowsChanged). */
const rowSizes = shallowRef(WindowedScrollerRowSizes.of([]))
const crossSize = ref(0)
/** Bumped on every change of the rows: the rows shown are drawn again. */
const rowsVersion = ref(0)
/** How the scroller lists the rows (PagedView.arrangement): a change of axis, direction or snapping makes a new scroller. */
const arrangement = shallowRef<ReturnType<PagedView['arrangement']>>({ axis: 'vertical', isRightToLeft: false, snap: false })
// Left / Right turn the page while reading: Left is the next one, as the toolbar's page buttons; pages in a row from left to right: Right.
usePagedArrowKeys(host, {
  isEditable: () => props.editable,
  isNextLeft: () => arrangement.value.axis !== 'horizontal' || arrangement.value.isRightToLeft,
  isPageFit: () => props.fit === 'page',
  turnPage: (step) => { view.value?.turnPage(step) },
})
/** Where the scroller opens: set once the layout has reached the reading position (the scroller is created then, at it). */
const opening = shallowRef<{ row: number; offset: number } | null>(null)
const scrollerKey = ref(0)
/** Where a row's pages start: the page-at-a-time scroller comes to rest at a page's top, not at the gap above it. */
const rowLead = ref(0)

function readRows() {
  const shown = view.value
  if (!shown) return
  rowCount.value = shown.rowCount
  crossSize.value = shown.rowCrossSize()
  rowLead.value = shown.rowLead()
  rowsVersion.value++
}

/** Scrolls across the rows (a vertical arrangement's sideways scroll): `left` from the left edge, in either direction. */
let pendingAcross: number | null = null
/** The scroller opened its rows (a new scroller has none until then: a sideways scroll would be clamped away). */
let isScrollerOpen = false
function applyAcross() {
  const element = host.value
  if (pendingAcross === null || !element || !isScrollerOpen) return
  const left = pendingAcross
  pendingAcross = null
  const isRightToLeft = hostWindow.getComputedStyle(element).direction === 'rtl'
  // in a right-to-left viewport scrollLeft is measured from the right edge, negative
  element.scrollLeft = isRightToLeft ? left - Math.max(0, element.scrollWidth - element.clientWidth) : left
}

const viewport: PagedViewport = {
  firstVisible() {
    const at = scroller.value?.readFirstVisible()
    return at ? { row: at.index, offset: at.offsetWithinRow } : null
  },
  size() {
    const element = host.value ?? scope.value
    return element ? { width: element.clientWidth, height: element.clientHeight } : { width: 0, height: 0 }
  },
  async showRow(row, offset) {
    // a jump while the view opens: its rows are not there yet (PagedView asks again if the place is another row by then)
    if (!scroller.value) await until(scroller).toBeTruthy()
    return disposed ? false : scroller.value!.scrollToIndex(row, { offsetPx: offset })
  },
  isRowShown: (row) => scroller.value?.isRowRendered(row) ?? false,
  scrollAcross(left) {
    pendingAcross = left
    // after the rows took their new size (the next render)
    void nextTick(applyAcross)
  },
  // VS Code: viewModelImpl.ts onDidChangeContentOrInjectedText (!_hasFocus && getAttachedEditorCount() >= 2)
  holdsText: () => !!props.holdsReader?.() || !!props.isEditedElsewhere?.() && !(hostWindow.document.hasFocus() && host.value?.contains(hostWindow.document.activeElement)),
  rowsChanged(change) {
    // rows taken out with what they hold (the caret): told in the live test's log, with the layout that did it
    if (change.removed > 0) editTrail('page rows replaced', () => ({ at: change.at, removed: change.removed, inserted: change.inserted, rows: view.value?.rowCount, ...view.value?.regionsTrail() }))
    if (change.removed > 0 || change.inserted > 0) {
      scroller.value?.replaceRows(change.at, change.removed, change.inserted)
      // the selection's rows go with their pages (found again from the selection once drawn)
      const { at, removed, inserted } = change
      if (pinnedRows.value.some((row) => row >= at)) pinnedRows.value = pinnedRows.value.flatMap((row) => row < at ? [row] : row < at + removed ? [] : [row + inserted - removed])
    }
    // (told while the view opens too: it is the only word of them)
    rowSizes.value = change.sizes.reduce((sizes, { at, removed, added }) => sizes.replaced(at, removed, added), rowSizes.value)
    readRows()
    return nextTick()
  },
  rowsReplaced(start, sizes) {
    editTrail('page rows all replaced', () => ({ start, rows: view.value?.rowCount, ...view.value?.regionsTrail() }))
    rowSizes.value = WindowedScrollerRowSizes.of(sizes)
    readRows()
    if (!opening.value) return                                   // not open yet: it opens where the reading position is then
    const next = view.value!.arrangement()
    const current = arrangement.value
    if (next.axis !== current.axis || next.isRightToLeft !== current.isRightToLeft || next.snap !== current.snap || !scroller.value) {
      // another axis or direction: a new scroller, opened at the reading position
      arrangement.value = next
      opening.value = start
      isScrollerOpen = false
      scrollerKey.value++
      return
    }
    void scroller.value.restart(start.row, start.offset)
  },
}

/** The scroller asks for rows past the laid-out ones: they come as the layout goes (after the count reached the scroller). */
async function ensureRows(_start: number, end: number) {
  if (end <= rowCount.value || !view.value) return
  await view.value.whenRows(end)
  await nextTick()
}

let layoutSaved = false
let lastPage = -1, lastTotal = -1, lastLaidOut = -1
function reportPage() {
  const info = view.value?.pageInfo()
  const laidOut = view.value?.laidOutPageCount() ?? 0
  if (!info || (info.page === lastPage && info.total === lastTotal && laidOut === lastLaidOut)) return
  lastPage = info.page; lastTotal = info.total; lastLaidOut = laidOut
  emit('pageInfo', { page: info.page, total: info.total, laidOut })
}

/** The thumbnails panel's source: the paginator's own page drawing, scaled; a bounded cache of drawn pages (per view). */
const thumbnailSource: PagedThumbnailSource = {
  draw: (page, container, width) => view.value ? view.value.drawThumbnail(page, container, width) : Promise.resolve(false),
  aspect: page => view.value?.pageAspect(page) ?? 1 / Math.SQRT2,
  label: page => view.value?.pageLabel(page) ?? null,
  cache: new Map(),
  changes: shallowRef({ from: 0, to: -1, version: 0 }),
  drawingAttributes: props.scopeAttributes,
}

let lastTop = -1
/** False until the scroller opened at the reading position: the top before that is not the reader's position. */
let positionReady = false
/** The view moved: by the reader, or by a landing (a jump: search step, TOC, link - byJump). */
function onMove(source: WindowedScrollerMoveSource) {
  const shown = view.value
  if (!shown) return
  reportPage()
  if (!positionReady) return
  if (source === 'reader') emit('readerMove')
  const top = shown.topBlock()
  if (top !== lastTop) { lastTop = top; emit('topBlock', top, source === 'landing') }
  const anchor = shown.position()
  if (anchor) emit('position', anchor)
}
function onMoveEnd(source: WindowedScrollerMoveSource) {
  onMove(source)
  // pages whose blocks could not be read are tried again
  view.value?.viewportMoved()
}
function onOpened() {
  isScrollerOpen = true
  positionReady = true
  // a fit is made for the window beside its scrollbars, which are there only now; the size told before a page was laid out fitted
  // nothing. LibreOffice does it whenever its edit window has its size (viewport.cxx SwView::OuterResizePixel, InnerResizePixel)
  if (props.fit) view.value?.viewportResized()
  applyAcross()
  reportPage()
}

// ── Editing: the rows holding the selection's ends stay mounted (windowing never takes the caret away) ──
const pinnedRows = shallowRef<number[]>([])
function rowOfNode(node: Node | null): number | null {
  const element = node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
  const row = element?.closest<HTMLElement>('.paged-row[data-row]')
  return row && host.value?.contains(row) ? Number(row.dataset.row) : null
}
function pinSelectionRows() {
  if (!props.editable) return
  const selection = hostWindow.getSelection()
  const rows = [rowOfNode(selection?.anchorNode ?? null), rowOfNode(selection?.focusNode ?? null)].filter((row): row is number => row !== null)
  // kept while the selection is elsewhere for a moment (a page drawn again takes it out, the editor puts it back)
  if (rows.length === 0) return
  const unique = [...new Set(rows)].sort((a, b) => a - b)
  if (unique.join() !== pinnedRows.value.join()) pinnedRows.value = unique
}
useEventListener(hostWindow.document, 'selectionchange', pinSelectionRows)
// the rows moved (the layout went on, an edit before the caret): the selection's rows found again once they are drawn
watch(rowsVersion, () => { void nextTick(pinSelectionRows) })

// the window changed size: wrapped rows may fit another number of pages, a fit zooms again
useHostResizeObserver(scope, () => view.value?.viewportResized())

onMounted(async () => {
  try {
    const [source, saved] = await Promise.all([props.openSource(), loadSavedLayout().catch(logged('PagedViewHost: saved layout'))])
    if (disposed || !engineHost.value) return
    // a finished layout from the disk is not saved again; a part-finished one is, once it completes
    const startSnapshot = saved
    // (a kept view left right after an edit has runs that have not met: not finished)
    const isFinished = startSnapshot !== undefined && startSnapshot.layout.regions.length > 0 && startSnapshot.layout.regions.every(region => region.kind === 'run' && region.run.next === null)
    const shown = new PagedView(engineHost.value, source, {
      zoom: props.zoom / ZOOM_CONFIG.DEFAULT, decorate: props.decorate, levelColumnEnds: props.levelColumnEnds,
      fit: props.fit ?? null,
      // the page number in Hebrew numerals (gematria), as a sefer is numbered, where the document names no format of its own
      markerNumberFormat: 'hebrew1',
      scrollMode: props.scrollMode ?? 'vertical',
      spread: props.spread ?? 'none',
      onZoomChange: zoom => emit('zoomChange', zoom * ZOOM_CONFIG.DEFAULT),
      snapshot: startSnapshot,
      viewport,
      onBeforePageFilled: () => props.beforePageFilled?.(),
      onPageFilled: (page) => { props.pageFilled?.(page); markCurrentMatch(page); paintReadAloudWord() },
      onLayoutProgress: percent => {
        layoutPercent.value = percent
        reportPage()
        tellLaidOut()
        // the whole document is laid out: save it (once per view) for the next opening
        if (percent === null && !layoutSaved && view.value) { layoutSaved = true; void saveLayout(view.value.snapshot()).catch(logged('PagedViewHost: save layout')) }
      },
    })
    // every way blocks are laid out later (shown, or an idle step): an edit of several paragraphs is one of them
    shown.onDirtyMeasured = dirtyMeasured
    // (one made on a screen of another scale the view does not take: the one it makes is saved in its place)
    layoutSaved = isFinished && shown.laidOutPageCount() > 0
    view.value = shown
    // the kept position is used only when the tab still is where it was left (a toggle to the continuous view and back, or a jump from
    // elsewhere, opens at its block); the kept pages are used either way
    if (shown.hasSnapshotPosition && shown.snapshotPositionBlock !== props.initialBlock) shown.clearSnapshotPosition()
    const anchor = props.initialAnchor && props.initialAnchor.block === props.initialBlock ? props.initialAnchor
      : props.initialBlock > 0 ? { block: props.initialBlock, offset: 0, delta: 0 } : null
    // the scroller is made once the layout reached the reading position, and opens there (the progress bar shows meanwhile)
    const start = await shown.openingPosition(anchor)
    if (disposed) return
    arrangement.value = shown.arrangement()
    readRows()
    opening.value = start
  } catch (caught) {
    logged('PagedViewHost: open')(caught)
    props.onOpenError?.(caught)
  }
})

// ── Moving the view: along the rows by the scroller's landings (a nudge is a landing: byJump), across them directly ──
/** How far a screen rectangle lies past a line `fraction` of the way into the viewport, along the scrolling axis (CSS px). */
function alongDistance(rect: DOMRect, fraction: number): number {
  const box = host.value!.getBoundingClientRect()
  if (arrangement.value.axis === 'vertical') return rect.top - (box.top + box.height * fraction)
  return arrangement.value.isRightToLeft ? (box.right - box.width * fraction) - rect.right : rect.left - (box.left + box.width * fraction)
}
/** The rectangle lies within the viewport along the scrolling axis. */
function isAlongInView(rect: DOMRect): boolean {
  const box = host.value!.getBoundingClientRect()
  return arrangement.value.axis === 'vertical' ? rect.top >= box.top && rect.bottom <= box.bottom : rect.left >= box.left && rect.right <= box.right
}
/** Brings a rectangle into view across the rows ('nearest'), a vertical arrangement wider than the window. */
function revealAcross(rect: DOMRect) {
  const element = host.value
  if (!element || arrangement.value.axis !== 'vertical') return
  const box = element.getBoundingClientRect()
  if (rect.left < box.left) element.scrollLeft -= box.left - rect.left
  else if (rect.right > box.right) element.scrollLeft += Math.min(rect.right - box.right, rect.left - box.left)
}
/** Centres a rectangle in the view (a search match). */
function centreRect(rect: DOMRect) {
  if (!host.value) return
  scroller.value?.nudge(Math.round(alongDistance(rect, 0.5) + (arrangement.value.axis === 'vertical' ? rect.height : rect.width) / 2))
  revealAcross(rect)
}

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
  if (first && scrollToCurrent) { scrollToCurrent = false; centreRect(first.getBoundingClientRect()) }
}
/** A block cut by a page edge is drawn on two pages: the mark to scroll to is the one the page shows (not clipped away). */
function isOnShownPage(mark: HTMLElement, page: HTMLElement): boolean {
  const body = page.querySelector<HTMLElement>('.paged-page-body')
  if (!body) return false
  const rect = mark.getBoundingClientRect(), bodyRect = body.getBoundingClientRect()
  return rect.bottom > bodyRect.top && rect.top < bodyRect.bottom && rect.right > bodyRect.left && rect.left < bodyRect.right
}
// a new search or a new query: the pages are drawn again with the marks - once the typing and the search's growing word list
// (each step may add words) settle, not on every keystroke and step
const redrawMarks = useDebounceFn(() => view.value?.redraw(), 200)
watch(() => [props.highlight?.query, props.highlight?.words] as const, () => { void redrawMarks() })
// the current match changed (new results, or a step): marked where it is drawn. The pages move only on a step (revealCurrentMatch),
// as the lines view does: new results while typing leave the reader's place - and so the match the next step starts from - alone
watch(() => props.currentMatch, () => { for (const page of view.value?.shownPages() ?? []) markCurrentMatch(page) })
/** A search step: shows the current match (the page holding it is drawn first, if it is not shown) and centres its mark. */
async function revealCurrentMatch(block: number) {
  const shown = view.value
  if (!shown) return
  scrollToCurrent = true
  await shown.jumpToBlock(block).catch(logged('PagedViewHost: jump to match'))
  for (const page of view.value?.shownPages() ?? []) markCurrentMatch(page)
  scrollToCurrent = false                       // not found on a shown page: a later page fill must not pull the reader there
}

// the zoom the view set itself (a fit) comes back through the page: not applied again (it would undo the text column's centring)
watch(() => props.zoom, zoom => { if (view.value && Math.abs(view.value.getZoom() - zoom / ZOOM_CONFIG.DEFAULT) > 0.0005) view.value.setZoom(zoom / ZOOM_CONFIG.DEFAULT) })
watch(() => props.fit, fit => view.value?.setFit(fit ?? null))
watch(() => [props.scrollMode, props.spread] as const, ([scrollMode, spread]) => view.value?.setArrangement(scrollMode ?? 'vertical', spread ?? 'none'))

// ── Read aloud: the spoken word is coloured with the CSS Highlight API - the pages are measured once, so their HTML
// is never changed for it - and kept in view as the reading goes on (the continuous view's following) ──
const READ_ALOUD_HIGHLIGHT = 'kh-read-aloud'
type HighlightWindow = Window & { CSS: { highlights?: Map<string, unknown> }; Highlight?: new (...ranges: Range[]) => unknown }
function highlightWindow(): HighlightWindow | null {
  const win = hostWindow as unknown as HighlightWindow
  return win.CSS?.highlights && win.Highlight ? win : null
}
/** The word on the pages shown now: one range per drawn copy of its block (a block cut by a page edge is drawn twice). */
function readAloudRanges(): Range[] {
  const word = props.readAloudWord
  if (!view.value || !word) return []
  const ranges: Range[] = []
  for (const page of view.value.shownPages()) {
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
/** Moves the word into view (a third into the view) when it is out of it. */
function bringIntoView(range: Range) {
  if (!host.value) return
  const rect = range.getBoundingClientRect()
  if (!isAlongInView(rect)) scroller.value?.nudge(Math.round(alongDistance(rect, 1 / 3)))
  revealAcross(rect)
}
const nextFrame = () => new Promise<void>(resolve => hostWindow.requestAnimationFrame(() => resolve()))
/**
 * Colours the word and keeps it in view. A word on a page not drawn yet (the reading went on to the
 * next page): the view moves on, as a reader would, and the page is drawn - a few steps at most.
 * Only a word far away (the reader scrolled elsewhere) is jumped to: jumpToBlock shows the block's
 * START at the top, which for a block running over a page break is back on the page before.
 */
async function followReadAloudWord() {
  const word = props.readAloudWord
  if (!view.value || !word) { paintReadAloudWord(); return }
  let range = shownRange(paintReadAloudWord())
  for (let step = 0; !range && step < 3 && host.value && view.value; step++) {
    const forward = word.lineIndex >= view.value.topBlock()
    const length = arrangement.value.axis === 'vertical' ? host.value.clientHeight : host.value.clientWidth
    scroller.value?.nudge(Math.round(length * 0.8) * (forward ? 1 : -1))
    await nextFrame(); await nextFrame()
    if (props.readAloudWord !== word || !view.value) return
    range = shownRange(paintReadAloudWord())
  }
  if (!range && view.value) {
    await view.value.jumpToBlock(word.lineIndex).catch(logged('PagedViewHost: read-aloud jump'))
    if (props.readAloudWord !== word) return
    range = shownRange(paintReadAloudWord())
  }
  if (range) bringIntoView(range)
}
watch(() => props.readAloudWord, () => { void followReadAloudWord() })

onBeforeUnmount(() => {
  disposed = true
  const shown = view.value
  highlightWindow()?.CSS.highlights!.delete(READ_ALOUD_HIGHLIGHT)
  shown?.dispose()
})

/** The thumbnails of the pages drawn anew: out of the cache, drawn again where shown. */
function dropThumbnails(changed: { fromPage: number; toPage: number } | null | undefined) {
  if (!changed) return
  for (const page of [...thumbnailSource.cache.keys()]) if (page >= changed.fromPage && page <= changed.toPage) thumbnailSource.cache.delete(page)
  const changes = thumbnailSource.changes!
  changes.value = { from: changed.fromPage, to: changed.toPage, version: changes.value.version + 1 }
}

/** Pages over changed blocks laid out again (shown, or an idle step): their thumbnails dropped, the page count told again. */
const dirtyMeasured = (changed: Promise<{ fromPage: number; toPage: number } | null>) => { void changed.then((result) => { dropThumbnails(result); reportPage(); tellLaidOut() }) }

/** Who waits for every page to be laid out by the text as it is now. */
let layoutWaiters: (() => void)[] = []
function tellLaidOut() {
  if (layoutWaiters.length > 0 && view.value?.pageInfo().isExact) for (const tell of layoutWaiters.splice(0)) tell()
}

defineExpose({
  /** Shows block `block` at the top (the TOC, search, links, line and section steps). */
  jumpToBlock: async (block: number) => {
    if (!view.value) await until(view).toBeTruthy()              // its document still opens
    await view.value!.jumpToBlock(block).catch(logged('PagedViewHost: jumpToBlock'))
  },
  /** The page of a caret's place brought in; nothing moves when the scroller has it (the editor shows the caret's own line once drawn). */
  revealBlock: (block: number, offset?: number, sideOf?: (page: HTMLElement) => number | null) => view.value?.revealBlock(block, offset, sideOf).catch(logged('PagedViewHost: revealBlock')),
  /** A search step: the current match shown, its mark centred. */
  revealCurrentMatch,
  goToPage: (page: number) => view.value?.goToPage(page).catch(logged('PagedViewHost: goToPage')),
  /** Resolves once no page is left to be laid out again (those not shown are when the app is idle). */
  laidOutAnew: () => new Promise<void>((resolve) => { layoutWaiters.push(resolve); tellLaidOut() }),
  /** The pages as they are laid out now, kept for the next opening. */
  saveLayout: async () => { if (view.value) await saveLayout(view.value.snapshot()).catch(logged('PagedViewHost: save layout')) },
  /** The thumbnails panel's source (drawing, page sizes, labels, the drawn-thumbnail cache). */
  thumbnailSource: () => thumbnailSource,
  // until the view has opened at the reading position (the layout still on its way there) that position is its initial block, not 0
  topBlock: () => (opening.value != null && view.value ? view.value.topBlock() : props.initialBlock),
  /**
   * An edit replaced blocks [first, oldLast] by [first, newLast]: the pages from the edited one on are laid out again, the
   * pages showing changed blocks drawn again - all but `keep`, the page typed into, while its start and size stay. `reach`:
   * the blocks elsewhere that read otherwise (PagedEditReach); every other one is kept.
   */
  blocksChanged: async (first: number, oldLast: number, newLast: number, reach: PagedEditReach, keep: HTMLElement | null = null, drawnHtml?: string) => {
    layoutSaved = false                                           // laid out again: saved again once complete
    dropThumbnails(await view.value?.blocksChanged(first, oldLast, newLast, reach, keep, drawnHtml))
    editTrail('pages laid out', () => ({ first, oldLast, newLast, ...view.value?.regionsTrail() }))
  },
  /**
   * Blocks [first, last] read again, their count unchanged: only the shown pages are laid out again now (and their
   * thumbnails dropped); a page over the rest is laid out again when it is shown (PagedView.blocksRefetched).
   */
  blocksRefetched: async (first: number, last: number) => {
    const shown = view.value
    if (!shown) return
    layoutSaved = false
    await shown.blocksRefetched(first, last)
  },
  /**
   * An edit changed blocks in place, their count kept (a Replace All): `pairs` = [first, last, ...], the blocks really changed.
   * Only those and what they reach are laid out again: the shown pages now, the rest when idle (PagedView.blocksChangedInPlace).
   */
  blocksChangedInPlace: async (pairs: readonly number[], reach: PagedEditReach) => {
    const shown = view.value
    if (!shown) return
    layoutSaved = false
    await shown.blocksChangedInPlace(pairs, reach)
  },
  /** Headers and footers changed: those whose text did (null: any may have); `refresh`, where the sections may show others, reads those again (PagedView.headersChanged). */
  headersChanged: async (stories: readonly number[] | null, refresh?: () => Promise<void>) => {
    const shown = view.value
    if (!shown) { await refresh?.(); return }
    layoutSaved = false
    await shown.headersChanged(stories, refresh)
  },
  /** The browser changed the drawn block `node` is in (typing): it is drawn anew with its page (PagedView.typedInto). */
  typedInto: (node: Node) => view.value?.typedInto(node),
  /** The scrolling element (Ctrl+wheel zoom listens on it): the scroller's viewport, null until the view opened. */
  hostElement: () => host.value,
  state: () => view.value && { ...view.value.state(), idleSteps: view.value.idleSteps },
  /**
   * Brings a point of the shown pages (its screen rectangle, e.g. a bookmarked word) to the top of the view: moved there along
   * the rows, or, one page at a time, the page turned to it. `gap`: the space kept above it (CSS px).
   */
  revealRect: (rect: DOMRect, gap = 12) => {
    const element = host.value
    if (!element || !view.value) return
    const box = element.getBoundingClientRect()
    const mode = props.scrollMode ?? 'vertical'
    if (mode === 'vertical' || mode === 'wrapped') { scroller.value?.nudge(Math.round(rect.top - box.top - gap)); revealAcross(rect) }
    else if (mode === 'horizontal-rtl' || mode === 'horizontal-ltr') {
      // the page holding it at the start of the row
      const page = pageAt(rect)?.getBoundingClientRect()
      if (page) scroller.value?.nudge(Math.round(arrangement.value.isRightToLeft ? box.right - page.right : page.left - box.left))
    } else if (rect.bottom <= box.top || rect.top >= box.bottom || rect.right <= box.left || rect.left >= box.right) {
      view.value.turnPage(rect.top >= box.bottom || rect.left >= box.right ? 1 : -1)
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
    <div ref="scope" class="paged-view-scope" v-bind="scopeAttributes ?? {}">
      <div ref="engineHost" class="paged-view-engine" />
      <WindowedScroller
        v-if="view && opening"
        :key="scrollerKey"
        ref="scroller"
        class="paged-view-scroll reading-scroller"
        :class="{ 'paper-white': paper === 'white', 'flat-pages': flat }"
        :style="[customPaperStyle ?? {}, { '--paged-row-lead': `${rowLead}px` }, arrangement.axis === 'horizontal' ? { direction: arrangement.isRightToLeft ? 'rtl' : 'ltr' } : {}]"
        :data-pages-number-place="settings.pagesNumberPlace"
        tabindex="0"
        :count="rowCount"
        :row-sizes="rowSizes"
        :axis="arrangement.axis"
        :snap="arrangement.snap"
        cross-scrollbar
        :row-index-attribute="null"
        :initial-index="opening.row"
        :initial-offset-px="opening.offset"
        :ensure-rows="ensureRows"
        :pinned-indexes="editable ? pinnedRows : undefined"
        :contenteditable="editable ? 'true' : undefined"
        :spellcheck="editable ? 'false' : undefined"
        @keydown="onSelectAllKey"
        @move="onMove"
        @moveend="onMoveEnd"
        @opened="onOpened"
      >
        <template #row="{ index }">
          <PagedViewRow
            :view="view"
            :row="index"
            :size="index < rowSizes.length ? rowSizes.sizeAt(index) : 0"
            :cross-size="crossSize"
            :horizontal="arrangement.axis === 'horizontal'"
            :version="rowsVersion"
            :drawn="rowDrawn"
          />
        </template>
      </WindowedScroller>
    </div>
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
/* the document's stylesheet scope around the pages and the paginator's measurer; fills its column as a split pane does (SplitPane.vue: flex 1, min-height 0) */
.paged-view-scope {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
/* Vertical pages: the scrollbar follows the APP's direction (left in RTL, like the book view), not
   the document's (rtl unless <html dir="ltr">, as ContextMenu reads it). The pages lay themselves
   out LTR (pagedView.ts .paged-view-layer); a horizontal arrangement sets its own direction inline. */
.paged-view-scope > :deep(.windowed-scroller) {
  direction: rtl;
}
:global(html[dir='ltr']) .paged-view-scope > :deep(.windowed-scroller) {
  direction: ltr;
}
.paged-view-scope > :deep(.windowed-scroller) {
  flex: 1;
  min-height: 0;
}
/* the paginator's stylesheet and its hidden measurer (pagedView.ts): takes no room */
.paged-view-engine {
  position: absolute;
  width: 0;
  height: 0;
}
.paged-view-scope :deep(.paged-view-scroll) {
  background: var(--bg-secondary);
  /* the paper follows the theme */
  --paged-page-background: var(--bg-primary);
  --paged-page-color: var(--text-primary);
}
.paged-view-scope :deep(.paged-view-scroll:focus) { outline: none; }
/* page at a time: a row comes to rest at its page's top, not at the gap above it */
.paged-view-scope :deep(.paged-view-scroll .windowed-scroller-row) {
  scroll-margin-block-start: calc(-1 * var(--paged-row-lead));
}
/* white paper whatever the theme: dark text on it */
.paged-view-scope :deep(.paged-view-scroll.paper-white) {
  --paged-page-background: #fff;
  --paged-page-color: #000;
  color-scheme: light;
}
/* flat pages: the paginator's own shadow around each page (pagedView.ts VIEW_CSS) off */
.paged-view-scope :deep(.paged-view-scroll.flat-pages .paged-page) {
  box-shadow: none;
}
.paged-view-scope :deep(mark.search-match),
.paged-view-scope :deep(mark.search-match-continued) {
  background: rgba(255, 165, 0, 0.4);
  color: inherit;
  border-radius: 2px;
}
.paged-view-scope :deep(mark.search-match.current),
.paged-view-scope :deep(mark.search-match-continued.current) {
  background: rgba(255, 165, 0, 0.9);
  color: #000;
}
</style>
