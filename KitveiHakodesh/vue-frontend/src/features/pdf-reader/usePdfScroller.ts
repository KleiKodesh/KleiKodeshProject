import { onBeforeUnmount, ref, shallowRef, type Ref } from 'vue'
import { AnnotationLayer, GlobalWorkerOptions, PDFWorker, PasswordResponses, getDocument, type PDFDocumentLoadingTask, type PDFDocumentProxy } from 'pdfjs-dist'
import { EventBus, FindState, LinkTarget, PDFFindController, PDFLinkService, PDFScriptingManager, PDFViewer, ScrollMode, SpreadMode } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { classifyPdfLoadError, reportPdfLoadFailure, type PdfLoadFailure } from './pdfLoadErrors'
import { createPdfJumpHistory } from './pdfJumpHistory'
import 'pdfjs-dist/web/pdf_viewer.css'
import { AnnotationEditorType } from 'pdfjs-dist'
import { HIGHLIGHT_COLORS_OPTION } from './usePdfEditing'
import { createPdfEditManagers } from './pdfEditManagers'
import { createPdfScriptingServices } from './pdfScripting'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { usePdfPixelSnap } from './usePdfPixelSnap'
import { usePdfPageMemory } from './usePdfPageMemory'
import { usePdfViewHistory } from './usePdfViewHistory'
import { RANGE_CHUNK_BYTES, rangeTransportFor, type PdfRangeTransport } from './pdfRangeTransport'
import { linkPdfSearchIndex } from './pdfSearchIndexLink'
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

export { FindState, ScrollMode, SpreadMode }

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

/**
 * The PDF.js headless scroller (PDFViewer + EventBus), mounted in our own element.
 * No PDF.js UI: every toolbar, find bar and panel is ours and talks to it only through this.
 */
export function usePdfScroller(container: Ref<HTMLDivElement | null>) {
  const eventBus = new EventBus()
  // External links get target=_blank (never this page; usePdfExternalLinks sends them to the
  // system browser); link / outline jumps keep the reader's zoom.
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK, ignoreDestinationZoom: true })
  const findController = new PDFFindController({ eventBus, linkService })
  /**
   * A query-language search's answer (pdfLanguageSearch): PDF.js finds its matched WORDS, on the matching pages only -
   * a page where the whole query does not hold shows and counts nothing, so the count, marks and next / prev agree.
   * Null: PDF.js's own find of the typed text.
   */
  let languageMatches: { words: string[]; pages: Set<number> } | null = null
  {
    const controller = findController as unknown as { match: (query: unknown, content: string, pageIndex: number) => unknown }
    const ownMatch = controller.match.bind(controller)
    controller.match = (query, content, pageIndex) =>
      languageMatches && !languageMatches.pages.has(pageIndex) ? [] : ownMatch(query, content, pageIndex)
  }
  /** Sets (or drops, null) the query-language answer the next find uses. */
  function setLanguageMatches(matches: { words: string[]; pages: Set<number> } | null) {
    languageMatches = matches
  }
  // Page canvases on whole screen pixels: no browser resampling, text as sharp as drawn.
  usePdfPixelSnap(container, eventBus)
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
  const matchCount = ref(0)
  const currentMatch = ref(0)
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
  /** PDF.js's find state (FindState) of the last search step, null before any. */
  const findState = ref<number | null>(null)
  /** The last step went past the end (or start, `findPrevious`) and wrapped. */
  const findWrappedPrevious = ref(false)
  /** Back / forward between the places jumps left (pdfJumpHistory). */
  const jumpHistory = createPdfJumpHistory(eventBus, viewer)
  // Drawn pages kept: 3; idle cleanup after 5 s; a jump cancels draws left behind (the old viewer's tuning).
  const pageMemory = usePdfPageMemory(container, eventBus, viewer, pdfDocument)
  linkService.setHistory(jumpHistory.linkHistory)
  /** Each PDF reopens at its last place, zoom, rotation, modes and side panel (PDF.js's ViewHistory). */
  const viewHistory = usePdfViewHistory(container, eventBus, linkService)
  eventBus.on('pagerendered', () => (loading.value = false))

  eventBus.on('pagechanging', (e: { pageNumber: number }) => (pageNumber.value = e.pageNumber))
  eventBus.on('scalechanging', (e: { scale: number; presetValue?: string }) => {
    scale.value = e.scale
    preset.value = (SCALE_PRESETS as readonly string[]).includes(e.presetValue ?? '') ? (e.presetValue as ScalePreset) : null
  })
  eventBus.on('rotationchanging', (e: { pagesRotation: number }) => (rotation.value = e.pagesRotation))
  eventBus.on('scrollmodechanged', (e: { mode: number }) => {
    scrollMode.value = e.mode
    applyHorizontalDirection()
  })
  eventBus.on('spreadmodechanged', (e: { mode: number }) => (spreadMode.value = e.mode))
  eventBus.on('updatefindmatchescount', (e: { matchesCount: { current: number; total: number } }) => {
    matchCount.value = e.matchesCount.total
    currentMatch.value = e.matchesCount.current
  })
  eventBus.on('updatefindcontrolstate', (e: { state: number; previous?: boolean; matchesCount: { current: number; total: number } }) => {
    findState.value = e.state
    findWrappedPrevious.value = !!e.previous
    matchCount.value = e.matchesCount.total
    currentMatch.value = e.matchesCount.current
  })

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
  /** Detaches the open document's search index (pdfSearchIndexLink.ts). */
  let unlinkSearchIndex: (() => void) | null = null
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
    const v = ensureViewer()
    const generation = ++openGeneration
    loadError.value = null
    loadFailure.value = null
    lastOpen = { source, keep, placeElsewhere }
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
      if (loadingTask && !keep && pdfDocument.value) {
        v.setDocument(null as never)
        linkService.setDocument(null)
      }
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
      eventBus.on('pagesinit', () => step('pagesinit'), { once: true })
      eventBus.on('pagerendered', (e: { pageNumber: number }) => step('first page drawn', `page ${e.pageNumber}`), { once: true })
      rangeTransport.value = range
      openedPassword = password
      pdfDocument.value = doc
      pageCount.value = doc.numPages
      v.setDocument(doc)
      // setDocument puts the viewer back to vertical scrolling without spreads, with no event.
      scrollMode.value = v.scrollMode
      spreadMode.value = v.spreadMode
      linkService.setDocument(doc)
      unlinkSearchIndex?.()
      unlinkSearchIndex = linkPdfSearchIndex(doc, findController, () => generation === openGeneration && pdfDocument.value === doc, range?.size)
      void scriptingManager.setDocument(doc)
      const stored = keep ? null : viewHistory.begin(doc)
      if (keep) void viewHistory.begin(doc)
      pageLabels.value = null
      void doc.getPageLabels().then((labels) => {
        if (generation !== openGeneration || pdfDocument.value !== doc) return
        // As PDF.js's app: labels that only repeat the page numbers are ignored.
        if (!labels || labels.length !== doc.numPages || labels.every((l, i) => l === String(i + 1))) return v.setPageLabels(null)
        pageLabels.value = labels
        v.setPageLabels(labels)
      }).catch(logged('usePdfScroller: getPageLabels'))
      eventBus.on('pagesinit', () => {
        if (!keep) {
          void stored!.then((view) => {
            if (generation !== openGeneration) return
            viewHistory.applyInitialView(v, view, 'page-width', placeElsewhere)
            // As PDF.js's app after setInitialView: always update (draws, and the first save).
            v.update()
            eventBus.dispatch('documentinit', { source: null })
          })
          return
        }
        v.scrollMode = keep.scrollMode
        v.spreadMode = keep.spreadMode
        v.pagesRotation = keep.rotation
        v.currentScaleValue = keep.scaleValue
        const page = Math.min(Math.max(1, keep.pageNumber), doc.numPages)
        if (keep.top == null) v.currentPageNumber = page
        else v.scrollPageIntoView({ pageNumber: page, destArray: [null, { name: 'XYZ' }, keep.left ?? null, keep.top, null], allowNegativeOffset: true })
        viewHistory.markInitialViewSet()
        v.update()
        eventBus.dispatch('documentinit', { source: null })
      }, { once: true })
    } catch (err) {
      if (generation !== openGeneration) return
      step('FAILED', err instanceof Error ? `${err.name}: ${err.message}` : String(err))
      loading.value = false
      passwordRequest.value = null
      loadError.value = err instanceof Error ? err.message : String(err)
      loadFailure.value = classifyPdfLoadError(err, passwordCancelled)
      reportPdfLoadFailure(typeof source === 'string' ? source : null, err, loadFailure.value)
    }
  }
  /** The last open's arguments, for Retry. */
  let lastOpen: { source: string | Uint8Array; keep?: ViewState; placeElsewhere: boolean } | null = null
  const retryOpen = () => lastOpen && open(lastOpen.source, lastOpen.keep, lastOpen.placeElsewhere)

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

  /** Find with PDF.js's own highlighting; `again` steps to the next / previous match of the same query. */
  /** PDF.js's find options (the search bar's options menu). */
  const findOptions = ref({ highlightAll: true, caseSensitive: false, entireWord: false, matchDiacritics: false })
  /** The first search step since the bar opened remembers the place for Back (pdfJumpHistory). */
  let findPushedHistory = false
  function find(query: string, again = false, previous = false) {
    if (!findPushedHistory) {
      findPushedHistory = true
      jumpHistory.pushCurrentPosition()
    }
    if (!again) findState.value = null
    eventBus.dispatch('find', {
      source: null,
      type: again ? 'again' : '',
      // a language answer's words (none matched: the typed text, which every page then declines), each as a whole word
      query: languageMatches ? (languageMatches.words.length ? languageMatches.words : [query]) : query,
      caseSensitive: findOptions.value.caseSensitive,
      entireWord: languageMatches ? true : findOptions.value.entireWord,
      highlightAll: findOptions.value.highlightAll,
      findPrevious: previous,
      matchDiacritics: findOptions.value.matchDiacritics,
    })
  }
  function clearFind() {
    eventBus.dispatch('findbarclose', { source: null })
    languageMatches = null
    findPushedHistory = false
    findState.value = null
    matchCount.value = 0
    currentMatch.value = 0
  }

  onBeforeUnmount(() => {
    // An open still running is superseded: its destroyed loading task must not be reported as a failed load.
    openGeneration++
    unlinkSearchIndex?.()
    unlinkSearchIndex = null
    void scriptingManager.setDocument(null)
    pageMemory.dispose()
    viewer.value?.cleanup()
    // Detached before it is destroyed: else its page views still ask getPage of the destroyed document
    // ("Unable to get page for page view: Transport destroyed", seen on every tab switch).
    viewer.value?.setDocument(null as never)
    linkService.setDocument(null)
    // The document first, then this view's hold on the shared worker.
    const task = loadingTask
    loadingTask = null
    const held = pdfWorker
    pdfWorker = null
    void (task ? task.destroy().catch(logged('usePdfScroller: task.destroy')) : Promise.resolve()).finally(() => { if (held) releasePdfWorker() })
  })

  return {
    eventBus, viewer, pdfDocument, open, openedPassword: () => openedPassword, viewHistory, viewState, loadError, editManagers,
    loadFailure, retryOpen, loading, loadProgress, passwordRequest, jumpHistory, findState, findWrappedPrevious,
    pageNumber, pageCount, goToPage, jumpToPage, goToDestination, pageLabels, pageLabel, goToPageLabel, scriptAlerts,
    scale, zoomIn, zoomOut, zoomBy, setScale, fitWidth, preset, setPreset,
    rotation, rotate,
    scrollMode, setScrollMode, horizontalDirection, setHorizontalDirection, spreadMode, setSpreadMode,
    find, findOptions, clearFind, setLanguageMatches, matchCount, currentMatch, findController, rangeTransport,
  }
}

export type PdfScroller = ReturnType<typeof usePdfScroller>
