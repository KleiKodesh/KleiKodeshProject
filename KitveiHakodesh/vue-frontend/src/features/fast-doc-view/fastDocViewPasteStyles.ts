/**
 * The paragraph styles clipboard HTML brings beside h1-h6. Word writes every style its copy uses as a CSS rule in the HTML's
 * head: a built-in one under its own class (`p.MsoQuote`), any other under its id with its name in `mso-style-name`. The rule is
 * read as text: the browser's CSSOM drops Word's mso-* properties. The notebook's own copy has the same sheet (DocxClipboardHtml.cs).
 *
 * A style is a name and a look, only what differs from Normal's rule, so the rest stays the notebook's own text look. The
 * service adds it to a notebook that has no style of that name; one that has it keeps its own look (Word's "Use Destination
 * Styles" when style definitions conflict).
 */
import type { FastDocViewPastedStyle } from '@/webview-host/notebooksApi'

/** Word's built-in styles by the class it writes for them (those with no HTML tag of their own). */
const BUILT_IN = new Map<string, string>(Object.entries({
  MsoTitle: 'Title', MsoSubtitle: 'Subtitle', MsoQuote: 'Quote', MsoIntenseQuote: 'Intense Quote', MsoNoSpacing: 'No Spacing',
  MsoCaption: 'caption', MsoBodyText: 'Body Text', MsoBodyText2: 'Body Text 2', MsoBodyText3: 'Body Text 3', MsoBodyTextIndent: 'Body Text Indent',
  MsoBlockText: 'Block Text', MsoPlainText: 'Plain Text', MsoDate: 'Date', MsoSignature: 'Signature', MsoClosing: 'Closing', MsoSalutation: 'Salutation',
}))

export interface PasteStyleSheet {
  /** The paragraph style of an element with these classes; undefined: none the paste knows (or Normal). */
  paragraphStyle(element: Element): FastDocViewPastedStyle | undefined
  /** The declarations of an inline element's character style ('' when it has none). */
  inlineCss(element: Element): string
  /** The Word name of a table's style. */
  tableStyle(table: Element): string | undefined
  /** The declarations of a table's or a cell's class ('' when it has none), after a `;`: a spreadsheet's look of its cells is there. */
  cellCss(element: Element): string
}

/** One declaration's value in CSS text (Word's mso-* included). */
export function declaration(css: string, name: string): string | null {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(css)
  return match ? match[1]!.trim() : null
}

/**
 * A name in CSS text: its quotes off, its escapes read (Word writes every letter that is not ASCII as `\05D0`, four digits; a
 * space after them is the name's), white space made single and what XML cannot hold dropped.
 */
function nameOf(css: string): string {
  return css.trim().replace(/^["']|["']$/g, '')
    .replace(/\\([0-9a-f]{4})|\\(.)/gi, (_, hex: string | undefined, plain: string) => hex ? String.fromCharCode(parseInt(hex, 16)) : plain)
    .replace(/\s+/g, ' ').replace(NOT_IN_XML, '').trim()
}
// the control characters, lone surrogates and the two non-characters (built from char codes: no control characters in the source)
const NOT_IN_XML = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}-${String.fromCharCode(159)}]|[\\uFFFE\\uFFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]`, 'g')

/** Word's largest measure, 22 inches: anything beyond is cut to it. */
export const MAX_TWIPS = 31680
const TWIPS: Record<string, number> = { pt: 20, px: 15, in: 1440, cm: 1440 / 2.54, mm: 1440 / 25.4, pc: 240 }
export function twipsOf(css: string | null | undefined): number | undefined {
  const match = /^(-?\d*\.?\d+)(pt|px|in|cm|mm|pc)?$/i.exec(css?.trim() ?? '')
  if (!match || (!match[2] && Number(match[1]) !== 0)) return undefined
  const twips = Math.round(Number(match[1]) * (TWIPS[match[2]?.toLowerCase() ?? 'pt'] ?? 20)) || 0
  return Math.min(MAX_TWIPS, Math.max(-MAX_TWIPS, twips))
}
function halfPointsOf(css: string | null): number | undefined {
  const twips = twipsOf(css)
  return twips === undefined || twips < 20 ? undefined : Math.round(twips / 10)
}
const NO_FONT = /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|fangsong|system-ui|ui-[\w-]+|-apple-system|BlinkMacSystemFont|inherit|initial|unset|revert|revert-layer|var\(.*)$/i
/** Word's longest font name (ST_String of w:rFonts). */
const LONGEST_FONT = 31
/** The first font a list of families names: no generic one, none too long for Word. Word takes the first it has installed (scripts/word-font-said-once-probe.ps1, run); the page does not know which those are. */
export function familyOf(css: string | null): string | undefined {
  for (const one of css?.match(/"[^"]*"|'[^']*'|[^,]+/g) ?? []) {
    const family = nameOf(one)
    if (family && family.length <= LONGEST_FONT && !NO_FONT.test(family)) return family
  }
  return undefined
}
export const isBold = (weight: string | null): boolean | undefined => weight ? /^bold/i.test(weight) || Number(weight) >= 600 : undefined
export const isItalic = (slant: string | null): boolean | undefined => slant ? /^(italic|oblique)/i.test(slant) : undefined
/** One side of the margins: its own declaration, else the shorthand's (top right bottom left). */
function margin(css: string, side: 'top' | 'right' | 'bottom' | 'left'): number | undefined {
  const own = twipsOf(declaration(css, `margin-${side}`))
  if (own !== undefined) return own
  const all = declaration(css, 'margin')?.split(/\s+/)
  if (!all?.length) return undefined
  const [top, right = top, bottom = top, left = right] = all
  return twipsOf({ top, right, bottom, left }[side])
}

type Look = Omit<FastDocViewPastedStyle, 'name' | 'gallery'>

function lookOfRule(css: string, colorOf: (css: string) => string | null): Look {
  const rtl = /rtl/i.test(declaration(css, 'direction') ?? '')
  const look: Look = {}
  const bold = isBold(declaration(css, 'font-weight')), italic = isItalic(declaration(css, 'font-style'))
  look.bold = isBold(declaration(css, 'mso-ansi-font-weight')) ?? bold
  look.bidiBold = isBold(declaration(css, 'mso-bidi-font-weight')) ?? bold
  look.italic = isItalic(declaration(css, 'mso-ansi-font-style')) ?? italic
  look.bidiItalic = isItalic(declaration(css, 'mso-bidi-font-style')) ?? italic
  const decoration = declaration(css, 'text-decoration')
  if (decoration) look.underline = /underline/i.test(decoration)
  const color = declaration(css, 'color')
  look.color = (color && colorOf(color)) || undefined
  const background = declaration(css, 'background-color') ?? declaration(css, 'background')
  look.shading = (background && colorOf(background.split(/\s+/)[0]!)) || undefined
  // the plain ones are both scripts', but where Word's names say one's own (a right-to-left style of our copy says the Latin letters' so)
  const family = familyOf(declaration(css, 'font-family')), size = halfPointsOf(declaration(css, 'font-size'))
  look.fontName = familyOf(declaration(css, 'mso-ascii-font-family')) ?? family
  look.bidiFontName = familyOf(declaration(css, 'mso-bidi-font-family')) ?? family
  look.sizeHalfPoints = halfPointsOf(declaration(css, 'mso-ansi-font-size')) ?? size
  look.bidiSizeHalfPoints = halfPointsOf(declaration(css, 'mso-bidi-font-size')) ?? size
  // CSS names the side, w:jc the paragraph's start (left) or end (right)
  const align = declaration(css, 'text-align')?.toLowerCase()
  if (align === 'center') look.alignment = 'center'
  else if (align === 'justify') look.alignment = 'both'
  else if (align === 'left' || align === 'right') look.alignment = (align === 'right') === rtl ? 'left' : 'right'
  look.spaceBefore = margin(css, 'top')
  look.spaceAfter = margin(css, 'bottom')
  look.indentStart = margin(css, rtl ? 'right' : 'left')
  look.indentEnd = margin(css, rtl ? 'left' : 'right')
  look.firstLine = twipsOf(declaration(css, 'text-indent'))
  const line = declaration(css, 'line-height')
  const multiple = /^(\d*\.?\d+)(%?)$/.exec(line ?? '')
  if (multiple) { look.line = Math.min(MAX_TWIPS, Math.round(Number(multiple[1]) * (multiple[2] ? 2.4 : 240))); look.lineRule = 'auto' }
  else if (line && /^normal$/i.test(line)) { look.line = 240; look.lineRule = 'auto' }
  else if (twipsOf(line)) { look.line = twipsOf(line); look.lineRule = /exactly/i.test(declaration(css, 'mso-line-height-rule') ?? '') ? 'exact' : 'atLeast' }
  const outline = Number(declaration(css, 'mso-outline-level') ?? 0)
  if (Number.isInteger(outline) && outline >= 1 && outline <= 9) look.outlineLevel = outline - 1
  return look
}

/** What Normal's rule does not say too. */
function differing(look: Look, normal: Look): Look {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(look)) if (value !== undefined && value !== normal[key as keyof Look]) result[key] = value
  if ('line' in result || 'lineRule' in result) { result.line = look.line; result.lineRule = look.lineRule }
  return result as Look
}

/** The style sheet of `document` (clipboard HTML), read once; each style's look when a paragraph first asks for it. */
export function readPasteStyleSheet(document: Document, colorOf: (css: string) => string | null): PasteStyleSheet {
  const rules = new Map<string, string>()      // "p.Class" / "span.Class" -> declarations
  for (const sheet of document.getElementsByTagName('style')) {
    const css = (sheet.textContent ?? '').replace(/\/\*[\s\S]*?\*\/|<!--|-->/g, '')
    // each innermost block (a rule may be inside an @media): its selectors start after the brace before it
    let after = 0, open = -1
    for (let at = 0; at < css.length; at++) {
      if (css[at] === '{') { if (open >= 0) after = open + 1; open = at; continue }
      if (css[at] !== '}') continue
      const selectors = open >= 0 ? css.slice(after, open) : '', declarations = css.slice(open + 1, at).trim().replace(/;$/, '')
      after = at + 1
      open = -1
      for (const selector of selectors.split(',')) {
        const match = /^\s*(p|span|table|td)?\.([^\s.:#>[\]]+)\s*$/i.exec(selector)
        if (!match) continue
        const key = `${match[1]?.toLowerCase() ?? ''}.${match[2]}`
        const before = rules.get(key)
        rules.set(key, (before ? `${before};` : '') + declarations)
      }
    }
  }

  const normal = lookOfRule(rules.get('p.MsoNormal') ?? '', colorOf)
  function styleOfClass(className: string): FastDocViewPastedStyle | undefined {
    const css = rules.get(`p.${className}`) ?? ''
    // Word's name, then its aliases after commas (`"My style\,alias"`)
    const given = nameOf(declaration(css, 'mso-style-name')?.split(/\\?,/)[0] ?? '')
    const name = given || BUILT_IN.get(className)
    // a list paragraph's look is its numbering's, which the paste makes itself
    if (!name || /^(normal|list paragraph)$/i.test(name)) return undefined
    return { name, gallery: !!given || /yes/i.test(declaration(css, 'mso-style-qformat') ?? ''), ...differing(lookOfRule(css, colorOf), normal) }
  }
  const styles = new Map<string, FastDocViewPastedStyle | undefined>()
  return {
    paragraphStyle(element) {
      for (const className of element.classList) {
        if (!styles.has(className)) styles.set(className, styleOfClass(className))
        const style = styles.get(className)
        if (style) return style
      }
      return undefined
    },
    inlineCss(element) {
      let css = ''
      if (rules.size) for (const className of element.classList) { const rule = rules.get(`span.${className}`); if (rule) css += `;${rule}` }
      return css
    },
    tableStyle(table) {
      for (const className of table.classList) {
        const name = nameOf(declaration(rules.get(`table.${className}`) ?? '', 'mso-style-name')?.split(/\\?,/)[0] ?? '')
        if (name) return /^(table normal|normal table)$/i.test(name) ? undefined : name
      }
      return undefined
    },
    cellCss(element) {
      let css = ''
      if (rules.size) for (const className of element.classList) for (const key of [`${element.tagName.toLowerCase()}.${className}`, `.${className}`]) { const rule = rules.get(key); if (rule) css += `;${rule}` }
      return css
    },
  }
}
