import { getDocument } from 'pdfjs-dist'
import { disposeLocalFileHost, openLocalFile } from '@/webview-host/bridge'
import { RANGE_CHUNK_BYTES, rangeTransportFor } from '@/features/pdf-reader/pdfRangeTransport'
import { sharedPdfWorkerInUse } from '@/features/pdf-reader/usePdfScroller'

/**
 * The text of a few pages of a local PDF, for the snippets of an indexed folder search's PDF hits: the folder index keeps no PDF
 * text (postings and positions only), so the page reads a shown hit's page here and sends it to the service to locate the snippet.
 * Read by random access where the host answers byte ranges (only these pages' bytes). The text is built exactly as the indexer
 * builds it (PdfTextQuickJs js/extract.mjs, same options): each item's string, a newline after an item that ends a line.
 * A page that fails (or a file that cannot be opened) gives null; each failure goes to the console in full.
 */
export async function readPdfPageTexts(filePath: string, pages: number[]): Promise<(string | null)[]> {
  const served = await openLocalFile(filePath)
  if (!served?.url) return pages.map(() => null)
  try {
    const range = await rangeTransportFor(served.url)
    const task = getDocument({
      worker: sharedPdfWorkerInUse() ?? undefined,
      ...(range ? { range, rangeChunkSize: RANGE_CHUNK_BYTES, disableAutoFetch: true, disableStream: true } : { url: served.url }),
      // the indexer's options (extract.mjs): same text
      useSystemFonts: false, disableFontFace: true, verbosity: 0, stopAtErrors: false,
    })
    try {
      const doc = await task.promise
      const texts: (string | null)[] = []
      for (const number of pages) {
        try {
          if (number < 1 || number > doc.numPages) throw new Error(`page ${number} of ${doc.numPages}`)
          const page = await doc.getPage(number)
          const content = await page.getTextContent()
          texts.push(content.items.map(it => ('str' in it ? it.str ?? '' : '') + ('hasEOL' in it && it.hasEOL ? '\n' : '')).join(''))
          page.cleanup()
        } catch (err) {
          console.error('[folder index] could not read a PDF page for its snippet', { filePath, page: number }, err)
          texts.push(null)
        }
      }
      return texts
    } finally {
      await task.destroy().catch(err => console.error('[folder index] closing a PDF read for snippets failed', { filePath }, err))
    }
  } catch (err) {
    console.error('[folder index] could not open a PDF for its snippets', { filePath }, err)
    return pages.map(() => null)
  } finally {
    disposeLocalFileHost(filePath)
  }
}
