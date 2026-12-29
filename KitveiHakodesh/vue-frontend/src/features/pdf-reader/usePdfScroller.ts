import { useTimeoutFn } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { AnnotationLayer, GlobalWorkerOptions, PDFWorker, PasswordResponses, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, type PDFStartDocument } from 'pdfjs-dist'
import { EventBus, LinkTarget, PDFFindController, PDFLinkService, PDFScriptingManager, PDFViewer, ScrollMode, SpreadMode } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { classifyPdfLoadError, reportPdfLoadFailure, type PdfLoadFailure } from './pdfLoadErrors'
import { createPdfJumpHistory } from './pdfJumpHistory'
import 'pdfjs-dist/web/pdf_viewer.css'
import { AnnotationEditorType } from 'pdfjs-dist'
import { HIGHLIGHT_COLORS_OPTION } from './usePdfEditing'
import { createPdfEditManagers } from './pdfEditManagers'
import { createPdfScriptingServices } from './pdfScripting'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { usePdfPixelSnap } from './usePdfPixelSnap'
import { usePdfScrollbarWidth } from './usePdfScrollbarWidth'
import { usePdfPageMemory } from './usePdfPageMemory'
import { forgetStartPages, readFileStamp, readStartPages, saveStartPages, type StartZoom } from './pdfStartPages'
import { usePdfViewHistory, type PdfPlace, type StoredView } from './usePdfViewHistory'
import { RANGE_CHUNK_BYTES, rangeTransportFor, type PdfRangeTransport } from './pdfRangeTransport'
import { PDF_RESOURCES_URL } from './pdfResources'
import { hostDiagLog } from '@/webview-host/hostDiagLog'
import { formatHebrewDateTime } from '@/utils/hebrewDateTime'
import { logged } from '@/utils/errorLog'

// A file of its own beside the page (vite.config.ts pdfjsResourcesPlugin), never inlined: an inlined worker had a
// ~1.8 MB data: url, which every console message of the worker carried to the app's DevTools listener
// (PdfOpenLog.WatchPage) at ~75 ms of the page's main thread each - tab switches stalled for seconds.
GlobalWorkerOptions.workerSrc = `${PDF_RESOURCES_URL}build/pdf.worker.min.mjs`
// The date of a note's popup in the viewer is the Hebrew date, as everywhere in the app (utils/hebrewDateTime.ts; the fork's hook).
AnnotationLayer.dateFormatter = (date) => formatHebrewDateTime(date)

/**
 * One PDF.js worker for every PDF view in the app (all windows run in one page), instead of a new
 * Web Worker per opened document. Documents are destroyed on their own (loadingTask.destroy());
 * the worker outlives them for a short while so the next open or tab switch skips its start-up,
 * and is terminated when no view has used it for that long.
 */
const PDF_WORKER_IDLE_MS = 60_000
let sharedPdfWorker: PDFWorker | null = null
let pdfWorkerUsers = 0
let pdfWorkerIdleTimer: ReturnType<typeof setTimeout> | null = null
function acquirePdfWorker(): PDFWorker {
  if (pdfWorkerIdleTimer != null) clearTimeout(pdfWorkerIdleTimer)
  pdfWorkerIdleTimer = null
  pdfWorkerUsers++
  if (!sharedPdfWorker || sharedPdfWorker.destroyed) sharedPdfWorker = new PDFWorker()
  return sharedPdfWorker
}
/**
 * The PDF.js worker the viewers share (null when none is running). The page editor copies pages
 * only between documents of one worker, so documents opened as page sources (openPdfSource) run
 * in this one too. (PDF.js keeps no reference to a worker it was given.)
 */
export function sharedPdfWorkerInUse(): PDFWorker | null {
  return sharedPdfWorker && !sharedPdfWorker.destroyed ? sharedPdfWorker : null
}
function releasePdfWorker() {
  pdfWorkerUsers = Math.max(0, pdfWorkerUsers - 1)
  if (pdfWorkerUsers > 0) return
  if (pdfWorkerIdleTimer != null) clearTimeout(pdfWorkerIdleTimer)
  pdfWorkerIdleTimer = setTimeout(() => {
    pdfWorkerIdleTimer = null
    if (pdfWorkerUsers > 0) return
    sharedPdfWorker?.destroy()
    sharedPdfWorker = null
  }, PDF_WORKER_IDLE_MS)
}

// PDF.js's decoder files (scanned books, Hebrew fonts, colour profiles), from the same pdfjs-dist
// as the engine (vite.config.ts pdfjsResourcesPlugin). Without them those pages render blank.
const RESOURCES = PDF_RESOURCES_URL

/** PDF.js's named zoom presets. */
export const SCALE_PRESETS = ['auto', 'page-actual', 'page-fit', 'page-width'] as const
export type ScalePreset = (typeof SCALE_PRESETS)[number]

export const MIN_SCALE = 0.25
export const MAX_SCALE = 5
const SCALE_STEP = 1.1
/** The reader stands still for this long: what is on screen is kept for the next start of the app. */
const KEEP_REST_MS = 2000
/** How long an open document waits for its saved start pages. */
const START_WAIT_MS = 1000
/** How long an open waits for the file's saved place before it shows the file from its start. */
const PLACE_WAIT_MS = 1000

export { ScrollMode, SpreadMode }

/** A reader's place in a document (usePdfScroller's viewState / open(source, keep)). */
export interface ViewState {
  pageNumber: number
  top?: number
  left?: number
  /** A preset name or a numeric scale as text (PDFViewer.currentScaleValue). */
  scaleValue: string
  rotation: number
  /** PDFViewer.setDocument resets these to vertical / no spreads, so a reopen in place sets them again. */
  scrollMode: number
  spreadMode: number
}

/** What the toolbar shows of the place: page, page count, page label, zoom. */
export interface ToolbarPlace {
  pageNumber: number
  pageCount: number
  pageLabel: string | null
  scale: number
  preset: ScalePreset | null
}
/** The toolbar's last place of each file opened in this session, by its address (the host's token for the open file). */
const lastToolbarPlaces = new Map<string, ToolbarPlace>()

/**
 * The PDF.js headless scroller (PDFViewer + EventBus), mounted in our own element.
 * No PDF.js UI: every toolbar, find bar and panel is ours and talks to it only through this.
 */
export function usePdfScroller(container: Ref<HTMLDivElement | null>, filePath: () => string | null) {
  const eventBus = new EventBus()
  // External links get target=_blank (never this page; usePdfExternalLinks sends them to the
  // system browser); link / outline jumps keep the reader's zoom.
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, ignoreDestinationZoom: true })
  const findController = new PDFFindController({ eventBus, linkService })
  // Page canvases on whole screen pixels: no browser resampling, text as sharp as drawn.
  const { snapNow } = usePdfPixelSnap(container, eventBus)
  usePdfScrollbarWidth(container, eventBus)
  /** Signature and comment managers for PDF.js's editors (dialogs: PdfEditDialogs.vue). */
  const editManagers = createPdfEditManagers(eventBus)
  /** Form-script alerts waiting to be shown (the view shows the first in the app's modal). */
  const scriptAlerts = ref<string[]>([])
  // Form scripts, sandboxed per viewer (pdfScripting.ts): updates and dialogs stay in this viewer's window.
  const scriptingManager = new PDFScriptingManager({
    eventBus,
    externalServices: createPdfScriptingServices({
      eventBus,
      hostWindow: useHostWindow(),
      resources: RESOURCES,
      dialogs: { alert: (message) => void (scriptAlerts.value = [...scriptAlerts.value, message]) },
    }),
  })
  const viewer = shallowRef<PDFViewer | null>(null)
  const pdfDocument = shallowRef<PDFDocumentProxy | null>(null)
  let loadingTask: PDFDocumentLoadingTask | null = null
  /** This view's hold on the shared PDF.js worker (taken at the first open, given back on unmount). */
  let pdfWorker: PDFWorker | null = null

  const pageNumber = ref(1)
  const pageCount = ref(0)
  const scale = ref(1)
  const rotation = ref(0)
  /** The preset in use, or null after a free zoom (wheel, pinch, typed %, +/-). */
  const preset = ref<ScalePreset | null>('page-width')
  const scrollMode = ref<number>(ScrollMode.VERTICAL)
  const spreadMode = ref<number>(SpreadMode.NONE)
  const loadError = ref<string | null>(null)
  /** The document's page labels (e.g. roman front matter), or null when they are just the page numbers. */
  const pageLabels = shallowRef<string[] | null>(null)
  /** Why the last open failed (pdfLoadErrors), for the pane's message and Retry. */
  const loadFailure = shallowRef<PdfLoadFailure | null>(null)
  /** True from an open until its first page is drawn (the progress bar). */
  const loading = ref(false)
  /** Percent of the open's steps done (OPEN_STEP_PERCENT): 0 at the start, 100 at the first drawn page. */
  const loadProgress = ref(Number.NaN)
  /** A protected document waiting for its password (PdfPasswordDialog). */
  const passwordRequest = shallowRef<{ incorrect: boolean; submit: (password: string) => void; cancel: () => void } | null>(null)
  /** Back / forward between the places jumps left (pdfJumpHistory). */
  const jumpHistory = createPdfJumpHistory(eventBus, viewer)
  // Drawn pages kept: 3; idle cleanup after 5 s; a jump cancels draws left behind (the old viewer's tuning).
  const pageMemory = usePdfPageMemory(container, eventBus, viewer, pdfDocument, () => startDocument?.releasePictures())
  linkService.setHistory(jumpHistory.linkHistory)
  /** Each PDF reopens at its last place, zoom, rotation, modes and side panel (PDF.js's ViewHistory). */
  const viewHistory = usePdfViewHistory(container, eventBus)
  /** The saved pages the viewer started on (pdfStartPages), while they stand for the document. */
  let startDocument: PDFStartDocument | null = null
  /** The stamp of the file those pages were of (pdfStartPages). */
  let startStamp = ''
  /** True from an open that can start on saved pages, unless there turn out to be none: no loading bar. */
  const startsOnSaved = ref(false)
  function endStart() {
    startDocument?.destroy()
    startDocument = null
    startsOnSaved.value = false
  }
  function keepStartPages(resting = false) {
    const doc = startDocument?.document ?? pdfDocument.value
    // Never of a protected document: its pages would lie readable on disk.
    // Saved pages kept again before the file is open: whether they are still right is not known yet.
    const stamp = pdfDocument.value ? fileStamp : startStamp
    if (viewer.value && doc && file && stamp != null && !openedPassword) saveStartPages(file, stamp, viewer.value, doc, resting)
  }
  /** What was on screen when it was last kept while open. */
  let keptView = ''
  /** The reader rests: kept now too, as a closed or reloaded app leaves no time to do it. */
  function keepStartPagesWhileOpen() {
    const v = viewer.value
    if (!v || fileStamp == null) return
    const view = [file, fileStamp, rotation.value, ...[...v.visiblePageNumbers].map((n) => `${n}:${v.getPageView(n - 1)?.canvas?.width}`)].join('|')
    if (view === keptView) return
    keptView = view
    keepStartPages(true)
  }
  const { start: keepStartPagesSoon } = useTimeoutFn(keepStartPagesWhileOpen, KEEP_REST_MS, { immediate: false })
  for (const name of ['updateviewarea', 'pagerendered']) eventBus.on(name, () => keepStartPagesSoon())
  eventBus.on('pagerendered', () => (loading.value = false))

  eventBus.on('pagechanging', (e: { pageNumber: number }) => (pageNumber.value = e.pageNumber))
  eventBus.on('scalechanging', (e: { scale: number; presetValue?: string }) => {
    scale.value = e.scale
    preset.value = (SCALE_PRESETS as readonly string[]).includes(e.presetValue ?? '') ? (e.presetValue as ScalePreset) : null
  })
  eventBus.on('rotationchanging', (e: { pagesRotation: number; pageNumber: number }) => {
    rotation.value = e.pagesRotation
    // As PDF.js's app (onRotationChanging): the turned pages have other heights, so the view would land on another page.
    if (viewer.value) viewer.value.currentPageNumber = e.pageNumber
  })
  eventBus.on('scrollmodechanged', (e: { mode: number }) => {
    scrollMode.value = e.mode
    applyHorizontalDirection()
  })
  eventBus.on('spreadmodechanged', (e: { mode: number }) => (spreadMode.value = e.mode))

  function ensureViewer(): PDFViewer {
    if (viewer.value) return viewer.value
    const el = container.value
    if (!el) throw new Error('PDF scroller container is not mounted')
    const v = new PDFViewer({
      container: el,
      eventBus,
      linkService,
      findController,
      scriptingManager,
      // Editing on: the editors are switched from our edit toolbar (usePdfEditing).
      annotationEditorMode: AnnotationEditorType.NONE,
      annotationEditorHighlightColors: HIGHLIGHT_COLORS_OPTION,
      // Not in PDFViewerOptions' types; PDFViewer hands them to its AnnotationEditorUIManager.
      // PDF.js's floating "highlight" button stays off: it reads the global document's selection
      // (never a detached window's); ours: Highlight / Add note in the right-click menu (usePdfSelectionActions).
      // Detail view ON on purpose (PDF.js's default; the old viewer had it off): past the canvas cap,
      // the visible part of a zoomed page is drawn again at full sharpness. No canvas cap is set.
      ...({ enableDetailCanvas: true, signatureManager: editManagers.signatureManager, commentManager: editManagers.commentManager } as object),
    })
    linkService.setViewer(v)
    scriptingManager.setViewer(v)
    viewer.value = v
    // The PDF speed rig (e2e-hosted/pdf-glyph/pdf-perf.mjs) jumps, zooms and waits on the newest reader's pages.
    if (import.meta.env.VITE_KH_TEST_HOOKS === '1') (globalThis as { __khPdfViewer?: unknown }).__khPdfViewer = v
    return v
  }

  /** Where the reader is: page, top of the view, zoom and rotation - what a reload after a save restores. */
  let viewTop: { pageNumber: number; top?: number; left?: number } | null = null
  eventBus.on('updateviewarea', (e: { location?: { pageNumber: number; top?: number; left?: number } }) => {
    if (e.location) viewTop = { pageNumber: e.location.pageNumber, top: e.location.top, left: e.location.left }
  })
  function viewState(): ViewState {
    return {
      pageNumber: viewTop?.pageNumber ?? pageNumber.value,
      top: viewTop?.top,
      left: viewTop?.left,
      scaleValue: preset.value ?? String(scale.value),
      rotation: rotation.value,
      scrollMode: scrollMode.value,
      spreadMode: spreadMode.value,
    }
  }

  /**
   * Shows a saved place; the caller draws it (`update()`). PDFViewer draws at each step (zoom, turn, modes) the page shown
   * at that moment, which would be page 1 or a page the turn moved into view, and the reader's page would wait behind it.
   * So zoom and turn do not draw here (`defaultRenderingQueue` off, as for an app that draws by itself), and the modes,
   * which always draw, come last: they go to the current page first (_updateScrollMode, _updateSpreadMode). The pages are aligned to the
   * screen's pixels before the place is set, as they were when it was saved: else it moves a little on every reopen.
   */
  function setPlace(v: PDFViewer, place: PdfPlace, zoom?: StartZoom) {
    const page = Math.min(Math.max(1, place.pageNumber), v.pagesCount)
    const draws = v.defaultRenderingQueue
    v.defaultRenderingQueue = false
    try {
      v.currentPageNumber = page
      v.currentScaleValue = place.scaleValue
      if (place.rotation != null) v.pagesRotation = place.rotation
      if (place.scrollMode != null) v.scrollMode = place.scrollMode
      if (place.spreadMode != null) v.spreadMode = place.spreadMode
      // After the turn and the modes: they compute the preset anew.
      if (zoom && zoom.scaleValue === place.scaleValue && zoom.width === v.container.clientWidth && zoom.height === v.container.clientHeight) {
        v.restorePresetScale(zoom.scaleValue, zoom.scale)
      }
      v.currentPageNumber = page
    } finally {
      v.defaultRenderingQueue = draws
    }
    if (place.top == null) return
    snapNow()
    v.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: 'XYZ' }, place.left ?? null, place.top, null], allowNegativeOffset: true })
  }

  /** Bumped by each open: a late result or failure of an earlier open is ignored. */
  let openGeneration = 0
  /** How far each step of an open (step() names) brings the loading bar, up to the first drawn page. */
  const OPEN_STEP_PERCENT: Record<string, number> = {
    'worker ready': 10,
    'range transport': 25,
    'getDocument called': 30,
    'first progress': 45,
    'document loaded': 70,
    pagesinit: 85,
    'first page drawn': 100,
  }
  /** The open document's range transport (file size, byte ranges); null when opened by url or bytes. */
  const rangeTransport = shallowRef<PdfRangeTransport | null>(null)
  /**
   * Opens a PDF by URL, or from bytes (a just-saved file, reloaded without a cached read).
   * `keep`: show the new document at this place and zoom (from viewState()) instead of its saved
   * view (usePdfViewHistory). `placeElsewhere`: a jump (outline target) follows at 'documentinit';
   * the saved zoom and modes apply but not the saved place.
   */
  /** The password that opened the shown document: a reopen in place (keep, e.g. after a save) reuses it. */
  let openedPassword: string | null = null
  async function open(source: string | Uint8Array, keep?: ViewState, placeElsewhere = false) {
    viewTop = null
    placed.value = false
    const v = ensureViewer()
    const generation = ++openGeneration
    loadError.value = null
    loadFailure.value = null
    lastOpen = { source, keep, placeElsewhere }
    if (!keep) rememberToolbarPlace()
    if (typeof source === 'string') address = source
    reopening.value = keep || placeElsewhere ? null : (lastToolbarPlaces.get(addressKey() ?? '') ?? null)
    if (!keep) jumpHistory.reset()
    passwordRequest.value?.cancel()
    loading.value = true
    loadProgress.value = 0
    let passwordCancelled = false
    let password = keep ? openedPassword : null
    // Steps of this open go to the app's own log (logs\pdf-open.log), so a stuck open can be read afterwards.
    const openedAt = performance.now()
    let stage = 'start'
    const step = (s: string, extra = '') => {
      stage = s
      // The bar fills by the steps to the first drawn page; never backward.
      const reached = OPEN_STEP_PERCENT[s]
      if (reached != null && generation === openGeneration && !(loadProgress.value >= reached)) loadProgress.value = reached
      hostDiagLog('pdf', `#${generation} ${s} +${Math.round(performance.now() - openedAt)} ms${extra ? ' ' + extra : ''}`)
    }
    step('open', typeof source === 'string' ? source.slice(0, 100) : `bytes ${source.length}`)
    // A document that loaded but never drew: what the viewer and its container look like, and whether
    // the worker still answers (getPage). Dumped after 5 s and 15 s of an open that is still loading.
    const dumpStuckState = async (after: string) => {
      if (generation !== openGeneration || !loading.value) return
      const c = container.value
      const view = viewer.value
      const first = view?.getPageView(0)
      const doc = pdfDocument.value
      let getPageAnswer = 'no document yet'
      if (doc) {
        const askedAt = performance.now()
        getPageAnswer = await Promise.race([
          doc.getPage(1).then(() => `answered in ${Math.round(performance.now() - askedAt)} ms`),
          new Promise<string>((resolve) => setTimeout(() => resolve('NO ANSWER in 4 s'), 4000)),
        ]).catch((e) => `FAILED ${e instanceof Error ? e.message : String(e)}`)
      }
      // The worker's side of drawing page 1 (its drawing instructions) and the main thread's side (fonts, resources).
      let opListAnswer = 'no document yet'
      if (doc) {
        const askedAt = performance.now()
        opListAnswer = await Promise.race([
          doc.getPage(1).then((p) => p.getOperatorList()).then((l) => `${l.fnArray.length} ops in ${Math.round(performance.now() - askedAt)} ms`),
          new Promise<string>((resolve) => setTimeout(() => resolve('NO ANSWER in 4 s'), 4000)),
        ]).catch((e) => `FAILED ${e instanceof Error ? e.message : String(e)}`)
      }
      // PDF.js draws from requestAnimationFrame callbacks, which a page the browser treats as hidden never gets.
      const frameAnswer = await Promise.race([
        new Promise<string>((resolve) => (c?.ownerDocument.defaultView ?? window).requestAnimationFrame(() => resolve('fires'))),
        new Promise<string>((resolve) => setTimeout(() => resolve('NEVER fires (2 s)'), 2000)),
      ])
      // The window this code runs in (PDF.js's own scheduling uses it), which can differ from the window the pages are drawn in.
      const ownFrameAnswer = await Promise.race([
        new Promise<string>((resolve) => window.requestAnimationFrame(() => resolve('fires'))),
        new Promise<string>((resolve) => setTimeout(() => resolve('NEVER fires (2 s)'), 2000)),
      ])
      const sameWindow = (c?.ownerDocument.defaultView ?? window) === window
      const fontSet = c?.ownerDocument.fonts
      const faces = fontSet ? [...fontSet] : []
      const notLoaded = faces.filter((f) => f.status !== 'loaded').map((f) => `${f.family}:${f.status}`).slice(0, 6).join(',')
      const resources = performance.getEntriesByType('resource')
        .filter((e) => e.name.includes('pdfjs-dist-res'))
        .map((e) => `${e.name.split('pdfjs-dist-res/')[1]}:${Math.round(e.duration)}ms`).slice(-10).join(', ')
      hostDiagLog('pdf', `#${generation} STUCK DETAIL after ${after}: operator list ${opListAnswer}; fonts ${faces.length} (not loaded: ${notLoaded || 'none'}), status ${fontSet?.status}; ` +
        `pdf.js resources fetched by the page: ${resources || 'none'}; document hidden=${c?.ownerDocument.hidden} visibility=${c?.ownerDocument.visibilityState}; animation frames ${frameAnswer}; hasFocus=${c?.ownerDocument.hasFocus()}; ` +
        `code's own window: same as drawing window=${sameWindow} visibility=${document.visibilityState} animation frames ${ownFrameAnswer} url=${location.href.slice(0, 50)}`)
      hostDiagLog('pdf', `#${generation} STILL LOADING after ${after}, last step "${stage}", progress ${loadProgress.value}; ` +
        `container ${c ? `${c.clientWidth}x${c.clientHeight} visible=${c.offsetParent !== null} inDocument=${c.isConnected}` : 'none'}; ` +
        `viewer pages ${view?.pagesCount ?? '-'} scale ${view?.currentScale ?? '-'} page1 renderingState ${first?.renderingState ?? '-'} ` +
        `canvas ${first?.canvas ? `${first.canvas.width}x${first.canvas.height}` : 'none'} size ${first ? `${Math.round(first.width)}x${Math.round(first.height)}` : '-'}; getPage(1) ${getPageAnswer}`)
    }
    setTimeout(() => void dumpStuckState('5 s'), 5000)
    setTimeout(() => void dumpStuckState('15 s'), 15000)
    try {
      // Another file in this view: the old document is detached before it is destroyed (as on unmount). A reopen in
      // place (keep, after a save) keeps showing it until the new one replaces it, so it is not detached.
      if (!keep && (pdfDocument.value || startDocument)) {
        keepStartPages()
        v.setDocument(null as never)
        linkService.setDocument(null)
        pdfDocument.value = null
      }
      // The viewer starts on what was kept of the file, while the file itself is being opened.
      // A document made of bytes (page edits) is not the file on disk: nothing is kept of it.
      file = typeof source === 'string' ? (filePath() ?? addressKey() ?? null) : null
      const saved = !keep && !placeElsewhere && file ? readStartPages(file, v.container.ownerDocument) : null
      fileStamp = null
      const stampRead = (saved?.stamp ?? (file ? readFileStamp(file) : Promise.resolve(null))).then((stamp) => {
        if (generation === openGeneration) fileStamp = stamp
        return stamp
      })
      endStart()
      startsOnSaved.value = !!saved
      /** The document is open and was shown by itself: saved pages that come after that are not needed. */
      let shownWithoutStart = false
      const showDocument = (shown: PDFDocumentProxy, stored: StoredView | null, pages: PDFPageProxy[], { late, zoom }: { late?: Promise<StoredView | null>; zoom?: StartZoom } = {}) => {
        eventBus.on('pagesinit', () => step('pagesinit'), { once: true })
        eventBus.on('pagerendered', (e: { pageNumber: number }) => step('first page drawn', `page ${e.pageNumber}`), { once: true })
        pageCount.value = shown.numPages
        pageLabels.value = null
        v.setDocument(shown)
        // setDocument puts the viewer back to vertical scrolling without spreads, with no event.
        scrollMode.value = v.scrollMode
        spreadMode.value = v.spreadMode
        linkService.setDocument(shown)
        eventBus.on('pagesinit', () => {
          if (generation !== openGeneration) return // another file was opened before this one had its pages
          // Their real size, before the place is set.
          for (const page of pages) v.getPageView(page.pageNumber - 1)?.setPdfPage(page)
          if (late) {
            // Shown from its start meanwhile; nothing is saved until the place is known.
            v.currentScaleValue = 'page-width'
            const shownAt = v.container.scrollTop
            void late.then((view) => {
              if (generation !== openGeneration) return
              // The reader already moved on: they stay where they are.
              if (v.container.scrollTop !== shownAt) viewHistory.markInitialViewSet()
              else viewHistory.applyInitialView(v, view, 'page-width', (place) => setPlace(v, place), placeElsewhere)
              v.update()
            })
          } else if (keep) {
            setPlace(v, keep)
            viewHistory.markInitialViewSet()
          } else viewHistory.applyInitialView(v, stored, 'page-width', (place) => setPlace(v, place, zoom), placeElsewhere)
          // As PDF.js's app after setInitialView: always update (draws, and the first save).
          v.update()
          pageNumber.value = v.currentPageNumber // a new document starts at page 1 with no event
          reopening.value = null
          placed.value = true
          eventBus.dispatch('documentinit', { source: null })
        }, { once: true })
      }
      const started = saved?.kept.then(async (kept) => {
        const start = kept?.start
        if (!start || shownWithoutStart || generation !== openGeneration) {
          start?.destroy()
          if (generation === openGeneration) startsOnSaved.value = false
          return
        }
        const stored = await viewHistory.begin(start.document, address)
        const pages = await Promise.all(start.pageNumbers.map((n) => start.document.getPage(n)))
        if (shownWithoutStart || generation !== openGeneration) return start.destroy()
        startDocument = start
        startStamp = kept.stamp
        step('started on saved pages', start.pageNumbers.join(','))
        showDocument(start.document, stored, pages, { zoom: kept.zoom })
      })
      void loadingTask?.destroy()
      if (!pdfWorker) pdfWorker = acquirePdfWorker()
      step('worker ready')
      // Random access: only the parts the shown pages need are read, never the whole file
      // (pdfRangeTransport.ts). Hosts without Range answers: the file by url.
      const range = typeof source === 'string' ? await rangeTransportFor(source) : null
      if (generation !== openGeneration) return
      step('range transport', range ? `size ${range.size}` : 'none (the file by url)')
      loadingTask = getDocument({
        worker: pdfWorker,
        ...(typeof source === 'string'
          ? (range ? { range, rangeChunkSize: RANGE_CHUNK_BYTES, disableAutoFetch: true, disableStream: true } : { url: source })
          : { data: source.slice() }),
        ...(password ? { password } : {}),
        cMapUrl: `${RESOURCES}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${RESOURCES}standard_fonts/`,
        wasmUrl: `${RESOURCES}wasm/`,
        iccUrl: `${RESOURCES}iccs/`,
        // XFA forms: PDFViewer draws them in its XFA layer; their values save like other form fields.
        enableXfa: true,
      })
      step('getDocument called')
      let firstProgress = true
      loadingTask.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
        // Not loaded / total: only the needed ranges are read, so that share never reaches 100 %.
        if (firstProgress && generation === openGeneration) { firstProgress = false; step('first progress', `${loaded} of ${total}`) }
      }
      // Protected document: ask (PdfPasswordDialog); Cancel hands PDF.js an error, as its password_prompt.js.
      loadingTask.onPassword = (updateCallback: (password: string | Error) => void, reason: number) => {
        if (generation !== openGeneration) return
        // Protected since: pages kept of it before must not stay readable on disk.
        if (file) forgetStartPages(file)
        let answered = false
        const answer = (value: string | Error) => {
          if (answered) return
          answered = true
          passwordRequest.value = null
          updateCallback(value)
        }
        passwordRequest.value = {
          incorrect: reason === PasswordResponses.INCORRECT_PASSWORD,
          submit: (value) => { password = value; answer(value) },
          cancel: () => {
            passwordCancelled = true
            answer(new Error('Password prompt cancelled.'))
          },
        }
      }
      const doc = await loadingTask.promise
      if (generation !== openGeneration) return
      step('document loaded', `${doc.numPages} pages`)
      // Not longer than this: the service that keeps them may still be starting with the app.
      if (started && !startDocument) await Promise.race([started, new Promise((resolve) => setTimeout(resolve, START_WAIT_MS))])
      if (generation !== openGeneration) return
      if (!startDocument) shownWithoutStart = true
      if (shownWithoutStart) startsOnSaved.value = false
      const start = startDocument
      const isSameFile = !start || (await stampRead) === startStamp
      if (generation !== openGeneration) return
      if (start && !(isSameFile && start.attach(doc))) {
        // The file is another one now: opened as if nothing was kept.
        endStart()
        v.setDocument(null as never)
      }
      rangeTransport.value = range
      openedPassword = password
      if (!startDocument) {
        // The service may still be starting with the app: the document does not wait for its place longer than this.
        const place = viewHistory.begin(doc, address)
        const notYet = Symbol('place not read yet')
        const inTime = await Promise.race([place, new Promise<typeof notYet>((resolve) => setTimeout(() => resolve(notYet), PLACE_WAIT_MS))])
        const stored = inTime === notYet ? null : inTime
        if (generation !== openGeneration) return
        const startPage = keep?.pageNumber ?? (placeElsewhere ? null : stored?.page)
        void doc.getPage(1).catch(() => {}) // setDocument asks for it and reports a failure
        // The reader's page itself, before the viewer has any pages: it then opens right there. Asked later, page 1 was
        // drawn first; and the page had page 1's size until it came, so a place in it, which counts from the page's
        // bottom, moved by the difference on every reopen.
        const readerPage = startPage && startPage <= doc.numPages ? await doc.getPage(startPage).catch(logged('usePdfScroller: the reader\'s page')) : null
        if (generation !== openGeneration) return
        showDocument(doc, stored, readerPage ? [readerPage] : [], { late: inTime === notYet && !keep ? place : undefined })
      }
      pdfDocument.value = doc
      void scriptingManager.setDocument(doc)
      void doc.getPageLabels().then((labels) => {
        if (generation !== openGeneration || pdfDocument.value !== doc) return
        // As PDF.js's app: labels that only repeat the page numbers are ignored.
        if (!labels || labels.length !== doc.numPages || labels.every((l, i) => l === String(i + 1))) return v.setPageLabels(null)
        pageLabels.value = labels
        v.setPageLabels(labels)
      }).catch(logged('usePdfScroller: getPageLabels'))
    } catch (err) {
      if (generation !== openGeneration) return
      step('FAILED', err instanceof Error ? `${err.name}: ${err.message}` : String(err))
      loading.value = false
      if (startDocument) {
        endStart()
        v.setDocument(null as never)
        linkService.setDocument(null)
      }
      startsOnSaved.value = false
      reopening.value = null
      passwordRequest.value = null
      loadError.value = err instanceof Error ? err.message : String(err)
      loadFailure.value = classifyPdfLoadError(err, passwordCancelled)
      reportPdfLoadFailure(typeof source === 'string' ? source : null, err, loadFailure.value)
    }
  }
  /** The shown file's address; a reopen from bytes (a save) is still that file. */
  let address: string | null = null
  /** What its start pages are kept by: its path, or its address when it has none (then for this session only). */
  let file: string | null = null
  /** That file's size and time when it was opened (null: not known yet, or no such file): what is kept is of that very file. */
  let fileStamp: string | null = null
  /** The last open's arguments, for Retry. */
  let lastOpen: { source: string | Uint8Array; keep?: ViewState; placeElsewhere: boolean } | null = null
  const retryOpen = () => lastOpen && open(lastOpen.source, lastOpen.keep, lastOpen.placeElsewhere)

  /** The shown document (or its saved pages) stands at its first place: before that a jump would be overridden by it. */
  const placed = ref(false)
  /** Runs an edit now, or, while saved pages stand for the file, once the file itself is open: it goes into that. */
  function whenOpen(edit: () => void) {
    if (pdfDocument.value) return edit()
    const generation = openGeneration
    const stop = watch([pdfDocument, loadFailure], ([doc]) => {
      stop()
      if (doc && generation === openGeneration) edit()
    }, { flush: 'post' }) // after what starts anew with a document
  }

  const goToPage = (n: number) => {
    if (viewer.value && n >= 1 && n <= pageCount.value) viewer.value.currentPageNumber = n
  }
  /** A page jump (page box, first / last, Home / End, thumbnails): remembered for Back (pdfJumpHistory). */
  const jumpToPage = (n: number) => {
    if (!viewer.value || n < 1 || n > pageCount.value || n === pageNumber.value) return
    jumpHistory.pushCurrentPosition()
    goToPage(n)
  }
  /** The label of page n (1-based): its page label when the document has them, else the number. */
  const pageLabel = (n: number) => pageLabels.value?.[n - 1] || String(n)
  /** The file's last toolbar place while it opens again (back to its tab): else the toolbar shows page 1 at 100 % first. */
  const reopening = shallowRef<ToolbarPlace | null>(null)
  const toolbarPlace = computed<ToolbarPlace>(() => reopening.value ?? {
    pageNumber: pageNumber.value,
    pageCount: pageCount.value,
    pageLabel: pageLabels.value ? pageLabel(pageNumber.value) : null,
    scale: scale.value,
    preset: preset.value,
  })
  /** The address without the reload mark a save adds (?kk-saved=). */
  const addressKey = () => address?.split('?')[0]
  function rememberToolbarPlace() {
    const key = addressKey()
    if (key && pdfDocument.value && !reopening.value) lastToolbarPlaces.set(key, toolbarPlace.value)
  }
  /** Go to a typed page: a page label first (as PDF.js's page box), else a page number. False when neither fits. */
  function goToPageLabel(text: string): boolean {
    const typed = text.trim()
    if (!typed) return false
    const index = pageLabels.value?.indexOf(typed) ?? -1
    if (index >= 0) return jumpToPage(index + 1), true
    const n = Number(typed)
    if (!Number.isInteger(n) || n < 1 || n > pageCount.value) return false
    jumpToPage(n)
    return true
  }
  /** Go to an outline / link destination (named or explicit), as PDF.js's own outline does. */
  const goToDestination = (dest: string | unknown[]) => linkService.goToDestination(dest)
  const setScale = (s: number) => {
    if (viewer.value) viewer.value.currentScale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, s))
  }
  const zoomIn = () => setScale(scale.value * SCALE_STEP)
  const zoomOut = () => setScale(scale.value / SCALE_STEP)
  /** Zoom by a factor keeping the point under `origin` (client x, y) still - wheel and pinch zoom. */
  const zoomBy = (factor: number, origin?: [number, number]) => {
    const target = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale.value * factor))
    viewer.value?.updateScale({ scaleFactor: target / scale.value, origin, drawingDelay: 400 })
  }
  const setPreset = (p: ScalePreset) => viewer.value && (viewer.value.currentScaleValue = p)
  const fitWidth = () => setPreset('page-width')
  const rotate = (delta: 90 | -90) => viewer.value && (viewer.value.pagesRotation = (rotation.value + delta + 360) % 360)

  /**
   * Which way the pages run in the sideways row (PDF.js lays them out along the container's own text direction):
   * from the right (right to left) or from the left. Applied to the container only while the row is sideways.
   */
  const horizontalDirection = ref<'rtl' | 'ltr'>('rtl')
  function applyHorizontalDirection() {
    const el = container.value
    if (!el) return
    const wanted = scrollMode.value === ScrollMode.HORIZONTAL ? horizontalDirection.value : ''
    if (el.style.direction === wanted) return
    el.style.direction = wanted
    viewer.value?.update()
  }
  const setScrollMode = (m: number) => {
    if (!viewer.value) return
    // the direction first, so the pages are laid out the right way round from the start
    if (container.value) container.value.style.direction = m === ScrollMode.HORIZONTAL ? horizontalDirection.value : ''
    viewer.value.scrollMode = m
  }
  const setHorizontalDirection = (direction: 'rtl' | 'ltr') => {
    horizontalDirection.value = direction
    const v = viewer.value
    if (!v) return
    if (v.scrollMode === ScrollMode.HORIZONTAL) {
      // PDF.js ignores a mode it is already in: leave the row and come back, on the same page
      const page = v.currentPageNumber
      v.scrollMode = ScrollMode.VERTICAL
      if (container.value) container.value.style.direction = direction
      v.scrollMode = ScrollMode.HORIZONTAL
      v.currentPageNumber = page
    }
  }
  const setSpreadMode = (m: number) => viewer.value && (viewer.value.spreadMode = m)


  onBeforeUnmount(() => {
    rememberToolbarPlace()
    keepStartPages()
    // An open still running is superseded: its destroyed loading task must not be reported as a failed load.
    openGeneration++
    void scriptingManager.setDocument(null)
    pageMemory.dispose()
    viewer.value?.cleanup()
    // Detached before it is destroyed: else its page views still ask getPage of the destroyed document
    // ("Unable to get page for page view: Transport destroyed", seen on every tab switch).
    viewer.value?.setDocument(null as never)
    linkService.setDocument(null)
    endStart()
    // The document first, then this view's hold on the shared worker.
    const task = loadingTask
    loadingTask = null
    const held = pdfWorker
    pdfWorker = null
    void (task ? task.destroy().catch(logged('usePdfScroller: task.destroy')) : Promise.resolve()).finally(() => { if (held) releasePdfWorker() })
  })

  return {
    eventBus, viewer, pdfDocument, placed, whenOpen, open, openedPassword: () => openedPassword, viewHistory, viewState, loadError, editManagers,
    loadFailure, retryOpen, loading, loadProgress, startsOnSaved, passwordRequest, jumpHistory,
    pageNumber, pageCount, toolbarPlace, goToPage, jumpToPage, goToDestination, pageLabels, pageLabel, goToPageLabel, scriptAlerts,
    scale, zoomIn, zoomOut, zoomBy, setScale, fitWidth, preset, setPreset,
    rotation, rotate,
    scrollMode, setScrollMode, horizontalDirection, setHorizontalDirection, spreadMode, setSpreadMode,
    findController, rangeTransport,
  }
}

export type PdfScroller = ReturnType<typeof usePdfScroller>
