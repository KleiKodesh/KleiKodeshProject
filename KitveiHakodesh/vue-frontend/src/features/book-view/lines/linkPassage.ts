/**
 * The exact text a link points at (utils/appDeepLink LinkPassage): from the reader's selection to
 * positions in the lines' SOURCE text when a link is copied, and back to the text on screen when
 * one is opened.
 *
 * A link counts in the source line - the stored text, tags and nikud included - so it names the
 * same letters whatever the reader's settings hide or rewrite. The screen counts in annotation
 * offsets: the shown text without tags and diacritics (contentInAnnotationOffsetSpace). The two
 * differ where the clean-text options drop or add marks and where the censor rewrites a name, so
 * the source and shown texts are aligned letter by letter and a position is carried across.
 */
import type { LinkPassage } from '@/utils/appDeepLink'
import { strippedLineText, strippedOffsetOfPoint } from '@/utils/lineTextOffsets'
import { oneCopyPerLine, rangeInOneCopy, rowOf } from './splitLineCopies'

/** One counted position of a line's HTML: a character (with the diacritics right after it) or an entity. */
interface TextUnit { text: string; start: number; end: number }

const ENTITY = /&[^\s;<&]{1,11};/y

/** The counted positions of a line's HTML, as annotationOffsetLength counts them. */
function textUnits(html: string): TextUnit[] {
  const units: TextUnit[] = []
  let inTag = false
  let i = 0
  while (i < html.length) {
    const ch = html[i]!
    if (ch === '<') { inTag = true; i++; continue }
    if (ch === '>') { inTag = false; i++; continue }
    if (inTag) { i++; continue }
    if (ch >= '\u0591' && ch <= '\u05C7') {
      const last = units[units.length - 1]
      if (last?.end === i) last.end++
      i++
      continue
    }
    ENTITY.lastIndex = i
    const text = (ch === '&' && ENTITY.exec(html)?.[0]) || ch
    units.push({ text, start: i, end: i + text.length })
    i += text.length
  }
  return units
}

/** Matched positions of two texts, in order: [index in a, index in b]. */
type Pair = readonly [number, number]

/** Equal letters in a row that end a difference between the two texts. */
const SYNC_RUN = 4
/** How far ahead the end of a difference is looked for. Past it (dense small differences: a list of
 * one-letter references whose commas are hidden) this many letters of each text are compared as a whole. */
const MAX_GAP = 400

function align(a: readonly TextUnit[], b: readonly TextUnit[]): Pair[] {
  const pairs: Pair[] = []
  const same = (i: number, j: number) => a[i]!.text === b[j]!.text
  function runsTogether(i: number, j: number): boolean {
    for (let k = 0; k < SYNC_RUN; k++) {
      if (i + k === a.length && j + k === b.length) return true
      if (i + k >= a.length || j + k >= b.length || !same(i + k, j + k)) return false
    }
    return true
  }
  /** The nearest place after (i, j) where the texts run together again. */
  function nextSync(i: number, j: number): Pair | null {
    for (let distance = 1; distance <= MAX_GAP; distance++)
      for (let skipped = 0; skipped <= distance; skipped++) {
        const nextI = i + skipped, nextJ = j + distance - skipped
        if (nextI <= a.length && nextJ <= b.length && runsTogether(nextI, nextJ)) return [nextI, nextJ]
      }
    return null
  }
  /**
   * The letters two stretches share, skipping as few letters as possible. `openEnd`: the stretches
   * are cut from longer texts, so one of them may end before the other is used up; otherwise a
   * repeating text could skip a whole repeat for nothing.
   */
  function sharedPairs(i: number, j: number, endI: number, endJ: number, openEnd = false): Pair[] {
    const rows = endI - i, columns = endJ - j, width = columns + 1
    if (!rows || !columns) return []
    /** Letters skipped up to (r, c). */
    const skipped = new Uint16Array((rows + 1) * width)
    for (let r = 0; r <= rows; r++)
      for (let c = 0; c <= columns; c++) {
        const at = r * width + c
        if (!r || !c) skipped[at] = r + c
        else if (same(i + r - 1, j + c - 1)) skipped[at] = skipped[at - width - 1]!
        else skipped[at] = 1 + Math.min(skipped[at - width]!, skipped[at - 1]!)
      }
    let r = rows, c = columns
    if (openEnd) {
      for (let at = 1; at <= columns; at++) if (skipped[rows * width + at]! < skipped[r * width + c]!) { r = rows; c = at }
      for (let at = 1; at <= rows; at++) if (skipped[at * width + columns]! < skipped[r * width + c]!) { r = at; c = columns }
    }
    const shared: Pair[] = []
    while (r && c) {
      if (same(i + r - 1, j + c - 1)) shared.push([i + --r, j + --c])
      else if (skipped[(r - 1) * width + c]! <= skipped[r * width + c - 1]!) r--
      else c--
    }
    return shared.reverse()
  }
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (same(i, j)) { pairs.push([i++, j++]); continue }
    const sync = nextSync(i, j)
    if (sync) {
      pairs.push(...sharedPairs(i, j, sync[0], sync[1]))
      ;[i, j] = sync
      continue
    }
    // Only the first half of the stretch is taken: what lies past its end can still change the rest.
    const half = MAX_GAP / 2
    const shared = sharedPairs(i, j, Math.min(i + MAX_GAP, a.length), Math.min(j + MAX_GAP, b.length), true)
      .filter(([atI, atJ]) => atI < i + half && atJ < j + half)
    pairs.push(...shared)
    const last = shared[shared.length - 1]
    i = last ? last[0] + 1 : i + half
    j = last ? last[1] + 1 : j + half
  }
  return pairs
}

/**
 * The boundary before unit `at` (a range's start) or after unit `at - 1` (its end), carried to the
 * other text. `pairs` are [from, to]. A unit with no partner is placed by proportion inside the
 * difference it sits in, so a rewritten name taken whole is whole on the other side too.
 */
function carryBoundary(pairs: readonly Pair[], fromLength: number, toLength: number, at: number, side: 'start' | 'end'): number {
  if (side === 'end' && at <= 0) return 0
  const unit = side === 'start' ? at : at - 1
  if (unit >= fromLength) return toLength
  let low = 0, high = pairs.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (pairs[middle]![0] < unit) low = middle + 1
    else high = middle
  }
  const next = pairs[low] ?? [fromLength, toLength] as const
  if (next[0] === unit) return side === 'start' ? next[1] : next[1] + 1
  const previous = pairs[low - 1] ?? [-1, -1] as const
  const fromGap = next[0] - previous[0] - 1, toGap = next[1] - previous[1] - 1
  const into = unit - previous[0] - 1
  return previous[1] + 1 + (side === 'start' ? Math.floor((into * toGap) / fromGap) : Math.ceil(((into + 1) * toGap) / fromGap))
}

/** A position on screen (an annotation offset into `shown`) as a character position in the source line. */
export function sourcePosition(source: string, shown: string, offset: number, side: 'start' | 'end'): number {
  const sourceUnits = textUnits(source), shownUnits = textUnits(shown)
  const pairs = align(shownUnits, sourceUnits)
  const at = carryBoundary(pairs, shownUnits.length, sourceUnits.length, offset, side)
  if (side === 'end') return at > 0 ? sourceUnits[at - 1]!.end : 0
  return sourceUnits[at]?.start ?? source.length
}

/** Source positions [from, to) as the annotation offsets of the same text on screen. */
export function shownRange(source: string, shown: string, from: number, to: number): { start: number; end: number } {
  const sourceUnits = textUnits(source), shownUnits = textUnits(shown)
  const pairs = align(sourceUnits, shownUnits)
  const unitsBefore = (position: number) => {
    const at = sourceUnits.findIndex((unit) => unit.start >= position)
    return at < 0 ? sourceUnits.length : at
  }
  return {
    start: carryBoundary(pairs, sourceUnits.length, shownUnits.length, unitsBefore(from), 'start'),
    end: carryBoundary(pairs, sourceUnits.length, shownUnits.length, unitsBefore(to), 'end'),
  }
}

/** The part of a line a passage covers, in source positions; null for a line outside it. */
export function passagePartOnLine(passage: LinkPassage, lineIndex: number): { from: number; to: number } | null {
  if (lineIndex < passage.index || lineIndex > passage.endIndex) return null
  return {
    from: lineIndex === passage.index ? passage.from : 0,
    to: lineIndex === passage.endIndex ? passage.to : Infinity,
  }
}

export const LINK_PASSAGE_CLASS = 'link-passage'
/** Matches the `link-passage-flash` animation in readingColumn.css. */
export const FLASH_DURATION_MS = 3600

const landedPassages = new WeakSet<LinkPassage>()

/**
 * True the first time it is asked for a passage: the link lands and lights its text once. The page
 * keeps the passage, and its text pane is built again when side commentary opens or the reader
 * switches between lines and pages, which must not move them back to it.
 */
export function claimPassageLanding(passage: LinkPassage): boolean {
  if (landedPassages.has(passage)) return false
  landedPassages.add(passage)
  return true
}

/**
 * Lights the passage in a reading pane briefly, as a link to a line flashes its line. Through an
 * attribute on the pane the CSS reads, so no line is rendered again. Returns what ends it early.
 */
export function flashPassage(pane: HTMLElement): () => void {
  pane.setAttribute('data-link-passage-flash', '')
  const end = () => pane.removeAttribute('data-link-passage-flash')
  const timer = setTimeout(end, FLASH_DURATION_MS)
  return () => { clearTimeout(timer); end() }
}

/**
 * Marks annotation offsets [start, end) of a rendered line. One element per run of text between
 * tags, so it never crosses a tag of the text (which would close that tag early). A <span>, not a
 * <mark>: it goes along in copied HTML, where Word would paste a <mark> highlighted.
 */
export function markPassage(html: string, start: number, end: number): string {
  const units = textUnits(html).slice(start, end)
  let out = ''
  let copied = 0
  for (let i = 0; i < units.length;) {
    let last = i
    while (last + 1 < units.length && units[last + 1]!.start === units[last]!.end) last++
    const from = units[i]!.start, to = units[last]!.end
    out += `${html.slice(copied, from)}<span class="${LINK_PASSAGE_CLASS}">${html.slice(from, to)}</span>`
    copied = to
    i = last + 1
  }
  return out + html.slice(copied)
}

/** One end of a selection: the row it is in and the annotation offset inside that row's line. */
export interface SelectionEnd { rowIndex: number; offset: number }

/**
 * Where the selection's text starts and ends. The two end rows are always drawn (they are pinned,
 * see useVirtualizedTextSelection), so this reads the DOM only. An end that holds no text - a
 * triple click ends at the start of the next line - moves to the line beside it.
 */
export function selectionTextEnds(container: HTMLElement, selection: Selection | null): { start: SelectionEnd; end: SelectionEnd } | null {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const live = selection.getRangeAt(0)
  if (!container.contains(live.commonAncestorContainer)) return null
  const range = rangeInOneCopy(live)
  const drawn = Array.from(container.querySelectorAll<HTMLElement>('.line')).filter((line) => range.intersectsNode(line))
  const lines = oneCopyPerLine(drawn, range)
    .map((element) => ({ element, rowIndex: Number(rowOf(element)?.dataset.index ?? -1), length: strippedLineText(element).length }))
    .filter((line) => line.rowIndex >= 0)
  let first = 0, last = lines.length - 1
  if (last < 0) return null
  let start = strippedOffsetOfPoint(lines[first]!.element, range.startContainer, range.startOffset)
  let end = strippedOffsetOfPoint(lines[last]!.element, range.endContainer, range.endOffset)
  while (first < last && start >= lines[first]!.length && lines[first + 1]!.rowIndex === lines[first]!.rowIndex + 1) { first++; start = 0 }
  while (last > first && end <= 0 && lines[last - 1]!.rowIndex === lines[last]!.rowIndex - 1) { last--; end = lines[last]!.length }
  if (first === last && start >= end) return null
  return { start: { rowIndex: lines[first]!.rowIndex, offset: start }, end: { rowIndex: lines[last]!.rowIndex, offset: end } }
}
