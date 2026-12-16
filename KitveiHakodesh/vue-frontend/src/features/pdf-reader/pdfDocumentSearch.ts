import { serviceCall } from '@/webview-host/serviceClient'
import type { FastDocViewApi, FastDocViewSearchLanguage, FastDocViewSearchStep } from '@/webview-host/fastDocViewApi'

/** The service's answer to one step (Core PdfDocumentSearchResult). Pages are 0-based. */
interface PdfDocumentSearchResult {
  pageCount: number
  hitPages: number[]
  hitCounts: number[]
  nextPage: number
  reachedEnd: boolean
  words: string[]
  language: boolean
}

/**
 * The PDF reader's in-document search, done wholly in the service (Core PdfDocumentSearch): it reads the file's
 * pages with PDFium per step and keeps nothing. pdf.js never reads page text for it - the reader only marks the words
 * on the pages it draws. Shaped as FastDocView's search API (a page is a "block"), so useFastDocViewSearch drives it:
 * the same steps, count, Enter / Shift+Enter and syntax; a query typed on searches only the previous hit pages.
 * Plain text is always matched as a phrase here (searchPhrase.ts).
 * `documentId` is the PDF's file path.
 */
export const pdfDocumentSearchApi: Pick<FastDocViewApi, 'search' | 'searchBlocks' | 'searchNotes'> = {
  async search(path: string, query: string, matchCase: boolean, fromPage: number, maxPages: number,
               language?: FastDocViewSearchLanguage | null): Promise<FastDocViewSearchStep> {
    const answer = await serviceCall<PdfDocumentSearchResult>('pdfDocumentSearch', {
      path,
      query,
      matchCase,
      fromPage,
      maxPages,
      language: !!language,
      maxWordDistance: language?.maxWordDistance ?? null,
      requireOrdered: language?.requireOrdered ?? false,
    })
    return {
      hitBlocks: answer.hitPages,
      hitCounts: answer.hitCounts,
      nextBlock: answer.nextPage,
      reachedEnd: answer.reachedEnd,
      words: answer.words,
      language: answer.language,
    }
  },
  /** A plain search over the listed pages only (the previous query's hit pages), in one call. */
  async searchBlocks(path: string, query: string, matchCase: boolean, pages: readonly number[]): Promise<FastDocViewSearchStep> {
    const answer = await serviceCall<PdfDocumentSearchResult>('pdfDocumentSearch', { path, query, matchCase, fromPage: 0, maxPages: 0, pages: [...pages] })
    return { hitBlocks: answer.hitPages, hitCounts: answer.hitCounts, nextBlock: -1, reachedEnd: true }
  },
  /** A PDF has no separate notes. */
  async searchNotes(): Promise<FastDocViewSearchStep> {
    return { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }
  },
}
