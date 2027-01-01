/**
 * Paragraphs hidden whole (text and mark): nothing of them is drawn, and the caret goes over them. Their text is in the file and no key may take it, or write into it, unseen: as Word (FastDocView
 * scripts/word-hidden-paragraph-keys-probe.ps1), Backspace at the start of the one after them does nothing, and Delete at the end of the one before joins the next hidden one to it, text kept.
 */
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { domOffset, domPosition } from '@/features/notebooks/notebookDomText'

/** A paragraph of the body that is drawn as nothing (the library's DocxBlockHtmlRenderer). `drawn`: its row. */
export const isHiddenParagraph = (kind: string | undefined, drawn: HTMLElement | null): boolean =>
  kind === 'paragraph' && !!drawn && !drawn.matches(PARAGRAPH_SELECTOR) && !drawn.querySelector(PARAGRAPH_SELECTOR)

/** Whether `offset` of a table is the start of a cell's paragraph right after a hidden one (there it has a place, .hidden-paragraph). */
export function startsAfterHidden(table: HTMLElement, offset: number): boolean {
  const at = domPosition(table, offset)?.node, paragraph = (at?.nodeType === Node.ELEMENT_NODE ? at as Element : at?.parentElement)?.closest(PARAGRAPH_SELECTOR)
  return !!paragraph?.previousElementSibling?.matches('.hidden-paragraph') && domOffset(table, paragraph, 0) === offset
}
