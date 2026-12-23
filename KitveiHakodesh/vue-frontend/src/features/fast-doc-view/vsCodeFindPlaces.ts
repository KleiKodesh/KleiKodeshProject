/**
 * Places, lines and matches of VS Code's find over a windowed document (pure; useVsCodeFind drives it). A place is a block and a
 * text offset. A LINE is a paragraph: a block's text, or in a table each cell paragraph (\r ends a paragraph, \x07 a cell).
 */
import { matchesIn, Searcher, type VsCodeSearch } from './vsCodeFind'

export interface FindPlace { block: number; offset: number }
export interface FindRange { start: FindPlace; end: FindPlace }
export interface FindMatch extends FindRange { groups: string[] | null }
/** One change of the text, as the service takes it (replaceEach). */
export interface FindChange extends FindRange { text: string }

/** A block's text and its note marks ([start, end, ...]); text null: nothing to find or replace there (a break, a chart). */
export interface FindBlock { text: string | null; marks: readonly number[] | null }

export const comparePlaces = (a: FindPlace, b: FindPlace) => a.block - b.block || a.offset - b.offset
export const samePlace = (a: FindPlace, b: FindPlace) => a.block === b.block && a.offset === b.offset
export const sameRange = (a: FindRange, b: FindRange) => samePlace(a.start, b.start) && samePlace(a.end, b.end)
export const isEmptyRange = (range: FindRange) => samePlace(range.start, range.end)

/** The text holds a table's line ends. */
export const isTableText = (text: string) => /[\r\x07]/.test(text)
/** The line ends of a table's text as \n (one character each: the offsets stay). */
export const linesText = (text: string) => text.replace(/[\r\x07]/g, '\n')

/** The bounds of the line holding `offset`. */
export function lineBounds(text: string, offset: number): { start: number; end: number } {
  const lines = linesText(text)
  const at = Math.min(offset, lines.length)
  const end = lines.indexOf('\n', at)
  return { start: at === 0 ? 0 : lines.lastIndexOf('\n', at - 1) + 1, end: end < 0 ? lines.length : end }
}

/**
 * A match that runs across a note's mark is passed over: its replace would take the note away unseen (a numbered mark strictly
 * inside it, or a part of a custom mark). The service's DocxParagraphFind.SpansMark.
 */
export function spansMark(marks: readonly number[] | null, start: number, end: number): boolean {
  if (!marks) return false
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const from = marks[i]!
    const to = marks[i + 1]!
    if (from === to ? from > start && from < end : start < to && end > from && !(start <= from && end >= to)) return true
  }
  return false
}

/** A block's text as it is searched: its line ends as \n and, unless the query names one, without its soft hyphens; and the places in it (DocxTextFind.Matches). */
function searchedText(search: VsCodeSearch, content: FindBlock) {
  const whole = linesText(content.text!)
  if (search.namesSoftHyphen || !whole.includes('\u00ad')) {
    const same = (place: number) => place
    return { text: whole, raw: content.text!, marks: content.marks, cleanPlace: same, range: (start: number, length: number) => ({ start, end: start + length }) }
  }
  const places: number[] = []
  let text = '', raw = ''
  for (let i = 0; i < whole.length; i++) {
    if (whole[i] === '\u00ad') continue
    places.push(i)
    text += whole[i]
    raw += content.text![i]
  }
  const cleanPlace = (place: number) => {
    let passed = 0
    for (let at = whole.indexOf('\u00ad'); at >= 0 && at < place; at = whole.indexOf('\u00ad', at + 1)) passed++
    return Math.min(place, whole.length) - passed
  }
  return {
    text, raw, marks: content.marks?.map(cleanPlace) ?? null, cleanPlace,
    range: (start: number, length: number) => {
      const from = places[start] ?? whole.length
      return { start: from, end: length === 0 ? from : places[start + length - 1]! + 1 }
    },
  }
}
/** The line [start, end) of a block's text is a whole paragraph (a cell's too) with nothing in it. */
const isEmptyParagraph = (raw: string, start: number, end: number) =>
  start === end && (start === 0 || /[\r\x07]/.test(raw[start - 1]!)) && (end === raw.length || /[\r\x07]/.test(raw[end]!))

/** The matches in one block between two offsets (both at line ends, or inside one line), line by line. */
export function matchesInBlock(search: VsCodeSearch, block: number, content: FindBlock, from: number, to: number, withGroups: boolean, limit: number): FindMatch[] {
  const found: FindMatch[] = []
  if (content.text === null) return found
  const searched = searchedText(search, content)
  const first = searched.cleanPlace(from)
  const text = searched.text.slice(first, searched.cleanPlace(to))
  for (let at = 0; at <= text.length && found.length < limit;) {
    const next = text.indexOf('\n', at)
    const end = next < 0 ? text.length : next
    if (search.matchesEmptyParagraph || !isEmptyParagraph(searched.raw, first + at, first + end))
      for (const match of matchesIn(search, text.slice(at, end), withGroups)) {
        if (found.length >= limit) break
        const start = first + at + match.start
        const range = searched.range(start, match.length)
        if (!spansMark(searched.marks, start, start + match.length))
          found.push({ start: { block, offset: range.start }, end: { block, offset: range.end }, groups: match.groups })
      }
    at = end + 1
  }
  return found
}

/**
 * findNextMatch within one block from `offset`: the rest of its line first, then the lines after. Matched on whole lines (what stands
 * before, and past `to`, is seen by ^, $ and \b); a match that goes on past `to` ends it, as a match outside the scope does in VS Code.
 */
export function nextInBlock(search: VsCodeSearch, block: number, content: FindBlock, offset: number, to: number): FindMatch | null {
  if (content.text === null) return null
  const searched = searchedText(search, content)
  const { text } = searched
  const place = searched.cleanPlace(offset)
  const last = Math.min(searched.cleanPlace(to), text.length)
  let lineStart = lineBounds(text, place).start
  let from = Math.max(0, place - lineStart)
  while (lineStart <= last) {
    const next = text.indexOf('\n', lineStart)
    const end = next < 0 ? text.length : next
    const line = text.slice(lineStart, end)
    const searcher = new Searcher(search)
    searcher.reset(from)
    const isSearched = search.matchesEmptyParagraph || !isEmptyParagraph(searched.raw, lineStart, end)
    for (let match = isSearched ? searcher.next(line) : null; match; match = searcher.next(line)) {
      const start = lineStart + match.index
      if (start + match[0].length > last) return null
      if (spansMark(searched.marks, start, start + match[0].length)) continue
      const range = searched.range(start, match[0].length)
      return { start: { block, offset: range.start }, end: { block, offset: range.end }, groups: [...match] }
    }
    lineStart = end + 1
    from = 0
  }
  return null
}

/** Blocks joined into the one text a multi-line expression is matched on (textModelSearch.ts _doFindMatchesMultiline). */
export class JoinedBlocks {
  private readonly parts: string[] = []
  private readonly starts: number[] = []
  private readonly marks: (readonly number[] | null)[] = []
  private readonly kinds: ('text' | 'table' | 'none')[] = []
  /** A table's own text, its line ends told apart (by its index). */
  private readonly tables = new Map<number, string>()
  private length = 0
  private joined: string | null = null
  /** `from`: the text offset in the first block where the joined text starts. */
  constructor(private readonly firstBlock: number, private readonly from = 0) {}

  /** The next block, up to its offset `to`. */
  add(content: FindBlock, to = Infinity): void {
    const isFirst = this.starts.length === 0
    if (!isFirst) this.length++      // the line end before it
    this.starts.push(this.length)
    this.marks.push(content.marks)
    this.kinds.push(content.text === null ? 'none' : isTableText(content.text) ? 'table' : 'text')
    if (this.kinds.at(-1) === 'table') this.tables.set(this.kinds.length - 1, content.text!)
    const part = linesText(content.text ?? '').slice(isFirst ? this.from : 0, to)
    this.parts.push(part)
    this.length += part.length
  }

  private get text() { return (this.joined ??= this.parts.join('\n')) }

  private indexAt(position: number): number {
    let low = 0
    let high = this.starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (this.starts[middle]! <= position) low = middle
      else high = middle - 1
    }
    return low
  }

  /** The places of a match, or null for one no replace can make: paragraphs joined with a table, or with what is no text. */
  private rangeOf(start: number, length: number): FindRange | null {
    const first = this.indexAt(start)
    const last = this.indexAt(start + length)
    const offsetIn = (index: number, position: number) => position - this.starts[index]! + (index === 0 ? this.from : 0)
    const startOffset = offsetIn(first, start)
    const endOffset = offsetIn(last, start + length)
    for (let i = first; i <= last; i++) {
      if (this.kinds[i] === 'none' || (first !== last && this.kinds[i] === 'table')) return null
      if (spansMark(this.marks[i]!, i === first ? startOffset : -1, i === last ? endOffset : Infinity)) return null
    }
    return { start: { block: this.firstBlock + first, offset: startOffset }, end: { block: this.firstBlock + last, offset: endOffset } }
  }

  /** The line end at `position` is a paragraph's own line break, not the end of a paragraph or a cell. */
  private isBreakAt(position: number): boolean {
    const index = this.indexAt(position)
    const offset = position - this.starts[index]!
    if (offset >= this.parts[index]!.length) return false      // between two blocks
    const table = this.tables.get(index)
    return table === undefined || table[offset + (index === 0 ? this.from : 0)] === '\n'
  }

  /**
   * The match and its groups, for the replace text: a paragraph's own line break is put back as one (U+2028, which the service
   * writes as a break; \n makes a new paragraph).
   */
  private groupsOf(search: VsCodeSearch, match: RegExpExecArray): string[] {
    if (!match[0].includes('\n')) return [...match]
    // matched once more for the groups' places
    const regex = new RegExp(search.regex.source, search.regex.flags + 'd')
    regex.lastIndex = match.index
    const places = (regex.exec(this.text) as (RegExpExecArray & { indices?: ([number, number] | undefined)[] }) | null)?.indices
    // a group that took no part is undefined
    return [...match].map((group: string | undefined, i) => {
      const at = places?.[i]?.[0]
      return (at === undefined ? group : group?.replace(/\n/g, (_, offset: number) => (this.isBreakAt(at + offset) ? '\u2028' : '\n'))) as string
    })
  }

  matches(search: VsCodeSearch, withGroups: boolean, limit: number): FindMatch[] {
    const found: FindMatch[] = []
    const searcher = new Searcher(search)
    searcher.reset(0)
    while (found.length < limit) {
      const match = searcher.next(this.text)
      if (!match) break
      const range = this.rangeOf(match.index, match[0].length)
      if (range) found.push({ ...range, groups: withGroups ? this.groupsOf(search, match) : null })
    }
    return found
  }

  /** The first match from `offset` of the first block on. */
  next(search: VsCodeSearch, offset: number): FindMatch | null {
    const searcher = new Searcher(search)
    searcher.reset(Math.max(0, offset - this.from))
    for (let match = searcher.next(this.text); match; match = searcher.next(this.text)) {
      const range = this.rangeOf(match.index, match[0].length)
      if (range) return { ...range, groups: this.groupsOf(search, match) }
    }
    return null
  }
}

/** The found matches in order, four numbers each (never an object per match). */
export class FoundPlaces {
  static readonly EMPTY = new FoundPlaces(new Int32Array(0))
  private constructor(private readonly numbers: Int32Array) {}
  static of(matches: readonly FindRange[]): FoundPlaces {
    const numbers = new Int32Array(matches.length * 4)
    matches.forEach(({ start, end }, i) => numbers.set([start.block, start.offset, end.block, end.offset], i * 4))
    return new FoundPlaces(numbers)
  }

  get count() { return this.numbers.length / 4 }
  all(): FindMatch[] { return Array.from({ length: this.count }, (_, index) => ({ ...this.at(index)!, groups: null })) }
  at(index: number): FindRange | null {
    if (index < 0 || index >= this.count) return null
    const at = index * 4
    return { start: { block: this.numbers[at]!, offset: this.numbers[at + 1]! }, end: { block: this.numbers[at + 2]!, offset: this.numbers[at + 3]! } }
  }
  /** The first index whose start (`edge` 0) or end (2) is at or after `place`: matches stand in order and never overlap, both ascend. */
  private firstFrom(place: FindPlace, edge: 0 | 2): number {
    let low = 0
    let high = this.count
    while (low < high) {
      const middle = (low + high) >> 1
      const block = this.numbers[middle * 4 + edge]!
      const offset = this.numbers[middle * 4 + edge + 1]!
      if (block < place.block || (block === place.block && offset < place.offset)) low = middle + 1
      else high = middle
    }
    return low
  }
  /**
   * The matches that start in `block`, or null when the list may not hold all of them: it ends (at the limit) before the next block. The
   * list holds the first matches in order, so a block before the last listed match's own is whole in it.
   */
  inBlock(block: number): FindRange[] | null {
    if (this.count === 0 || this.numbers[(this.count - 1) * 4]! <= block) return null
    const matches: FindRange[] = []
    for (let index = this.firstFrom({ block, offset: 0 }, 0); index < this.count && this.numbers[index * 4] === block; index++) matches.push(this.at(index)!)
    return matches
  }
  /** How many start before `place`. */
  countBefore(place: FindPlace) { return this.firstFrom(place, 0) }
  /** findDecorations.ts matchAfterPosition: the first that starts at or after `place`, else the first. */
  after(place: FindPlace): FindRange | null {
    const index = this.firstFrom(place, 0)
    return this.at(index === this.count ? 0 : index)
  }
  /** findDecorations.ts matchBeforePosition: the last that ends at or before `place`, else the last. */
  before(place: FindPlace): FindRange | null {
    let index = this.firstFrom(place, 2)
    while (index < this.count && samePlace(this.at(index)!.end, place)) index++
    return this.at(index === 0 ? this.count - 1 : index - 1)
  }
  /** The index of the match that is exactly `range`, or -1. */
  indexOf(range: FindRange): number {
    for (let index = this.firstFrom(range.start, 0); index < this.count && samePlace(this.at(index)!.start, range.start); index++)
      if (samePlace(this.at(index)!.end, range.end)) return index
    return -1
  }
  /** getCurrentMatchesPosition: the index of the first match in or touching `range`, or -1. */
  touching(range: FindRange): number {
    const index = this.firstFrom(range.start, 2)
    return index < this.count && comparePlaces(this.at(index)!.start, range.end) <= 0 ? index : -1
  }
  /** The matches touching `block`: [from, to) indexes. */
  indexesIn(block: number): [number, number] {
    return [this.firstFrom({ block, offset: 0 }, 2), this.firstFrom({ block: block + 1, offset: 0 }, 0)]
  }
  /** Each hit block with its count of matches starting there, for the side bar's rows. */
  rowCounts(): { rows: number[]; counts: number[] } {
    const rows: number[] = []
    const counts: number[] = []
    for (let i = 0; i < this.count; i++) {
      const block = this.numbers[i * 4]!
      if (rows[rows.length - 1] === block) counts[counts.length - 1]!++
      else { rows.push(block); counts.push(1) }
    }
    return { rows, counts }
  }
}

/**
 * Where `place` is once `changes` (in order, none overlapping) are made; inside a change: after its text. `isTable`: a line
 * end put in that block leaves it one block.
 */
export function placeAfterChanges(place: FindPlace, changes: readonly FindChange[], isTable: (block: number) => boolean = () => false): FindPlace {
  // the end of the last change passed: where it was, and where it is now
  let old: FindPlace | null = null
  let now: FindPlace = place
  const moved = (from: FindPlace): FindPlace =>
    !old ? from : from.block === old.block ? { block: now.block, offset: now.offset + from.offset - old.offset }
    : { block: from.block + now.block - old.block, offset: from.offset }
  for (const change of changes) {
    const order = comparePlaces(change.start, place)
    if (order > 0 || (order === 0 && !isEmptyRange(change))) break
    const start = moved(change.start)
    const lines = change.text.split(/\r\n|\r|\n/)
    const end = lines.length === 1 || isTable(change.start.block) ? { block: start.block, offset: start.offset + change.text.length }
      : { block: start.block + lines.length - 1, offset: lines[lines.length - 1]!.length }
    old = change.end
    now = end
    if (comparePlaces(place, change.end) < 0) return end
  }
  return moved(place)
}

/** A scope edge after its block's text went from `before` to `after` (a decoration that does not grow at its edges). */
export function edgeAfterTyping(edge: number, isEnd: boolean, before: string, after: string): number {
  if (before === after) return edge
  let same = 0
  while (same < before.length && same < after.length && before[same] === after[same]) same++
  let tail = 0
  while (tail < before.length - same && tail < after.length - same && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  const changedEnd = before.length - tail
  if (edge < same || (isEnd && edge === same && changedEnd === same)) return edge
  if (edge >= changedEnd) return edge + after.length - before.length
  return isEnd ? after.length - tail : same
}
