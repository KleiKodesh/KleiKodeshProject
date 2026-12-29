import { decode, encode } from '@msgpack/msgpack'
import { PDFStartDocument, type PDFDocumentProxy } from 'pdfjs-dist'
import type { PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { serviceCall } from '@/webview-host/serviceClient'
import { logged } from '@/utils/errorLog'

/**
 * A PDF is closed when its tab is left. What the viewer needs to start on it again is kept on disk by the service (Core
 * PdfStartPageStore): its page count, the size of page 1 and of the pages beside, and the pages that were on screen with their size, drawn
 * picture (lossless) and text. Coming back, the viewer starts on that at once (PDFStartDocument in our PDF.js fork), and
 * the real document takes over behind it when it is open.
 */
interface StartPage {
  pageNumber: number
  view: number[]
  rotate: number
  userUnit: number
  /** The total turn the picture was drawn at. */
  rotation?: number
  textContent?: object
}
/** The zoom, and the size of the reader it was in: a preset (page width) computed anew could differ, with other pages current. */
export interface StartZoom { scaleValue: string; scale: number; width: number; height: number }
interface Start { version: number; stamp: string; zoom: StartZoom; numPages: number; fingerprints: (string | null)[] }
type LivePage = StartPage & { picture?: ImageBitmap }
type SavedPage = StartPage & { png?: Uint8Array }
interface LiveStart extends Start { pages: LivePage[] }

const VERSION = 3
const FINISHED = 3 // PDF.js RenderingStates.FINISHED
/** Packing waits this long after the tab was left: done at once it competes with drawing the page the reader went to. */
const PACK_DELAY_MS = 2000
/** With more copies than this (about 20 MB a page) they are packed without waiting for the switching to stop. */
const MAX_WAITING = 3

interface WaitingCopy { start: Promise<LiveStart>; pack: () => void; timer: ReturnType<typeof setTimeout> }
/** Copies not saved yet, by file: a quick return starts on them as they are. */
const waiting = new Map<string, WaitingCopy>()

const release = (start: LiveStart) => start.pages.forEach((page) => page.picture?.close())

async function packAndSave(file: string, { pages, ...start }: LiveStart, isNewest: () => boolean) {
  // Copied before the first wait: a return meanwhile takes the pictures themselves.
  const drawn = pages.map(({ picture, ...page }) => {
    if (!picture) return { page, canvas: null }
    const canvas = new OffscreenCanvas(picture.width, picture.height)
    canvas.getContext('2d', { alpha: false })!.drawImage(picture, 0, 0)
    return { page, canvas }
  })
  const saved: SavedPage[] = []
  for (const { page, canvas } of drawn) {
    const blob = await canvas?.convertToBlob({ type: 'image/png' })
    saved.push(blob ? { ...page, png: new Uint8Array(await blob.arrayBuffer()) } : page)
  }
  const data = encode({ ...start, pages: saved }, { ignoreUndefined: true })
  if (!isNewest()) return
  await serviceCall('pdfStartPagesSave', { file, data }, undefined, { background: true })
}

/** The file on disk now (its size and time), and what was saved of it. */
interface Kept { stamp: string; data: Uint8Array }

async function unpack({ stamp, data }: Kept): Promise<LiveStart | null> {
  if (!data.length) return null
  const { pages, ...start } = decode(data) as Start & { pages: SavedPage[] }
  // Changed since (also by a program that keeps its fingerprint): its pages may look different now.
  if (start.version !== VERSION || start.stamp !== stamp) return null
  return {
    ...start,
    pages: await Promise.all(pages.map(async ({ png, ...page }) =>
      png ? { ...page, picture: await createImageBitmap(new Blob([png.slice()], { type: 'image/png' })) } : page)),
  }
}

/**
 * Keeps what is on screen, by the file (its path: known before it is open, also after the app was restarted; whether it
 * is still the same document is checked when it is open, PDFStartDocument.attach). Call before the viewer lets go of the
 * document: the canvases are copied before this returns. `stamp`: the file as it was when it was opened (readStartPages).
 * `resting`: nothing is being drawn, so it is packed at once.
 */
export function saveStartPages(file: string, stamp: string, viewer: PDFViewer, doc: PDFDocumentProxy, resting = false) {
  const pages: Promise<LivePage>[] = []
  let drawn = false
  // The pages beside them by their size alone: learned only once the document is open, it would move the page on screen.
  const beside = [...viewer.visiblePageNumbers].flatMap((n) => [n - 2, n - 1, n + 1, n + 2]).filter((n) => n >= 1 && n <= doc.numPages)
  for (const pageNumber of new Set([1, ...viewer.visiblePageNumbers, ...beside])) {
    const view = viewer.getPageView(pageNumber - 1)
    const pdfPage = view?.pdfPage
    if (!pdfPage) continue
    const page: StartPage = { pageNumber, view: [...pdfPage.view], rotate: pdfPage.rotate, userUnit: pdfPage.userUnit }
    const canvas: HTMLCanvasElement | null = viewer.visiblePageNumbers.has(pageNumber) && view.renderingState === FINISHED ? view.canvas : null
    if (!canvas?.width) {
      pages.push(Promise.resolve(page))
      continue
    }
    drawn = true
    page.rotation = view.viewport.rotation
    page.textContent = view.textLayer?.textContent ?? undefined
    pages.push(createImageBitmap(canvas).then((picture) => ({ ...page, picture })))
  }
  if (!drawn || doc.isPureXfa) return
  const zoom: StartZoom = { scaleValue: viewer.currentScaleValue, scale: viewer.currentScale, width: viewer.container.clientWidth, height: viewer.container.clientHeight }
  const info: Start = { version: VERSION, stamp, zoom, numPages: doc.numPages, fingerprints: [...doc.fingerprints] }
  const start = Promise.all(pages).then((all): LiveStart => ({ ...info, pages: all }))
  start.catch(logged('pdfStartPages: copy'))
  const earlier = waiting.get(file)
  if (earlier) {
    clearTimeout(earlier.timer)
    void earlier.start.then(release, () => {})
  }
  const pack = () => void start.then(async (live) => {
    const isNewest = () => waiting.get(file) === copy
    if (!isNewest()) return // back already, or left again with a newer copy
    await packAndSave(file, live, isNewest).catch(logged('pdfStartPages: save'))
    if (!isNewest()) return
    waiting.delete(file)
    release(live)
  }, () => { if (waiting.get(file) === copy) waiting.delete(file) })
  const copy: WaitingCopy = { start, pack, timer: setTimeout(pack, resting ? 0 : PACK_DELAY_MS) }
  waiting.set(file, copy)
  // Still switching: the earlier copies wait again too, so none is packed while the next page is drawn.
  if (resting || waiting.size > MAX_WAITING) return
  for (const other of waiting.values()) {
    clearTimeout(other.timer)
    other.timer = setTimeout(other.pack, PACK_DELAY_MS)
  }
}

export interface StartPages { start: PDFStartDocument; zoom: StartZoom; stamp: string }
/**
 * What was kept of this file, as a document the viewer can start on (null when nothing was), and the file's stamp now
 * (its size and time). A copy still in memory comes before the stamp is known: compare them before it is attached.
 */
export function readStartPages(file: string, ownerDocument: Document): { kept: Promise<StartPages | null>; stamp: Promise<string | null> } {
  const copy = takeWaiting(file)
  const saved = serviceCall<Kept>('pdfStartPagesLoad', { file, stampOnly: !!copy })
  const stamp = saved.then((s) => s.stamp).catch((error: unknown) => {
    logged('pdfStartPages: stamp')(error)
    return null
  })
  const kept = (copy?.start ?? saved.then(unpack))
    .then((live) => live && { start: new PDFStartDocument({ ...live, ownerDocument }), zoom: live.zoom, stamp: live.stamp })
    .catch((error: unknown) => {
      logged('pdfStartPages: read')(error)
      return null
    })
  return { kept, stamp }
}

/** The file's stamp now, for a file opened without its saved pages (again after a save, or at a given place). */
export const readFileStamp = (file: string): Promise<string | null> =>
  serviceCall<Kept>('pdfStartPagesLoad', { file, stampOnly: true }).then((s) => s.stamp).catch((error: unknown) => {
    logged('pdfStartPages: stamp')(error)
    return null
  })

/** Nothing of this file may stay on disk (it asks for a password now). */
export function forgetStartPages(file: string) {
  void takeWaiting(file)?.start.then(release, () => {})
  void serviceCall('pdfStartPagesSave', { file, data: new Uint8Array(0) }).catch(logged('pdfStartPages: forget'))
}

function takeWaiting(file: string): WaitingCopy | undefined {
  const copy = waiting.get(file)
  if (!copy) return undefined
  waiting.delete(file)
  clearTimeout(copy.timer)
  return copy
}
