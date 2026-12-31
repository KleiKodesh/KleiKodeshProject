/**
 * The seif labels ("סעיף ד") of a book that does not print its own: real text in the row, just before its `.line`, so the
 * reader selects and copies them. Every other alt-TOC label is drawn by CSS and holds no text (toc/altTocTextLabels).
 *
 * Outside `.line` on purpose: highlights, notes, links and bookmarks count letters in the line's own text, and the label is
 * not part of it. Whoever reads a whole row or the raw selection leaves the label out with the helpers here.
 */
import { escapeHtml } from '@/utils/htmlText'

export const SEIF_LABEL_CLASS = 'seif-label'
/** In running text (Pages view): the label of a paragraph's first line, on a line of its own. */
export const SEIF_LABEL_OWN_LINE_CLASS = 'seif-label-own-line'
const SEIF_LABEL_SELECTOR = `.${SEIF_LABEL_CLASS}`

/** The label as a block of its own above its line (a copy's lines that are not drawn, and the Pages view). */
export function seifLabelHtml(label: string | undefined): string {
  return label ? `<div class="${SEIF_LABEL_CLASS}"><b>${escapeHtml(label)}</b></div>` : ''
}

/** The element holding the row's own text: its `.line` when a seif label stands beside it, else the row itself. */
export function textRootOfRow(row: HTMLElement): HTMLElement {
  return (row.querySelector(SEIF_LABEL_SELECTOR) && row.querySelector<HTMLElement>('.line')) || row
}

/** `html` with every seif label a block of its own: a copy is alike whether its lines were drawn as rows, as running text or not at all. */
export function seifLabelsAsBlocks(html: string): string {
  if (!html.includes(SEIF_LABEL_CLASS)) return html
  const root = document.createElement('div')
  root.innerHTML = html
  for (const label of root.querySelectorAll(`span${SEIF_LABEL_SELECTOR}`)) {
    const block = document.createElement('div')
    block.className = SEIF_LABEL_CLASS
    block.append(...label.childNodes)
    label.replaceWith(block)
  }
  return root.innerHTML
}

/** `html` without its seif labels. */
export function withoutSeifLabels(html: string): string {
  if (!html.includes(SEIF_LABEL_CLASS)) return html
  const root = document.createElement('div')
  root.innerHTML = html
  for (const label of root.querySelectorAll(SEIF_LABEL_SELECTOR)) label.replaceWith(' ')
  return root.innerHTML
}

/** The selected text of the book itself: the selection's own text when it holds no seif label. */
export function selectedTextWithoutSeifLabels(selection: Selection | null): string {
  if (!selection || selection.rangeCount === 0) return ''
  const range = selection.getRangeAt(0)
  const common = range.commonAncestorContainer
  if ((common instanceof Element ? common : common.parentElement)?.closest(SEIF_LABEL_SELECTOR)) return ''
  const fragment = range.cloneContents()
  const labels = fragment.querySelectorAll(SEIF_LABEL_SELECTOR)
  if (!labels.length) return selection.toString()
  for (const label of labels) label.replaceWith(' ')
  for (const line of fragment.querySelectorAll('.line')) line.append('\n')
  return fragment.textContent ?? ''
}
