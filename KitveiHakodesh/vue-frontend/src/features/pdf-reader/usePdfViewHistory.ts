import type { Ref } from 'vue'
import { onBeforeUnmount } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { serviceCall } from '@/webview-host/serviceClient'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { logged } from '@/utils/errorLog'

/**
 * Every PDF reopens where it was left (the old viewer's behaviour): PDF.js's ViewHistory model,
 * kept by the service beside the app (Core PdfViewHistoryStore, keyed by the document fingerprint),
 * so every window, the desktop app and the Word add-in share it; with the restore / save glue of
 * PDF.js's web/app.js (load: getMultiple -> setInitialView; save:
 * onUpdateViewarea, onViewerModesChanged, onSidebarViewChanged).
 *
 * Stored per file: page, zoom (percent or preset name), scrollLeft, scrollTop, rotation,
 * scrollMode, spreadMode, sidebarView (PDF.js numbers: 0 closed, 1 thumbnails, 2 outline) and
 * our own sidePanelMode (the panel's mode, also bookmarks / comments).
 */

/** PDF.js's SidebarView numbers (web/ui_utils.js). */
export const SidebarView = { UNKNOWN: -1, NONE: 0, THUMBS: 1, OUTLINE: 2 } as const

export interface StoredView {
  page: number | null
  zoom: string | number
  scrollLeft: string | number
  scrollTop: string | number
  rotation: string | number | null
  sidebarView: number
  sidePanelMode: string | null
  scrollMode: number
  spreadMode: number
  /** PDF.js's CursorTool: SELECT 0, HAND 1. */
  cursorTool: number | null
}

/** A place in a document: the point (PDF units) at the view's top left corner, and the zoom. No `top`: the page's top. The turn and modes: left out = as they are. */
export interface PdfPlace {
  pageNumber: number
  scaleValue: string
  left?: number
  top?: number
  rotation?: number
  scrollMode?: number
  spreadMode?: number
}

/** PDF.js's CursorTool numbers (web/ui_utils.js); ZOOM is not a tool here. */
export const CursorTool = { SELECT: 0, HAND: 1 } as const
const isValidCursorTool = (t: unknown) => t === CursorTool.SELECT || t === CursorTool.HAND

/** One document's stored view, read and saved through the service (as PDF.js's ViewHistory: getMultiple / setMultiple). */
export class ServiceViewHistory {
  private readonly loaded: Promise<Record<string, unknown>>
  constructor(private readonly fingerprint: string) {
    this.loaded = serviceCall<string | null>('pdfViewHistoryGet', { fingerprint })
      .then((json) => (json ? (JSON.parse(json) as Record<string, unknown>) : {}))
  }
  async getMultiple(defaults: Record<string, unknown>): Promise<Record<string, unknown>> {
    const file = await this.loaded
    const values: Record<string, unknown> = {}
    for (const name in defaults) values[name] = file[name] !== undefined ? file[name] : defaults[name]
    return values
  }
  async setMultiple(properties: Record<string, unknown>): Promise<void> {
    const file = await this.loaded.catch((error: unknown) => {
      console.error('usePdfViewHistory: the stored view could not be read', error)
      return {} as Record<string, unknown>
    })
    Object.assign(file, properties)
    await serviceCall('pdfViewHistorySet', { fingerprint: this.fingerprint, properties: JSON.stringify(properties) })
  }
}

const DEFAULT_VIEW = {
  page: null,
  zoom: 'auto',
  scrollLeft: '0',
  scrollTop: '0',
  rotation: null,
  sidebarView: SidebarView.UNKNOWN,
  sidePanelMode: null,
  scrollMode: -1,
  spreadMode: -1,
  cursorTool: null,
}

/**
 * The view of each file opened in this session, by its address and fingerprint (a few numbers each), so coming back to
 * its tab has the place at once. The address is the host's token for the open file: a file closed and opened again gets
 * a new one, and its place is read from the service again (the Word add-in may have moved it).
 */
const openViews = new Map<string, ServiceViewHistory>()
function viewHistoryOf(fingerprint: string, address: string | null): ServiceViewHistory {
  if (!address) return new ServiceViewHistory(fingerprint)
  // Without the reload mark a save adds (?kk-saved=).
  const key = `${address.split('?')[0]}|${fingerprint}`
  const open = openViews.get(key)
  if (open) return open
  const view = new ServiceViewHistory(fingerprint)
  openViews.set(key, view)
  // Not read (the service was not up yet): the next open asks again.
  void view.getMultiple({}).catch(() => openViews.delete(key))
  return view
}

const isValidRotation = (a: unknown) => Number.isInteger(a) && (a as number) % 90 === 0
const isValidScrollMode = (m: number) => Number.isInteger(m) && m >= 0 && m <= 3
const isValidSpreadMode = (m: number) => Number.isInteger(m) && m >= 0 && m <= 2

export function usePdfViewHistory(container: Ref<HTMLElement | null>, eventBus: EventBus) {
  let store: ServiceViewHistory | null = null
  /** As app.js isInitialViewSet: nothing is saved until the stored view was applied. */
  let initialViewSet = false
  /** True while the reading state is not the reader's own (presentation mode). */
  let suspended: () => boolean = () => false
  /** The side panel's restore (PdfReaderView). */
  let applySidePanel: ((open: boolean, mode: string | null) => void) | null = null
  /** The cursor tool's restore (PdfReaderView). */
  let applyCursorTool: ((tool: number) => void) | null = null

  const canSave = () => !!store && initialViewSet && !suspended()
  const write = (properties: Record<string, unknown>) => void store?.setMultiple(properties).catch(logged('usePdfViewHistory: store?.setMultiple'))

  // The view area moves with every scroll frame: written once the scroll ends (scrollend), not per
  // frame. A change without a scroll (zoom, rotation keeping the top) is written at once.
  let scrolling = false
  let pending: Record<string, unknown> | null = null
  function flush() {
    if (pending && canSave()) write(pending)
    pending = null
  }
  eventBus.on('updateviewarea', ({ location }: { location?: { pageNumber: number; scale: string | number; left: number; top: number; rotation: number } }) => {
    if (!location || !canSave()) return
    pending = { page: location.pageNumber, zoom: location.scale, scrollLeft: location.left, scrollTop: location.top, rotation: location.rotation }
    if (!scrolling) flush()
  })
  useEventListener(container, 'scroll', () => (scrolling = true), { passive: true })
  useEventListener(container, 'scrollend', () => {
    scrolling = false
    flush()
  })
  const hostWindow = useHostWindow()
  useEventListener(hostWindow, 'pagehide', flush)
  useEventListener(() => hostWindow.document, 'visibilitychange', () => {
    if (hostWindow.document.visibilityState === 'hidden') flush()
  })
  onBeforeUnmount(flush)

  // As app.js onViewerModesChanged (not in presentation mode).
  eventBus.on('scrollmodechanged', (e: { mode: number }) => canSave() && write({ scrollMode: e.mode }))
  eventBus.on('spreadmodechanged', (e: { mode: number }) => canSave() && write({ spreadMode: e.mode }))

  /** As app.js onSidebarViewChanged: the panel opened / closed or changed mode. */
  function saveSidePanel(open: boolean, mode: string) {
    if (!canSave()) return
    const sidebarView = !open ? SidebarView.NONE : mode === 'thumbnails' ? SidebarView.THUMBS : mode === 'outline' ? SidebarView.OUTLINE : SidebarView.UNKNOWN
    write({ sidebarView, sidePanelMode: mode })
  }

  /** The user picked select or hand: saved for this document (as the old viewer's cursortoolchanged). */
  function saveCursorTool(tool: number) {
    if (canSave() && isValidCursorTool(tool)) write({ cursorTool: tool })
  }

  /** A new document: its stored view (app.js getMultiple), read before its pages are set up. */
  function begin(doc: PDFDocumentProxy, address: string | null): Promise<StoredView | null> {
    flush()
    initialViewSet = false
    scrolling = false
    store = viewHistoryOf(doc.fingerprints[0] as string, address)
    return store.getMultiple(DEFAULT_VIEW).then((v) => v as unknown as StoredView, () => null)
  }

  /**
   * app.js setInitialView: modes, rotation, then the place and zoom through `setPlace` (app.js: the link service's
   * hash, which cuts the place to whole points). `placeElsewhere` (an outline target): the zoom is restored but the
   * place is left to that jump.
   */
  function applyInitialView(viewer: PDFViewer, stored: StoredView | null, defaultScale: string, setPlace: (place: PdfPlace) => void, placeElsewhere = false) {
    if (stored?.page) {
      const scroll = stored.scrollMode | 0
      const spread = stored.spreadMode | 0
      const rotation = parseInt(String(stored.rotation), 10)
      const modes = {
        scrollMode: isValidScrollMode(scroll) ? scroll : undefined,
        spreadMode: isValidSpreadMode(spread) ? spread : undefined,
        rotation: isValidRotation(rotation) ? rotation : undefined,
      }
      const zoom = parseFloat(String(stored.zoom))
      const scaleValue = zoom ? String(zoom / 100) : String(stored.zoom)
      if (placeElsewhere) setPlace({ pageNumber: 1, scaleValue, ...modes })
      else setPlace({ ...modes, pageNumber: stored.page, scaleValue, left: Number(stored.scrollLeft) || 0, top: Number(stored.scrollTop) || 0 })
      const mode = stored.sidePanelMode ?? (stored.sidebarView === SidebarView.THUMBS ? 'thumbnails' : stored.sidebarView === SidebarView.OUTLINE ? 'outline' : null)
      if (stored.sidebarView !== SidebarView.UNKNOWN || mode) applySidePanel?.(stored.sidebarView !== SidebarView.NONE, mode)
      if (stored.cursorTool != null && isValidCursorTool(stored.cursorTool | 0)) applyCursorTool?.(stored.cursorTool | 0)
    }
    // Scale was not set (nothing stored, or a bad entry): the default.
    if (!viewer.currentScaleValue) viewer.currentScaleValue = defaultScale
    initialViewSet = true
  }

  /** A reopen that keeps its place (after a save): no restore, but saving resumes for its entry. */
  function markInitialViewSet() {
    initialViewSet = true
  }

  return {
    begin,
    applyInitialView,
    markInitialViewSet,
    saveSidePanel,
    saveCursorTool,
    onRestoreCursorTool: (fn: (tool: number) => void) => void (applyCursorTool = fn),
    /** Presentation mode: its page-fit, page-by-page view is not saved as the reading state. */
    setSuspended: (fn: () => boolean) => void (suspended = fn),
    onRestoreSidePanel: (fn: (open: boolean, mode: string | null) => void) => void (applySidePanel = fn),
  }
}

export type PdfViewHistory = ReturnType<typeof usePdfViewHistory>
