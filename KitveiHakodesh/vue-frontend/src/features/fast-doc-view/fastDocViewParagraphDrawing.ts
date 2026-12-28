import type { FastDocViewParagraphFormat } from '@/webview-host/notebooksApi'

/**
 * Alignment and Increase / Decrease Indent drawn by the page itself at the key, as fastDocViewFormatDrawing.ts draws the character formats and for the same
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

/**
 * The paragraphs of a range with `format`, or null: not known here. `beside`: the HTML of the paragraph just before the first one and of the one just after
 * it (null: no paragraph there); undefined where it is not known, which only an indent asks.
 */
export function drawParagraphFormat(paragraphs: readonly DrawnParagraph[], format: FastDocViewParagraphFormat, beside: readonly (string | null | undefined)[]): string[] | null {
  const { alignment, indentSteps, ...others } = format
  if (Object.values(others).some((value) => value !== undefined) || paragraphs.length === 0) return null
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
  const known = beside.filter((one) => one !== undefined)
  const move = known.length === beside.length ? moveOf(paragraphs[0]!, known, indentSteps) : null
  if (move === null) return null
  for (const { html } of paragraphs) {
    const one = indented(html, move, indentSteps > 0)
    if (one === null) return null
    drawn.push(one)
  }
  return drawn
}
