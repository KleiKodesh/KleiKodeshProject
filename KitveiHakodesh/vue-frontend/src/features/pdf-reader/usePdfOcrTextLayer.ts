import { onBeforeUnmount, ref } from 'vue'
import type { PDFPageProxy } from 'pdfjs-dist'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import { logged } from '@/utils/errorLog'
import { leaseExtraOcrWorkers, ocrWorker, ocrWorkerUsed, onOcrProgress } from './ocrWorkerPool'
import type { OcrPageText } from './pdfOcrTextLayer'
import type { PdfPageEdits } from './usePdfPageEdits'
import type { PdfScroller } from './usePdfScroller'
import { isGibberish } from './usePdfReaderOcr'

/**
 * The page is drawn for Tesseract at this many DPI (PDF units are 1/72 inch), capped in pixels.
 * Reading time grows with the pixels: 200 DPI is about twice as fast as 300 and reads normal print well;
 * 300 is for small or faint print.
 */
export type OcrQuality = 'fast' | 'accurate'
const OCR_DPI: Record<OcrQuality, number> = { fast: 200, accurate: 300 }
const MAX_RENDER_PIXELS = 16_000_000
/** Pages read at once (each has its own Tesseract worker: about 200 MB and one CPU core each). */
const MAX_PARALLEL = 3

/** "1-5, 8, 10-" -> 0-based pages; empty = every page; null = not understood. */
export function parsePageRanges(text: string, total: number): number[] | null {
  const spec = text.trim()
  if (!spec) return Array.from({ length: total }, (_, i) => i)
  const pages = new Set<number>()
  for (const part of spec.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d*)(?:-(\d*))?$/.exec(part)
    if (!m || (!m[1] && !m[2])) return null
    const from = m[1] ? Number(m[1]) : 1
    const to = m[2] !== undefined ? (m[2] ? Number(m[2]) : total) : from
    if (from < 1 || to < from) return null
    for (let n = from; n <= Math.min(to, total); n++) pages.add(n - 1)
  }
  return pages.size ? [...pages].sort((a, b) => a - b) : null
}

/**
 * OCR of a page range or the whole document, writing the recognised words into the document as a
 * text layer (invisible text over the pages), by default only on pages that have no readable text.
 * The result is the document with unsaved changes, like the other page edits; Save writes it.
 */
export function usePdfOcrTextLayer(pdf: PdfScroller, edits: PdfPageEdits) {
  const hostWindow = useHostWindow()
  const store = usePdfOcrStore()
  const running = ref(false)
  /** Pages finished, pages to read, and how far the pages being read are (0..1 each, added up). */
  const progress = ref({ done: 0, total: 0, page: 0 })
  /** How far each worker's current page is, and which slot a Tesseract worker id belongs to. */
  const slotFraction: number[] = []
  const slotOfWorker = new Map<string, number>()
  const setSlotProgress = (slot: number, fraction: number) => {
    slotFraction[slot] = fraction
    progress.value = { ...progress.value, page: slotFraction.reduce((sum, f) => sum + (f ?? 0), 0) }
  }
  let cancelled = false
  const cancel = () => { cancelled = true }
  // The view closing stops the run.
  onBeforeUnmount(cancel)

  async function hasReadableText(page: PDFPageProxy): Promise<boolean> {
    const content = await page.getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ').trim()
    return text.length > 0 && !isGibberish(text)
  }

  /**
   * One page recognised: Tesseract's own text-only PDF of the page image, and where the image's
   * corners are on the real page (pdfOcrTextLayer places the PDF's text with a matrix from them).
   * Null when nothing was recognised.
   */
  async function recognisePage(page: PDFPageProxy, pageIndex: number, slot: number, dpi: number): Promise<OcrPageText | null> {
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(dpi / 72, Math.sqrt(MAX_RENDER_PIXELS / (base.width * base.height)))
    const viewport = page.getViewport({ scale })
    const canvas = hostWindow.document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    // The page's own progress: drawing it, then Tesseract reading it (its own report, by worker), then done.
    setSlotProgress(slot, 0.03)
    try {
      await page.render({ canvas, viewport, background: '#ffffff' }).promise
      setSlotProgress(slot, 0.15)
      const script = store.script
      const worker = await ocrWorker(script, slot)
      slotOfWorker.set((worker as unknown as { id: string }).id, slot) // (the typings lack the id the logger reports)
      const { data } = await worker.recognize(canvas, { pdfTextOnly: true }, { text: true, pdf: true })
      ocrWorkerUsed(script, slot)
      setSlotProgress(slot, 0.95)
      if (!data.pdf || !data.text?.trim()) return null
      // The canvas pixels are the viewport's units: its bottom-left, bottom-right and top-left corners on the page.
      return {
        pageIndex,
        pdf: Uint8Array.from(data.pdf),
        corners: {
          origin: viewport.convertToPdfPoint(0, canvas.height),
          xEnd: viewport.convertToPdfPoint(canvas.width, canvas.height),
          yEnd: viewport.convertToPdfPoint(0, 0),
        },
      }
    } finally {
      canvas.width = canvas.height = 0
      page.cleanup()
    }
  }

  /** Runs over `pagesText` (a range like "3-10, 15"; empty = the whole document). */
  async function start(pagesText: string, onlyMissing: boolean, quality: OcrQuality = 'fast') {
    const doc = pdf.pdfDocument.value
    if (!doc || running.value) return
    const indices = parsePageRanges(pagesText, doc.numPages)
    if (!indices) {
      showToast(t('pdfViewer.ocr.layer.badRange'), { variant: 'error' })
      return
    }
    running.value = true
    cancelled = false
    progress.value = { done: 0, total: indices.length, page: 0 }
    slotFraction.length = 0
    slotOfWorker.clear()
    const results: OcrPageText[] = []
    const script = store.script
    const giveBackWorkers = leaseExtraOcrWorkers(script)
    // Each Tesseract worker reports its own progress (by its id): they feed the line together.
    const stopListening = onOcrProgress((p, workerId) => {
      const slot = slotOfWorker.get(workerId)
      if (slot !== undefined) setSlotProgress(slot, 0.15 + 0.8 * p)
    })
    try {
      // Several pages at once, each in its own worker, taking the next page when one is done.
      const cores = hostWindow.navigator.hardwareConcurrency || 4
      const slots = Math.max(1, Math.min(MAX_PARALLEL, Math.floor(cores / 2), indices.length))
      let next = 0
      const lane = async (slot: number) => {
        while (!cancelled) {
          const index = indices[next++]
          if (index === undefined) return
          const page = await doc.getPage(index + 1)
          const skip = onlyMissing && (await hasReadableText(page).catch(logged('usePdfOcrTextLayer: text check', false)))
          if (skip) {
            page.cleanup() // the text content read for the check is not kept
          } else {
            const recognised = await recognisePage(page, index, slot, OCR_DPI[quality])
            if (recognised) results.push(recognised)
          }
          setSlotProgress(slot, 0)
          progress.value = { ...progress.value, done: progress.value.done + 1 }
        }
      }
      // (slot 0 stays for the select-area reading: the lanes use slots 1..n)
      const settled = await Promise.allSettled(Array.from({ length: slots }, (_, i) => lane(i + 1)))
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected')
      if (failed) {
        cancelled = true
        throw failed.reason
      }
      results.sort((a, b) => a.pageIndex - b.pageIndex)
      if (cancelled) {
        showToast(t('pdfViewer.ocr.layer.cancelled'))
        return
      }
      if (!results.length) {
        showToast(t('pdfViewer.ocr.layer.nothing'))
        return
      }
      // Pages were edited, or another file opened, while reading: the page numbers would not fit.
      if (pdf.pdfDocument.value !== doc) {
        showToast(t('pdfViewer.ocr.layer.changed'), { variant: 'error' })
        return
      }
      // "Overwrite" on (not only-missing): the old invisible text of these pages goes, the new takes its place.
      await edits.textLayer(results, !onlyMissing)
      showToast(t('pdfViewer.ocr.layer.done', { count: results.length }))
    } catch (err) {
      console.error('[PdfReaderOcr] text layer failed', err)
      showToast(t('pdfViewer.ocr.layer.failed', { error: err instanceof Error ? err.message : String(err) }), { variant: 'error' })
    } finally {
      stopListening()
      giveBackWorkers()
      running.value = false
    }
  }

  return { running, progress, start, cancel }
}

export type PdfOcrTextLayer = ReturnType<typeof usePdfOcrTextLayer>
