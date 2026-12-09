/**
 * Strips of PDF pages around search hits, drawn by the service (PDFium: a scanned page in a fraction of the time pdf.js needs;
 * only the strip, not the page) and kept as object URLs. Asked for only by rows on screen (PdfHitCropView), one strip per call
 * so each shows as soon as it is drawn; rows of the same strip share it. With each strip come the boxes of its words. The newest
 * strips are kept; an older one is dropped (its URL revoked). What makes this fast, with measurements: README.md "PDF results".
 *
 * FAST: the service draws one page at a time (one PDFium lock), so at most MAX_IN_FLIGHT calls are out at once and the rest wait
 * here, NEWEST FIRST (an image the reader clicked for - the whole page, the page top - before any strip): the rows the reader stopped on are drawn before the ones scrolled past. A waiting ask whose rows all left
 * (their `signal` aborted) is dropped without a call - scrolling through many rows queues nothing.
 */
import { pdfPageImages } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

/** Bytes of kept images (PNG): a strip is some tens of KB, a whole page (the preview, up to 2000 px) several hundred. */
const KEPT_BYTES = 24 * 1024 * 1024
/** Widths are rounded up to this step, so rows of nearly the same width share an image. */
const WIDTH_STEP = 200
/** Calls out to the service at once (it draws one at a time; one more keeps it busy between calls). */
const MAX_IN_FLIGHT = 2

export interface PageImage {
  url: string
  /** The words' boxes, 4 numbers each: left, top, right, bottom (x a fraction of the strip's width, y of its height). */
  marks: Float32Array
}
const NONE: PageImage = { url: '', marks: new Float32Array(0) }
/** The answer to an ask withdrawn before it was drawn (its row left): never shown, never kept. */
const WITHDRAWN: PageImage = { url: '', marks: new Float32Array(0) }

/** key -> image with its size, most recently used last. Only drawn images are kept: a failure is asked again next time. */
const kept = new Map<string, { image: PageImage; bytes: number }>()
let keptBytes = 0

interface Ask {
  key: string
  run: () => Promise<{ image: PageImage; bytes: number }>
  promise: Promise<PageImage>
  resolve: (image: PageImage) => void
  /** The askers still waiting (an ask without a signal counts for good). */
  waiting: number
  started: boolean
  /** Asked by the reader's own click (the whole page, the page top): drawn before any waiting strip. */
  urgent: boolean
}
const asks = new Map<string, Ask>()
/** Asks not yet sent, oldest first (the newest is sent next). */
const queue: Ask[] = []
let inFlight = 0

/** With words boxed by the index's positions, the words and centre are not used: rows differing only in those share the strip. */
const keyOf = (path: string, page: number, widthPx: number, words: string[], center: number, wholePage: boolean, positions: number[], pageTop: boolean) =>
  `${pageTop ? 'top' : wholePage ? 'page' : 'strip'}|${widthPx}|${page}|${positions.length ? positions.join(',') : `${wholePage || Number.isNaN(center) ? '' : center.toFixed(3)}|${words.join('\u0001')}`}|${path}`

/** The drawn width for a row `cssWidth` CSS pixels wide on a screen of `pixelRatio`. */
export function pageImageWidth(cssWidth: number, pixelRatio: number): number {
  return Math.min(2000, Math.max(WIDTH_STEP, Math.ceil((cssWidth * pixelRatio) / WIDTH_STEP) * WIDTH_STEP))
}

/** True for the answer of an ask withdrawn by its `signal`. */
export function isWithdrawn(image: PageImage): boolean {
  return image === WITHDRAWN
}

/**
 * The strip of page `page` (1-based) of the PDF at `path`, `widthPx` wide, centred on `words` (boxed; else around `center`, a
 * fraction of the page's height); url '' when it cannot be drawn. One service call per strip, newest ask first (see the header):
 * the rows shown last get theirs first. `wholePage`: the whole page (the row's preview), its words boxed the same way.
 * `positions`: the hit's matched word positions from the index - those exact words are boxed (`words` only when there are none).
 * `pageTop`: the page's top instead (its running head: where in the book the page is), nothing boxed. `signal`: aborted when the
 * asker no longer wants it (its row left the screen); when no one does, a waiting ask is dropped and answers `isWithdrawn`.
 */
export function pdfPageImage(path: string, page: number, widthPx: number, words: string[], center: number, wholePage = false, positions: number[] = [], pageTop = false, signal?: AbortSignal): Promise<PageImage> {
  const key = keyOf(path, page, widthPx, words, center, wholePage, positions, pageTop)
  const done = kept.get(key)
  if (done) {
    kept.delete(key)
    kept.set(key, done)
    return Promise.resolve(done.image)
  }
  if (signal?.aborted) return Promise.resolve(WITHDRAWN)
  let ask = asks.get(key)
  if (ask) {
    ask.waiting++
    // asked again: it moves to the front of the queue
    const at = queue.indexOf(ask)
    if (at >= 0) { queue.splice(at, 1); queue.push(ask) }
  } else {
    let resolve!: (image: PageImage) => void
    const promise = new Promise<PageImage>((r) => { resolve = r })
    ask = { key, promise, resolve, waiting: 1, started: false, urgent: wholePage || pageTop, run: () => draw(path, page, widthPx, words, center, wholePage, positions, pageTop) }
    asks.set(key, ask)
    queue.push(ask)
  }
  if (signal) {
    const mine = ask
    signal.addEventListener('abort', () => withdraw(mine), { once: true })
  }
  pump()
  return ask.promise
}

function withdraw(ask: Ask) {
  if (--ask.waiting > 0 || ask.started) return
  const at = queue.indexOf(ask)
  if (at >= 0) queue.splice(at, 1)
  asks.delete(ask.key)
  ask.resolve(WITHDRAWN)
}

function pump() {
  while (inFlight < MAX_IN_FLIGHT && queue.length) {
    // the newest click-asked image first, else the newest strip
    let at = queue.length - 1
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i]!.urgent) { at = i; break }
    const ask = queue.splice(at, 1)[0]!
    ask.started = true
    inFlight++
    void ask.run().then(({ image, bytes }) => {
      inFlight--
      asks.delete(ask.key)
      if (image.url) keep(ask.key, image, bytes)
      ask.resolve(image)
      pump()
    })
  }
}

async function draw(path: string, page: number, widthPx: number, words: string[], center: number, wholePage: boolean, positions: number[], pageTop: boolean): Promise<{ image: PageImage; bytes: number }> {
  const started = performance.now()
  try {
    const answer = await pdfPageImages({ path, pages: [page], words: [words], centers: [center], wholePages: [wholePage], positions: [positions], pageTops: [pageTop], widthPx })
    if (import.meta.env.DEV) console.debug(`[folder search] page strip ${page} of ${path}: ${Math.round(performance.now() - started)} ms`)
    const png = answer.pngs[0]
    if (!png?.length) return { image: NONE, bytes: 0 }
    return {
      image: {
        url: URL.createObjectURL(new Blob([png as BlobPart], { type: 'image/png' })),
        marks: Float32Array.from(answer.marks.slice(0, answer.markEnds[0]!)),
      },
      bytes: png.length,
    }
  } catch (e) {
    logError(`folder search: PDF page image (${path}, page ${page})`, e)
    return { image: NONE, bytes: 0 }
  }
}

function keep(key: string, image: PageImage, bytes: number) {
  kept.set(key, { image, bytes })
  keptBytes += bytes
  // the newest stays even when it alone is over the limit
  while (keptBytes > KEPT_BYTES && kept.size > 1) {
    const [oldKey, old] = kept.entries().next().value as [string, { image: PageImage; bytes: number }]
    kept.delete(oldKey)
    keptBytes -= old.bytes
    URL.revokeObjectURL(old.image.url)
  }
}
