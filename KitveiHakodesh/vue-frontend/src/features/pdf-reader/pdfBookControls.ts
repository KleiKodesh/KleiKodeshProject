/**
 * What the book view hands a PDF view that shows a scanned edition IN PLACE OF the book (the
 * "in place of the book" HebrewBooks choice): the book toolbar is gone then, so the PDF toolbar
 * carries a button back to the book and one toggle per commentary panel.
 */
export type PdfBookPanelSlot = 'side' | 'bottom' | 'side-left'

export interface PdfBookControls {
  /** Tooltip / menu name of the way back to the book view. */
  backLabel: string
  /** Back to the book's text (the edition closes). */
  back: () => void
  /** One toggle per commentary panel the book offers (empty when it has no commentaries). */
  panels: { slot: PdfBookPanelSlot; visible: boolean; title: string }[]
  togglePanel: (slot: PdfBookPanelSlot) => void
}
