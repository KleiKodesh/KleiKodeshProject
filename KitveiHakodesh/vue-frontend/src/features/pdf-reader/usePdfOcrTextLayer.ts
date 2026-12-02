import { onBeforeUnmount, ref } from 'vue'
import type { PDFPageProxy } from 'pdfjs-dist'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import { logged } from '@/utils/errorLog'
import { ocrWorker, ocrWorkerUsed } from './ocrWorkerPool'
import type { OcrPageText, OcrWord } from './pdfOcrTextLayer'
import type { PdfPageEdits } from './usePdfPageEdits'
import type { PdfScroller } from './usePdfScroller'
import { isGibberish } from './usePdfReaderOcr'

/** The page is read at 300 DPI (PDF units are 1/72 inch), capped in pixels. */
const OCR_RENDER_SCALE = 300 / 72
const MAX_RENDER_PIXELS = 16_000_000
/** Words Tesseract is less sure of than this are left out of the text layer. */
const MIN_CONFIDENCE = 20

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
  const progress = ref({ done: 0, total: 0 })
  let cancelled = false
  const cancel = () => { cancelled = true }
  // The view closing stops the run.
  onBeforeUnmount(cancel)

  async function hasReadableText(page: PDFPageProxy): Promise<boolean> {
    const content = await page.getTextContent()
    const text = content.items.map((item) => ('str' in item ? item.str : '')).join(' ').trim()
    return text.length > 0 && !isGibberish(text)
  }

  /** One page recognised: its words in the page's user space. */
  async function recognisePage(page: PDFPageProxy): Promise<OcrWord[]> {
    const base = page.getViewport({ scale: 1 })
    const scale = Math.min(OCR_RENDER_SCALE, Math.sqrt(MAX_RENDER_PIXELS / (base.width * base.height)))
    const viewport = page.getViewport({ scale })
    const canvas = hostWindow.document.createElement('canvas')
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    try {
      await page.render({ canvas, viewport, background: '#ffffff' }).promise
      const script = store.script
      const worker = await ocrWorker(script)
      const { data } = await worker.recognize(canvas, {}, { blocks: true })
      ocrWorkerUsed(script)
      const words: OcrWord[] = []
      for (const block of data.blocks ?? []) {
        for (const paragraph of block.paragraphs) {
          for (const line of paragraph.lines) {
            // One baseline and one size for the whole line, so its words sit on the ink's line at the
            // same size. (Each word on its own box put words with a descender lower and words with a
            // tall letter bigger: the text did not follow the ink.)
            // The size snaps to the line's ink: its top (the highest ink of any word) to its bottom (the
            // lowest). The font's glyph box (see the font descriptor: ascent 0.8, descent 0.2 of the
            // size) then spans exactly that, so the baseline sits 0.8 of the way down from the ink top.
            const ink = line.words.filter((w) => w.text.trim() && w.confidence >= MIN_CONFIDENCE)
            if (!ink.length) continue
            const inkTop = Math.min(...ink.map((w) => w.bbox.y0))
            const inkBottom = Math.max(...ink.map((w) => w.bbox.y1))
            const lineHeight = Math.max(1, inkBottom - inkTop)
            // A slanted line (a skewed scan) keeps its slope, from Tesseract's baseline.
            const b = line.baseline
            const slope = b && b.x1 !== b.x0 ? (b.y1 - b.y0) / (b.x1 - b.x0) : 0
            const centreX = (line.bbox.x0 + line.bbox.x1) / 2
            const baselineAt = (x: number) => inkTop + 0.8 * lineHeight + slope * (x - centreX)
            for (const word of line.words) {
              if (!word.text.trim() || word.confidence < MIN_CONFIDENCE) continue
              // The word's baseline start and end, and a point one line-height above the start, in the page's user space.
              const origin = viewport.convertToPdfPoint(word.bbox.x0, baselineAt(word.bbox.x0))
              const along = viewport.convertToPdfPoint(word.bbox.x1, baselineAt(word.bbox.x1))
              const up = viewport.convertToPdfPoint(word.bbox.x0, baselineAt(word.bbox.x0) - lineHeight)
              words.push({
                text: word.text,
                x: origin[0],
                y: origin[1],
                angle: Math.atan2(along[1] - origin[1], along[0] - origin[0]),
                width: Math.hypot(along[0] - origin[0], along[1] - origin[1]),
                size: Math.hypot(up[0] - origin[0], up[1] - origin[1]),
              })
            }
          }
        }
      }
      return words
    } finally {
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
    progress.value = { done: 0, total: indices.length }
    const results: OcrPageText[] = []
    try {
      for (const index of indices) {
        if (cancelled) break
        const page = await doc.getPage(index + 1)
        const skip = onlyMissing && (await hasReadableText(page).catch(logged('usePdfOcrTextLayer: text check', false)))
        if (skip) {
          page.cleanup() // the text content read for the check is not kept
        } else {
          const words = await recognisePage(page)
          if (words.length) results.push({ pageIndex: index, words })
        }
        progress.value = { done: progress.value.done + 1, total: indices.length }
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
