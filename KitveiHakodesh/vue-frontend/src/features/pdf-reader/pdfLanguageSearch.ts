import type { PDFDocumentProxy } from 'pdfjs-dist'
import { serviceCall } from '@/webview-host/serviceClient'

/** Pages sent to the service per call. */
const PAGES_PER_CALL = 100

export interface PdfLanguageSearchOptions {
  maxWordDistance?: number | null
  requireOrdered?: boolean
}

/** A language search's answer: the matching pages (0-based), the words matched there, the matched-word total. */
export interface PdfLanguageMatches {
  pages: Set<number>
  words: string[]
  total: number
}

/** One page's text as pdf.js reads it (the text the find controller searches). */
async function pageText(doc: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const content = await (await doc.getPage(pageNumber)).getTextContent()
  let text = ''
  for (const item of content.items) {
    if (!('str' in item)) continue
    text += item.str
    if (item.hasEOL) text += '\n'
  }
  return text
}

/**
 * The PDF's pages matched in the library search's query language (the service's textLanguageSearch, the same
 * compiled query as the folder search): the pages where the whole query holds and the words matched there.
 * Null when the query needs no language (one plain word: PDF.js's own find answers it), or `isCurrent` turned false.
 */
export async function pdfLanguageSearch(
  doc: PDFDocumentProxy, query: string, options: PdfLanguageSearchOptions, isCurrent: () => boolean,
): Promise<PdfLanguageMatches | null> {
  const pages = new Set<number>()
  const words = new Set<string>()
  let total = 0
  for (let first = 1; first <= doc.numPages; first += PAGES_PER_CALL) {
    const last = Math.min(doc.numPages, first + PAGES_PER_CALL - 1)
    const texts: string[] = []
    for (let page = first; page <= last; page++) texts.push(await pageText(doc, page))
    if (!isCurrent()) return null
    const answer = await serviceCall<{ language: boolean; counts: number[]; words: string[] }>('textLanguageSearch', {
      query, texts, maxWordDistance: options.maxWordDistance ?? null, requireOrdered: options.requireOrdered ?? false,
    })
    if (!isCurrent() || !answer.language) return null
    answer.counts.forEach((count, i) => { if (count > 0) { pages.add(first - 1 + i); total += count } })
    for (const word of answer.words) words.add(word)
  }
  return { pages, words: [...words], total }
}
