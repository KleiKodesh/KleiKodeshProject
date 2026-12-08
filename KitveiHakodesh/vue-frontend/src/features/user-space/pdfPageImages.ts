/**
 * Whole-page images of PDF search hits, drawn by the service (PDFium) and kept as object URLs: a results row shows its strip
 * of the page by cutting this one image with CSS, so several hits on the same page cost ONE render. Images are asked for only
 * by rows the windowed scroller mounts; the asks of one frame go out together, one service call per file (the file is read
 * and opened once there, each page loaded once). The newest pages are kept; an older one is dropped (its URL revoked).
 */
import { pdfPageCrops } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

/** Page images kept (each about 100-300 KB as PNG at a results row's width). */
const KEPT_PAGES = 48
/** Widths are rounded up to this step, so rows of nearly the same width share an image. */
const WIDTH_STEP = 200

/** key -> object URL ('' = could not be drawn), most recently used last. */
const kept = new Map<string, string>()
const inFlight = new Map<string, Promise<string>>()
/** This frame's asks, per file: page + width -> resolvers. */
let queued: Map<string, Map<string, { page: number; widthPx: number; resolve: (url: string) => void }[]>> | null = null

const keyOf = (path: string, page: number, widthPx: number) => `${widthPx}|${page}|${path}`

/** The drawn width for a row `cssWidth` CSS pixels wide on a screen of `pixelRatio`. */
export function pageImageWidth(cssWidth: number, pixelRatio: number): number {
  return Math.min(2000, Math.max(WIDTH_STEP, Math.ceil((cssWidth * pixelRatio) / WIDTH_STEP) * WIDTH_STEP))
}

/** The object URL of page `page` (1-based) of the PDF at `path`, `widthPx` wide; '' when it cannot be drawn. */
export function pdfPageImage(path: string, page: number, widthPx: number): Promise<string> {
  const key = keyOf(path, page, widthPx)
  const done = kept.get(key)
  if (done !== undefined) {
    kept.delete(key)
    kept.set(key, done)
    return Promise.resolve(done)
  }
  const busy = inFlight.get(key)
  if (busy) return busy
  const job = new Promise<string>((resolve) => {
    if (!queued) {
      queued = new Map()
      // the rows the scroller mounts in one go are asked for together
      queueMicrotask(flush)
    }
    let file = queued.get(path)
    if (!file) queued.set(path, (file = new Map()))
    const pageKey = `${page}|${widthPx}`
    let waiters = file.get(pageKey)
    if (!waiters) file.set(pageKey, (waiters = []))
    waiters.push({ page, widthPx, resolve })
  })
  inFlight.set(key, job)
  void job.then((url) => {
    inFlight.delete(key)
    keep(key, url)
  })
  return job
}

function keep(key: string, url: string) {
  kept.set(key, url)
  while (kept.size > KEPT_PAGES) {
    const [oldKey, oldUrl] = kept.entries().next().value as [string, string]
    kept.delete(oldKey)
    if (oldUrl) URL.revokeObjectURL(oldUrl)
  }
}

function flush() {
  const asks = queued
  queued = null
  if (!asks) return
  for (const [path, pages] of asks) {
    // one call per file and width (rows of one list share a width)
    const byWidth = new Map<number, { page: number; resolve: (url: string) => void }[][]>()
    for (const waiters of pages.values()) {
      const w = waiters[0]!.widthPx
      let list = byWidth.get(w)
      if (!list) byWidth.set(w, (list = []))
      list.push(waiters)
    }
    for (const [widthPx, groups] of byWidth) {
      const pageNumbers = groups.map((g) => g[0]!.page)
      pdfPageCrops({ path, pages: pageNumbers, bands: pageNumbers.flatMap(() => [0, 1]), widthPx })
        .then(({ pngs }) => {
          groups.forEach((group, i) => {
            const png = pngs[i]
            const url = png && png.length ? URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' })) : ''
            for (const w of group) w.resolve(url)
          })
        })
        .catch((e) => {
          logError('folder search: PDF page images', e)
          for (const group of groups) for (const w of group) w.resolve('')
        })
    }
  }
}
