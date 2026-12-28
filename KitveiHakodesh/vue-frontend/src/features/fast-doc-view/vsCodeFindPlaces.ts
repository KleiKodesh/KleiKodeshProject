/**
 * Places, lines and matches of VS Code's find over a windowed document (pure; useVsCodeFind drives it). A place is a block and a
 * text offset. A LINE is a paragraph: a block's text, or in a table each cell paragraph (\r ends a paragraph, \x07 a cell).
 */
import { matchesIn, Searcher, type VsCodeSearch } from './vsCodeFind'

/** `isCell`, of a selection's start: it is one cell of a table, selected as a cell. */
export interface FindPlace { block: number; offset: number; isCell?: true }
export interface FindRange { start: FindPlace; end: FindPlace }
export interface FindMatch extends FindRange { groups: string[] | null }
/** One change of the text, as the service takes it (replaceEach). */
export interface FindChange extends FindRange { text: string }

/** A block's text and its note marks ([start, end, ...]); text null: nothing to find or replace there (a break, a chart). */
export interface FindBlock { text: string | null; marks: readonly number[] | null }
/** In a block's marks, the end of a field that is one character of the text, and of a page or column break: one line end there, which no match takes (DocxParagraphFind.FieldMark, BreakMark). */
const FIELD = -1, BREAK = -2
/** What stands at a block's ends, as the service tells it (DocxFindEdges, added up). */
export const EDGES = { none: 0, start: 1, end: 2, paragraph: 3, markup: 4, marks: 8 }
/** A block to join with those beside it. */
export interface JoinedBlock extends FindBlock { edges: number }

export const comparePlaces = (a: FindPlace, b: FindPlace) => a.block - b.block || a.offset - b.offset
export const samePlace = (a: FindPlace, b: FindPlace) => a.block === b.block && a.offset === b.offset
export const sameRange = (a: FindRange, b: FindRange) => samePlace(a.start, b.start) && samePlace(a.end, b.end)
export const isEmptyRange = (range: FindRange) => samePlace(range.start, range.end)

/** The text holds a table's line ends. */
export const isTableText = (text: string) => /[\r\x07]/.test(text)
/** The line ends of a table's text as \n (one character each: the offsets stay). */
export const linesText = (text: string) => text.replace(/[\r\x07]/g, '\n')

/**
 * The cells a find stays in (LibreOffice swcrsr.cxx SwTableCursor::MakeBoxSels: each selected cell is a region of its own): the table's text goes from cell to cell, and which stretch of it the
 * selection's two ends stand in is kept, a number that no typing and no replace changes. `places`: start and end of each stretch that is in a selected cell, as the service tells it.
 */
export interface FindCells { from: number; to: number; isCell: boolean; places: readonly number[] }
const CELL_END = '\x07'
const cellEnds = (text: string, until = text.length) => { let count = 0; for (let at = text.indexOf(CELL_END); at >= 0 && at < until; at = text.indexOf(CELL_END, at + 1)) count++; return count }
/** The stretch of a table's text a place is in, and where one is. */
export const stretchAt = (text: string, offset: number) => cellEnds(text, offset)
export function stretchPlaces(text: string, stretch: number): [start: number, end: number] {
  let start = 0
  for (let left = stretch; left > 0; left--) {
    const end = text.indexOf(CELL_END, start)
    if (end < 0) break
    start = end + 1
  }
  const end = text.indexOf(CELL_END, start)
  return [start, end < 0 ? text.length : end]
}
/** The two places that tell the service which cells. */
export const placesOfCells = (text: string, { from, to }: FindCells): [number, number] => [stretchPlaces(text, from)[0], stretchPlaces(text, to)[1]]
/** Where each of `few` stands among `many`, in order, taken as early as can be; null: they are not all there. */
function placesAmong(few: readonly string[], many: readonly string[]): number[] | null {
  const places: number[] = []
  for (let at = 0; places.length < few.length; at++) {
    if (at === many.length) return null
    if (many[at] === few[places.length]) places.push(at)
  }
  return places
}
/**
 * The two ends once the table got or lost cells, by an edit, an undo or in another window; null: none of them is left. A row or a column that comes is empty and the other cells keep their texts, and
 * the same backwards for one that goes, so the texts tell which cell is which; where two of the same text could be either, the ends take in both. With another edit in the same step (two undos,
 * one right after the other) the texts are compared (`pairedCells`). (VS Code's scope is a decoration, moved by the edits themselves; the page is told no more than that the table changed.)
 */
export function movedCells(cells: Omit<FindCells, 'places'>, before: string, after: string): Omit<FindCells, 'places'> | null {
  const { from, to, isCell } = cells, old = before.split(CELL_END), now = after.split(CELL_END), more = now.length - old.length
  if (more === 0) return cells
  const [few, many] = more > 0 ? [old, now] : [now, old]
  const first = placesAmong(few, many), backwards = first && placesAmong([...few].reverse(), [...many].reverse())
  if (first && backwards) {
    const last = backwards.reverse().map((place) => many.length - 1 - place)
    const start = more > 0 ? first[from]! : last.findIndex((place) => place >= from), end = more > 0 ? last[to]! : first.filter((place) => place <= to).length - 1
    return start < 0 || end < start ? null : { from: start, to: isCell ? start : end, isCell }
  }
  const moved = pairedCells(old, now)
  return { from: moved(from), to: moved(to), isCell }
}
/** At most so many pairs of cells are compared, a few hundredths of a second; past that only the unchanged cells at the table's start and end tell where a cell went. */
const MOST_CELL_PAIRS = 1_000_000
/** Which cell of `now` a cell of `old` is: the longest row of cells with the same texts in both, and between two of those the cells in their order. */
function pairedCells(old: readonly string[], now: readonly string[]): (cell: number) => number {
  let start = 0, end = 0
  while (start < old.length && start < now.length && old[start] === now[start]) start++
  while (end < old.length - start && end < now.length - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++
  const rows = old.length - start - end, columns = now.length - start - end, width = columns + 1
  // [cell of old, cell of now] of each pair, the first cell after all that changed the last of them
  const pairs: [number, number][] = [[start - 1, start - 1]]
  if (rows * columns <= MOST_CELL_PAIRS) {
    const longest = new Uint32Array((rows + 1) * width)
    for (let i = rows - 1; i >= 0; i--) for (let j = columns - 1; j >= 0; j--)
      longest[i * width + j] = old[start + i] === now[start + j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!)
    for (let i = 0, j = 0; i < rows && j < columns;) {
      if (old[start + i] === now[start + j]) pairs.push([start + i++, start + j++])
      else if (longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!) i++
      else j++
    }
  }
  pairs.push([old.length - end, now.length - end])
  return (cell) => {
    if (cell >= old.length - end) return cell + now.length - old.length
    const after = pairs.findIndex(([was]) => was > cell), [was, is] = pairs[after - 1]!, next = pairs[after]![1]
    // (none stands between the two pairs any more: the cell after it)
    return Math.min(is + cell - was, next > is + 1 ? next - 1 : next, now.length - 1)
  }
}
/** How many of the cells' stretches begin at `offset` or before it. */
function begunBefore({ places }: FindCells, offset: number): number {
  let low = 0, high = places.length / 2
  while (low < high) {
    const middle = (low + high) >> 1
    if (places[2 * middle]! <= offset) low = middle + 1
    else high = middle
  }
  return low
}
/** Whether a match is in the cells. */
export function isInCells(cells: FindCells, { start, end }: FindRange): boolean {
  const begun = begunBefore(cells, start.offset)
  return begun > 0 && end.offset <= cells.places[2 * begun - 1]!
}
/** Where the next of the cells' stretches begins after `offset`; undefined: none. */
export const nextCell = (cells: FindCells, offset: number): number | undefined => cells.places[2 * begunBefore(cells, offset)]

/** The bounds of the line holding `offset`. */
export function lineBounds(text: string, offset: number): { start: number; end: number } {
  const lines = linesText(text)
  const at = Math.min(offset, lines.length)
  const end = lines.indexOf('\n', at)
  return { start: at === 0 ? 0 : lines.lastIndexOf('\n', at - 1) + 1, end: end < 0 ? lines.length : end }
}

/**
 * A match that takes a part of a note's own mark (a custom one is text here) is passed over: its replace would leave the rest. Over a
 * numbered mark a match runs on, and its replace takes the note with it (searchedText). One that takes a page or column break is passed over
 * too: LibreOffice's \n finds line breaks alone, as Word's ^l. The service's DocxParagraphFind.SpansMark.
 */
export function spansMark(marks: readonly number[] | null, start: number, end: number): boolean {
  if (!marks) return false
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const from = marks[i]!
    const to = marks[i + 1]!
    if (to === BREAK ? from >= start && from < end : from === to ? from > start && from < end : start < to && end > from && !(start <= from && end >= to)) return true
  }
  return false
}

/** A numbered note's mark, or a field that is one character of the text, in the searched text: one character no letter matches, as in LibreOffice's (findtxt.cxx lcl_CleanStr leaves a note's in, 0x7F for a field). No document holds it. */
const MARK = '\x01'
/** What a match took, without the marks and fields it runs over: they go with it. */
const withoutMarks = (text: string) => (text?.includes(MARK) ? text.split(MARK).join('') : text)

/**
 * A block's text as it is searched (DocxTextFind.Matches does the same): its line ends as \n, a numbered note's mark and a field each a character in it, and
 * its soft hyphens out unless the query names one; and the places in it.
 */
function searchedText(search: VsCodeSearch, content: FindBlock) {
  const whole = linesText(content.text!)
  const numbered: number[] = [], custom: number[] = [], fields = new Set<number>()
  for (let i = 0; content.marks && i + 1 < content.marks.length; i += 2) {
    const from = content.marks[i]!, to = content.marks[i + 1]!
    if (to === FIELD) fields.add(from)
    else if (from === to) numbered.push(from)
    else custom.push(from, to)
  }
  const dropsHyphens = !search.namesSoftHyphen && whole.includes('\u00ad')
  if (!dropsHyphens && numbered.length === 0 && fields.size === 0) {
    const same = (place: number) => place
    return { text: whole, raw: content.text!, marks: content.marks, startIn: same, endIn: same, range: (start: number, length: number) => ({ start, end: start + length }) }
  }
  /** Where each character stands in the block's text; `ends`: where it ends there. */
  const places: number[] = [], ends: number[] = []
  let text = '', raw = '', mark = 0
  for (let i = 0; i <= whole.length; i++) {
    for (; numbered[mark] === i; mark++) {
      places.push(i)
      ends.push(i)
      text += MARK
      raw += MARK
    }
    if (i === whole.length || (dropsHyphens && whole[i] === '\u00ad')) continue
    places.push(i)
    ends.push(i + 1)
    text += fields.has(i) ? MARK : whole[i]
    raw += fields.has(i) ? MARK : content.text![i]
  }
  /** The first searched character that ends after `place`, or (`takesMarks`) a mark at it too. */
  const firstAt = (place: number, takesMarks: boolean) => {
    let low = 0, high = places.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (places[middle]! < place || (!takesMarks && places[middle]! === place && ends[middle] === place)) low = middle + 1
      else high = middle
    }
    return low
  }
  // a search from the start of a line takes the marks there; from inside one, a mark at the place is behind it, as the match that ended there
  const startIn = (place: number) => firstAt(place, place === 0 || whole[place - 1] === '\n')
  const endIn = (place: number) => (place >= whole.length ? text.length : firstAt(place, true))
  return {
    text, raw, marks: custom.length > 0 ? custom.map((place) => (place < 0 ? place : firstAt(place, false))) : null, startIn, endIn,
    range: (start: number, length: number) => {
      const from = places[start] ?? whole.length
      return { start: from, end: length === 0 ? from : ends[start + length - 1]! }
    },
  }
}
/** A match that is none here: of a note's mark alone (it has no text to select), or the empty one just found again on a mark's other side. */
const isNone = (range: { start: number; end: number }, length: number, last: { start: number; end: number } | null) =>
  range.start === range.end && (length > 0 || (!!last && last.start === range.start && last.end === range.end))

/** The line [start, end) of a block's text is a whole paragraph (a cell's too) with nothing in it. */
const isEmptyParagraph = (raw: string, start: number, end: number) =>
  start === end && (start === 0 || /[\r\x07]/.test(raw[start - 1]!)) && (end === raw.length || /[\r\x07]/.test(raw[end]!))

/** The matches in one block between two offsets (both at line ends, or inside one line), line by line. */
export function matchesInBlock(search: VsCodeSearch, block: number, content: FindBlock, from: number, to: number, withGroups: boolean, limit: number): FindMatch[] {
  const found: FindMatch[] = []
  if (content.text === null) return found
  const searched = searchedText(search, content)
  const first = searched.startIn(from)
  const text = searched.text.slice(first, searched.endIn(to))
  let last: { start: number; end: number } | null = null
  for (let at = 0; at <= text.length && found.length < limit;) {
    const next = text.indexOf('\n', at)
    const end = next < 0 ? text.length : next
    if (search.matchesEmptyParagraph || !isEmptyParagraph(searched.raw, first + at, first + end))
      for (const match of matchesIn(search, text.slice(at, end), withGroups)) {
        if (found.length >= limit) break
        const start = first + at + match.start
        const range = searched.range(start, match.length)
        if (isNone(range, match.length, last) || spansMark(searched.marks, start, start + match.length)) continue
        last = range
        found.push({ start: { block, offset: range.start }, end: { block, offset: range.end }, groups: match.groups?.map(withoutMarks) ?? null })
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
  const place = searched.startIn(offset)
  const last = Math.min(searched.endIn(to), text.length)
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
      if (isNone(range, match[0].length, null)) continue
      return { start: { block, offset: range.start }, end: { block, offset: range.end }, groups: [...match].map(withoutMarks) }
    }
    lineStart = end + 1
    from = 0
  }
  return null
}

/**
 * Blocks joined into the text a multi-line expression is matched on (textModelSearch.ts _doFindMatchesMultiline): several texts, each matched by itself, where paragraphs are no neighbours (a cell's end, a
 * table before or after, a block without a text; LibreOffice findtxt.cxx DoSearch, and Word). The service's DocxJoinedText.
 */
export class JoinedBlocks {
  private readonly parts: string[] = []
  private readonly lengths: number[] = []
  private readonly starts: number[] = []
  private readonly searched: ReturnType<typeof searchedText>[] = []
  private readonly blocks: JoinedBlock[] = []
  /** Where one of its texts ends and the next begins after one character. */
  private readonly cuts: number[] = []
  /** The blocks before the next one that are only markup: they stand where its text begins. */
  private markup = 0
  private hasText = false
  private goesOn = false
  private length = 0
  private joined: string | null = null
  /** Where the joined text starts in the first block's searched text. */
  private from = 0
  /** `fromOffset`: the text offset in the first block where the joined text starts. */
  constructor(private readonly search: VsCodeSearch, private readonly firstBlock: number, private readonly fromOffset = 0) {}

  /** The next block, up to its offset `to`. */
  add(content: JoinedBlock, to = Infinity): void {
    const isFirst = this.starts.length === 0, isMarkup = content.edges === EDGES.markup, isNone = content.text === null
    this.blocks.push(content)
    if (!isMarkup) {
      if (this.hasText) {
        if (!this.goesOn || isNone || !(content.edges & EDGES.start)) this.cuts.push(this.length)
        this.parts.push('\n')
        this.length++
      }
      for (let i = 1; i <= this.markup; i++) this.starts[this.starts.length - i] = this.length
      this.markup = 0
      this.hasText = true
      this.goesOn = !isNone && (content.edges & EDGES.end) !== 0
    } else this.markup++
    this.starts.push(isMarkup ? this.length + 1 : this.length)      // behind the text, while none comes after it
    const searched = searchedText(this.search, { text: content.text ?? '', marks: content.marks })
    this.searched.push(searched)
    if (isFirst) this.from = searched.startIn(this.fromOffset)
    const part = searched.text.slice(isFirst ? this.from : 0, searched.endIn(to))
    this.lengths.push(part.length)
    if (content.edges & EDGES.marks) {
      const raw = searched.raw, from = isFirst ? this.from : 0
      for (let i = raw.indexOf('\x07', from); i >= 0 && i < from + part.length; i = raw.indexOf('\x07', i + 1)) this.cuts.push(this.length + i - from)
    }
    this.parts.push(part)
    this.length += part.length
  }

  private get text() { return (this.joined ??= this.parts.join('')) }

  /** Its matches in order, from `position` on, each with the text of its own it is in and where that begins. */
  private *found(search: VsCodeSearch, position: number): Generator<{ match: RegExpExecArray; text: string; start: number }> {
    const { text, cuts } = this
    let cut = 0
    while (cut < cuts.length && cuts[cut]! < position) cut++
    for (; cut <= cuts.length; cut++) {
      const start = cut > 0 ? cuts[cut - 1]! + 1 : 0
      const own = text.slice(start, cuts[cut] ?? text.length)
      const searcher = new Searcher(search)
      searcher.reset(Math.max(0, position - start))
      for (let match = searcher.next(own); match; match = searcher.next(own)) yield { match, text: own, start }
    }
  }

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

  /** The places of a match, or null for one no replace can make: in what is no text, over a part of a note's own mark. */
  private rangeOf(start: number, length: number): FindRange | null {
    const first = this.indexAt(start)
    const last = this.indexAt(start + length)
    const offsetIn = (index: number, position: number) => position - this.starts[index]! + (index === 0 ? this.from : 0)
    const startOffset = offsetIn(first, start)
    const endOffset = offsetIn(last, start + length)
    for (let i = first; i <= last; i++) {
      if (this.blocks[i]!.edges === EDGES.markup) continue
      if (this.blocks[i]!.text === null) return null
      if (spansMark(this.searched[i]!.marks, i === first ? startOffset : -1, i === last ? endOffset : Infinity)) return null
    }
    // up to the end of the character before the place; a match of a mark alone is none (isNone)
    const from = this.searched[first]!.range(startOffset, first === last ? length : 0)
    const to = first === last ? from.end : endOffset === 0 ? 0 : this.searched[last]!.range(endOffset - 1, 1).end
    if (first === last && isNone(from, length, null)) return null
    return { start: { block: this.firstBlock + first, offset: from.start }, end: { block: this.firstBlock + last, offset: to } }
  }

  /** The line end at `position` is a paragraph's own line break, not the end of a paragraph or a cell. */
  private isBreakAt(position: number): boolean {
    const index = this.indexAt(position)
    const offset = position - this.starts[index]!
    if (offset >= this.lengths[index]!) return false      // between two blocks
    return this.searched[index]!.raw[offset + (index === 0 ? this.from : 0)] === '\n'
  }

  /**
   * The match and its groups, for the replace text: a paragraph's own line break is put back as one (U+2028, which the service
   * writes as a break; \n makes a new paragraph).
   */
  private groupsOf(search: VsCodeSearch, { match, text, start }: { match: RegExpExecArray; text: string; start: number }): string[] {
    if (!match[0].includes('\n')) return [...match].map(withoutMarks)
    // matched once more for the groups' places
    const regex = new RegExp(search.regex.source, search.regex.flags + 'd')
    regex.lastIndex = match.index
    const places = (regex.exec(text) as (RegExpExecArray & { indices?: ([number, number] | undefined)[] }) | null)?.indices
    // a group that took no part is undefined
    return [...match].map((group: string | undefined, i) => {
      const at = places?.[i]?.[0]
      return (at === undefined ? group : group?.replace(/\n/g, (_, offset: number) => (this.isBreakAt(start + at + offset) ? '\u2028' : '\n')))?.split(MARK).join('') as string
    })
  }

  matches(withGroups: boolean, limit: number): FindMatch[] {
    const { search } = this
    const found: FindMatch[] = []
    for (const one of limit > 0 ? this.found(search, 0) : []) {
      const range = this.rangeOf(one.start + one.match.index, one.match[0].length)
      const before = found.at(-1)
      if (!range || (before && isEmptyRange(range) && sameRange(before, range))) continue
      found.push({ ...range, groups: withGroups ? this.groupsOf(search, one) : null })
      if (found.length >= limit) break
    }
    return found
  }

  /** The first match from `place` on. */
  next({ block, offset }: FindPlace): FindMatch | null {
    const { search } = this
    const index = block - this.firstBlock
    for (const one of this.found(search, Math.max(0, (this.starts[index] ?? 0) + (this.searched[index]?.startIn(offset) ?? 0) - (index === 0 ? this.from : 0)))) {
      const range = this.rangeOf(one.start + one.match.index, one.match[0].length)
      if (range) return { ...range, groups: this.groupsOf(search, one) }
    }
    return null
  }
}

/** An edit: the blocks first..oldLast became first..newLast. */
export interface BlockChange { first: number; oldLast: number; newLast: number }

/** `change` added to the edits so far; one inside the last one's new blocks is a part of it (typing on in a paragraph). */
export function addChange(changes: BlockChange[], change: BlockChange): void {
  const last = changes.at(-1)
  if (last && change.first >= last.first && change.oldLast <= last.newLast) last.newLast += change.newLast - change.oldLast
  else changes.push({ ...change })
}
/** Where a block is after `changes`; null: it is one of the changed ones. */
export function movedBlock(block: number, changes: readonly BlockChange[]): number | null {
  for (const { first, oldLast, newLast } of changes) {
    if (block > oldLast) block += newLast - oldLast
    else if (block >= first) return null
  }
  return block
}
/** The first block now that holds anything of the block `block` was, or of what came after it. */
export function firstBlockFrom(block: number, changes: readonly BlockChange[]): number {
  for (const { first, oldLast, newLast } of changes) block = block > oldLast ? block + newLast - oldLast : Math.min(block, first)
  return block
}
/** The changed blocks as they are numbered now, as [first, last] in order, none overlapping. */
export function changedBlocks(changes: readonly BlockChange[]): [number, number][] {
  let dirty: [number, number][] = []
  for (const { first, oldLast, newLast } of changes) {
    const now: [number, number] = [first, newLast]
    const others: [number, number][] = []
    for (const [from, to] of dirty) {
      if (from > oldLast) others.push([from + newLast - oldLast, to + newLast - oldLast])
      else if (to < first) others.push([from, to])
      else {
        now[0] = Math.min(now[0], from)
        now[1] = Math.max(now[1], to + newLast - oldLast)
      }
    }
    dirty = [...others, now]
  }
  return dirty.filter(([from, to]) => to >= from).sort((a, b) => a[0] - b[0])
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

  /**
   * The list after edits, the matches of the blocks they changed (`dirty`, as followChanges tells them) searched again by the caller: what is
   * kept, moved with its block. A copy of the list's numbers, `limit` matches at most, whatever the document's size.
   */
  kept(changes: readonly BlockChange[], until: number): Int32Array {
    const kept = new Int32Array(this.numbers.length)
    let length = 0
    for (let i = 0; i < this.numbers.length; i += 4) {
      const block = movedBlock(this.numbers[i]!, changes)
      if (block === null || block >= until) continue
      kept[length++] = block
      kept[length++] = this.numbers[i + 1]!
      kept[length++] = block
      kept[length++] = this.numbers[i + 3]!
    }
    return kept.subarray(0, length)
  }
  /** `kept` with `more` (in order, in other blocks) put in, the first `limit` of them. */
  static merged(kept: Int32Array, more: readonly FindRange[], limit: number): FoundPlaces {
    const count = Math.min(limit, kept.length / 4 + more.length)
    const numbers = new Int32Array(count * 4)
    for (let i = 0, old = 0, next = 0; i < count; i++) {
      const match = more[next]
      if (match && (old >= kept.length || match.start.block < kept[old]!)) {
        numbers.set([match.start.block, match.start.offset, match.end.block, match.end.offset], i * 4)
        next++
      } else { numbers.set(kept.subarray(old, old + 4), i * 4); old += 4 }
    }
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
