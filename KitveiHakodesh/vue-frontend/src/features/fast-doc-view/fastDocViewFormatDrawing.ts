import { withoutHalfMark } from '@/features/notebooks/notebookDomText'
import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'

/**
 * A character format drawn by the page itself, in the frame of its key: after a key Chromium brings the service's reply only once a frame
 * has begun, so what waits for it is shown a frame late. VS Code changes its model in the page and draws the changed lines in the next
 * frame (textModel.ts _doApplyEdits, view.ts _scheduleRender).
 *
 * Drawn as the service will (FastDocView: DocxBlockHtmlRenderer.RenderRun, WordRunFormatting.ToCss: a span of what differs from the paragraph,
 * the underline on a span inside it), or not at all: null for whatever the paragraph's HTML does not tell (a link, a field, a tab, sizes that set the lines'
 * heights) - then the reply draws it. format-drawing-scenario.mjs holds it against the service on random formats.
 */

/** Text of one look: its CSS declarations in the service's order, and its underline's. */
interface Piece { text: string; css: string[]; underline: string }

/** The order WordRunFormatting.ToCss writes them in; a property not here is kept in its place and never put in anew. */
const ORDER = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-style', 'text-emphasis', 'vertical-align', 'font-size', 'line-height']
const nameOf = (declaration: string) => declaration.slice(0, declaration.indexOf(':'))
const declarations = (style: string) => style.split(';').map((one) => one.trim()).filter(Boolean)
const SHIFTS = { superscript: 'super', subscript: 'sub' } as const

/** The paragraph's element and its text in pieces; null: it holds more than text in runs. */
function read(html: string): { paragraph: HTMLElement; pieces: Piece[] } | null {
  const holder = new DOMParser().parseFromString(html, 'text/html').body
  const paragraph = holder.firstElementChild as HTMLElement | null
  if (!paragraph || holder.childNodes.length !== 1 || !/^(P|H[1-6])$/.test(paragraph.nodeName)) return null
  const pieces: Piece[] = []
  const styleOf = (element: Element): string | null =>
    element.nodeName === 'SPAN' && element.attributes.length === 1 ? element.getAttribute('style') : null
  for (const node of paragraph.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) { pieces.push({ text: (node as Text).data, css: [], underline: '' }); continue }
    const style = node.nodeType === Node.ELEMENT_NODE ? styleOf(node as Element) : null
    if (style === null) return null
    if (style.startsWith('text-decoration:underline')) {
      if ([...node.childNodes].some((one) => one.nodeType !== Node.TEXT_NODE)) return null
      pieces.push({ text: node.textContent!, css: [], underline: style })
      continue
    }
    const css = declarations(style)
    for (const inner of node.childNodes) {
      if (inner.nodeType === Node.TEXT_NODE) { pieces.push({ text: (inner as Text).data, css, underline: '' }); continue }
      const underline = inner.nodeType === Node.ELEMENT_NODE ? styleOf(inner as Element) : null
      if (!underline?.startsWith('text-decoration:underline') || [...inner.childNodes].some((one) => one.nodeType !== Node.TEXT_NODE)) return null
      pieces.push({ text: inner.textContent!, css, underline })
    }
  }
  return { paragraph, pieces }
}

const isSameLook = (a: Piece, b: Piece) => a.underline === b.underline && a.css.join(';') === b.css.join(';')

/** The paragraph's HTML with neighbours of one look in one span. */
function write(paragraph: HTMLElement, pieces: readonly Piece[]): string {
  const merged: Piece[] = []
  for (const piece of pieces) {
    const last = merged.at(-1)
    if (!piece.text) continue
    if (last && isSameLook(last, piece)) last.text += piece.text
    else merged.push({ ...piece })
  }
  const doc = paragraph.ownerDocument, drawn = paragraph.cloneNode(false) as HTMLElement
  const span = (style: string, inside: Node) => { const one = doc.createElement('span'); one.setAttribute('style', style); one.append(inside); return one }
  for (const { text, css, underline } of merged) {
    let node: Node = doc.createTextNode(text)
    if (underline) node = span(underline, node)
    if (css.length) node = span(css.map((one) => `${one};`).join(''), node)
    drawn.append(node)
  }
  return drawn.outerHTML
}

/** The paragraph's own declarations by name: the service writes a line height first or last, by where it comes from (WordParagraphFormatting.SetAutoLineHeight), and none of them overrides another. */
function withStyleInOrder(html: string): string {
  return html.replace(/^(<(?:p|h[1-6])(?: (?!style=)[a-z-]+="[^"]*")* style=")([^"]*)"/, (_, before: string, style: string) =>
    `${before}${declarations(style).sort((a, b) => nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0).map((one) => `${one};`).join('')}"`)
}

/** Whether two drawings of a paragraph look the same: the runs of a file are cut where nothing shows (Word's rsids), the page's are not. */
export function isSameDrawing(one: string, other: string): boolean {
  one = withoutHalfMark(one)
  other = withoutHalfMark(other)
  if (one === other || withStyleInOrder(one) === withStyleInOrder(other)) return true
  const a = read(one), b = read(other)
  return !!a && !!b && withStyleInOrder(write(a.paragraph, a.pieces)) === withStyleInOrder(write(b.paragraph, b.pieces))
}

/** `html`, a paragraph as the service drew it, with `format` on its letters [from, to); null: not known here. */
export function drawRunFormat(html: string, from: number, to: number, format: FastDocViewRunFormat): string | null {
  const { bold, italic, underline, strike, vertAlign, ...others } = format
  if (Object.values(others).some((value) => value !== undefined)) return null
  const drawing = read(html)
  if (!drawing) return null
  const { paragraph, pieces } = drawing, own = declarations(paragraph.getAttribute('style') ?? '')
  // lines whose heights go by the sizes in them: the service works them out
  if (own.includes('line-height:0')) return null
  const text = pieces.map((piece) => piece.text).join('')
  if (from < 0 || to > text.length || from >= to) return null
  // the paragraph's own look (a style's, or its mark's): a run says only what differs from it
  const ownOf = (name: string) => own.find((one) => nameOf(one) === name)?.slice(name.length + 1)
  if (vertAlign !== undefined && ownOf('vertical-align') !== undefined) return null
  // the spaces that end a paragraph: in a run of their own they have no height, and no line under them. A format up to them, or in them, makes one
  // (and they have none only beside text on the line: raising the last of it gives it back)
  if (/\s$/.test(text) && (to >= text.trimEnd().length || vertAlign !== undefined)) return null

  const formatted = (piece: Piece): Piece | null => {
    let css = piece.css, line = piece.underline
    // a run that carries its line's height first (exact line spacing)
    if (css[0]?.startsWith('line-height')) return null
    const set = (name: string, value: string | null) => {
      css = css.filter((one) => nameOf(one) !== name)
      if (value === null) return
      const rank = ORDER.indexOf(name)
      const at = css.findIndex((one) => { const its = ORDER.indexOf(nameOf(one)); return its < 0 || its > rank })
      css = at < 0 ? [...css, `${name}:${value}`] : [...css.slice(0, at), `${name}:${value}`, ...css.slice(at)]
    }
    const toggle = (name: string, on: string, isOn: boolean) => {
      const isOwn = ownOf(name) === on
      set(name, isOn === isOwn ? null : isOn ? on : 'normal')
    }
    if (bold !== undefined) toggle('font-weight', 'bold', bold)
    if (italic !== undefined) toggle('font-style', 'italic', italic)
    if (underline !== undefined) line = underline ? 'text-decoration:underline;' : ''
    if (strike !== undefined) {
      if (css.some((one) => nameOf(one).startsWith('text-decoration') && one !== 'text-decoration:line-through')) return null
      set('text-decoration', strike ? 'line-through' : null)
    }
    if (vertAlign !== undefined) {
      const isShifted = css.some((one) => nameOf(one) === 'vertical-align')
      // under a raised letter its own size does not show
      if (isShifted && vertAlign === 'baseline') return null
      if (css.some((one) => nameOf(one) === 'vertical-align' && !/:(super|sub)$/.test(one))) return null
      if (vertAlign !== 'baseline') { set('vertical-align', SHIFTS[vertAlign]); set('font-size', 'smaller'); set('line-height', '0') }
    }
    return { text: piece.text, css, underline: line }
  }

  const drawn: Piece[] = []
  let at = 0
  for (const piece of pieces) {
    const start = Math.min(Math.max(from - at, 0), piece.text.length), end = Math.min(Math.max(to - at, 0), piece.text.length)
    at += piece.text.length
    if (start >= end) { drawn.push(piece); continue }
    const inside = formatted({ ...piece, text: piece.text.slice(start, end) })
    if (!inside) return null
    drawn.push({ ...piece, text: piece.text.slice(0, start) }, inside, { ...piece, text: piece.text.slice(end) })
  }
  return write(paragraph, drawn)
}
