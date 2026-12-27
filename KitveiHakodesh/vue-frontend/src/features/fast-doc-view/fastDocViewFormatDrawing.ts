import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'

/**
 * A character format drawn by the page itself, in the frame of its key: after a key Chromium brings the service's reply only once a frame
 * has begun, so what waits for it is shown a frame late. VS Code changes its model in the page and draws the changed lines in the next
 * frame (textModel.ts _doApplyEdits, view.ts _scheduleRender).
 *
 * Drawn as the service will (FastDocView: DocxBlockHtmlRenderer.RenderRun, WordRunFormatting.ToCss: a span of what differs from the paragraph,
 * the underline on a span inside it), or not at all: null for whatever the paragraph's HTML does not tell (a field, a note's mark, the size a raised letter
 * has once it is not raised) - then the reply draws it. format-drawing-scenario.mjs holds it against the service on random formats.
 * Not told by any HTML, so the reply puts it right: a document whose settings ask for a line under the spaces that end a paragraph (w:ulTrailSpace).
 */

/** Text of one look: its CSS declarations in the service's order, its underline's, and the open tag of the link it is in. A manual line break is a piece of its own ('\n'). */
interface Piece { text: string; css: string[]; underline: string; link: string }
const BREAK = '\n'

/** The order WordRunFormatting.ToCss writes them in; a property not here is kept in its place and never put in anew. */
const ORDER = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-style', 'text-emphasis', 'vertical-align', 'font-size', 'line-height']
const nameOf = (declaration: string) => declaration.slice(0, declaration.indexOf(':'))
const declarations = (style: string) => style.split(';').map((one) => one.trim()).filter(Boolean)
const SHIFTS = { superscript: 'super', subscript: 'sub' } as const

/** The paragraph's element, its list label and its text in pieces; null: it holds more than text in runs. */
interface Drawing { paragraph: HTMLElement; label: string; pieces: Piece[] }

function read(html: string): Drawing | null {
  const holder = new DOMParser().parseFromString(html, 'text/html').body
  const paragraph = holder.firstElementChild as HTMLElement | null
  if (!paragraph || holder.childNodes.length !== 1 || !/^(P|H[1-6])$/.test(paragraph.nodeName)) return null
  const pieces: Piece[] = []
  /** A run's content: DocxBlockHtmlRenderer.RenderRun - its span, in it the link, in that the underlined parts. False: something else. */
  function readInto(nodes: Iterable<ChildNode>, look: Omit<Piece, 'text'>, level: 'paragraph' | 'run' | 'link' | 'underline'): boolean {
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) { pieces.push({ ...look, text: (node as Text).data }); continue }
      if (node.nodeType !== Node.ELEMENT_NODE || level === 'underline') return false
      const element = node as Element
      if (element.nodeName === 'BR' && element.attributes.length === 0) { pieces.push({ ...look, text: BREAK }); continue }
      if (element.nodeName === 'A' && level !== 'link') {
        const tag = element.cloneNode(false) as Element
        if (!readInto(element.childNodes, { ...look, link: tag.outerHTML.slice(0, -'</a>'.length) }, 'link')) return false
        continue
      }
      const style = element.nodeName === 'SPAN' && element.attributes.length === 1 ? element.getAttribute('style') : null
      if (style === null) return false
      if (style.startsWith('text-decoration:underline')) { if (!readInto(element.childNodes, { ...look, underline: style }, 'underline')) return false }
      else if (level !== 'paragraph' || !readInto(element.childNodes, { ...look, css: declarations(style) }, 'run')) return false
    }
    return true
  }
  const nodes = [...paragraph.childNodes], first = nodes[0]
  const label = first?.nodeType === Node.ELEMENT_NODE && (first as Element).classList.contains('list-marker') ? (nodes.shift() as Element).outerHTML : ''
  return readInto(nodes, { css: [], underline: '', link: '' }, 'paragraph') ? { paragraph, label, pieces } : null
}

const isSameLook = (a: Piece, b: Piece) => a.underline === b.underline && a.link === b.link && a.css.join(';') === b.css.join(';')

/** The paragraph's HTML with neighbours of one look in one span. */
function write({ paragraph, label, pieces }: Drawing): string {
  const merged: Piece[] = []
  for (const piece of pieces) {
    const last = merged.at(-1)
    if (!piece.text) continue
    if (last && isSameLook(last, piece)) last.text += piece.text
    else merged.push({ ...piece })
  }
  const text = paragraph.ownerDocument.createElement('span')
  const drawn = merged.map(({ text: own, css, underline, link }) => {
    text.textContent = own
    let html = text.innerHTML.replace(/\n/g, '<br>')
    if (underline) html = `<span style="${underline}">${html}</span>`
    if (link) html = `${link}${html}</a>`
    return css.length ? `<span style="${css.map((one) => `${one};`).join('').replace(/"/g, '&quot;')}">${html}</span>` : html
  })
  const tag = (paragraph.cloneNode(false) as HTMLElement).outerHTML, close = tag.lastIndexOf('</')
  return `${tag.slice(0, close)}${label}${drawn.join('')}${tag.slice(close)}`
}

/** The paragraph's own declarations by name: the service writes a line height first or last, by where it comes from (WordParagraphFormatting.SetAutoLineHeight), and none of them overrides another. */
function withStyleInOrder(html: string): string {
  return html.replace(/^(<(?:p|h[1-6])(?: (?!style=)[a-z-]+(?:="[^"]*")?)* style=")([^"]*)"/, (_, before: string, style: string) =>
    `${before}${declarations(style).sort((a, b) => nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0).map((one) => `${one};`).join('')}"`)
}

/** Whether two drawings of a paragraph look the same: the runs of a file are cut where nothing shows (Word's rsids), the page's are not. */
export function isSameDrawing(one: string, other: string): boolean {
  if (one === other || withStyleInOrder(one) === withStyleInOrder(other)) return true
  const a = read(one), b = read(other)
  return !!a && !!b && withStyleInOrder(write(a)) === withStyleInOrder(write(b))
}

/** `html`, a paragraph as the service drew it, with `format` on its letters [from, to); the range may come from the paragraph before (`comesFrom`) and go on to the next (`goesOn`). Null: not known here. */
export function drawRunFormat(html: string, from: number, to: number, format: FastDocViewRunFormat, { comesFrom = false, goesOn = false } = {}): string | null {
  const { bold, italic, underline, strike, vertAlign, ...others } = format
  if (Object.values(others).some((value) => value !== undefined)) return null
  const drawing = read(html)
  if (!drawing) return null
  const { paragraph, pieces } = drawing, own = declarations(paragraph.getAttribute('style') ?? '')
  const text = pieces.map((piece) => piece.text).join('')
  if (from < 0 || to > text.length || from > to || from === to && !goesOn) return null
  // the paragraph's own look (a style's, or its mark's): a run says only what differs from it
  const ownOf = (name: string) => own.find((one) => nameOf(one) === name)?.slice(name.length + 1)
  if (vertAlign !== undefined && ownOf('vertical-align') !== undefined) return null
  // whether a tab or a break at the end is one run with the spaces beside it is not told
  const contentEnd = text.trimEnd().length
  if (to >= contentEnd && /[\t\n]/.test(text.slice(contentEnd))) return null
  // the spaces that end the paragraph have no line under them (AppendRunText); a tab or a break before them ends them
  const underlinedEnd = text.replace(/[^\S\t\n]+$/, '').length
  // (a soft hyphen has none either)
  if (underline !== undefined && text.slice(from, to).includes('\u00AD')) return null

  const formatted = (piece: Piece): Piece | null => {
    // what it carries for its paragraph's lines stays before the rest; a raised one has its own
    const height = ownLine(piece)
    let css = height ? piece.css.slice(1) : piece.css, line = piece.underline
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
    if (strike !== undefined && (strike || !css.includes('text-decoration-style:double'))) {      // a double one: gone when the single one is put on, else left (DocxParagraphFormatter.WithFormat)
      if (css.some((one) => nameOf(one) === 'text-decoration' && one !== 'text-decoration:line-through')) return null
      set('text-decoration-style', null)
      set('text-decoration', strike ? 'line-through' : null)
    }
    if (vertAlign !== undefined) {
      const isShifted = css.some((one) => nameOf(one) === 'vertical-align')
      // under a raised letter its own size does not show
      if (isShifted && vertAlign === 'baseline') return null
      if (css.some((one) => nameOf(one) === 'vertical-align' && !/:(super|sub)$/.test(one))) return null
      if (vertAlign !== 'baseline') { set('vertical-align', SHIFTS[vertAlign]); set('font-size', 'smaller'); set('line-height', '0') }
    }
    if (piece.text === BREAK) line = ''
    return withLine({ ...piece, css, underline: line }, vertAlign === undefined || vertAlign === 'baseline' ? height : undefined)
  }

  // a list's label has the look of the paragraph's mark, a character after the text: in a range that goes on, or that is all of the one paragraph (DocxWindowedDocument.Editing.cs mayTakeMark, DocxParagraphMark.IsTakenBy)
  let label = drawing.label
  if (label && (goesOn || !comesFrom && from === 0 && to === text.length)) {
    // with the level's own look after the mark's: whose a look it has already is, is not told
    const style = /^(<span class="list-marker" style=")([^"]*)/.exec(label), names = [bold !== undefined && 'font-weight', italic !== undefined && 'font-style',
      (underline !== undefined || strike !== undefined) && 'text-decoration', vertAlign !== undefined && 'vertical-align', vertAlign !== undefined && 'font-size'].filter(Boolean)
    const css = style && declarations(style[2]!.replace(/&quot;/g, '"'))
    if (!css || css.some((one) => names.includes(nameOf(one)))) return null
    const its = formatted({ text: 'a', css, underline: '', link: '' })
    if (!its) return null
    // its line is on the label itself (WordDecorationOutput.Combined)
    const at = its.css.findIndex((one) => nameOf(one) !== 'line-height' && !['font-weight', 'font-style'].includes(nameOf(one)))
    const drawnCss = its.underline ? [...its.css.slice(0, at), 'text-decoration:underline', ...its.css.slice(at)] : its.css
    label = `${style![1]}${drawnCss.map((one) => `${one};`).join('').replace(/"/g, '&quot;')}${label.slice(style![0].length)}`
  }

  const parts: Part[] = []
  const add = (piece: Piece, start: number, isCut: boolean) => { if (piece.text) parts.push({ piece, start, isCut }) }
  let at = 0
  for (const piece of pieces) {
    const start = Math.min(Math.max(from - at, 0), piece.text.length), end = Math.min(Math.max(to - at, 0), piece.text.length)
    if (start >= end) add(piece, at, at === to || at + piece.text.length === from)
    else {
      add({ ...piece, text: piece.text.slice(0, start) }, at, true)
      // the line under it goes by where it stands
      const inside = underline && at + start < underlinedEnd ? Math.min(end, underlinedEnd - at) : end
      for (const [first, last] of [[start, inside], [inside, end]] as const) {
        const one = formatted({ ...piece, text: piece.text.slice(first, last) })
        if (!one) return null
        if (underline && (at + first >= underlinedEnd)) one.underline = ''
        add(one, at + first, true)
      }
      add({ ...piece, text: piece.text.slice(end) }, at + end, true)
    }
    at += piece.text.length
  }
  const drawn = withLineHeights(parts, own, contentEnd, from, to)
  return drawn && write({ paragraph, label, pieces: drawn })
}

/** A piece where it starts in the text; `isCut`: the format's start or end is at one of its ends. */
interface Part { piece: Piece; start: number; isCut: boolean }

const isRaised = ({ css }: Piece) => css.some((one) => one === 'vertical-align:super' || one === 'vertical-align:sub')
/** The line height a run carries for its paragraph's lines (RenderRun), written before everything else; a raised one has its own. */
const ownLine = (piece: Piece) => !isRaised(piece) && piece.css[0]?.startsWith('line-height:') ? piece.css[0] : undefined
const withLine = (piece: Piece, line: string | undefined): Piece => ({ ...piece, css: [...(line ? [line] : []), ...(ownLine(piece) ? piece.css.slice(1) : piece.css)] })

/**
 * The runs' line heights once a format has cut runs in two (DocxBlockHtmlRenderer.PlanRunLines, RenderRun): a run of spaces alone sets no line, one after the
 * paragraph's last letter has `line-height:0`; runs of several sizes carry each its own. Null: the paragraph would change from one kind to the other.
 */
function withLineHeights(parts: readonly Part[], own: readonly string[], contentEnd: number, from: number, to: number): Piece[] | null {
  const line = own.find((one) => nameOf(one) === 'line-height') ?? ''
  const isAuto = !/pt\)?$/.test(line)      // otherwise exact ("20pt") or at least ("max(1.15em,20pt)")
  const letters = parts.filter(({ piece }) => piece.text.trim() !== '')
  const setting = letters.filter(({ piece }) => !isRaised(piece))
  // several sizes or faces: the paragraph's line is 0 and each run has its own; under exact spacing each run has 0
  const isMixed = isAuto ? line === 'line-height:0' : parts.some(({ piece }) => ownLine(piece) !== undefined)
  if (isMixed && !setting.some(({ piece }) => piece.css.some((one) => /^font-(size|family):/.test(one)))) return null
  if (!isAuto) return parts.map(({ piece }) => piece)
  const drawn: Piece[] = []
  for (const { piece, start, isCut } of parts) {
    const isSpace = piece.text.trim() === ''
    if (isRaised(piece) || !isSpace) { drawn.push(piece); continue }
    if (start >= contentEnd) {
      // a run of its own already, or made one: the format begins in the spaces, or ends before them
      const isOwn = ownLine(piece) === 'line-height:0' || (start >= to && isCut) || start >= from && from >= contentEnd
      drawn.push(isOwn ? withLine(piece, setting.length > 0 ? 'line-height:0' : undefined) : piece)
    } else if (isMixed && isCut && ownLine(piece)) {
      if (/[\t\n]/.test(piece.text)) { if (/[^\t\n]/.test(piece.text)) return null; drawn.push(piece) }
      else drawn.push(withLine(piece, undefined))
    } else drawn.push(piece)
  }
  return drawn
}
