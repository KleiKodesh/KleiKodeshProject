// Prints a whole paged document without the Pages view: a bare paginator on an empty off-screen host lays the document
// out (or loads its saved page index), every page is drawn at scale 1 into a print-only container, the window prints,
// everything is removed. The reader's own view (lines or pages) is never touched.
import { PAGED_LAYOUT_VERSION, PagedView, decodePagedLayout, type PagedDocumentSource, type PagedViewSnapshot } from '@fast-doc-view-paged'
import { logged } from '@/utils/errorLog'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import type { PagedLayoutStore } from './PagedViewHost.vue'
// the page number's place and marks (the Pages view's own CSS), loaded even when printing from the lines view
import './paperSurface.css'

/** The width a printed page is drawn at when the caller gives none (CSS px, A4 at 96 dpi); the sheet's height follows the page's aspect. */
const DEFAULT_PRINT_PAGE_WIDTH = 794
/** The off-screen host's size: only the paginator's measuring needs it (nothing here is ever seen). */
const MEASURE_HOST_WIDTH = 1200
const MEASURE_HOST_HEIGHT = 900

export type PrintProgress = { phase: 'layout' | 'drawing'; percent: number } | { phase: 'dialog' }

export interface PrintPagedDocumentOptions {
  /** The window the print dialog belongs to (the one the reader is in). */
  hostWindow: Window & typeof globalThis
  openSource: () => Promise<PagedDocumentSource>
  decorate?: (root: HTMLElement) => void
  levelColumnEnds?: boolean
  layoutStore?: PagedLayoutStore
  /** Attributes the document's stylesheet is scoped by (on the host and on the print container). */
  scopeAttributes?: Record<string, string>
  /** The format of the page-number marker in a section that names none (PagedViewOptions.markerNumberFormat). */
  markerNumberFormat?: string | null
  /** The paper's width (CSS px); the sheet's height follows the paginator's page aspect. */
  pageWidthPx?: number
  /** Cancels the run: nothing is printed, everything is removed. */
  signal?: AbortSignal
  /** Where the run is: laying the pages out (0-100, NaN = unknown), drawing them for the sheet, or the print dialog is up. */
  onProgress?: (progress: PrintProgress) => void
}

export class PrintCancelled extends Error { constructor() { super('print cancelled') } }

const LAYOUT_KEY = `v${PAGED_LAYOUT_VERSION}`

async function loadSavedLayout(store: PagedLayoutStore | undefined): Promise<PagedViewSnapshot | undefined> {
  if (!store) return undefined
  // (one that cannot be read, or not be decoded: laid out again)
  try {
    const data = await store.load(LAYOUT_KEY)
    return data.length > 0 ? { layout: decodePagedLayout(data), anchor: null } : undefined
  } catch (caught) { return logged<undefined>('printPagedDocument: saved layout')(caught) }
}

export async function printPagedDocument(options: PrintPagedDocumentOptions): Promise<void> {
  const win = options.hostWindow
  const PRINT_PAGE_WIDTH = options.pageWidthPx ?? DEFAULT_PRINT_PAGE_WIDTH
  const throwIfCancelled = () => { if (options.signal?.aborted) throw new PrintCancelled() }
  const doc = win.document
  const [source, saved] = await Promise.all([options.openSource(), loadSavedLayout(options.layoutStore)])

  const measureHost = doc.createElement('div')
  measureHost.setAttribute('aria-hidden', 'true')
  measureHost.style.cssText = `position:fixed;left:-100000px;top:0;width:${MEASURE_HOST_WIDTH}px;height:${MEASURE_HOST_HEIGHT}px;overflow:auto;visibility:hidden;pointer-events:none;--paged-page-background:#fff;--paged-page-color:#000;color-scheme:light`
  const root = doc.createElement('div')
  for (const [name, value] of Object.entries(options.scopeAttributes ?? {})) {
    measureHost.setAttribute(name, value)
    root.setAttribute(name, value)
  }
  // after the scope's attributes: they carry their own class and style, which would replace these
  root.classList.add('kh-print-root')
  root.style.cssText += ';--paged-page-background:#fff;--paged-page-color:#000;color-scheme:light'
  doc.body.appendChild(measureHost)

  let style: HTMLStyleElement | null = null
  let resolveFinished: () => void = () => {}
  let rejectFinished: (reason: Error) => void = () => {}
  const finished = new Promise<void>((resolve, reject) => { resolveFinished = resolve; rejectFinished = reject })
  if (options.signal?.aborted) { measureHost.remove(); throw new PrintCancelled() }
  let view: PagedView
  try {
    view = new PagedView(measureHost, source, {
      zoom: 1, decorate: options.decorate, levelColumnEnds: options.levelColumnEnds,
      fit: null, scrollMode: 'vertical', spread: 'none', markerNumberFormat: options.markerNumberFormat ?? null,
      snapshot: saved,
      onLayoutProgress: percent => {
        if (percent !== null) options.onProgress?.({ phase: 'layout', percent })
        if (percent === null) resolveFinished()
      },
    })
  } catch (caught) {
    measureHost.remove()
    throw caught
  }
  const onAbort = () => rejectFinished(new PrintCancelled())
  options.signal?.addEventListener('abort', onAbort, { once: true })
  if (options.signal?.aborted) onAbort()
  try {
    await view.ready
    // a saved complete index may never report progress: wait only while the page count is still an estimate
    if (!view.pageInfo().isExact) {
      // a layout that stops advancing for a minute is a failure, not a wait: print then reports it instead of hanging
      let lastCount = -1
      let lastAdvance = performance.now()
      const watch = setInterval(() => {
        const count = view.laidOutPageCount()
        if (count !== lastCount) { lastCount = count; lastAdvance = performance.now() }
        else if (performance.now() - lastAdvance > 60000) rejectFinished(new Error(`print: page layout stalled at ${count} pages`))
      }, 1000)
      try { await finished } finally { clearInterval(watch) }
    }

    const total = view.pageInfo().total
    const height = Math.round(PRINT_PAGE_WIDTH / view.pageAspect(1))
    style = doc.createElement('style')
    style.textContent = `.kh-print-root{display:none}
@media print{
  @page{size:${PRINT_PAGE_WIDTH}px ${height}px;margin:0}
  body>*:not(.kh-print-root){display:none !important}
  .kh-print-root{display:block}
  html,body{height:auto !important;min-height:0 !important;overflow:visible !important;background:#fff !important;margin:0 !important;padding:0 !important}
  .kh-print-root{position:static !important;transform:none !important;overflow:visible !important}
  .kh-print-page{position:relative}
  .kh-print-root,.kh-print-root *{color:#000 !important;-webkit-print-color-adjust:exact;print-color-adjust:exact}
  .kh-print-root .paged-page{background:#fff !important;box-shadow:none !important}
  .kh-print-page{width:${PRINT_PAGE_WIDTH}px;height:${height}px;overflow:hidden;break-after:page}
}`
    doc.body.append(style, root)
    throwIfCancelled()
    for (let page = 1; page <= total; page++) {
      throwIfCancelled()
      options.onProgress?.({ phase: 'drawing', percent: Math.floor((page - 1) / total * 100) })
      const sheet = doc.createElement('div')
      sheet.className = 'kh-print-page'
      root.appendChild(sheet)
      await view.drawThumbnail(page, sheet, PRINT_PAGE_WIDTH)
    }
    const sheets = [...root.children] as HTMLElement[]
    throwIfCancelled()
    options.onProgress?.({ phase: 'dialog' })
    // print() returns at once while the preview is still up: the pages (and the paginator that drew them) stay until it closes.
    // The desktop host says when the preview closed (PrintPreviewWatch.cs); a print() that blocked was already closed.
    // The returned promise resolves once everything is removed, so the caller cannot start a second print meanwhile.
    // Two ways to learn the preview closed: the host's event, or the window's afterprint (other hosts).
    await new Promise<void>(done => {
      let stopWatching: () => void = () => {}
      const cleanUp = () => {
        stopWatching()
        win.removeEventListener('afterprint', cleanUp)
        view.dispose(); measureHost.remove(); root.remove(); style?.remove()
        done()
      }
      const calledAt = performance.now()
      win.print()
      if (performance.now() - calledAt > 300) { cleanUp(); return }
      win.addEventListener('afterprint', cleanUp, { once: true })
      stopWatching = onWebviewEvent((msg: { event?: string; stillOpen?: number }) => {
        if (msg?.event !== 'printPreviewClosed' || (msg.stillOpen ?? 0) > 0) return
        cleanUp()
      })
    })
  } catch (caught) {
    options.signal?.removeEventListener('abort', onAbort)
    view.dispose()
    root.remove()
    style?.remove()
    measureHost.remove()
    throw caught
  }
}
