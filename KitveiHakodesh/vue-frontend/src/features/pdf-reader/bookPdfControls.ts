import type { CommentarySlot } from '@/features/book-view/bookViewTypes'

/**
 * A scanned edition shown in a book's own tab, in the text's place (the book view's "switch to
 * the PDF"): what the PDF toolbar adds for that book - the way back to the text, the book's
 * commentary panels and its related books.
 */
export interface BookPdfControls {
  bookId: number
  /** The book's line at the PDF's current section: where a related book opens. */
  relatedLineIndex: () => number
  hasRelatedBooks: boolean
  hasCommentaries: boolean
  /** The pane is wide enough for the side columns. */
  canUseSidePanel: boolean
  open: Record<CommentarySlot, boolean>
}
