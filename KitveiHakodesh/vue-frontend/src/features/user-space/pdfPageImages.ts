/**
 * Strips of PDF pages around search hits, drawn by the service (PDFium: a scanned page in a fraction of the time pdf.js needs;
 * only the strip, not the page) and kept as object URLs. Asked for only by rows on screen (PdfHitCropView), one strip per call
 * so each shows as soon as it is drawn; rows of the same strip share it. With each strip come the boxes of its words. The newest
 * strips are kept; an older one is dropped (its URL revoked). What makes this fast, with measurements: README.md "PDF results".
 */
import { pdfPageImages } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

/** Strips kept (grayscale PNG at a results row's width, some tens of KB each). */
const KEPT_PAGES = 96
/** Widths are rounded up to this step, so rows of nearly the same width share an image. */
const WIDTH_STEP = 200

export interface PageImage {
  url: string
  /** The words' boxes, 4 numbers each: left, top, right, bottom (x a fraction of the strip's width, y of its height). */
  marks: Float32Array
}
const NONE: PageImage = { url: '', marks: new Float32Array(0) }

/** key -> image (url '' = could not be drawn), most recently used last. */
const kept = new Map<string, PageImage>()
const inFlight = new Map<string, Promise<PageImage>>()

const keyOf = (path: string, page: number, widthPx: number, words: string[], center: number, wholePage: boolean, positions: number[], pageTop: boolean) =>
  `${pageTop ? 'top' : wholePage ? 'page' : 'strip'}|${widthPx}|${page}|${wholePage || Number.isNaN(center) ? '' : center.toFixed(3)}|${positions.join(',')}|${words.join('\u0001')}|${path}`

/** The drawn width for a row `cssWidth` CSS pixels wide on a screen of `pixelRatio`. */
export function pageImageWidth(cssWidth: number, pixelRatio: number): number {
  return Math.min(2000, Math.max(WIDTH_STEP, Math.ceil((cssWidth * pixelRatio) / WIDTH_STEP) * WIDTH_STEP))
}

/**
 * The strip of page `page` (1-based) of the PDF at `path`, `widthPx` wide, centred on `words` (boxed; else around `center`, a
 * fraction of the page's height); url '' when it cannot be drawn. One service call per strip, in the order asked (the service
 * draws one at a time, the file kept open between calls): the rows shown first get theirs first. `wholePage`: the whole page
 * (the row's preview), its words boxed the same way. `positions`: the hit's matched word positions from the index - those exact
 * words are boxed (`words` only when there are none). `pageTop`: the page's top instead (its running head: where in the book
 * the page is), nothing boxed.
 */
export function pdfPageImage(path: string, page: number, widthPx: number, words: string[], center: number, wholePage = false, positions: number[] = [], pageTop = false): Promise<PageImage> {
  const key = keyOf(path, page, widthPx, words, center, wholePage, positions, pageTop)
  const done = kept.get(key)
  if (done) {
    kept.delete(key)
    kept.set(key, done)
    return Promise.resolve(done)
  }
  const busy = inFlight.get(key)
  if (busy) return busy
  const started = performance.now()
  const job = pdfPageImages({ path, pages: [page], words: [words], centers: [center], wholePages: [wholePage], positions: [positions], pageTops: [pageTop], widthPx })
    .then((answer): PageImage => {
      if (import.meta.env.DEV) console.debug(`[folder search] page strip ${page} of ${path}: ${Math.round(performance.now() - started)} ms`)
      const png = answer.pngs[0]
      if (!png?.length) return NONE
      return {
        url: URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' })),
        marks: Float32Array.from(answer.marks.slice(0, answer.markEnds[0]!)),
      }
    })
    .catch((e): PageImage => { logError(`folder search: PDF page image (${path}, page ${page})`, e); return NONE })
    .then((image) => { inFlight.delete(key); keep(key, image); return image })
  inFlight.set(key, job)
  return job
}

function keep(key: string, image: PageImage) {
  kept.set(key, image)
  while (kept.size > KEPT_PAGES) {
    const [oldKey, old] = kept.entries().next().value as [string, PageImage]
    kept.delete(oldKey)
    if (old.url) URL.revokeObjectURL(old.url)
  }
}
