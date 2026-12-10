import type { PDFDocumentProxy } from 'pdfjs-dist'
import { serviceCall, serviceStream } from '@/webview-host/serviceClient'
import type { OcrScript } from './pdfOcrTypes'

/**
 * All OCR runs in the service (Core Ocr/PdfOcr.cs: PDFium draws the page, native Tesseract reads it). This file is the
 * reader's side: which PDF to read, and the three calls.
 */

/** The PDF the service reads: the file on disk when the view shows it unchanged, else the document's bytes. */
export interface PdfOcrSource {
  path?: string
  bytes?: Uint8Array
}

/** A piece of a page as shown with its own rotation (fractions 0..1 of the page, top-down). */
export interface PdfOcrPiece {
  pageIndex: number
  left: number
  top: number
  right: number
  bottom: number
}

/** One page's invisible text: Tesseract's text-only PDF and the image's bottom-left, bottom-right, top-left corners. */
export interface PdfOcrLayerPage {
  pageIndex: number
  pdf?: Uint8Array | null
  corners: number[]
}

export interface PdfOcrHeaderLine {
  pageIndex: number
  line?: string | null
}

/**
 * How the view's PDF reaches the service. `filePath`: the file the view shows (null for a book with no file of its own);
 * `edited`: the shown document differs from that file (unsaved edits).
 */
export function pdfOcrSourceOf(filePath: () => string | null, edited: () => boolean) {
  return async (doc: PDFDocumentProxy): Promise<PdfOcrSource> => {
    const path = filePath()
    if (path && !edited()) return { path }
    return { bytes: await doc.getData() }
  }
}

export async function ocrArea(source: PdfOcrSource, areas: PdfOcrPiece[], script: OcrScript, signal?: AbortSignal): Promise<string> {
  const reply = await serviceCall<{ text: string } | undefined>('pdfOcrArea', { source, areas, script }, signal)
  return reply?.text ?? ''
}

export function ocrTextLayerPages(source: PdfOcrSource, pages: number[], script: OcrScript, dpi: number, signal?: AbortSignal) {
  return serviceStream<PdfOcrLayerPage>('pdfOcrTextLayerStream', { source, pages, script, dpi }, signal)
}

export function ocrHeaderLines(source: PdfOcrSource, pages: number[], signal?: AbortSignal) {
  return serviceStream<PdfOcrHeaderLine>('pdfOcrHeadersStream', { source, pages }, signal)
}
