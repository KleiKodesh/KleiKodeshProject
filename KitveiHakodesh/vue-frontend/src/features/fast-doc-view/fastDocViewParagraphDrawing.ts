import type { FastDocViewParagraphFormat } from '@/webview-host/notebooksApi'
import { themeColor } from './fastDocViewThemeColor'

/**
 * Alignment, Increase / Decrease Indent, spacing, line spacing, shading and borders put where there are none, drawn by the page itself at the key, as fastDocViewFormatDrawing.ts draws the character formats and for the same
 * reason (VS Code textModel.ts _doApplyEdits, view.ts _scheduleRender).
 *
 * Only the paragraph's own tag changes, as the service writes it (FastDocView: WordParagraphFormatting.ToCss and TabStopsAttribute,
 * DocxParagraphIndents.Step and Moved, DocxWindowedDocument.Paragraphs.cs IndentMove); null for what its HTML does not tell - then the reply draws it.
 * Not told by any HTML, so the reply puts it right: an indent in character units without its twips.
 */

/** A block as the page has it: its HTML, and whether it is an item of a list. */
export interface DrawnParagraph { html: string; isListed: boolean }
/** Whether a block is one: its number is counted in a list, or it has a label (a bullet). */
export const isListed = (block: { html: string; list?: number | null }): boolean => block.list != null || block.html.includes('class="list-marker"')

/** An attribute without a value (`data-keep-next`): null. */
interface Tag { name: string; attributes: [string, string | null][]; rest: string }

function tagOf(html: string): Tag | null {
  const tag = /^<(p|h[1-6])((?: [a-z-]+(?:="[^"]*")?)*)>/.exec(html)
  return tag && { name: tag[1]!, attributes: [...tag[2]!.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)].map((one) => [one[1]!, one[2] ?? null]), rest: html.slice(tag[0].length) }
}
const written = ({ name, attributes, rest }: Tag) => `<${name}${attributes.map(([key, value]) => value === null ? ` ${key}` : ` ${key}="${value}"`).join('')}>${rest}`
const attributeOf = (tag: Tag, name: string) => tag.attributes.find(([key]) => key === name)?.[1] ?? undefined

/** `name` set (null: removed), a new one after the attributes the service writes before it. */
function withAttribute(tag: Tag, name: string, value: string | null, after: readonly string[]): Tag {
  const attributes = tag.attributes.filter(([key]) => key !== name)
  if (value !== null) {
    const had = tag.attributes.findIndex(([key]) => key === name)
    attributes.splice(had >= 0 ? had : attributes.map(([key]) => after.includes(key)).lastIndexOf(true) + 1, 0, [name, value])
  }
  return { ...tag, attributes }
}

/** A declaration of the paragraph's own style set (null: removed), a new one after `after`. */
function withDeclaration(tag: Tag, name: string, value: string | null, after: readonly string[]): Tag {
  const nameIn = (one: string) => one.slice(0, one.indexOf(':'))
  const css = (attributeOf(tag, 'style') ?? '').split(';').filter(Boolean)
  const had = css.findIndex((one) => nameIn(one) === name)
  if (had >= 0) css.splice(had, 1, ...(value === null ? [] : [`${name}:${value}`]))
  else if (value !== null) css.splice(css.map((one) => after.includes(nameIn(one))).lastIndexOf(true) + 1, 0, `${name}:${value}`)
  return withAttribute(tag, 'style', css.length ? css.map((one) => `${one};`).join('') : null, ['class', 'dir'])
}

export const isRightToLeft = (html: string): boolean => /^<[^>]* dir="rtl"/.test(html)

function aligned(html: string, alignment: 'left' | 'center' | 'right' | 'both'): string | null {
  const tag = tagOf(html)
  if (!tag) return null
  // the lines before a manual break are justified in a block of their own, when the document's settings say so
  const isJustified = /(^|;)text-align:justify;/.test(attributeOf(tag, 'style') ?? '')
  if ((alignment === 'both' || isJustified) && /<br|class="justified-lines"/.test(tag.rest)) return null
  const isStartLeft = !isRightToLeft(html)
  const value = alignment === 'center' ? 'center' : alignment === 'both' ? 'justify' : (alignment === 'left') === isStartLeft ? 'left' : 'right'
  return written(withDeclaration(tag, 'text-align', value, []))
}

const DEFAULT_TAB = 720
/** Twips as the service writes them in points: one digit in the style, two in data-tabs (WordParagraphFormatting.TwipsToPt, TwipsToExactPt). */
const inPoints = (twips: number) => String(Math.sign(twips) * Math.round(Math.abs(twips) / 2) / 10)
const inExactPoints = (twips: number) => String(twips * 5 / 100)

interface Indents { interval: number; start: number; first: number; isFirstExact: boolean; stops: string }

function indentsOf(tag: Tag): Indents | null {
  const tabs = attributeOf(tag, 'data-tabs')
  if (tabs !== undefined) {
    const [head = '', ...stops] = tabs.split(';'), [interval, start, first, fromIndent] = head.split(' ')
    if (fromIndent !== '0') return null
    const twips = (points: string | undefined) => Math.round(Number(points) * 20)
    return { interval: twips(interval), start: twips(start), first: twips(first), isFirstExact: true, stops: stops.map((one) => `;${one}`).join('') }
  }
  // none: no indent at the start, a first line that does not hang, the usual tab stops
  const first = /(?:^|;)text-indent:([\d.]+)pt/.exec(attributeOf(tag, 'style') ?? '')
  return { interval: DEFAULT_TAB, start: 0, first: first ? Math.round(Number(first[1]) * 20) : 0, isFirstExact: !first, stops: '' }
}

/** DocxParagraphIndents.Step. */
function step(position: number, isIncrease: boolean, tabStop: number, stops: readonly number[]): number {
  if (isIncrease) {
    const place = Math.max(0, position)
    return Math.min((Math.floor(place / tabStop) + 1) * tabStop, ...stops.filter((stop) => stop > place)) - position
  }
  return Math.max(0, (Math.ceil(position / tabStop) - 1) * tabStop, ...stops.filter((stop) => stop < position)) - position
}

/** How far the range's first paragraph moves, and the others with it (IndentMove); null: not told by the HTML. */
function moveOf(first: DrawnParagraph, beside: readonly (string | null)[], steps: number): number | null {
  const tag = tagOf(first.html), own = tag && indentsOf(tag)
  if (!own) return null
  const stops: number[] = []
  for (const html of beside) {
    if (html === null) continue
    const its = tagOf(html), indents = its && indentsOf(its)
    if (!indents || !indents.isFirstExact) return null
    stops.push(indents.start, indents.start + indents.first)
  }
  const from = own.start + Math.min(0, own.first)
  let position = from
  for (let i = 0; i < Math.abs(steps); i++) position += step(position, steps > 0, own.interval, stops)
  return position - from
}

function indented(html: string, move: number, isIncrease: boolean): string | null {
  const tag = tagOf(html), indents = tag && indentsOf(tag)
  // borders join paragraphs of the same indents in one box, an initial is drawn in the paragraph after it: what is around it changes too
  if (!indents || attributeOf(tag, 'data-enter-read') === 'always') return null
  const start = indents.start + (isIncrease ? move : Math.max(move, -(indents.start + Math.min(0, indents.first))))
  if (start === indents.start) return html
  // the first stop's distance from the indent of the layer that names the stop (DocxStyleCascade: FirstTabStopTwips): the HTML does not tell which one
  if (/(^|;)tab-size:/.test(attributeOf(tag, 'style') ?? '')) return null
  if (!indents.isFirstExact) return null      // data-tabs would say it exactly
  const drawn = withDeclaration(tag, 'margin-inline-start', start === 0 ? null : `${inPoints(start)}pt`, ['text-align'])
  const isUsual = indents.stops === '' && indents.interval === DEFAULT_TAB && start === 0 && indents.first >= 0
  const tabs = `${inExactPoints(indents.interval)} ${inExactPoints(start)} ${inExactPoints(indents.first)} 0${indents.stops}`
  return written(withAttribute(drawn, 'data-tabs', isUsual ? null : tabs, ['class', 'dir', 'style', 'lang']))
}

/** The paragraph's own declarations in the order the service writes them (WordParagraphFormatting.ToCss), up to the text's. */
const ORDER = ['text-align', 'margin-inline-start', 'margin-inline-end', 'text-indent', 'margin-top', 'margin-bottom', 'background-color', 'tab-size',
  'border-top', 'border-bottom', 'border-left', 'border-right', 'padding', 'line-height']
const set = (tag: Tag, name: string, value: string | null) => withDeclaration(tag, name, value, ORDER.slice(0, ORDER.indexOf(name)))
const valueOf = (tag: Tag, name: string) => new RegExp(`(?:^|;)${name}:([^;]*)`).exec(attributeOf(tag, 'style') ?? '')?.[1]
/** Its space is not only its own: automatic, in a border's box or a frame's, or none beside a paragraph of its style (contextual spacing). */
const isSpaceShared = (tag: Tag) => attributeOf(tag, 'data-enter-read') === 'always' || attributeOf(tag, 'data-enter-space') !== undefined

function spaced(tag: Tag, side: 'before' | 'after', twips: number): Tag | null {
  // (a paragraph that starts with a page break has no space before it in Word's newer files: SpaceBeforeTwips)
  if (isSpaceShared(tag) || side === 'before' && /class="(page|column)-break/.test(tag.rest)) return null
  return set(tag, side === 'before' ? 'margin-top' : 'margin-bottom', twips === 0 ? null : `${inPoints(twips)}pt`)
}

const SINGLE = 240
/** Another multiple of the faces' lines (SetAutoLineHeight, PlanRunLines): each line height there is, as many times larger. */
function lined(tag: Tag, line: number): Tag | null {
  const own = valueOf(tag, 'line-height') ?? '1.15'      // (the stylesheet's own, where none is written)
  // an exact or a least height does not tell the face's; a text box's paragraphs and a drawing's text have their own
  if (!/^[\d.]+$/.test(own) || /text-box|<(svg|table|math)/.test(tag.rest)) return null
  const larger = line / Number(attributeOf(tag, 'data-line') ?? SINGLE)
  const times = (height: string) => String(Math.round(Number(height) * larger * 10000) / 10000)
  const drawn = set(set(tag, 'line-height', null), 'line-height', times(own))
  return withAttribute({ ...drawn, rest: tag.rest.replace(/line-height:([\d.]+);/g, (_, height: string) => `line-height:${times(height)};`) },
    'data-line', line === SINGLE ? null : String(line), drawn.attributes.map(([name]) => name).filter((name) => name !== 'data-cleared'))
}

/** Borders where there are none, `sides` the ones added; `above`, `below`: whether the paragraph there is in one box with it (BorderGroupKey). */
function bordered(tag: Tag, sides: ReadonlySet<string>, above: boolean, below: boolean): Tag {
  const LINE = `0.5pt solid ${themeColor('#000000').replace('#000000', '#000')}`
  const top = sides.has(above ? 'between' : 'top'), bottom = !below && sides.has('bottom'), space = (is: boolean) => is ? '1pt' : '0pt'
  let drawn = tag
  for (const [name, is] of [['top', top], ['bottom', bottom], ['left', sides.has('left')], ['right', sides.has('right')]] as const) drawn = set(drawn, `border-${name}`, is ? LINE : null)
  // the space between the paragraphs of one box is in it
  const over = above ? valueOf(tag, 'margin-top') ?? '0pt' : space(top), under = below ? valueOf(tag, 'margin-bottom') ?? '0pt' : space(bottom)
  if (above) drawn = set(drawn, 'margin-top', null)
  if (below) drawn = set(drawn, 'margin-bottom', null)
  const left = space(sides.has('left')), right = space(sides.has('right'))
  drawn = set(drawn, 'padding', left === right ? `${over} ${left} ${under}` : null)
  if (left !== right) for (const [name, value] of [['top', over], ['bottom', under], ['left', left], ['right', right]] as const) drawn = withDeclaration(drawn, `padding-${name}`, value, [...ORDER.slice(0, -1), 'padding-top', 'padding-bottom', 'padding-left'])
  const pagination = ['class', 'dir', 'style', 'lang', 'data-tabs', ...tag.attributes.map(([name]) => name).filter((name) => /^data-(?!enter|cleared|line)/.test(name))]
  return withAttribute({ ...drawn, attributes: drawn.attributes.filter(([name]) => !name.startsWith('data-enter-')) }, 'data-enter-read', 'always', pagination)
}

/** The borders added to paragraphs that have none, beside others that have none. */
function withBorders(tags: readonly Tag[], beside: readonly (string | null | undefined)[], borders: string): Tag[] | null {
  const hasNone = (tag: Tag | null) => !!tag && attributeOf(tag, 'data-enter-read') !== 'always' && !/(^|;)border-/.test(attributeOf(tag, 'style') ?? '')
  if (!/^\w+\+(,\w+\+)*$/.test(borders) || !tags.every(hasNone) || beside.some((one) => one === undefined || one !== null && !hasNone(tagOf(one)))) return null
  if (tags.some((tag) => /min\(/.test(attributeOf(tag, 'style') ?? ''))) return null
  const sides = new Set(borders.split(',').map((side) => side.slice(0, -1)))
  const indents = tags.map((tag) => `${valueOf(tag, 'margin-inline-start')} ${valueOf(tag, 'margin-inline-end')}`)
  return tags.map((tag, i) => bordered(tag, sides, i > 0 && indents[i] === indents[i - 1], i < tags.length - 1 && indents[i] === indents[i + 1]))
}

/** Spacing, line spacing, shading and borders, each where the HTML tells what it changes; the rest is the service's (a list's numbers, a direction: which letters are marked right-to-left is not told). */
function drawOthers(paragraphs: readonly DrawnParagraph[], format: FastDocViewParagraphFormat, beside: readonly (string | null | undefined)[]): string[] | null {
  const { spaceBefore, spaceAfter, line, lineRule, shading, borders, toggle, ...others } = format
  if (Object.values(others).some((value) => value !== undefined) || lineRule !== undefined && lineRule !== 'auto') return null
  let tags: Tag[] | null = []
  for (const { html } of paragraphs) {
    const tag = tagOf(html)
    if (!tag) return null
    tags.push(tag)
  }
  const each = (draw: (tag: Tag) => Tag | null) => {
    const drawn = tags?.map(draw)
    tags = drawn?.every((tag) => tag !== null) ? drawn as Tag[] : null
  }
  for (const [side, twips, property] of [['before', spaceBefore, 'margin-top'], ['after', spaceAfter, 'margin-bottom']] as const) {
    if (twips === undefined) continue
    // the first paragraph's space decides a button's (DocxParagraphFormat.Decided)
    const isTaken = toggle === (side === 'before' ? 'spaceBefore' : 'spaceAfter') && valueOf(tagOf(paragraphs[0]!.html)!, property) !== undefined
    each((tag) => spaced(tag, side, isTaken ? 0 : twips))
  }
  if (line !== undefined) each((tag) => lined(tag, line))
  if (shading !== undefined) each((tag) => shading === '' ? null : set(tag, 'background-color', themeColor(`#${shading.toUpperCase()}`)))
  // (whether a list's item is in one box with the one beside it goes by its indents without the list's: BorderGroupKeyOf)
  if (borders !== undefined && paragraphs.length > 1 && paragraphs.some((one) => one.isListed)) return null
  if (borders !== undefined && tags) tags = withBorders(tags, [beside[0], beside[2]], borders)
  return tags?.map(written) ?? null
}

/**
 * The paragraphs of a range with `format`, or null: not known here. `beside`: the HTML of the paragraph just before the first one, of the one just after
 * it (an indent goes by these two) and of the one after the last (borders); null: no paragraph there, undefined: not known.
 */
export function drawParagraphFormat(paragraphs: readonly DrawnParagraph[], format: FastDocViewParagraphFormat, beside: readonly (string | null | undefined)[]): string[] | null {
  const { alignment, indentSteps, ...others } = format
  if (paragraphs.length === 0) return null
  if (alignment === undefined && indentSteps === undefined) return drawOthers(paragraphs, format, beside)
  if (Object.values(others).some((value) => value !== undefined)) return null
  if ((alignment === undefined) === (indentSteps === undefined)) return null
  const drawn: string[] = []
  if (alignment !== undefined) {
    // back to the style's, which the HTML does not tell; a side as seen, which the caller makes logical (applyParagraphFormat's `drawnAs`)
    if (alignment === '' || alignment === 'visualLeft' || alignment === 'visualRight') return null
    for (const { html } of paragraphs) {
      const one = aligned(html, alignment)
      if (one === null) return null
      drawn.push(one)
    }
    return drawn
  }
  // a list's item changes its level
  if (!indentSteps || paragraphs.some((one) => one.isListed)) return null
  const ofFirst = beside.slice(0, 2), known = ofFirst.filter((one) => one !== undefined)
  const move = known.length === ofFirst.length ? moveOf(paragraphs[0]!, known, indentSteps) : null
  if (move === null) return null
  for (const { html } of paragraphs) {
    const one = indented(html, move, indentSteps > 0)
    if (one === null) return null
    drawn.push(one)
  }
  return drawn
}
