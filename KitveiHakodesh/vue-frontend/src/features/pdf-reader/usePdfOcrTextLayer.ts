import { onBeforeUnmount, ref } from 'vue'
import type { PDFPageProxy } from 'pdfjs-dist'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import { logged } from '@/utils/errorLog'
import { ocrWorker, ocrWorkerUsed, onOcrProgress } from './ocrWorkerPool'
import type { OcrPageText } from './pdfOcrTextLayer'
import type { PdfPageEdits } from './usePdfPageEdits'
import type { PdfScroller } from './usePdfScroller'
import { isGibberish } from './usePdfReaderOcr'

/** The page is read at 300 DPI (PDF units are 1/72 inch), capped in pixels. */
const OCR_RENDER_SCALE = 300 / 72
const MAX_RENDER_PIXELS = 16_000_000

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
  /** Pages finished, pages to read, and how far the page being read is (0..1). */
  const progress = ref({ done: 0, total: 0, page: 0 })
  const setPageProgress = (page: number) => { progress.value = { ...progress.value, page } }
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
  async function recognisePage(page: PDFPageProxy, pageIndex: number): Promise<OcrPageText | null> {
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(OCR_RENDER_SCALE, Math.sqrt(MAX_RENDER_PIXELS / (base.width * base.height)))
    const viewport = page.getViewport({ scale })
    const canvas = hostWindow.document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    // The page's own progress: drawing it, then Tesseract reading it (its own report), then done.
    setPageProgress(0.03)
    const stopListening = onOcrProgress((p) => setPageProgress(0.15 + 0.8 * p))
    try {
      await page.render({ canvas, viewport, background: '#ffffff' }).promise
      setPageProgress(0.15)
      const script = store.script
      const worker = await ocrWorker(script)
      const { data } = await worker.recognize(canvas, { pdfTextOnly: true }, { text: true, pdf: true })
      ocrWorkerUsed(script)
      setPageProgress(0.95)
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
      stopListening()
      canvas.width = canvas.height = 0
      page.cleanup()
    }
  }

  /** Runs over `pagesText` (a range like "3-10, 15"; empty = the whole document). */
  async function start(pagesText: string, onlyMissing: boolean) {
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
    const results: OcrPageText[] = []
    try {
      for (const index of indices) {
        if (cancelled) break
        const page = await doc.getPage(index + 1)
        const skip = onlyMissing && (await hasReadableText(page).catch(logged('usePdfOcrTextLayer: text check', false)))
        if (skip) {
          page.cleanup() // the text content read for the check is not kept
        } else {
          const recognised = await recognisePage(page, index)
          if (recognised) results.push(recognised)
        }
        progress.value = { done: progress.value.done + 1, total: indices.length, page: 0 }
      }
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
      await edits.textLayer(results)
      showToast(t('pdfViewer.ocr.layer.done', { count: results.length }))
    } catch (err) {
      console.error('[PdfReaderOcr] text layer failed', err)
      showToast(t('pdfViewer.ocr.layer.failed', { error: err instanceof Error ? err.message : String(err) }), { variant: 'error' })
    } finally {
      running.value = false
    }
  }

  return { running, progress, start, cancel }
}

export type PdfOcrTextLayer = ReturnType<typeof usePdfOcrTextLayer>
