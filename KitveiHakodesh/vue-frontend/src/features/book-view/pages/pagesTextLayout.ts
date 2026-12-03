// The book Pages view's text layout (the page layout dropdown, settings pagesTextLayout): the page sections that set the text
// in two columns, and the opening word of a paragraph.
import { DEFAULT_SECTION, LOOSE_WORD_GAP, widestWordGap, type PagedSection } from '@fast-doc-view-paged'
import type { PagesTextLayout } from '@/stores/settingsStore'

/** The gap between the two columns (Word's default: half an inch). */
const COLUMN_GAP_TWIPS = 720

/**
 * The page sections of a book (the paging engine's Word sections, all continuous - no page breaks): one for one column;
 * with two, one two-column section, or - headings across both columns - a one-column section for each run of heading lines
 * and a two-column one for the text after it (each balanced at its end, so the columns end level above the next heading).
 */
export function bookPageSections(layout: PagesTextLayout, headingLines: readonly number[] | null): PagedSection[] {
  // page numbers in Hebrew letters (gematria), as a sefer is numbered
  const oneColumn: PagedSection = { ...DEFAULT_SECTION, isRightToLeft: true, start: 'Continuous', pageNumberFormat: 'hebrew1' }
  if (!layout.twoColumns) return [{ ...oneColumn, firstBlockIndex: 0 }]
  const twoColumns: PagedSection = { ...oneColumn, columnCount: 2, columnSpacingTwips: COLUMN_GAP_TWIPS }
  if (!layout.headingsSpan || !headingLines?.length) return [{ ...twoColumns, firstBlockIndex: 0 }]
  const sections: PagedSection[] = []
  const add = (firstBlockIndex: number, columns: PagedSection) => {
    if (sections[sections.length - 1]?.firstBlockIndex === firstBlockIndex) sections.pop()   // an empty section gives way
    if (sections[sections.length - 1]?.columnCount === columns.columnCount) return          // the same kind runs on
    sections.push({ ...columns, firstBlockIndex })
  }
  add(0, twoColumns)
  for (const line of headingLines) {
    add(line, oneColumn)
    add(line + 1, twoColumns)
  }
  return sections
}

/** The class of a paragraph's opening word (pages CSS: bold, larger, an empty notch under it). */
export const OPENING_WORD_CLASS = 'book-opening-word'

/**
 * `html` with its first word wrapped as the opening word (`<span class=book-opening-word><span>word</span></span>`), in the
 * text node it starts in (no text is added or moved, so text offsets stay as they were); `html` itself when it has no word.
 */
export function wrapOpeningWord(html: string, document: Document): string {
  const template = document.createElement('template')
  template.innerHTML = html
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  for (let text = walker.nextNode() as Text | null; text; text = walker.nextNode() as Text | null) {
    const match = /\S+/u.exec(text.data)
    if (!match) continue
    const word = match.index > 0 ? text.splitText(match.index) : text
    if (match[0].length < word.data.length) word.splitText(match[0].length)
    const box = document.createElement('span')
    box.className = OPENING_WORD_CLASS
    const inner = document.createElement('span')
    word.replaceWith(box)
    box.appendChild(inner)
    inner.appendChild(word)
    return template.innerHTML
  }
  return html
}

/** Added to an opening word whose paragraph is one line: nothing under it to notch, so no box two lines tall. */
const SINGLE_LINE_CLASS = 'is-single-line'
/** Added to a paragraph of up to three lines: never cut by a column or page end (pages CSS: break-inside avoid). */
const SHORT_PARAGRAPH_CLASS = 'is-short-paragraph'
/** A paragraph this short cannot be cut with two lines on each side: the browser would leave its last line alone. */
const SHORT_PARAGRAPH_LINES = 3

interface PageDecisions {
  singleLineRows: Map<string, boolean>
  shortRows: Map<string, boolean>
  /** The word spacing of the paragraphs opened to gain a line, by each of their lines. */
  wordSpacingRows: Map<string, string>
  /** The lines of the paragraphs that may be cut with one line alone (level columns come first). */
  splittableRows: Set<string>
  /** The decorator (see createBookPageDecorator) whose measuring made a row's word spacing / splittable decision. */
  decidedBy: Map<string, number>
}
/** One number per decorator made: a layout measured again starts from clean decisions, not on top of the last time's. */
let lastDecoratorId = 0
/** The measuring passes' decisions of the layouts last shown (by layout key). */
const decisionsByLayout = new Map<string, PageDecisions>()
const KEPT_LAYOUTS = 12
function decisionsOf(layoutKey: string): PageDecisions {
  let decisions = decisionsByLayout.get(layoutKey)
  decisionsByLayout.delete(layoutKey)                       // last used = last in the map
  if (!decisions) decisions = { singleLineRows: new Map(), shortRows: new Map(), wordSpacingRows: new Map(), splittableRows: new Set(), decidedBy: new Map() }
  decisionsByLayout.set(layoutKey, decisions)
  for (const oldest of [...decisionsByLayout.keys()]) {
    if (decisionsByLayout.size <= KEPT_LAYOUTS) break
    decisionsByLayout.delete(oldest)
  }
  return decisions
}

const PARAGRAPH_SELECTOR = '.paged-paragraph, div.book-page-line'
/** Added to a paragraph that may be cut with one line alone (pages CSS: no widow / orphan rule, not kept whole). */
const SPLITTABLE_CLASS = 'is-splittable'
/** The `[data-index]` lines of a paragraph (a line row is its own; a paragraph of lines holds several). */
function rowsOfParagraph(paragraph: HTMLElement): string[] {
  const own = paragraph.dataset.index
  if (own !== undefined) return [own]
  return [...paragraph.querySelectorAll<HTMLElement>('[data-index]')].map(row => row.dataset.index).filter((index): index is string => index !== undefined)
}

/**
 * A paragraph the flow starts inside (a measuring pass or a page that begins part-way through it): only its tail is laid
 * out here, so nothing is decided about it from this flow - what an earlier pass decided on the whole paragraph stands.
 */
function isCutAtFlowStart(paragraph: HTMLElement): boolean {
  if (paragraph.querySelector('.paged-cut-hidden')) return true
  const block = paragraph.closest<HTMLElement>('.paged-block')
  return block != null && parseFloat(block.style.marginTop) < 0
}

/**
 * A measuring flow of decorator `id`: what an EARLIER decorator decided for the paragraphs laid out whole in it is dropped -
 * the layout is being made again (reopened without its snapshot), and deciding on top of the old decisions would cut the
 * pages differently each time and open ever more paragraphs. This decorator's own decisions stay: its passes overlap by a page.
 */
function dropEarlierDecisions(root: HTMLElement, decisions: PageDecisions, id: number): void {
  if (decisions.decidedBy.size === 0) return
  for (const paragraph of root.querySelectorAll<HTMLElement>(PARAGRAPH_SELECTOR)) {
    if (isCutAtFlowStart(paragraph)) continue
    for (const index of rowsOfParagraph(paragraph)) {
      const by = decisions.decidedBy.get(index)
      if (by === undefined || by === id) continue
      decisions.decidedBy.delete(index)
      decisions.wordSpacingRows.delete(index)
      decisions.splittableRows.delete(index)
    }
  }
}

/** What the measuring passes decided for a paragraph is set wherever it is laid out again (a later pass, a drawn page). */
function applyParagraphDecisions(root: HTMLElement, decisions: PageDecisions): void {
  const { wordSpacingRows, splittableRows } = decisions
  if (wordSpacingRows.size === 0 && splittableRows.size === 0) return
  for (const paragraph of root.querySelectorAll<HTMLElement>(PARAGRAPH_SELECTOR)) {
    const rows = rowsOfParagraph(paragraph)
    const spacing = rows.map(index => wordSpacingRows.get(index)).find(value => value !== undefined)
    if (spacing !== undefined) paragraph.style.wordSpacing = spacing
    if (rows.some(index => splittableRows.has(index))) paragraph.classList.add(SPLITTABLE_CLASS)
  }
}

/** What the page's own levelling can add: to the space after a paragraph, and to each line (PagedView levelColumns). */
const LEVEL_GAP_GROWTH = 0.75, LEVEL_PITCH_GROWTH = 0.06
const WORD_SPACE_STEPS = 5, WORD_SPACE_STEP = 0.03, WORD_SPACE_CANDIDATES = 6
/** At most this many paragraphs are freed in one column block of one measuring flow. */
const MAX_FREED = 8

/** A text line of the measuring flow: its page (the flow's pages lie side by side), its column on it, its paragraph. */
interface FlowLine { page: number; column: number; top: number; bottom: number; width: number; paragraph: HTMLElement }

/** Reads the text lines of a column block of the measuring flow `root`; null when the flow has no width yet. */
function flowLineReader(root: HTMLElement, scale: number): (((wrapper: HTMLElement, count: number) => FlowLine[]) & { columnOf: (rect: DOMRect, count: number) => number }) | null {
  const view = root.ownerDocument.defaultView
  const bodyWidth = parseFloat(root.style.width) * scale
  if (!view || !(bodyWidth > 0)) return null
  const pagePitch = bodyWidth + (parseFloat(view.getComputedStyle(root).columnGap) || 0) * scale
  const range = root.ownerDocument.createRange()
  /** A box's column along the whole flow (its pages side by side, `count` columns each). */
  const columnOf = (rect: DOMRect, count: number) => {
    const across = (rect.left + rect.right) / 2 - root.getBoundingClientRect().left
    const page = Math.floor(across / pagePitch)
    return page * count + Math.min(count - 1, Math.max(0, Math.floor((across - page * pagePitch) / (bodyWidth / count))))
  }
  const read = (wrapper: HTMLElement, count: number) => {
    const left = root.getBoundingClientRect().left
    // columns in reading order: the first is the right one in a right-to-left block
    const isRightToLeft = wrapper.dir === 'rtl'
    const found: FlowLine[] = []
    const walker = root.ownerDocument.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (!(text as Text).data.trim()) continue
      const paragraph = text.parentElement?.closest<HTMLElement>(PARAGRAPH_SELECTOR)
      if (!paragraph) continue
      range.selectNodeContents(text)
      for (const r of range.getClientRects()) {
        if (r.height < 2) continue
        const across = (r.left + r.right) / 2 - left
        const page = Math.floor(across / pagePitch)
        const inPage = Math.min(count - 1, Math.max(0, Math.floor((across - page * pagePitch) / (bodyWidth / count))))
        found.push({ page, column: isRightToLeft ? count - 1 - inPage : inPage, top: r.top, bottom: r.bottom, width: r.width, paragraph })
      }
    }
    return found
  }
  return Object.assign(read, { columnOf })
}

const rowCount = (lines: FlowLine[]) => new Set(lines.map(l => `${l.page}:${l.column}:${Math.round(l.top)}`)).size
/** The line pitch of `lines`: the usual step from one line's top to the next within a column. */
function pitchOf(lines: FlowLine[]): number {
  const tops = new Map<string, number[]>()
  for (const line of lines) {
    const key = `${line.page}:${line.column}`
    let list = tops.get(key)
    if (!list) tops.set(key, list = [])
    list.push(Math.round(line.top))
  }
  const steps: number[] = []
  for (const list of tops.values()) {
    const sorted = [...new Set(list)].sort((a, b) => a - b)
    for (let i = 1; i < sorted.length; i++) steps.push(sorted[i]! - sorted[i - 1]!)
  }
  steps.sort((a, b) => a - b)
  return steps[steps.length >> 1] ?? 0
}

/**
 * The measuring flow: a column that ends a line or more short because the paragraph after it would not be cut with one
 * line alone (the widow / orphan rule, a short paragraph kept whole), with too few paragraph gaps and lines of its own for
 * the page to level it. Level columns come first: that paragraph is freed (`SPLITTABLE_CLASS`) and fills the column.
 * Kept only when the page's columns end closer than before; `splittableRows` keeps it for the drawn pages.
 */
function freeParagraphBesideShortColumn(root: HTMLElement, scale: number, splittableRows: Set<string>): void {
  const read = flowLineReader(root, scale)
  if (!read) return
  for (const wrapper of root.querySelectorAll<HTMLElement>('.paged-columns')) {
    const count = Number(wrapper.style.columnCount) || 1
    if (count < 2) continue
    const tried = new Set<HTMLElement>()
    for (let round = 0; round < MAX_FREED; round++) {
      const lines = read(wrapper, count)
      const pitch = pitchOf(lines)
      if (!(pitch > 0)) break
      const sequenceOf = (line: FlowLine) => line.page * count + line.column
      const columns = new Map<number, FlowLine[]>()
      for (const line of lines) {
        let list = columns.get(sequenceOf(line))
        if (!list) columns.set(sequenceOf(line), list = [])
        list.push(line)
      }
      const bottomOf = (list: FlowLine[]) => Math.max(...list.map(l => l.bottom))
      /** How far apart the columns of page `page` end. */
      const spreadOn = (all: FlowLine[], page: number) => {
        const bottoms = Array.from({ length: count }, (_, c) => all.filter(l => l.page === page && l.column === c)).filter(list => list.length > 0).map(bottomOf)
        return bottoms.length < 2 ? 0 : Math.max(...bottoms) - Math.min(...bottoms)
      }
      const sequences = [...columns.keys()].sort((a, b) => a - b)
      let freed: { paragraph: HTMLElement; page: number; spread: number } | null = null
      for (let i = 0; i + 1 < sequences.length && !freed; i++) {
        const short = columns.get(sequences[i]!)!, next = columns.get(sequences[i + 1]!)!
        const page = short[0]!.page
        const lowest = Math.max(...lines.filter(l => l.page === page).map(l => l.bottom))
        const gap = lowest - bottomOf(short)
        if (gap < pitch * 0.8) continue
        // the paragraph the next column starts with (new there, or running on from the short column)
        const paragraph = next.reduce((first, line) => (line.top < first.top ? line : first)).paragraph
        if (tried.has(paragraph) || paragraph.classList.contains(SPLITTABLE_CLASS) || isCutAtFlowStart(paragraph)) continue
        // room of its own (paragraph gaps, line pitch): the page levels it
        const room = Math.max(0, new Set(short.map(l => l.paragraph)).size - 1) * pitch * LEVEL_GAP_GROWTH + rowCount(short) * pitch * LEVEL_PITCH_GROWTH
        if (room >= gap) continue
        freed = { paragraph, page, spread: spreadOn(lines, page) }
      }
      if (!freed) break
      tried.add(freed.paragraph)
      freed.paragraph.classList.add(SPLITTABLE_CLASS)
      if (spreadOn(read(wrapper, count), freed.page) < freed.spread - pitch * 0.5) {
        for (const index of rowsOfParagraph(freed.paragraph)) splittableRows.add(index)
      } else freed.paragraph.classList.remove(SPLITTABLE_CLASS)
    }
  }
}

/**
 * The measuring flow: a column block (a section balanced at its end, before a heading) whose last columns would end one
 * line apart, with too few paragraph gaps and lines there to level them on the page. One paragraph - on the block's last
 * page or the page before it - has its word spaces opened, the least that makes its text one line longer: the block's
 * end gets that line and its columns end level. Decided here, where the pages are cut, so a line can come from the page
 * before; `wordSpacingRows` keeps it for the drawn pages.
 */
function gainLineBeforeUnevenEnd(root: HTMLElement, scale: number, wordSpacingRows: Map<string, string>): void {
  const read = flowLineReader(root, scale)
  if (!read) return
  for (const wrapper of root.querySelectorAll<HTMLElement>('.paged-columns:not(.paged-columns-unbalanced)')) {
    const count = Number(wrapper.style.columnCount) || 1
    if (count < 2) continue
    /** The block's last page: how far apart its columns end, or null when a column there is empty. */
    const endOf = (list: FlowLine[]) => {
      const page = Math.max(...list.map(l => l.page))
      const last = list.filter(l => l.page === page)
      const bottoms = Array.from({ length: count }, (_, c) => Math.max(-Infinity, ...last.filter(l => l.column === c).map(l => l.bottom)))
      if (!bottoms.every(Number.isFinite)) return null
      return { page, last, spread: Math.max(...bottoms) - Math.min(...bottoms) }
    }
    const lines = read(wrapper, count)
    if (lines.length === 0) continue
    const end = endOf(lines)
    if (!end) continue
    // (a block's end of one line a column has no step between lines: the tallest line box stands in)
    const pitch = pitchOf(end.last) || pitchOf(lines) || Math.max(...end.last.map(l => l.bottom - l.top)) * 1.3
    // one line apart (not the few pixels the page levels itself, nor a text that simply ends)
    if (!(pitch > 0) || end.spread < pitch * 0.8 || end.spread > pitch * 1.3) continue
    // room on the page to level it there (paragraph gaps and lines of the block's end): left to the page
    const room = Math.max(0, new Set(end.last.map(l => l.paragraph)).size - count) * pitch * LEVEL_GAP_GROWTH + rowCount(end.last) * pitch * LEVEL_PITCH_GROWTH
    if (room >= end.spread) continue
    const rows = rowCount(lines)
    const lastLineWidth = (paragraph: HTMLElement) => {
      const mine = lines.filter(l => l.paragraph === paragraph)
      const lastRow = mine[mine.length - 1]!
      return mine.filter(l => l.page === lastRow.page && l.column === lastRow.column && Math.abs(l.top - lastRow.top) < 2).reduce((sum, l) => sum + l.width, 0)
    }
    const candidates = [...new Set(lines.filter(l => l.page >= end.page - 1).map(l => l.paragraph))]
      .filter(paragraph => paragraph.style.wordSpacing === '' && !isCutAtFlowStart(paragraph) && rowCount(lines.filter(l => l.paragraph === paragraph)) >= 2)
      .map(paragraph => ({ paragraph, width: lastLineWidth(paragraph) })).sort((a, b) => b.width - a.width)
      .slice(0, WORD_SPACE_CANDIDATES).map(entry => entry.paragraph)
    // a line left with a few words spread across the column is worse than uneven columns: such an opening is not taken
    const columnOf = (rect: DOMRect) => read.columnOf(rect, count)
    const looseBefore = new Map(candidates.map(paragraph => [paragraph, widestWordGap(paragraph, columnOf)]))
    const isTooLoose = (paragraph: HTMLElement) => {
      const gap = widestWordGap(paragraph, columnOf)
      return gap > LOOSE_WORD_GAP && gap > looseBefore.get(paragraph)! + 0.1
    }
    gain: for (let step = 1; step <= WORD_SPACE_STEPS; step++) {
      for (const paragraph of candidates) {
        const spacing = `${(pitch / scale * WORD_SPACE_STEP * step).toFixed(2)}px`
        paragraph.style.wordSpacing = spacing
        const moved = read(wrapper, count)
        const movedEnd = moved.length > 0 ? endOf(moved) : null
        if (rowCount(moved) === rows + 1 && movedEnd && movedEnd.spread < pitch * 0.5 && !isTooLoose(paragraph)) {
          for (const index of rowsOfParagraph(paragraph)) wordSpacingRows.set(index, spacing)
          break gain
        }
        paragraph.style.wordSpacing = ''
      }
    }
  }
}

/**
 * The book pages' paging-engine decorate step (one per layout: it remembers what the measuring pass decided).
 * - A paragraph of up to three lines stays whole: no column or page starts with a paragraph's last line alone.
 * - `openingWord`: an opening word whose paragraph takes one line loses its notch (its box would reach below the paragraph).
 * - `twoColumns`: columns that would end a line apart with no room to level them on the page: the paragraph after a short
 *   column may be cut with one line alone (freeParagraphBesideShortColumn), a block's end gets a line more
 *   (gainLineBeforeUnevenEnd).
 * The measuring flow is laid out when decorated, so it decides, by the line's `[data-index]`; a drawn page is decorated
 * before it is laid out, so it takes those decisions as they are. The decisions are kept per layout key for the session: the
 * pages of a layout reopened from this session's snapshot are drawn as they were measured; measured again, it starts clean
 * (dropEarlierDecisions).
 */
export function createBookPageDecorator(layoutKey: string, openingWord: boolean, twoColumns: boolean): (root: HTMLElement) => void {
  const decisions = decisionsOf(layoutKey)
  const { singleLineRows, shortRows } = decisions
  const id = ++lastDecoratorId
  const rowIndex = (element: HTMLElement) => (element.closest<HTMLElement>('[data-index]') ?? element.querySelector<HTMLElement>('[data-index]'))?.dataset.index
  /** Reads then writes (one layout pass): `test` on each element, the class set by it, the decision kept by row. */
  const decide = (elements: HTMLElement[], className: string, decisions: Map<string, boolean>, test: (element: HTMLElement) => boolean) => {
    for (const element of elements) element.classList.remove(className)
    const paragraphOf = (element: HTMLElement) => element.closest<HTMLElement>(PARAGRAPH_SELECTOR) ?? element
    const tails = elements.map(element => isCutAtFlowStart(paragraphOf(element)))
    const results = elements.map((element, i) => (tails[i] ? decisions.get(rowIndex(element) ?? '') ?? false : test(element)))
    elements.forEach((element, i) => {
      element.classList.toggle(className, results[i]!)
      const index = rowIndex(element)
      if (index !== undefined && !tails[i]) decisions.set(index, results[i]!)
    })
  }
  const isSingleLine = (word: HTMLElement) => {
    const paragraph = word.closest('.paged-paragraph') ?? word.closest('.book-page-line')
    return paragraph != null && paragraph.getBoundingClientRect().height < word.getBoundingClientRect().height * 0.75
  }
  let scale = 1
  const isShort = (paragraph: HTMLElement) => {
    const lineHeight = parseFloat(paragraph.ownerDocument.defaultView?.getComputedStyle(paragraph).lineHeight ?? '')
    if (!(lineHeight > 0)) return false
    let height = 0                                         // a paragraph cut by a column: one box per part
    for (const part of paragraph.getClientRects()) height += part.height
    // the boxes are in screen pixels (the pages are zoomed by a transform), the line height is not
    // (cut, its parts add up to half a line more than the whole: still under four lines)
    return height > 0 && height / scale < lineHeight * (SHORT_PARAGRAPH_LINES + 0.9)
  }
  return (root) => {
    scale = root.offsetWidth > 0 ? root.getBoundingClientRect().width / root.offsetWidth || 1 : 1
    const isMeasuring = root.classList.contains('paged-measure')
    if (twoColumns && isMeasuring) dropEarlierDecisions(root, decisions, id)
    if (twoColumns) applyParagraphDecisions(root, decisions)
    const steps: { elements: HTMLElement[]; className: string; decisions: Map<string, boolean>; test: (element: HTMLElement) => boolean }[] = [
      { elements: [...root.querySelectorAll<HTMLElement>(PARAGRAPH_SELECTOR)], className: SHORT_PARAGRAPH_CLASS, decisions: shortRows, test: isShort },
    ]
    // after the short paragraphs: a word's notch does not change its paragraph's line count
    if (openingWord) steps.push({ elements: [...root.querySelectorAll<HTMLElement>(`.${OPENING_WORD_CLASS}`)], className: SINGLE_LINE_CLASS, decisions: singleLineRows, test: isSingleLine })
    for (const step of steps) {
      if (isMeasuring) { decide(step.elements, step.className, step.decisions, step.test); continue }
      const unknown: HTMLElement[] = []
      for (const element of step.elements) {
        const index = rowIndex(element)
        const decision = index === undefined ? undefined : step.decisions.get(index)
        if (decision === undefined) unknown.push(element)
        else element.classList.toggle(step.className, decision)
      }
      // a line this decorator never measured (the pages came from a saved layout): measured once the page is laid out
      if (unknown.length > 0) root.ownerDocument.defaultView?.requestAnimationFrame(() => decide(unknown, step.className, step.decisions, step.test))
    }
    // last, on the flow as it now stands: where the pages are cut, the columns are made to end level
    if (twoColumns && isMeasuring) {
      freeParagraphBesideShortColumn(root, scale, decisions.splittableRows)
      gainLineBeforeUnevenEnd(root, scale, decisions.wordSpacingRows)
      for (const index of [...decisions.wordSpacingRows.keys(), ...decisions.splittableRows]) {
        if (!decisions.decidedBy.has(index)) decisions.decidedBy.set(index, id)
      }
    }
  }
}
