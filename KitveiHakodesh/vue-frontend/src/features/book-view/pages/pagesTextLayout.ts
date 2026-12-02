// The book Pages view's text layout (the page layout dropdown, settings pagesTextLayout): the page sections that set the text
// in two columns, and the opening word of a paragraph.
import { DEFAULT_SECTION, type PagedSection } from '@fast-doc-view-paged'
import type { PagesTextLayout } from '@/stores/settingsStore'

/** The gap between the two columns (Word's default: half an inch). */
const COLUMN_GAP_TWIPS = 720

/**
 * The page sections of a book (the paging engine's Word sections, all continuous - no page breaks): none for one column;
 * with two, one two-column section, or - headings across both columns - a one-column section for each run of heading lines
 * and a two-column one for the text after it (each balanced at its end, so the columns end level above the next heading).
 */
export function bookPageSections(layout: PagesTextLayout, headingLines: readonly number[] | null): PagedSection[] {
  if (!layout.twoColumns) return []
  const oneColumn: PagedSection = { ...DEFAULT_SECTION, isRightToLeft: true, start: 'Continuous' }
  const twoColumns: PagedSection = { ...oneColumn, columnCount: 2, columnSpacingTwips: COLUMN_GAP_TWIPS }
  if (!layout.headingsSpan || !headingLines?.length) return [{ ...twoColumns, firstBlockIndex: 0 }]
  const sections: PagedSection[] = []
  const add = (firstBlockIndex: number, columns: PagedSection) => {
    if (sections[sections.length - 1]?.firstBlockIndex === firstBlockIndex) sections.pop()   // an empty section gives way
    if (sections[sections.length - 1]?.columnCount === columns.columnCount) return          // the same kind runs on
    sections.push({ ...columns, firstBlockIndex })
  }
  add(0, twoColumns)
  for (const line of headingLines) {
    add(line, oneColumn)
    add(line + 1, twoColumns)
  }
  return sections
}

/** The class of a paragraph's opening word (pages CSS: bold, larger, an empty notch under it). */
export const OPENING_WORD_CLASS = 'book-opening-word'

/**
 * `html` with its first word wrapped as the opening word (`<span class=book-opening-word><span>word</span></span>`), in the
 * text node it starts in (no text is added or moved, so text offsets stay as they were); `html` itself when it has no word.
 */
export function wrapOpeningWord(html: string, document: Document): string {
  const template = document.createElement('template')
  template.innerHTML = html
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const match = /\S+/u.exec(text.data)
    if (!match) continue
    const word = match.index > 0 ? text.splitText(match.index) : text
    if (match[0].length < word.data.length) word.splitText(match[0].length)
    const box = document.createElement('span')
    box.className = OPENING_WORD_CLASS
    const inner = document.createElement('span')
    word.replaceWith(box)
    box.appendChild(inner)
    inner.appendChild(word)
    return template.innerHTML
  }
  return html
}
