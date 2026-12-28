/**
 * A pasted table's look as WordprocessingML (w:tblPr, w:trPr, w:tcPr): the service takes only what a file may have (DocxPastedProperties.cs). Our own copy carries it as the file has it, in
 * `data-word-` attributes (DocxCopiedTableLook.cs); from any other program it is read from the HTML: Word's own notation (scripts/word-paste-table-probe.ps1 has its answers: from this HTML
 * alone Word itself makes the style by its name, widths, alignment, heights, the header row and each cell's borders) and plain CSS. The declarations are read as text: the browser's CSSOM drops Word's mso-*.
 */
import type { PasteStyleSheet } from './fastDocViewPasteStyles'
import { declaration, MAX_TWIPS, twipsOf } from './fastDocViewPasteStyles'

/** What of a table's look its row or cell needs too. */
interface TableLook { isOurs: boolean; properties: string; widths?: number[]; styles?: string[]; padding: number[] }

const SIDES = ['top', 'left', 'bottom', 'right'] as const
type Side = (typeof SIDES)[number]
type ColorOf = (css: string) => string | null

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
const written = (name: string, inner: string) => inner && `<w:${name}>${inner}</w:${name}>`
const measured = (name: string, twips: number) => `<w:${name} w:w="${twips}" w:type="dxa"/>`
/** Four sides of a CSS shorthand (top right bottom left), as SIDES. */
function fourOf(css: string | null): (string | undefined)[] {
  const [top, right = top, bottom = top, left = right] = css?.trim().split(/\s+/) ?? []
  return [top, left, bottom, right]
}

const LINES: Record<string, string> = { solid: 'single', double: 'double', dotted: 'dotted', dashed: 'dashed', inset: 'inset', outset: 'outset', groove: 'threeDEngrave', ridge: 'threeDEmboss' }
const WIDTHS: Record<string, number> = { thin: 15, medium: 45, thick: 75 }

/** A side's border as its w: element, the last declaration that names it (Word writes `border:solid …;border-top:none`); null: none is named, '': it has no line. */
function borderOf(css: string, side: Side, colorOf: ColorOf): string | null {
  const values = { style: null as string | null, width: 45, color: null as string | null }
  for (const [, part, value] of css.matchAll(/(?:^|;)\s*border(-(?:top|left|bottom|right))?\s*:\s*([^;]+)/gi)) {
    if (part && part.toLowerCase() !== `-${side}`) continue
    Object.assign(values, { style: 'none', width: 45, color: null })
    // (a colour may have blanks of its own: rgb(1, 2, 3))
    for (const word of value!.match(/[a-z]+\([^)]*\)|\S+/gi) ?? []) {
      const lower = word.toLowerCase()
      if (lower in LINES || lower === 'none' || lower === 'hidden') values.style = lower
      else if (lower in WIDTHS || twipsOf(lower) !== undefined) values.width = WIDTHS[lower] ?? twipsOf(lower)!
      else values.color = colorOf(lower)
    }
  }
  const four = (name: string) => fourOf(declaration(css, `border-${name}`))[SIDES.indexOf(side)]
  const style = declaration(css, `border-${side}-style`) ?? four('style')
  if (style) values.style = style.toLowerCase()
  if (!values.style) return null
  const width = declaration(css, `border-${side}-width`) ?? four('width'), color = declaration(css, `border-${side}-color`) ?? (/\(/.test(declaration(css, 'border-color') ?? '') ? declaration(css, 'border-color') : four('color'))
  const twips = width ? WIDTHS[width.toLowerCase()] ?? twipsOf(width) ?? values.width : values.width
  if (!(values.style in LINES) || twips <= 0) return ''
  // Word draws a line it calls half a point one point wide in its HTML and says the half beside it
  const exact = /([\d.]+)pt/i.exec(declaration(css, `mso-border-${side}-alt`) ?? declaration(css, 'mso-border-alt') ?? '')
  const eighths = Math.min(96, Math.max(2, Math.round(exact ? Number(exact[1]) * 8 : twips * 0.4)))
  return `<w:${side} w:val="${LINES[values.style]}" w:sz="${eighths}" w:space="0" w:color="${(color && colorOf(color)) || values.color || 'auto'}"/>`
}
/** The borders of the first of `sources` that names one, side by side. */
const bordersOf = (sources: string[], colorOf: ColorOf) => SIDES.map((side) => { for (const css of sources) { const border = borderOf(css, side, colorOf); if (border !== null) return border } return '' }).join('')

/** The padding of the four sides in twips, as SIDES; undefined where nothing says it. */
const paddingOf = (css: string, shorthand: string) => SIDES.map((side, i) => twipsOf(declaration(css, `padding-${side}`)) ?? twipsOf(fourOf(declaration(css, shorthand))[i]))
/** A length in HTML's width / height attributes (a number of pixels) or in CSS, in twips. */
const lengthOf = (element: Element, css: string, name: 'width' | 'height') => twipsOf(declaration(css, name)) ?? (/^\d+$/.test(element.getAttribute(name) ?? '') ? twipsOf(`${element.getAttribute(name)}px`) : undefined)
const styleOf = (element: Element) => element.getAttribute('style') ?? ''

export function pasteTableLook(table: Element, sheet: PasteStyleSheet, colorOf: ColorOf): TableLook {
  const own = table.getAttribute('data-word-properties')
  if (own !== null) {
    // (whole twips; one that is none, and the table's columns have no widths of their own)
    const widths = (table.getAttribute('data-word-grid') ?? '').split(' ').map((width) => /^\d+$/.test(width) ? Math.min(Number(width), MAX_TWIPS) : 0)
    const styles = table.getAttribute('data-word-styles')?.split(/(?=<w:style )/)
    return { isOurs: true, properties: own, ...(widths.every((width) => width > 0) && { widths }), ...(styles && { styles }), padding: [] }
  }
  const css = styleOf(table) + sheet.cellCss(table)
  const isRtl = table.getAttribute('dir')?.toLowerCase() === 'rtl' || /rtl/i.test(declaration(css, 'direction') ?? '') || /bidi/i.test(declaration(css, 'mso-table-dir') ?? '')
  const name = sheet.tableStyle(table)
  // the margins' `auto` and the attribute name a side of the page, w:jc the table's start (left) or end (right)
  const around = table.parentElement?.tagName === 'DIV' || table.parentElement?.tagName === 'CENTER' ? table.parentElement : null
  const isAuto = (side: 'left' | 'right') => /^auto$/i.test(declaration(css, `margin-${side}`) ?? fourOf(declaration(css, 'margin'))[side === 'left' ? 1 : 3] ?? '')
  const align = isAuto('left') && isAuto('right') ? 'center' : isAuto('left') ? 'right'
    : (table.getAttribute('align') ?? (around?.children.length === 1 ? around.tagName === 'CENTER' ? 'center' : around.getAttribute('align') : null))?.toLowerCase()
  const jc = align === 'center' ? 'center' : align === 'left' || align === 'right' ? ((align === 'right') === isRtl ? '' : 'right') : ''
  const indent = jc ? undefined : twipsOf(declaration(css, 'margin-left'))
  const look = Number(declaration(css, 'mso-yfti-tbllook') ?? 0)
  const border = Number(table.getAttribute('border') ?? 0)
  const cellPadding = Math.round(Number(table.getAttribute('cellpadding') ?? NaN) * 15)
  const padding = paddingOf(css, 'mso-padding-alt').map((side) => side ?? (cellPadding >= 0 ? Math.min(cellPadding, MAX_TWIPS) : undefined))
  // HTML's own border attribute draws every cell's lines, unless the table's CSS speaks of borders
  const attribute = border > 0 && !/(^|;)\s*border\s*:/i.test(css)
  const lines = attribute ? ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((side) => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`).join('') : bordersOf([css], colorOf)
  return {
    isOurs: false,
    properties: `<w:tblPr>${name ? `<w:tblStyle w:val="${escaped(name)}"/>` : ''}${isRtl ? '<w:bidiVisual/>' : ''}${jc ? `<w:jc w:val="${jc}"/>` : ''}${indent ? measured('tblInd', indent) : ''}${written('tblBorders', lines)}`
      + `${written('tblCellMar', SIDES.map((side, i) => padding[i] === undefined ? '' : measured(side, padding[i]!)).join(''))}${look > 0 && look < 65536 ? `<w:tblLook w:val="${look.toString(16).padStart(4, '0').toUpperCase()}"/>` : ''}</w:tblPr>`,
    // (a table that says nothing has the margins of a new one: Word's own, 0.08 inch beside the text)
    padding: padding.map((side, i) => side ?? (i % 2 ? 108 : 0)),
  }
}

/** A row's w:trPr; undefined: it has none. */
export function pasteRowLook(row: Element, table: TableLook): string | undefined {
  if (table.isOurs) return row.getAttribute('data-word-properties') ?? undefined
  const css = styleOf(row), height = lengthOf(row, css, 'height')
  return written('trPr', (/avoid/i.test(declaration(css, 'page-break-inside') ?? declaration(css, 'break-inside') ?? '') ? '<w:cantSplit/>' : '')
    + (height && height > 0 ? `<w:trHeight w:val="${height}"${/exactly/i.test(declaration(css, 'mso-height-rule') ?? '') ? ' w:hRule="exact"' : ''}/>` : '')
    + (row.parentElement?.tagName === 'THEAD' ? '<w:tblHeader/>' : '')) || undefined
}

/** Every attribute a cell's look is read from, here and in fastDocViewPasteHtml.ts lookOf: cells that have the same ones are read once. */
export const CELL_LOOK_ATTRIBUTES = ['style', 'class', 'width', 'bgcolor', 'valign', 'nowrap', 'data-word-properties']

/** A cell's w:tcPr, undefined when it has none, and its width in twips where it says one. */
export function pasteCellLook(cell: Element, table: TableLook, sheet: PasteStyleSheet, colorOf: ColorOf): { properties?: string; width?: number } {
  if (table.isOurs) return { properties: cell.getAttribute('data-word-properties') ?? undefined }
  const own = styleOf(cell), sources = [own, sheet.cellCss(cell)], css = sources.join(';')
  const width = lengthOf(cell, css, 'width')
  const background = declaration(css, 'background-color') ?? declaration(css, 'background')?.replace(/^(?!rgb)(\S+).*/i, '$1') ?? cell.getAttribute('bgcolor')
  const fill = background && colorOf(background)
  const padding = paddingOf(css, 'padding')
  const align = (cell.getAttribute('valign') ?? declaration(css, 'vertical-align') ?? '').toLowerCase()
  const turned = declaration(css, 'mso-rotate') ?? declaration(css, 'writing-mode') ?? declaration(css, 'layout-flow')
  const properties = (width && width > 0 ? measured('tcW', width) : '')
    + written('tcBorders', bordersOf(sources, colorOf)) + (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : '')
    + (cell.hasAttribute('nowrap') || /nowrap/i.test(declaration(css, 'white-space') ?? '') ? '<w:noWrap/>' : '')
    + written('tcMar', SIDES.map((side, i) => padding[i] === undefined || padding[i] === table.padding[i] ? '' : measured(side, padding[i]!)).join(''))
    + (turned && /^(90|sideways-lr|vertical-lr)$/i.test(turned) ? '<w:textDirection w:val="btLr"/>' : turned && /^(-90|vertical|vertical-rl)$/i.test(turned) ? '<w:textDirection w:val="tbRl"/>' : '')
    + (align === 'middle' ? '<w:vAlign w:val="center"/>' : align === 'bottom' ? '<w:vAlign w:val="bottom"/>' : '')
  return { properties: written('tcPr', properties) || undefined, width }
}
