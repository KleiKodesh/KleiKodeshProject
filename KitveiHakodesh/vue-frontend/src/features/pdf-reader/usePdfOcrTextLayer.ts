import { onBeforeUnmount, ref, watch } from 'vue'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import { logged } from '@/utils/errorLog'
import { ocrTextLayerPages, type PdfOcrSource } from './pdfOcrService'
import type { OcrPageText } from './pdfOcrTextLayer'
import type { PdfPageEdits } from './usePdfPageEdits'
import type { PdfScroller } from './usePdfScroller'
import { isGibberish } from './usePdfReaderOcr'

/**
 * The page is drawn for Tesseract at this many DPI (PDF units are 1/72 inch; the service caps the pixels).
 * Reading time grows with the pixels: 200 DPI is about twice as fast as 300 and reads normal print well;
 * 300 is for small or faint print.
 */
export type OcrQuality = 'fast' | 'accurate'
const OCR_DPI: Record<OcrQuality, number> = { fast: 200, accurate: 300 }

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
 * The service reads the pages (pdfOcrService: PDFium draws each page, native Tesseract reads it, several
 * at once) and sends each page's text as it is done. The result is the document with unsaved changes,
 * like the other page edits; Save writes it.
 */
export function usePdfOcrTextLayer(pdf: PdfScroller, edits: PdfPageEdits, sourceOf: (doc: PDFDocumentProxy) => Promise<PdfOcrSource>) {
  const store = usePdfOcrStore()
  const running = ref(false)
  /** Pages finished and pages to read (`page`: the share of pages being read, which the service does not report: 0). */
  const progress = ref({ done: 0, total: 0, page: 0 })
  let abort: AbortController | null = null
  const cancel = () => abort?.abort()
  // The view closing stops the run.
  onBeforeUnmount(cancel)

  async function hasReadableText(page: PDFPageProxy): Promise<boolean> {
    const content = await page.getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ').trim()
    return text.length > 0 && !isGibberish(text)
  }

  /**
   * These pages read, each by its own number, into `results`. The service reads the file by the pages' places (PdfOcr.cs TextLayerAsync, a page at a time): from the
   * moment it is written with other pages, place 5 is another page, so the reading ends there. Returns the pages not read by then: they are read on, at their
   * new places, once the file is written.
   */
  async function readPages(ids: number[], signal: AbortSignal, dpi: number, results: Map<number, OcrPageText>): Promise<number[]> {
    await edits.settled()      // (a file being written by now is written first)
    const doc = pdf.pdfDocument.value
    if (!doc || signal.aborted) return []
    const now = edits.pageIds.value, written = edits.pagesWritten.value, place = new Map(now.map((id, i) => [id, i]))
    const left = new Set(ids.filter((id) => place.has(id)))      // (the others were deleted meanwhile)
    progress.value = { ...progress.value, done: progress.value.done + ids.length - left.size }
    const reading = new AbortController(), stop = () => reading.abort()
    signal.addEventListener('abort', stop)
    const unwatch = watch(edits.pagesWritten, stop, { flush: 'sync' })
    let isOfFile = false
    try {
      const source = await sourceOf(doc)
      isOfFile = !!source.path
      if (!isOfFile) unwatch()      // (the document's own bytes: nothing changes in them)
      if (left.size) for await (const page of ocrTextLayerPages(source, [...left].map((id) => place.get(id)!), store.script, dpi, reading.signal)) {
        if (isOfFile && edits.pagesWritten.value !== written) break
        const [ox = 0, oy = 0, xx = 0, xy = 0, yx = 0, yy = 0] = page.corners, id = now[page.pageIndex]!
        if (page.pdf?.length) results.set(id, { pageIndex: page.pageIndex, pdf: page.pdf, corners: { origin: [ox, oy], xEnd: [xx, xy], yEnd: [yx, yy] } })
        left.delete(id)
        progress.value = { ...progress.value, done: progress.value.done + 1 }
      }
    } catch (error) {
      if (signal.aborted || !isOfFile || edits.pagesWritten.value === written) throw error
    } finally {
      unwatch()
      signal.removeEventListener('abort', stop)
    }
    return isOfFile && edits.pagesWritten.value !== written ? [...left] : []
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
    const run = (abort = new AbortController())
    progress.value = { done: 0, total: indices.length, page: 0 }
    // Each page by its own number: a save or a page edit meanwhile puts another document in the place of this one, with the same pages, or most of them.
    const results = new Map<number, OcrPageText>(), ids = edits.pageIds.value
    try {
      // Only-missing: pages with readable text of their own are skipped (counted as done at once).
      let pages = indices
      if (onlyMissing) {
        pages = []
        for (const index of indices) {
          if (run.signal.aborted) break
          const now = edits.pageIds.value.indexOf(ids[index]!)
          if (now < 0) continue      // (deleted meanwhile)
          const page = await pdf.pdfDocument.value!.getPage(now + 1)
          const readable = await hasReadableText(page).catch(logged('usePdfOcrTextLayer: text check', false))
          page.cleanup() // the text content read for the check is not kept
          if (!readable) pages.push(index)
        }
        progress.value = { ...progress.value, done: indices.length - pages.length }
      }
      if (pages.length && !run.signal.aborted) {
        let left = pages.map((index) => ids[index]!)
        while (left.length) left = await readPages(left, run.signal, OCR_DPI[quality], results)
      }
      if (run.signal.aborted) {
        showToast(t('pdfViewer.ocr.layer.cancelled'))
        return
      }
      // Another file was opened while reading, or all its pages were deleted.
      const wanted = new Set(results.size ? results.keys() : indices.map((index) => ids[index]!))
      if (!edits.pageIds.value.some((id) => wanted.has(id))) {
        showToast(t('pdfViewer.ocr.layer.changed'), { variant: 'error' })
        return
      }
      if (!results.size) {
        showToast(t('pdfViewer.ocr.layer.nothing'))
        return
      }
      // "Overwrite" on (not only-missing): the old invisible text of these pages goes, the new takes its place.
      if (!await edits.textLayer(results, !onlyMissing)) return      // (told already)
      showToast(t('pdfViewer.ocr.layer.done', { count: results.size }))
    } catch (err) {
      if (run.signal.aborted) {
        showToast(t('pdfViewer.ocr.layer.cancelled'))
        return
      }
      console.error('[PdfReaderOcr] text layer failed', err)
      showToast(t('pdfViewer.ocr.layer.failed', { error: err instanceof Error ? err.message : String(err) }), { variant: 'error' })
    } finally {
      if (abort === run) abort = null
      running.value = false
    }
  }

  return { running, progress, start, cancel }
}

export type PdfOcrTextLayer = ReturnType<typeof usePdfOcrTextLayer>
