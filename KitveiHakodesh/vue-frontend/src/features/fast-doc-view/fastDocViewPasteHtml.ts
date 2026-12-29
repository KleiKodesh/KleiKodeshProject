/**
 * Clipboard HTML (Word's, a web page's, the page's own copy) as docx paragraphs and runs for a rich paste: the page never
 * pastes HTML by itself (the editor intercepts the paste, VS Code's clipboardUtils.ts createClipboardPasteEvent ->
 * setHandled), it builds the paragraphs here and sends them as one "replace" edit.
 *
 * Paste options, as Word's paste-options button: `keepSource` (Keep Source Formatting: each run's font / size / bold / italic /
 * underline / colour / highlight, the paragraph's heading style), `merge` (Merge Formatting: only the emphasis - bold, italic,
 * underline - the rest takes the destination's formatting), `textOnly` (Keep Text Only: plain lines). What each keeps is Word's
 * answer (run: scripts/word-merged-letters-probe.ps1 of FastDocView); LibreOffice's nearest is the paste special list
 * (sw/source/uibase/dochdl/swdtflvr.cxx aPasteSpecialIds: HTML / RTF formatted, STRING = unformatted, SwTransferable::PasteUnformatted),
 * without a Merge.
 *
 * Font, size, bold and italic are two sets, the Latin letters' and the right-to-left ones' (Word's): said plainly they are both sets',
 * by Word's names (`mso-ansi-`, `mso-ascii-font-family`, `mso-bidi-`) one's (run: scripts/word-font-nested-probe.ps1). LibreOffice reads the
 * plain ones for all scripts too and does not know Word's names (sw/source/filter/html/svxcss1.cxx ParseCSS1_font_family, _size, _weight, _style).
 *
 * Walked once, linear in the HTML: block elements end a paragraph, <br> is a line break ('\n', as the editor's Shift+Enter),
 * table cells are joined by a tab (for the plain lines; `htmlToPasteBlocks` and `pasteTableOf` read a table as one), white space collapses as HTML shows it (not inside <pre> / white-space: pre).
 * Headings h1-h6 are Word's heading 1-6; every other style comes by its class (fastDocViewPasteStyles.ts). List items keep their list: an <li> its parent <ul> (bullets) / <ol> (numbers) at its
 * nesting depth, and Word's own list paragraphs (`mso-list: lN levelM lfoK`, their label in a `mso-list: Ignore` span that is
 * not text) by the label's look - the service makes them docx lists.
 */
import { declaration, familyOf, isBold, isItalic, readPasteStyleSheet, type PasteStyleSheet } from './fastDocViewPasteStyles'
import { CELL_LOOK_ATTRIBUTES, pasteCellLook, pasteRowLook, pasteTableLook } from './fastDocViewPasteTables'
import type { FastDocViewHighlight, FastDocViewPastedBlock, FastDocViewPastedParagraph, FastDocViewPastedRun, FastDocViewPastedStyle, FastDocViewPastedTable } from '@/webview-host/notebooksApi'

export type FastDocViewPasteOption = 'keepSource' | 'merge' | 'textOnly'

interface RunLook {
  /** Of the Latin letters, as `italic`, `halfPoints` and `fontName`; the `bidi` ones: of the right-to-left ones. Off: the HTML says so (undefined: it says nothing). */
  bold?: boolean
  italic?: boolean
  bidiBold?: boolean
  bidiItalic?: boolean
  fontName?: string
  bidiFontName?: string
  /** `bidiFontName` was said by its own name: a font said plainly further in leaves it (Word, run; a size, bold or italic does not stay so). */
  isBidiFontOwn?: boolean
  underline: boolean
  color?: string
  /** The HTML says the automatic colour (`windowtext`), not nothing; kept only over a style with a colour. */
  isColorAuto?: boolean
  highlight?: Exclude<FastDocViewHighlight, 'none'>
  halfPoints?: number
  bidiHalfPoints?: number
  pre: boolean
  /** Word's mark of repeated blanks (mso-spacerun): it writes them as no-break spaces and blanks, all of them are blanks. */
  blanks?: boolean
}

const BLOCK_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TR', 'TABLE', 'UL', 'OL', 'DL', 'DT', 'DD',
  'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'ASIDE', 'NAV', 'MAIN', 'FIGURE', 'FIGCAPTION', 'ADDRESS', 'HR', 'CENTER', 'TBODY', 'THEAD', 'TFOOT', 'CAPTION'])
const SKIPPED_TAGS = new Set(['HEAD', 'STYLE', 'SCRIPT', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'XML', 'IMG', 'SVG', 'OBJECT', 'IFRAME', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA'])

/** Word's highlight colours (ECMA-376 ST_HighlightColor) by RGB, for a CSS background: the nearest one. */
const HIGHLIGHTS: [Exclude<FastDocViewHighlight, 'none'>, number, number, number][] = [
  ['black', 0, 0, 0], ['blue', 0, 0, 255], ['cyan', 0, 255, 255], ['green', 0, 255, 0], ['magenta', 255, 0, 255], ['red', 255, 0, 0],
  ['yellow', 255, 255, 0], ['white', 255, 255, 255], ['darkBlue', 0, 0, 128], ['darkCyan', 0, 128, 128], ['darkGreen', 0, 128, 0],
  ['darkMagenta', 128, 0, 128], ['darkRed', 128, 0, 0], ['darkYellow', 128, 128, 0], ['darkGray', 128, 128, 128], ['lightGray', 192, 192, 192],
]
const HIGHLIGHT_NAMES = new Map(HIGHLIGHTS.map(([name]) => [name.toLowerCase(), name]))

const NAMED_COLORS: Record<string, string> = {
  black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', navy: '000080', maroon: '800000',
  purple: '800080', teal: '008080', olive: '808000', gray: '808080', grey: '808080', silver: 'C0C0C0', orange: 'FFA500', lime: '00FF00',
  aqua: '00FFFF', cyan: '00FFFF', fuchsia: 'FF00FF', magenta: 'FF00FF', darkred: '8B0000', darkblue: '00008B', darkgreen: '006400',
}

/** A CSS colour as RRGGBB, null when transparent / not understood. */
export function cssColorToHex(css: string): string | null {
  const value = css.trim().toLowerCase()
  if (!value || value === 'transparent' || value === 'inherit' || value === 'initial' || value === 'currentcolor') return null
  const rgb = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(value)
  if (rgb) {
    if (rgb[4] !== undefined && parseFloat(rgb[4]) === 0) return null
    return rgb.slice(1, 4).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase()
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)
  if (hex) return (hex[1]!.length === 3 ? [...hex[1]!].map((c) => c + c).join('') : hex[1]!).toUpperCase()
  return NAMED_COLORS[value] ?? null
}

/** The Word highlight nearest an RRGGBB colour. */
export function nearestHighlight(hex: string): Exclude<FastDocViewHighlight, 'none'> {
  const r = parseInt(hex.slice(0, 2), 16), g = parseInt(hex.slice(2, 4), 16), b = parseInt(hex.slice(4, 6), 16)
  let best = HIGHLIGHTS[0]!
  let bestDistance = Infinity
  for (const entry of HIGHLIGHTS) {
    const distance = (entry[1] - r) ** 2 + (entry[2] - g) ** 2 + (entry[3] - b) ** 2
    if (distance < bestDistance) { best = entry; bestDistance = distance }
  }
  return best[0]
}

/** A CSS font size as half-points (12pt = 24, 16px = 24), null when relative / not understood. */
function halfPointsOf(css: string): number | null {
  const match = /^([\d.]+)\s*(pt|px)$/.exec(css.trim().toLowerCase())
  if (!match) return null
  const points = match[2] === 'pt' ? parseFloat(match[1]!) : parseFloat(match[1]!) * 0.75
  const half = Math.round(points * 2)
  return half >= 2 && half <= 3277 ? half : null
}

/** A font for both sets of letters; the right-to-left ones keep one said by its own name. */
function setFonts(look: RunLook, family: string | undefined): void {
  if (!family) return
  look.fontName = family
  if (!look.isBidiFontOwn) look.bidiFontName = family
}

/** Font, size, bold and italic of one element's declarations: the plain ones for both sets of letters, then those by Word's names for one. */
function setLetters(look: RunLook, css: string): void {
  const sizeOf = (size: string | null) => (size && halfPointsOf(size)) || undefined
  const bold = isBold(declaration(css, 'font-weight')), italic = isItalic(declaration(css, 'font-style')), size = sizeOf(declaration(css, 'font-size'))
  look.bold = isBold(declaration(css, 'mso-ansi-font-weight')) ?? bold ?? look.bold
  look.bidiBold = isBold(declaration(css, 'mso-bidi-font-weight')) ?? bold ?? look.bidiBold
  look.italic = isItalic(declaration(css, 'mso-ansi-font-style')) ?? italic ?? look.italic
  look.bidiItalic = isItalic(declaration(css, 'mso-bidi-font-style')) ?? italic ?? look.bidiItalic
  look.halfPoints = sizeOf(declaration(css, 'mso-ansi-font-size')) ?? size ?? look.halfPoints
  look.bidiHalfPoints = sizeOf(declaration(css, 'mso-bidi-font-size')) ?? size ?? look.bidiHalfPoints
  setFonts(look, familyOf(declaration(css, 'font-family')))
  look.fontName = familyOf(declaration(css, 'mso-ascii-font-family')) ?? look.fontName
  const bidiFont = familyOf(declaration(css, 'mso-bidi-font-family'))
  if (bidiFont) { look.bidiFontName = bidiFont; look.isBidiFontOwn = true }
}

const LOOK_TAGS = /^(B|STRONG|I|EM|CITE|DFN|U|INS|PRE|H[1-6]|FONT|SPAN)$/
function lookOf(element: Element, parent: RunLook, sheet: PasteStyleSheet): RunLook | null {
  const tag = element.tagName.toUpperCase()
  if (!LOOK_TAGS.test(tag) && !element.hasAttribute('style')) return parent
  const look = { ...parent }
  if (tag === 'B' || tag === 'STRONG') look.bold = look.bidiBold = true
  if (tag === 'I' || tag === 'EM' || tag === 'CITE' || tag === 'DFN') look.italic = look.bidiItalic = true
  if (tag === 'U' || tag === 'INS') look.underline = true
  if (tag === 'PRE') look.pre = true
  if (/^H[1-6]$/.test(tag)) look.bold = look.bidiBold = true
  if (tag === 'FONT') {
    const color = element.getAttribute('color')
    const hex = color ? cssColorToHex(color) : null
    if (hex) { look.color = hex; delete look.isColorAuto }
    setFonts(look, familyOf(element.getAttribute('face')))
  }
  // its character style's sets of letters, then its own over them (a size said plainly is over both of the style's: Word, run)
  const own = element.getAttribute('style') ?? '', ofClass = tag === 'SPAN' ? sheet.inlineCss(element) : ''
  if (ofClass) setLetters(look, ofClass)
  if (own) setLetters(look, own)
  // its own declarations first: they win over its character style's
  const style = own + ofClass
  if (style) {
    if (/display\s*:\s*none|mso-hide\s*:\s*all|visibility\s*:\s*hidden/i.test(style)) return null
    const decoration = declaration(style, 'text-decoration') ?? declaration(style, 'text-decoration-line')
    if (decoration) look.underline = /underline/.test(decoration)
    const color = declaration(style, 'color')
    if (color) {
      const hex = cssColorToHex(color)
      if (hex) { look.color = hex; delete look.isColorAuto }
      else if (/windowtext|auto/i.test(color)) { delete look.color; look.isColorAuto = true }
    }
    const msoHighlight = declaration(style, 'mso-highlight')
    const background = declaration(style, 'background-color') ?? declaration(style, 'background')
    if (msoHighlight && HIGHLIGHT_NAMES.has(msoHighlight.toLowerCase())) look.highlight = HIGHLIGHT_NAMES.get(msoHighlight.toLowerCase())
    else if (background) {
      const hex = cssColorToHex(background.split(/\s+/)[0]!)
      if (hex) look.highlight = nearestHighlight(hex)
    }
    const whiteSpace = declaration(style, 'white-space')
    if (whiteSpace) look.pre = /^pre/.test(whiteSpace)
    if (declaration(style, 'mso-spacerun') === 'yes') look.pre = look.blanks = true
  }
  return look
}

interface PasteList { kind: 'bullet' | 'number'; level: number }
/** A block's style: a notebook style's id or a Word name, and the look the HTML gives that name. */
interface BlockStyle { id: string; brought?: FastDocViewPastedStyle }
interface PasteParagraph { runs: { text: string; look: RunLook }[]; style?: BlockStyle; list?: PasteList }

/** A label Word writes before a numbered item ("1.", "a)", "iv.", "(3)", Hebrew letters...); anything else is a bullet. */
const NUMBER_LABEL = /^\(?[\p{L}\p{N}]{1,6}[.)\]]/u

/** Word's list paragraph style (`mso-list: l0 level2 lfo1`): its level (from 0), null when it has none. */
function msoListLevel(style: string | null): number | null {
  const list = style ? declaration(style, 'mso-list') : null
  if (!list || /^\s*ignore\s*$/i.test(list)) return null
  const level = /level(\d+)/i.exec(list)
  return level ? Math.min(8, Math.max(0, Number(level[1]) - 1)) : 0
}

const BASE_LOOK: RunLook = { underline: false, pre: false }

/**
 * The most cells a copy's tables may be made of, those a merged cell covers and the room between cells among them, to go in as tables; of a bigger one the text goes in, its cells joined by tabs, and the reader is told. OURS, no such limit is in Word or LibreOffice: the
 * page draws a table whole (100,000 cells with borders: 20 s until it answers; 130,000: a minute; 200,000: no answer in a minute, its 512 MB full: NOTES.md "Pasting tables"). It goes when a table's rows are drawn windowed.
 */
export const MOST_PASTED_CELLS = 100_000
/** How many more cells may be made; under 0: too many, no more is read. */
interface Room { cells: number }

/** The clipboard HTML as paragraphs of runs (each with its whole look); empty when it holds no text. */
export function htmlToPasteParagraphs(document: Document): PasteParagraph[] {
  return paragraphsIn(document.body ?? document.documentElement, BASE_LOOK, readPasteStyleSheet(document, cssColorToHex), null)
}

/** The clipboard HTML as paragraphs and tables in order; null when it has no table: its paragraphs then say it all; 'tooBig': more than `MOST_PASTED_CELLS`. */
export function htmlToPasteBlocks(document: Document): (PasteParagraph | PasteTable)[] | 'tooBig' | null {
  const scope = document.body ?? document.documentElement
  if (!scope.querySelector('table')) return null
  const room: Room = { cells: MOST_PASTED_CELLS }
  const blocks = contentOf(scope, BASE_LOOK, readPasteStyleSheet(document, cssColorToHex), room)
  if (room.cells < 0) return 'tooBig'
  if (!blocks.some((block) => 'rows' in block)) return null
  // (the line break or empty paragraph a program ends its copy with is nothing: `pasteTableOf`)
  while (blocks.length > 1 && 'rows' in blocks.at(-2)! && isEmpty(blocks.at(-1)!)) blocks.pop()
  return blocks
}
const isEmpty = (block: PasteParagraph | PasteTable) => 'runs' in block && !block.list && block.runs.every((run) => !run.text.replace(/\u00a0/g, ' ').trim())

/** What is in `scope` as paragraphs. `onTable`: a table in it is given to it, at its place among them, and is not read; null: its cells are read as text. */
function paragraphsIn(scope: Element, base: RunLook, sheet: PasteStyleSheet, onTable: ((table: Element, look: RunLook, paragraphs: PasteParagraph[]) => void) | null): PasteParagraph[] {
  const paragraphs: PasteParagraph[] = []
  let current: PasteParagraph = { runs: [] }
  let open = false            // the current paragraph holds something (text, a <br>)
  let pendingSpace = false    // collapsed white space waiting for the next text in the paragraph

  function endParagraph(force = false) {
    if (open || force) {
      paragraphs.push(current)
    }
    current = { runs: [] }
    open = false
    pendingSpace = false
  }
  function add(text: string, look: RunLook) {
    if (!text) return
    if (look.isColorAuto && !hasColor(current.style)) look = { ...look, isColorAuto: undefined }
    const last = current.runs.at(-1)
    if (last && sameLook(last.look, look)) last.text += text
    else current.runs.push({ text, look })
    open = true
  }
  /** The blank that waits for what comes after it (one at a line's end is not shown). */
  function addWaitingSpace(look: RunLook) {
    if (pendingSpace && open && !current.runs.at(-1)?.text.endsWith('\n')) add(' ', current.runs.at(-1)?.look ?? look)
    pendingSpace = false
  }
  function addText(raw: string, look: RunLook) {
    if (look.blanks) raw = raw.replace(/[\u00a0\r\n]/g, ' ')
    if (look.pre) {
      if (raw) addWaitingSpace(look)
      const lines = raw.replace(/\r\n?/g, '\n').split('\n')
      lines.forEach((line, i) => { if (i > 0) add('\n', look); add(line, look) })
      return
    }
    const collapsed = raw.replace(/[\t\n\r\f ]+/g, ' ')
    if (!collapsed) return
    let text = collapsed
    if (text.startsWith(' ')) { pendingSpace = true; text = text.slice(1) }
    const trailing = text.endsWith(' ')
    if (trailing) text = text.slice(0, -1)
    if (text) {
      addWaitingSpace(look)
      add(text, look)
    }
    if (trailing) pendingSpace = true
  }
  function walk(node: Node, look: RunLook, style: BlockStyle | undefined, list: PasteList | undefined, depth: number) {
    if (node.nodeType === 3) { addText((node as Text).data, look); return }
    if (node.nodeType !== 1) return
    const element = node as Element
    const tag = element.tagName.toUpperCase()
    // Word's own elements (o:p holds an &nbsp; that only keeps an empty paragraph open; v:shape...) are not text
    if (SKIPPED_TAGS.has(tag) || tag.includes(':')) return
    const own = lookOf(element, look, sheet)
    if (!own) return
    // Word's list label (bullet / number, then its spacing) is drawn by the list, not text
    if (/mso-list\s*:\s*ignore/i.test(element.getAttribute('style') ?? '')) return
    // Word's tabs: what is inside only takes their room
    const tabs = tag === 'SPAN' ? Number(declaration(element.getAttribute('style') ?? '', 'mso-tab-count') ?? 0) : 0
    if (tabs > 0) { addWaitingSpace(own); add('\t'.repeat(Math.min(tabs, 100)), own); return }
    if (tag === 'BR') { add('\n', look); pendingSpace = false; return }
    if (tag === 'TABLE' && onTable) {
      endParagraph()
      // a caption is a paragraph before the table (LibreOffice; see pasteTableOf)
      for (const child of element.children) if (child.tagName.toUpperCase() === 'CAPTION') walk(child, own, undefined, undefined, 0)
      onTable(element, own, paragraphs)
      return
    }
    if (tag === 'TD' || tag === 'TH') {
      if (element.previousElementSibling) { add('\t', look); pendingSpace = false } // an empty cell keeps its tab: the columns stay
      for (const child of element.childNodes) walk(child, own, style, list, depth)
      return
    }
    const block = BLOCK_TAGS.has(tag)
    const heading = /^H([1-6])$/.exec(tag)
    const named = block && !heading ? sheet.paragraphStyle(element) : undefined
    const blockStyle: BlockStyle | undefined = heading ? { id: `Heading${heading[1]}` } : named ? { id: named.name, brought: named } : block && tag !== 'TR' ? undefined : style
    // a list's items are one deeper than the list they are in; an <li> outside a list is a bullet
    const listDepth = tag === 'UL' || tag === 'OL' ? depth + 1 : depth
    // a list starts its items afresh; any other block inside an item (<li><p>...</p></li>) is that item
    let blockList: PasteList | undefined = tag === 'UL' || tag === 'OL' ? undefined : list
    if (tag === 'LI') {
      const parent = element.parentElement?.tagName.toUpperCase()
      blockList = { kind: parent === 'OL' ? 'number' : 'bullet', level: Math.min(8, Math.max(0, depth - 1)) }
    } else if (block) {
      const level = msoListLevel(element.getAttribute('style'))
      if (level !== null) {
        const label = [...element.querySelectorAll('[style]')].find((inner) => /mso-list\s*:\s*ignore/i.test(inner.getAttribute('style') ?? ''))
        blockList = { kind: NUMBER_LABEL.test((label?.textContent ?? '').trim()) ? 'number' : 'bullet', level }
      }
    }
    if (block) endParagraph()
    if (block) { current.style = blockStyle; current.list = blockList }
    for (const child of element.childNodes) {
      walk(child, own, blockStyle, blockList, listDepth)
      // text after a nested block (<li>a<ul>...</ul>c</li>) is still this block's: its style and list again
      if (block && child.nodeType === 1 && BLOCK_TAGS.has((child as Element).tagName.toUpperCase()) && !open) { current.style = blockStyle; current.list = blockList }
    }
    if (block) {
      // an empty <p> (Word's empty paragraph: <p><o:p>&nbsp;</o:p></p>) is a paragraph of its own
      const empty = !open && tag === 'P' && !hasBlockInside(element)
      endParagraph(empty)
    }
  }
  for (const child of scope.childNodes) walk(child, base, undefined, undefined, 0)
  endParagraph()
  // a trailing line break left by the last block (Word ends its fragment with one) is not a paragraph's text
  for (const paragraph of paragraphs) {
    const last = paragraph.runs.at(-1)
    if (last && last.text.endsWith('\n') && paragraph.runs.reduce((n, run) => n + run.text.length, 0) > 1) {
      last.text = last.text.slice(0, -1)
      if (!last.text) paragraph.runs.pop()
    }
  }
  return paragraphs
}

/** A block element somewhere inside (by tag name: a selector's `p` may match Word's `o:p`). */
function hasBlockInside(element: Element): boolean {
  for (const inner of element.getElementsByTagName('*')) if (BLOCK_TAGS.has(inner.tagName.toUpperCase())) return true
  return false
}

/** Whether the style gives its letters a colour: one the paste brings says so, a heading may. */
const hasColor = (style?: BlockStyle) => !!style?.brought?.color || /^Heading\d$/.test(style?.id ?? '')

function sameLook(a: RunLook, b: RunLook): boolean {
  return a.bold === b.bold && a.italic === b.italic && a.underline === b.underline && a.color === b.color && a.isColorAuto === b.isColorAuto && a.highlight === b.highlight && a.halfPoints === b.halfPoints
    && a.bidiBold === b.bidiBold && a.bidiItalic === b.bidiItalic && a.bidiHalfPoints === b.bidiHalfPoints && a.fontName === b.fontName && a.bidiFontName === b.bidiFontName
}

/** A table of the clipboard. `before`: the columns left out before a row's first cell; `isCovered`: the cell above goes down over it. */
export interface PasteTable { rows: { before: number; cells: PasteCell[]; properties?: string }[]; properties: string; widths?: number[]; styles?: string[] }
interface PasteCell { span: number; isCovered: boolean; content: (PasteParagraph | PasteTable)[]; properties?: string }

/**
 * The table the clipboard HTML begins with (of its `blocks`, htmlToPasteBlocks), for a paste in a table (LibreOffice fecopy.cxx SwFEShell::Paste asks its first node), and whether anything
 * comes after it; null: it begins with something else, a table's caption too (LibreOffice reads that as a paragraph before it).
 */
export function pasteTableOf(document: Document, blocks: (PasteParagraph | PasteTable)[]): { table: PasteTable; isAll: boolean } | null {
  const sheet = readPasteStyleSheet(document, cssColorToHex)
  const isShown = (node: Node) => node.nodeType === 3 ? /[^\t\n\r\f ]/.test((node as Text).data) : node.nodeType === 1 && !SKIPPED_TAGS.has((node as Element).tagName.toUpperCase())
  let scope: Element = document.body ?? document.documentElement, look: RunLook = BASE_LOOK, isAll = true
  for (;;) {
    const shown = [...scope.childNodes].filter(isShown), first = shown[0]
    if (first?.nodeType !== 1) return null
    const element = first as Element, tag = element.tagName.toUpperCase()
    const own = lookOf(element, look, sheet)
    if (!own || (tag !== 'TABLE' && !element.querySelector('table')) || /^(P|H[1-6]|LI|UL|OL|TD|TH|TR)$/.test(tag)) return null
    // (the line break or empty paragraph a program ends its copy with is nothing)
    if (shown.slice(1).some((node) => node.textContent!.trim() || (node.nodeType === 1 && ((node as Element).tagName === 'TABLE' || (node as Element).querySelector('table'))))) isAll = false
    if (tag === 'TABLE') {
      const [table] = blocks
      return element.querySelector('td, th') && table && 'rows' in table ? { table, isAll } : null
    }
    [scope, look] = [element, own]
  }
}

/** Word's own mark of the room before or after a row that has fewer columns (w:gridBefore, w:gridAfter): no cell. Our copy has it too (DocxClipboardHtml.AddTable). */
const isPlaceholder = (cell: Element) => /mso-cell-special\s*:\s*placeholder/i.test(cell.getAttribute('style') ?? '')
/** The columns and rows a cell is over, within HTML's own limits (colspan 1000, rowspan 65534); a rowspan of 0: down to the end of its thead, tbody or tfoot. */
const spanOf = (cell: Element) => Math.min(1000, Math.max(1, parseInt(cell.getAttribute('colspan') ?? '1', 10) || 1))
const downOf = (cell: Element) => {
  const rows = parseInt(cell.getAttribute('rowspan') ?? '1', 10)
  return rows === 0 ? Infinity : Math.min(65534, rows > 0 ? rows : 1)
}
/** Tables in cells of one another that go in as tables, as many as the service reads (DocxPastedTable.MaxDepth); the text of those deeper goes into the last one's cell. */
const MOST_IN_ONE_ANOTHER = 32

/** A table's rows and cells by HTML's grid (a cell stands in the first column no cell from above is over); null: it has none. */
function tableOf(element: Element, look: RunLook, sheet: PasteStyleSheet, room: Room, depth = 1): PasteTable | null {
  const rows: PasteTable['rows'] = [], tableLook = pasteTableLook(element, sheet, cssColorToHex)
  /** Each column's width, where a cell of that column alone says it. */
  const widths = new Map<number, number>()
  /** The cells from above that go on: from which column, over how many, for how many rows more. */
  let hanging: { column: number; span: number; left: number }[] = [], section: Element | null = null, columns = 0
  /** What the cells with the same attributes look like, in rows that look like `looksIn`: a spreadsheet's many cells have few looks. */
  const looks = new Map<string, { text: RunLook | null; properties?: string; width?: number }>()
  let looksIn: RunLook | null = null
  const lookOfCell = (cell: Element, row: RunLook) => {
    if (looksIn !== row) { looks.clear(); looksIn = row }
    const key = CELL_LOOK_ATTRIBUTES.map((name) => cell.getAttribute(name) ?? '\0').join('\n') + cell.tagName
    let look = looks.get(key)
    if (!look) {
      const own = lookOf(cell, row, sheet)
      // (its background is its shading, not its text's highlight)
      looks.set(key, look = { text: own && { ...own, highlight: undefined }, ...(own && !isPlaceholder(cell) && pasteCellLook(cell, tableLook, sheet, cssColorToHex)) })
    }
    return look
  }
  for (const row of (element as HTMLTableElement).rows) {
    // a cell goes on over the end of its thead, tbody or tfoot (htmltab.cxx HTMLTable::InsertCell asks no section; Word reads and writes it so: scripts/word-cells-marks-probe.ps1, run); one of rowspan=0 ends there
    if (row.parentElement !== section) [section, hanging] = [row.parentElement, hanging.filter((one) => one.left !== Infinity)]
    const part = row.parentElement === element ? look : lookOf(row.parentElement!, look, sheet), own = part && lookOf(row, part, sheet)
    if (!own) continue
    const cells: (PasteCell & { column: number; isGap?: true })[] = hanging.map(({ column, span }) => ({ column, span, isCovered: true, content: [] }))
    const next = hanging.map((one) => ({ ...one, left: one.left - 1 }))
    let column = 0
    for (const cell of row.cells) {
      const { text, properties, width } = lookOfCell(cell, own)
      if (!text) continue
      for (let over; (over = hanging.find((one) => one.column <= column && column < one.column + one.span));) column = over.column + over.span
      const span = spanOf(cell), down = downOf(cell)
      if (isPlaceholder(cell)) cells.push({ column, span, isCovered: false, content: [], isGap: true })
      else {
        if (span === 1 && width && !widths.has(column)) widths.set(column, width)
        cells.push({ column, span, isCovered: false, content: contentOf(cell, text, sheet, room, depth), properties })
        if (room.cells < 0) return null
        if (down > 1) next.push({ column, span, left: down - 1 })
      }
      column += span
    }
    hanging = next.filter((one) => one.left > 0).sort((one, other) => one.column - other.column)
    cells.sort((one, other) => one.column - other.column)
    while (cells.at(-1)?.isGap) cells.pop()
    while (cells[0]?.isGap) cells.shift()
    // what is missing between two cells holds its place
    const full: PasteCell[] = []
    let at = cells[0]?.column ?? 0
    for (const { column: start, span, isCovered, content, properties } of cells) {
      if (start > at) full.push({ span: start - at, isCovered: false, content: [] })
      full.push({ span, isCovered, content, ...(properties && { properties }) })
      at = start + span
    }
    if ((room.cells -= Math.max(1, full.length)) < 0) return null
    const properties = pasteRowLook(row, tableLook)
    rows.push({ before: cells[0]?.column ?? 0, cells: full, ...(properties && { properties }) })
    columns = Math.max(columns, at)
  }
  if (!rows.some((row) => row.cells.length)) return null
  const given = tableLook.widths ?? (widths.size === columns ? Array.from({ length: columns }, (_, column) => widths.get(column)!) : undefined)
  return { rows, properties: tableLook.properties, ...(given?.length === columns && { widths: given }), ...(tableLook.styles && { styles: tableLook.styles }) }
}
/** The paragraphs of a cell (or of the whole copy) and the tables in it, in order. `depth`: the tables it is in. */
function contentOf(cell: Element, look: RunLook, sheet: PasteStyleSheet, room: Room, depth = 0): PasteCell['content'] {
  const tables: { at: number; table: PasteTable }[] = []
  const paragraphs = paragraphsIn(cell, look, sheet, depth >= MOST_IN_ONE_ANOTHER ? null : (element, own, before) => { const table = room.cells < 0 ? null : tableOf(element, own, sheet, room, depth + 1); if (table) tables.push({ at: before.length, table }) })
  const content: PasteCell['content'] = [...paragraphs]
  for (const { at, table } of tables.reverse()) content.splice(at, 0, table)
  return content
}

/** The table as one rich paste's, as `pastedParagraphs`; its own look with Keep Source Formatting, else a new table's. */
export function pastedTable(table: PasteTable, option: Exclude<FastDocViewPasteOption, 'textOnly'>): FastDocViewPastedTable {
  return tableAs(option, pastedAs(option))(table)
}
/** Paragraphs and tables as one rich paste's. */
export function pastedBlocks(blocks: (PasteParagraph | PasteTable)[], option: Exclude<FastDocViewPasteOption, 'textOnly'>): FastDocViewPastedBlock[] {
  const paragraph = pastedAs(option), table = tableAs(option, paragraph)
  return blocks.map((one) => 'rows' in one ? { table: table(one) } : { paragraph: paragraph(one) })
}
function tableAs(option: Exclude<FastDocViewPasteOption, 'textOnly'>, paragraph: ReturnType<typeof pastedAs>): (table: PasteTable) => FastDocViewPastedTable {
  const isKept = option === 'keepSource', sent = new Set<string>()       // a style goes once, with its first table
  const given = ({ rows, properties, widths, styles }: PasteTable): FastDocViewPastedTable => {
    const looks: string[] = [], numbers = new Map<string, number>()
    const lookOf = (properties?: string) => {
      if (!isKept || !properties) return undefined
      if (!numbers.has(properties)) numbers.set(properties, looks.push(properties) - 1)
      return { look: numbers.get(properties)! }
    }
    const brought = styles?.filter((style) => !sent.has(style))
    brought?.forEach((style) => sent.add(style))
    const sentRows = rows.map(({ before, cells, properties }) => ({
        ...(before && { before }), ...lookOf(properties),
        cells: cells.map(({ span, isCovered, content, properties }) => ({
          ...(span > 1 && { span }), ...(isCovered && { isCovered }), ...lookOf(properties),
          content: content.map((one) => 'rows' in one ? { table: given(one) } : { paragraph: paragraph(one) }),
        })),
      }))
    return { ...(isKept && { properties, ...(widths && { widths }), ...(brought?.length && { styles: brought }), ...(looks.length && { looks }) }), rows: sentRows }
  }
  return given
}

/** The paragraphs as one rich paste's: Keep Source Formatting (every property, styles) or Merge Formatting (emphasis only). */
export function pastedParagraphs(paragraphs: PasteParagraph[], option: Exclude<FastDocViewPasteOption, 'textOnly'>): FastDocViewPastedParagraph[] {
  return paragraphs.map(pastedAs(option))
}
/**
 * A run's font, size, bold and italic as they are sent: once where both sets of letters have the same, else apart. A bold or italic the HTML takes off is sent off only where the
 * paragraph's style (`style`) may bring it, or the run's other set has it: a page writes `font-weight:400` on all its text.
 */
function lettersOf(look: Partial<RunLook>, style?: BlockStyle): Partial<FastDocViewPastedRun> {
  const isHeading = /^Heading\d$/.test(style?.id ?? ''), brought = style?.brought
  const kept = (own: boolean | undefined, others: boolean | undefined, styles: boolean | undefined) => own || (own === false && (others || styles || isHeading) ? false : undefined)
  const latin = { bold: kept(look.bold, look.bidiBold, brought?.bold), italic: kept(look.italic, look.bidiItalic, brought?.italic), fontSizeHalfPoints: look.halfPoints, fontName: look.fontName }
  const bidi = { bold: kept(look.bidiBold, look.bold, brought?.bidiBold), italic: kept(look.bidiItalic, look.italic, brought?.bidiItalic), fontSizeHalfPoints: look.bidiHalfPoints, fontName: look.bidiFontName }
  const isApart = (Object.keys(latin) as (keyof typeof latin)[]).some((name) => latin[name] !== bidi[name])
  const sent = isApart
    ? { ...latin, setsApart: true, bidiBold: bidi.bold, bidiItalic: bidi.italic, bidiFontSizeHalfPoints: bidi.fontSizeHalfPoints, bidiFontName: bidi.fontName } : latin
  return Object.fromEntries(Object.entries(sent).filter(([, value]) => value !== undefined))
}
/** What turns the paragraphs of one paste, in order, to what is sent. */
function pastedAs(option: Exclude<FastDocViewPasteOption, 'textOnly'>): (paragraph: PasteParagraph) => FastDocViewPastedParagraph {
  const sent = new Set<FastDocViewPastedStyle>()       // a style's look goes once, with its first paragraph
  return (paragraph) => {
    const runs: FastDocViewPastedRun[] = paragraph.runs.map(({ text, look }) => {
      if (option === 'merge') {
        const run: FastDocViewPastedRun = { text, ...lettersOf({ bold: look.bold || undefined, italic: look.italic || undefined, bidiBold: look.bidiBold || undefined, bidiItalic: look.bidiItalic || undefined }) }
        if (look.underline) run.underline = true
        return run
      }
      const run: FastDocViewPastedRun = { text, clearFormat: true, ...lettersOf(look, paragraph.style) }
      if (look.underline) run.underline = true
      if (look.color) run.color = look.color
      // over a style with a colour, as Word (FastDocView scripts/word-pasted-auto-colour-probe.ps1, run); elsewhere the place's own stands, as there
      else if (look.isColorAuto) run.color = 'auto'
      if (look.highlight) run.highlight = look.highlight
      return run
    })
    // a list item stays one with either option (Word's Merge Formatting keeps the list too - from memory, not checked)
    const list = paragraph.list ? { listKind: paragraph.list.kind, listLevel: paragraph.list.level } : {}
    if (option === 'merge') return { runs, ...list }
    const brought = paragraph.style?.brought
    const style = brought && !sent.has(brought) ? { style: brought } : {}
    if (brought) sent.add(brought)
    return { runs, styleId: paragraph.style?.id ?? 'Normal', ...style, ...list }
  }
}

/** The paragraphs' plain lines (Keep Text Only, and the lines a rich paste's texts make). */
export function pasteParagraphLines(paragraphs: PasteParagraph[]): string[] {
  return paragraphs.map((paragraph) => paragraph.runs.map((run) => run.text).join(''))
}
