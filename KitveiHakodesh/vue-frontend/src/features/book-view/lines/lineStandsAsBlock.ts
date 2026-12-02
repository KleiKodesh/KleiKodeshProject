// Paragraph view (settings: lines layout 'flow'): which lines stand as a block of their own and which run on in a paragraph
// with their neighbours. The lines view (BookViewLinesContent's rowKind) and the Pages view use this one rule.
import { lineIsWhollyBold } from './lineIsWhollyBold'

/**
 * Block-level markup a line may carry. Such a line cannot run on inside a
 * paragraph — an empty line is a paragraph break, a centred or tabular line a block
 * of its own — so flow mode gives it a row to itself (measured 2026-11-03: under
 * 0.3% of lines; headings are the TOC's and already blocks).
 */
const BLOCK_MARKUP =
  /<(?:h[1-6]|p|div|center|table|ol|ul|li|dl|dt|dd|blockquote|details|summary|img|hr|pre|section|article|figure|header|footer|nav|aside|form|fieldset|address)\b|display\s*:\s*(?:block|flex|grid|table)/i

/** A line that cannot run on inside a paragraph: empty, block markup, or a wholly bold line (a heading). */
export function standsAsBlock(content: string): boolean {
  return content.trim() === '' || BLOCK_MARKUP.test(content) || lineIsWhollyBold(content)
}
