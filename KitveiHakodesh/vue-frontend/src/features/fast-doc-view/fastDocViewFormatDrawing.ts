import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import { grownFontSize } from './fastDocViewFontChoices'
import { HIGHLIGHTS, themeColor } from './fastDocViewThemeColor'

/**
 * A character format drawn by the page itself, in the frame of its key: after a key Chromium brings the service's reply only once a frame
 * has begun, so what waits for it is shown a frame late. VS Code changes its model in the page and draws the changed lines in the next
 * frame (textModel.ts _doApplyEdits, view.ts _scheduleRender).
 *
 * Drawn as the service will (FastDocView: DocxBlockHtmlRenderer.RenderRun, WordRunFormatting.ToCss: a span of what differs from the paragraph,
 * the underline on a span inside it), or not at all: null for whatever the paragraph's HTML does not tell (a field, a note's mark) - then the reply draws it. format-drawing-scenario.mjs holds it against the service on random formats.
 * Not told by any HTML, so the reply puts it right: a document whose settings ask for a line under the spaces that end a paragraph (w:ulTrailSpace); a run whose Hebrew and Latin
 * sizes are not one and that is not marked right-to-left (Grow Font goes by its letters, DocxParagraphFormatter.AreComplex); a shading or a style's highlight under a highlight taken off.
 */

/** Text of one look: its CSS declarations in the service's order, its underline's, the open tag of the link it is in, the size (points) it has
 * under its raise, where that is not the paragraph's (data-own-size), and its look without direct formatting, where that is not the paragraph's
 * (data-cleared, ClearedLookAttribute: a paragraph says it for its runs, a run where it has another; '' = as it looks now, 'none' = as the paragraph). A manual line break is a piece of its own ('\n'). */
interface Piece { text: string; css: string[]; underline: string; link: string; ownSize: string; cleared?: string }
const BREAK = '\n'

/** The order WordRunFormatting.ToCss writes them in; a property not here is kept in its place and never put in anew. */
const ORDER = ['font-weight', 'font-style', 'text-decoration', 'text-decoration-style', 'text-emphasis', 'vertical-align', 'font-size', 'line-height']
const nameOf = (declaration: string) => declaration.slice(0, declaration.indexOf(':'))
const declarations = (style: string) => style.split(';').map((one) => one.trim()).filter(Boolean)
/** What ToCss writes after a run's size; its direction and its ADVANCE shift (RenderRun) too. */
const AFTER_SIZE = ['color', 'background-color', 'background-image', 'font-family', 'direction', 'unicode-bidi', 'position', 'top']
const AFTER_BACKGROUND = AFTER_SIZE.slice(AFTER_SIZE.indexOf('background-image')), AFTER_COLOR = ['background-color', ...AFTER_BACKGROUND]
const OWN_SIZE = 'data-own-size', CLEARED = 'data-cleared'
const DIRECTION = ['unicode-bidi', 'direction']
const SHIFTS = { superscript: 'super', subscript: 'sub' } as const

/** The paragraph's element, its list label and its text in pieces; null: it holds more than text in runs. */
interface Drawing { paragraph: HTMLElement; label: string; pieces: Piece[] }

function read(html: string): Drawing | null {
  const holder = new DOMParser().parseFromString(html, 'text/html').body
  const paragraph = holder.firstElementChild as HTMLElement | null
  if (!paragraph || holder.childNodes.length !== 1 || !/^(P|H[1-6])$/.test(paragraph.nodeName)) return null
  const pieces: Piece[] = [], ofRuns = paragraph.getAttribute(CLEARED) ?? undefined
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
      const ownSize = element.getAttribute(OWN_SIZE) ?? '', told = element.getAttribute(CLEARED)
      const style = element.nodeName === 'SPAN' && element.attributes.length === 1 + (ownSize ? 1 : 0) + (told !== null ? 1 : 0) ? element.getAttribute('style') : null
      if (style === null) return false
      if (style.startsWith('text-decoration:underline')) { if (!readInto(element.childNodes, { ...look, underline: style }, 'underline')) return false }
      else {
        const first = pieces.length, css = declarations(style)
        if (level !== 'paragraph' || !readInto(element.childNodes, { ...look, css, ownSize, ...(told !== null && { cleared: told === 'none' ? undefined : told }) }, 'run')) return false
        if (told === '') for (const piece of pieces.slice(first)) piece.cleared = lookOf(piece)
      }
    }
    return true
  }
  const nodes = [...paragraph.childNodes], first = nodes[0]
  const label = first?.nodeType === Node.ELEMENT_NODE && (first as Element).classList.contains('list-marker') ? (nodes.shift() as Element).outerHTML : ''
  return readInto(nodes, { css: [], underline: '', link: '', ownSize: '', cleared: ofRuns }, 'paragraph') ? { paragraph, label, pieces } : null
}

const looksTheSame = (a: Piece, b: Piece) => a.underline === b.underline && a.link === b.link && a.ownSize === b.ownSize && a.css.join(';') === b.css.join(';')
const isSameLook = (a: Piece, b: Piece) => looksTheSame(a, b) && a.cleared === b.cleared
/** How a run looks beside its paragraph's, its line first, as data-cleared says it: without its lines' height and its direction. */
const lookOf = (piece: Piece) => piece.underline + (ownLine(piece) ? piece.css.slice(1) : piece.css).filter((one) => !DIRECTION.includes(nameOf(one))).map((one) => `${one};`).join('')

/** Neighbours of one look as one. */
function merged(pieces: readonly Piece[]): Piece[] {
  const all: Piece[] = []
  for (const piece of pieces) {
    const last = all.at(-1)
    if (!piece.text) continue
    if (last && isSameLook(last, piece)) last.text += piece.text
    else all.push({ ...piece })
  }
  return all
}

/** The paragraph's HTML, each piece in a span of its own as the service writes each run: a run of spaces alone sets no line, so where the runs are cut is kept. */
function write({ paragraph, label, pieces }: Drawing): string {
  const text = paragraph.ownerDocument.createElement('span')
  const ofRuns = paragraph.getAttribute(CLEARED) ?? undefined
  const drawn = pieces.filter((piece) => piece.text).map((piece) => {
    const { text: own, css, underline, link, ownSize, cleared } = piece
    text.textContent = own
    let html = text.innerHTML.replace(/\n/g, '<br>')
    if (underline) html = `<span style="${underline}">${html}</span>`
    if (link) html = `${link}${html}</a>`
    const attributes = `${ownSize ? ` ${OWN_SIZE}="${ownSize}"` : ''}${cleared === ofRuns ? '' : ` ${CLEARED}="${cleared === undefined ? 'none' : cleared === lookOf(piece) ? '' : cleared.replace(/"/g, '&quot;')}"`}`
    return css.length || attributes ? `<span style="${css.map((one) => `${one};`).join('').replace(/"/g, '&quot;')}"${attributes}>${html}</span>` : html
  })
  const tag = (paragraph.cloneNode(false) as HTMLElement).outerHTML, close = tag.lastIndexOf('</')
  return `${tag.slice(0, close)}${label}${drawn.join('')}${tag.slice(close)}`
}

/** The paragraph's own declarations by name: the service writes a line height first or last, by where it comes from (WordParagraphFormatting.SetAutoLineHeight), and none of them overrides another. */
function withStyleInOrder(html: string): string {
  return html.replace(/^(<(?:p|h[1-6])(?: (?!style=)[a-z-]+(?:="[^"]*")?)* style=")([^"]*)"/, (_, before: string, style: string) =>
    `${before}${declarations(style).sort((a, b) => nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0).map((one) => `${one};`).join('')}"`)
}

/** A line height without a unit, to the thousandth: a paragraph's says 1.15 for a face of 1.1499, or nothing (SetAutoLineHeight), its runs' the face's own. */
const roundLine = (declaration: string) => /^line-height:[\d.]+$/.test(declaration) ? `line-height:${Number(declaration.slice('line-height:'.length)).toFixed(3)}` : declaration
const STYLESHEET_LINE = 'line-height:1.150'

/**
 * The letters of one look and the spaces after them, the letters' line height on the letters alone: whether such spaces are a run of their own (which sets no line) is
 * not told by a paragraph of one size, and does not show, as they stand on the line of the letter before them at every width (pre-wrap: spaces at a line's end hang).
 * Spaces that begin the look, or come after a break or a tab of it, can end a line of smaller letters or have one of their own: theirs shows.
 */
function lettersApart(piece: Piece, i: number, all: readonly Piece[]): Piece[] {
  if (!ownLine(piece)) return [piece]
  if (!/[^\S\t\n]/.test(piece.text)) return [piece]
  if (/^[^\S\t\n]+$/.test(piece.text)) {
    // spaces that end the paragraph, in the look of the letters before them
    const alone = withLine(piece, undefined), last = all[i - 1]
    return [last && /\S$/.test(last.text) && looksTheSame(withLine(last, undefined), alone) ? alone : piece]
  }
  return piece.text.split(/((?<=\S)[^\S\t\n]+)/).map((text, i) => ({ ...(i % 2 ? withLine(piece, undefined) : piece), text }))
}

/** The spaces that end a paragraph apart, without what a clear would leave of them: that goes by the line under them, which is not drawn (AppendRunText), and does not show. */
function withEndApart(pieces: readonly Piece[]): Piece[] {
  let left = pieces.map((piece) => piece.text).join('').trimEnd().length
  return pieces.flatMap((piece) => {
    const own = Math.min(left, piece.text.length)
    left -= own
    return own === piece.text.length ? [piece] : [{ ...piece, text: piece.text.slice(0, own) }, { ...piece, text: piece.text.slice(own), cleared: undefined }]
  })
}

const isSamePieces = (a: readonly Piece[], b: readonly Piece[]) => a.length === b.length && a.every((piece, i) => piece.text === b[i]!.text && isSameLook(piece, b[i]!))

/** A paragraph's drawing as it shows, to compare: its tag with its label, and its runs. */
function shownAs({ paragraph, label, pieces }: Drawing): { tag: string; pieces: Piece[] } {
  const shown = paragraph.cloneNode(false) as HTMLElement
  const css = declarations(paragraph.getAttribute('style') ?? '').map(roundLine).filter((one) => one !== STYLESHEET_LINE)
  if (css.length) shown.setAttribute('style', css.map((one) => `${one};`).join(''))
  else shown.removeAttribute('style')
  return {
    tag: withStyleInOrder(write({ paragraph: shown, label: label.replace(/line-height:[\d.]+(?=;)/, roundLine), pieces: [] })),
    pieces: merged(merged(withEndApart(pieces).map((piece) => ({ ...piece, css: piece.css.map(roundLine) }))).flatMap(lettersApart)),
  }
}

/** Whether two drawings of a paragraph look the same: the runs of a file are cut where nothing shows (Word's rsids), the page's are not. */
export function isSameDrawing(one: string, other: string): boolean {
  if (one === other || withStyleInOrder(one) === withStyleInOrder(other)) return true
  const a = read(one), b = read(other)
  if (!a || !b) return false
  const shown = shownAs(a), beside = shownAs(b)
  return shown.tag === beside.tag && isSamePieces(shown.pieces, beside.pieces)
}

/** Whether a drawing made here of `html` (drawRunFormat, drawParagraphFormat) is written as it was: a format that changes nothing. Reads no run: at the key a paragraph of many is not read again. */
export const isWrittenAlike = (drawn: string, html: string): boolean => drawn === html || withStyleInOrder(drawn) === withStyleInOrder(html)

/**
 * `html`, a paragraph as the service drew it, without its text [from, to), where that takes all the text of a look: the service then keeps no run of it (DocxLinks.WithoutEmptiedRuns), so what is
 * typed there is in the look beside it, and the browser, that goes on in the look it deleted, is not left to it. Null: no look goes, no text is left (the mark's look is the file's to tell), or not known here.
 */
export function drawWithoutLook(html: string, from: number, to: number): string | null {
  const drawing = read(html)
  if (!drawing) return null
  let at = 0, isLookGone = false
  const left: Piece[] = [], before = merged(drawing.pieces)
  for (const piece of before) {
    const end = at + piece.text.length
    if (piece.text !== BREAK && from <= at && to >= end) isLookGone = true
    const text = piece.text.slice(0, Math.max(0, from - at)) + piece.text.slice(Math.max(0, to - at))
    if (text) left.push({ ...piece, text })
    at = end
  }
  return isLookGone && to <= at && left.length > 0 ? withLinesOf({ ...drawing, pieces: merged(left) }, before) : null
}

/** `html`, a part of the paragraph drawn as `whole` or more than it, with its lines as a paragraph's of the runs it has (withLineHeights); as it is where that is not known. */
export function drawOwnLines(html: string, whole: readonly string[]): string {
  const drawing = read(html)
  if (!drawing || !/^line-height:0$/.test(declarations(drawing.paragraph.getAttribute('style') ?? '').find((one) => nameOf(one) === 'line-height') ?? '')) return html
  if (drawing.pieces.some((piece) => /\S/.test(piece.text)) === false) return html
  for (const one of whole) {
    const before = read(one)
    if (before && isOfSeveral(before.pieces.filter((piece) => piece.text.trim()))) return withLinesOf(drawing, before.pieces) ?? html
  }
  return html
}

/** The drawing's HTML, its text a part of what `before` was: the lines are its runs' or the paragraph's (withLineHeights). */
function withLinesOf(drawing: Drawing, before: readonly Piece[]): string | null {
  const { paragraph, label } = drawing, own = declarations(paragraph.getAttribute('style') ?? '')
  const parts: Part[] = []
  let at = 0
  for (const piece of drawing.pieces) {
    parts.push({ piece, start: at, needsLine: false })
    at += piece.text.length
  }
  const contentEnd = drawing.pieces.map((piece) => piece.text).join('').trimEnd().length
  const lines = withLineHeights(parts, before, label, own, contentEnd, at, at)
  if (!lines) return null
  if (lines.paragraphLine !== undefined) {
    const css = own.filter((one) => nameOf(one) !== 'line-height')
    if (lines.paragraphLine !== 'line-height:1.15') css.push(lines.paragraphLine)
    if (css.length) paragraph.setAttribute('style', css.map((one) => `${one};`).join(''))
    else paragraph.removeAttribute('style')
  }
  return write({ paragraph, label: lines.label, pieces: lines.pieces })
}

/** A character format, and before it the direct formatting taken off (DocxRunFormat.Clear). */
export type DrawnRunFormat = FastDocViewRunFormat & { clearFormat?: boolean }

/** `html`, a paragraph as the service drew it, with `format` on its letters [from, to); the range may come from the paragraph before (`comesFrom`) and go on to the next (`goesOn`). `html` itself: it changes nothing. Null: not known here. */
export function drawRunFormat(html: string, from: number, to: number, format: DrawnRunFormat, { comesFrom = false, goesOn = false } = {}): string | null {
  const { bold, italic, underline, strike, vertAlign, color, highlight, fontSizeHalfPoints, growSteps, growBaseHalfPoints: _, clearFormat, ...others } = format
  if (Object.values(others).some((value) => value !== undefined)) return null
  const drawing = read(html)
  if (!drawing) return null
  const { paragraph, pieces } = drawing, own = declarations(paragraph.getAttribute('style') ?? '')
  const text = pieces.map((piece) => piece.text).join('')
  if (from < 0 || to > text.length || from > to || from === to && !goesOn) return null
  // the paragraph's own look (a style's, or its mark's): a run says only what differs from it
  const ownOf = (name: string) => own.find((one) => nameOf(one) === name)?.slice(name.length + 1)
  if (vertAlign !== undefined && ownOf('vertical-align') !== undefined) return null
  // the size the paragraph has; a mark of another one shows in an empty paragraph and in the line after a break that ends it (AppendLastLine)
  const isSized = fontSizeHalfPoints !== undefined || growSteps !== undefined, paragraphSize = Number.parseFloat(ownOf('font-size') ?? '')
  if (isSized && (fontSizeHalfPoints === 0 || !(paragraphSize > 0) || ownOf('vertical-align') !== undefined || !text || text.endsWith(BREAK))) return null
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
    let css = height ? piece.css.slice(1) : piece.css, line = piece.underline, { ownSize } = piece
    const set = (name: string, value: string | null) => {
      css = css.filter((one) => nameOf(one) !== name)
      if (value === null) return
      const rank = ORDER.indexOf(name)
      const at = css.findIndex((one) => { const its = ORDER.indexOf(nameOf(one)); return its < 0 || its > rank })
      css = at < 0 ? [...css, `${name}:${value}`] : [...css.slice(0, at), `${name}:${value}`, ...css.slice(at)]
    }
    const setBefore = (after: readonly string[], name: string, value: string | null) => {
      css = css.filter((one) => nameOf(one) !== name)
      if (value === null) return
      const at = css.findIndex((one) => after.includes(nameOf(one)))
      css.splice(at < 0 ? css.length : at, 0, `${name}:${value}`)
    }
    const toggle = (name: string, on: string, isOn: boolean) => {
      const isOwn = ownOf(name) === on
      set(name, isOn === isOwn ? null : isOn ? on : 'normal')
    }
    if (clearFormat && piece.cleared !== lookOf(piece)) {
      // a style's line or raise: how the first is drawn, and the size under the second, are not told
      if (piece.cleared && /text-decoration|vertical-align/.test(piece.cleared) || css.some((one) => nameOf(one) === 'position')) return null
      ;[css, line, ownSize] = [[...declarations(piece.cleared ?? ''), ...css.filter((one) => DIRECTION.includes(nameOf(one)))], '', '']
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
      if (css.some((one) => nameOf(one) === 'vertical-align' && !/:(super|sub)$/.test(one))) return null
      if (vertAlign !== 'baseline') {
        // its own size shows no more: ToCss writes "smaller" in its place
        if (!isShifted) ownSize = css.find((one) => nameOf(one) === 'font-size')?.slice('font-size:'.length, -'pt'.length) ?? ''
        set('vertical-align', SHIFTS[vertAlign]); set('font-size', 'smaller'); set('line-height', '0')
      } else if (isShifted) {
        for (const name of ['vertical-align', 'font-size', 'line-height']) set(name, null)
        if (ownSize) {
          const after = css.findIndex((one) => AFTER_SIZE.includes(nameOf(one)))
          css = [...css.slice(0, after < 0 ? css.length : after), `font-size:${ownSize}pt`, ...(after < 0 ? [] : css.slice(after))]
        }
        ownSize = ''
      }
    }
    if (isSized) {
      const now = ownSize || css.find((one) => nameOf(one) === 'font-size')?.slice('font-size:'.length, -'pt'.length)
      const size = fontSizeHalfPoints !== undefined ? fontSizeHalfPoints / 2 : grownFontSize(now && isRaised({ ...piece, css }) && !ownSize ? paragraphSize : now ? Number(now) : paragraphSize, growSteps!)
      const its = size === paragraphSize ? '' : String(size)
      if (isRaised({ ...piece, css })) ownSize = its
      else setBefore(AFTER_SIZE, 'font-size', its ? `${its}pt` : null)
    }
    if (color !== undefined) {
      // letters filled or outlined by an effect of their own (w14:textFill, w14:textOutline) go by more than their colour
      if (color === '' || css.some((one) => nameOf(one) === 'background-image' || nameOf(one) === '-webkit-text-stroke') || css.filter((one) => nameOf(one) === 'color').length > 1) return null
      const its = color === 'auto' ? null : themeColor(`#${color.toUpperCase()}`)
      setBefore(AFTER_COLOR, 'color', its === null ? ownOf('color') === undefined ? null : 'inherit' : its === ownOf('color') ? null : its)
    }
    if (highlight !== undefined) {
      if (ownOf('background-color') !== undefined || css.some((one) => nameOf(one) === 'background-image')) return null
      const shown = css.find((one) => nameOf(one) === 'background-color')?.slice('background-color:'.length)
      if (highlight !== 'none') setBefore(AFTER_BACKGROUND, 'background-color', themeColor(HIGHLIGHTS[highlight]!))
      else if (shown && Object.values(HIGHLIGHTS).some((one) => themeColor(one) === shown)) setBefore(AFTER_BACKGROUND, 'background-color', null)
    }
    if (piece.text === BREAK) line = ''
    return withLine({ ...piece, css, underline: line, ownSize }, vertAlign === undefined || vertAlign === 'baseline' ? height : undefined)
  }

  // a list's label has the look of the paragraph's mark, a character after the text: in a range that goes on, or that is all of the one paragraph (DocxWindowedDocument.Editing.cs mayTakeMark, DocxParagraphMark.IsTakenBy; a grown size only in one that goes on)
  let label = drawing.label
  if (label && (goesOn || !comesFrom && from === 0 && to === text.length && growSteps === undefined)) {
    const isUnderline = (one: string) => one.startsWith('text-decoration:underline')
    const parted = labelParts(label)
    // a strike beside a line is drawn as a picture behind the text (AppendDecorations), a double line has a style of its own
    if (!parted || parted.mark.css.some((one) => nameOf(one) === 'background-image' || nameOf(one) === 'text-decoration-style')) return null
    const line = parted.mark.css.find(isUnderline)
    const its = formatted({ ...parted.mark, css: parted.mark.css.filter((one) => one !== line), underline: line ? `${line};` : '' })
    if (!its || its.underline && its.css.some((one) => nameOf(one) === 'text-decoration')) return null
    // its line is on the label itself (WordDecorationOutput.Combined)
    const at = its.css.findIndex((one) => nameOf(one) !== 'line-height' && !['font-weight', 'font-style'].includes(nameOf(one)))
    const place = at < 0 ? its.css.length : at
    label = parted.write({ ...its, css: its.underline ? [...its.css.slice(0, place), 'text-decoration:underline', ...its.css.slice(place)] : its.css })
  }

  const parts: Part[] = []
  const add = (piece: Piece, start: number, needsLine = false) => { if (piece.text) parts.push({ piece, start, needsLine }) }
  let at = 0
  for (const piece of pieces) {
    const start = Math.min(Math.max(from - at, 0), piece.text.length), end = Math.min(Math.max(to - at, 0), piece.text.length)
    if (start >= end) add(piece, at)
    else {
      add({ ...piece, text: piece.text.slice(0, start) }, at)
      // the line under it goes by where it stands
      const inside = underline && at + start < underlinedEnd ? Math.min(end, underlinedEnd - at) : end
      for (const [first, last] of [[start, inside], [inside, end]] as const) {
        const one = formatted({ ...piece, text: piece.text.slice(first, last) })
        if (!one) return null
        if (underline && (at + first >= underlinedEnd)) one.underline = ''
        add(one, at + first, isRaised(piece) && !isRaised(one) || faceOf(piece.css) !== faceOf(one.css))
      }
      add({ ...piece, text: piece.text.slice(end) }, at + end)
    }
    at += piece.text.length
  }
  // of the line under the spaces that end the paragraph the drawing says nothing: a clear leaves none, where no style of theirs has one
  const styled = clearFormat && to > contentEnd ? parts.filter(({ piece, start }) => piece.cleared !== undefined && start < to && start + piece.text.length > contentEnd) : []
  if (styled.some(({ piece }) => piece.cleared!.includes('text-decoration') || piece.underline)) return null
  const lines = withLineHeights(parts, pieces, label, own, contentEnd, from, to, clearFormat && !styled.length ? false : underline)
  if (!lines) return null
  // of one size again, in the face whose line is Word's single one: whether the paragraph says so or says nothing is not told by its 0 (SetAutoLineHeight)
  if (lines.paragraphLine !== undefined && roundLine(lines.paragraphLine) === STYLESHEET_LINE) return null
  if (lines.paragraphLine === undefined && lines.label === drawing.label && isSamePieces(merged(lines.pieces), merged(pieces))) return html
  if (lines.paragraphLine !== undefined) paragraph.setAttribute('style', [...own.filter((one) => nameOf(one) !== 'line-height'), lines.paragraphLine].map((one) => `${one};`).join(''))
  return write({ paragraph, label: lines.label, pieces: lines.pieces })
}

/**
 * A list label's look in two: the paragraph's mark's (as a piece), and after it the level's own (`data-level-css`: how many declarations; not there: none that could
 * be the mark's) with the room for the text (`min-width`, WordListLabelHtml.Append). `write`: the label with another look of the mark. Null: another shape.
 */
function labelParts(label: string): { mark: Piece; level: string[]; write: (mark: Piece) => string } | null {
  const tag = /^<span class="list-marker"([^>]*)>/.exec(label)
  if (!tag) return null
  const read = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(tag[1]!)?.[1] ?? ''
  const all = declarations(read('style').replace(/&quot;/g, '"')), room = all.at(-1)?.startsWith('min-width:') ? 1 : 0
  const count = Number(read('data-level-css')) + room, css = all.slice(0, all.length - count), level = all.slice(all.length - count)
  const others = tag[1]!.replace(/ (style|data-own-size)="[^"]*"/g, '')
  return {
    mark: { text: 'a', css, underline: '', link: '', ownSize: read(OWN_SIZE) }, level,
    write: (mark) => {
      const style = [...mark.css, ...level].map((one) => `${one};`).join('').replace(/"/g, '&quot;')
      return `<span class="list-marker"${style ? ` style="${style}"` : ''}${others}${mark.ownSize ? ` ${OWN_SIZE}="${mark.ownSize}"` : ''}>${label.slice(tag[0].length)}`
    },
  }
}

/** A piece where it starts in the text; `needsLine`: the format let it down or changed its face, so the line it had is not its own. */
interface Part { piece: Piece; start: number; needsLine: boolean }

const isRaised = ({ css }: Piece) => css.some((one) => one === 'vertical-align:super' || one === 'vertical-align:sub')
/** The line height a run carries for its paragraph's lines (RenderRun), written before everything else; a raised one has its own. */
const ownLine = (piece: Piece) => !isRaised(piece) && piece.css[0]?.startsWith('line-height:') ? piece.css[0] : undefined
const withLine = (piece: Piece, line: string | undefined): Piece => ({ ...piece, css: [...(line ? [line] : []), ...(ownLine(piece) ? piece.css.slice(1) : piece.css)] })

const faceOf = (css: readonly string[]) => css.filter((one) => nameOf(one) === 'font-family').at(-1) ?? ''
/** Runs of other sizes or faces than the paragraph's among those that set its lines. */
const isOfSeveral = (letters: readonly Piece[]) => letters.some((piece) => !isRaised(piece) && piece.css.some((one) => /^font-(size|family):/.test(one)))

/**
 * Whether spaces at `offset`, that end the paragraph and so have no line drawn under them, are underlined in the file: beside letters of the same look they
 * have a line height of 0 where they are not one run with them (PlanRunLines), so where the line is what differs. Undefined: not told.
 */
function hiddenLineAt(pieces: readonly Piece[], offset: number, isSetting: boolean): boolean | undefined {
  let at = 0
  for (const [i, piece] of pieces.entries()) {
    if (offset < at + piece.text.length) {
      if (offset > at) return /\S/.test(piece.text.slice(0, offset - at)) ? !!piece.underline : undefined
      const last = pieces[i - 1]
      if (!isSetting || !last || !/\S/.test(last.text) || isRaised(last) || last.link !== piece.link || withLine(last, undefined).css.join() !== withLine(piece, undefined).css.join()) return undefined
      return (ownLine(piece) === 'line-height:0') !== !!last.underline
    }
    at += piece.text.length
  }
  return undefined
}

/**
 * The runs' line heights once a format has cut runs in two, raised letters or let them down (DocxBlockHtmlRenderer.PlanRunLines, RenderRun): a run of spaces alone
 * sets no line unless one beside it looks the same, one after the paragraph's last letter has `line-height:0`. With runs of several sizes or faces the paragraph's line is 0 and each run (and the list's
 * label) carries its own, the multiple times its face's line (no unit: times its size); else the paragraph has it. Under exact spacing each run has 0 then.
 * `paragraphLine`: the paragraph's own from now on, where it changes. Null: a face's line that is not told, or a run whose limits are not.
 */
function withLineHeights(parts: readonly Part[], before: readonly Piece[], label: string, own: readonly string[], contentEnd: number, from: number, to: number, underline?: boolean): { pieces: Piece[]; label: string; paragraphLine?: string } | null {
  const line = own.find((one) => nameOf(one) === 'line-height') ?? 'line-height:1.15'      // (the stylesheet's own where none is written: WordParagraphFormatting.SetAutoLineHeight)
  const isExact = /^line-height:[\d.]+pt$/.test(line), isLeast = !isExact && /pt/.test(line)
  const hasLetters = (piece: Piece) => piece.text.trim() !== ''
  if (isLeast) return { pieces: parts.map(({ piece }) => piece), label }
  const letters = parts.map(({ piece }) => piece).filter(hasLetters), lettersBefore = before.filter(hasLetters)
  const wasMixed = isExact ? before.some((piece) => ownLine(piece) !== undefined) : line === 'line-height:0', isMixed = isOfSeveral(letters)
  const isRaisedByPoints = own.some((one) => nameOf(one) === 'vertical-align')
  if (wasMixed !== isOfSeveral(lettersBefore) && lettersBefore.some((piece) => !isRaised(piece)) || isRaisedByPoints && wasMixed !== isMixed) return null
  /** The line a run of this face carries among runs of several. */
  const lineOf = (css: readonly string[]): string | null => {
    if (isExact) return 'line-height:0'
    const face = faceOf(css)
    if (wasMixed) return ownLine(before.find((piece) => ownLine(piece) && ownLine(piece) !== 'line-height:0' && faceOf(piece.css) === face) ?? { text: '', css: [], underline: '', link: '', ownSize: '' }) ?? null
    // the paragraph's is that of the largest face in it
    return face === '' && !lettersBefore.some((piece) => faceOf(piece.css)) ? line : null
  }
  const isSwitched = wasMixed !== isMixed, isSetting = letters.some((piece) => !isRaised(piece)), wasSetting = lettersBefore.some((piece) => !isRaised(piece))
  const drawn: Piece[] = []
  /** Whether the spaces `parts[i]` stand beside a run that looks the same, and so are of it (PlanRunLines, SpacesOfText). A break has no line drawn under it: its is not asked. */
  const isOfText = (i: number) => [-1, 1].some((step) => {
    const spaces = withLine(parts[i]!.piece, undefined)
    for (let at = i + step; ; at += step) {
      const other = parts[at]?.piece
      if (!other || !looksTheSame({ ...withLine(other, undefined), ...(other.text === BREAK ? { underline: spaces.underline } : {}) }, spaces)) return false
      if (/[\S\t\n]/.test(other.text)) return true
    }
  })
  for (const [i, { piece, start, needsLine }] of parts.entries()) {
    if (isRaised(piece)) { drawn.push(piece); continue }
    const isSpace = !hasLetters(piece), isTabOrBreak = /[\t\n]/.test(piece.text), isNew = isSwitched || needsLine
    if (isExact) { drawn.push(isNew ? withLine(piece, isMixed ? 'line-height:0' : undefined) : piece); continue }
    if (isSpace && !isTabOrBreak && start < contentEnd && isOfText(i)) {
      const its = isMixed ? isNew || !ownLine(piece) || ownLine(piece) === 'line-height:0' ? lineOf(piece.css) : ownLine(piece)! : undefined
      if (its === null) return null
      drawn.push(withLine(piece, its))
    } else if (isSpace && !isTabOrBreak && start >= contentEnd) {
      const last = parts[i - 1], isTouched = (one: Part) => one.start < to && one.start + one.piece.text.length > from
      if (!isSwitched && isSetting === wasSetting && !parts.slice(Math.max(0, parts.map((one) => hasLetters(one.piece)).lastIndexOf(true)), i + 1).some(isTouched)) { drawn.push(piece); continue }
      // a run of its own where its look is not that of what stands before it; the line under it is not drawn, so that is told by what the format sets, or by the 0 it had
      const isAlike = !!last && withLine(last.piece, undefined).css.join() === withLine(piece, undefined).css.join() && last.piece.link === piece.link
      let isOwn = !isAlike
      if (isAlike) {
        const hasLine = underline !== undefined && start >= from && start < to ? underline : hiddenLineAt(before, start, wasSetting)
        if (hasLine === undefined || !hasLetters(last!.piece)) return null
        isOwn = hasLine !== !!last!.piece.underline
      }
      const its = isOwn ? isSetting ? 'line-height:0' : undefined : isMixed ? lineOf(piece.css) : undefined
      if (its === null) return null
      drawn.push(withLine(piece, its))
    } else if (isSpace && !isTabOrBreak) {
      drawn.push(withLine(piece, undefined))
    } else if (!isNew) drawn.push(piece)
    else {
      const its = isMixed ? lineOf(piece.css) : undefined
      if (its === null) return null
      drawn.push(withLine(piece, its))
    }
  }
  const parted = label ? labelParts(label) : null
  if (parted) {
    const isShifted = [...parted.mark.css, ...parted.level].some((one) => nameOf(one) === 'line-height' && one !== ownLine(parted.mark))
    const its = isMixed && !isShifted ? ownLine(parted.mark) && !isSwitched ? ownLine(parted.mark)! : lineOf([...parted.mark.css, ...parted.level]) : undefined
    if (its === null) return null
    label = parted.write(withLine(parted.mark, its))
  } else if (label && isSwitched) return null
  if (!isSwitched || isExact) return { pieces: drawn, label }
  if (isMixed) return { pieces: drawn, label, paragraphLine: 'line-height:0' }
  // one size and face again: the paragraph has the line, that of the largest face in it
  const single = lineOf([])
  return single === null || letters.some((piece) => faceOf(piece.css)) ? null : { pieces: drawn, label, paragraphLine: single }
}
