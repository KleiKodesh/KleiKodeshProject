// The book Pages view's text layout (the page layout dropdown, settings pagesTextLayout): the page sections that set the text
// in two columns, and the opening word of a paragraph.
import { DEFAULT_SECTION, type PagedSection } from '@fast-doc-view-paged'
import type { PagesTextLayout } from '@/stores/settingsStore'

/** The gap between the two columns (Word's default: half an inch). */
const COLUMN_GAP_TWIPS = 720
/** The page margins a layout chooses, on every side (twips; 1440 = 1 in, the engine's default page); a print uses the same. */
export const PAGE_MARGIN_TWIPS: Record<PagesTextLayout['margins'], number> = { narrow: 720, normal: 1440, wide: 1800 }

/**
 * The page sections of a book (the paging engine's Word sections): one, continuous - one column, or two balanced columns.
 * Headings across both columns are not sections: each h1 / h2 line carries `data-column-span` (columnSpanAttribute) and the
 * paging engine ends the columns above it and opens new ones below it as the line arrives.
 */
export function bookPageSections(layout: PagesTextLayout): PagedSection[] {
  // page numbers in Hebrew letters (gematria), as a sefer is numbered
  const margin = PAGE_MARGIN_TWIPS[layout.margins] ?? PAGE_MARGIN_TWIPS.normal
  const oneColumn: PagedSection = {
    ...DEFAULT_SECTION, isRightToLeft: true, start: 'Continuous', pageNumberFormat: 'hebrew1',
    topMarginTwips: margin, bottomMarginTwips: margin, columnLeftTwips: margin, textWidthTwips: DEFAULT_SECTION.pageWidthTwips - 2 * margin,
  }
  if (!layout.twoColumns) return [{ ...oneColumn, firstBlockIndex: 0 }]
  return [{ ...oneColumn, columnCount: 2, columnSpacingTwips: COLUMN_GAP_TWIPS, firstBlockIndex: 0 }]
}

/** A top heading line (h1 / h2 markup). */
const TOP_HEADING = /<h[12][\s>/]/i
/** ` data-column-span` for a line the two-column layout sets across both columns (an h1 / h2 line, headings spanning on); else ''. */
export function columnSpanAttribute(layout: PagesTextLayout, content: string): string {
  return layout.twoColumns && layout.headingsSpan && TOP_HEADING.test(content) ? ' data-column-span' : ''
}

/** The class of a paragraph's opening word (pages CSS: bold, larger, an empty notch under it). */
export const OPENING_WORD_CLASS = 'book-opening-word'
const NOTCH_CLASS = 'book-opening-notch'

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
    // the notch under the word: an empty float (never a character), its width set by the decorator from the word's own width
    const notch = document.createElement('span')
    notch.className = NOTCH_CLASS
    word.replaceWith(box)
    box.append(notch, inner)
    inner.appendChild(word)
    return template.innerHTML
  }
  return html
}

/** Added to an opening word whose paragraph is one line: nothing under it to notch, so no box two lines tall. */
const SINGLE_LINE_CLASS = 'is-single-line'
/** Added to a paragraph of up to three lines: never cut by a column or page end (pages CSS: break-inside avoid). */
const SHORT_PARAGRAPH_CLASS = 'is-short-paragraph'
/** Added to a paragraph of one line: no last line to centre (pages CSS: the centred last line skips it). */
const ONE_LINE_PARAGRAPH_CLASS = 'is-one-line'
/** Added to a paragraph of two lines: with the centred last line on, its opening word is plain (pages CSS: from three lines). */
const TWO_LINE_PARAGRAPH_CLASS = 'is-two-lines'
/** A paragraph this short cannot be cut with two lines on each side: the browser would leave its last line alone. */
const SHORT_PARAGRAPH_LINES = 3

interface PageDecisions {
  singleLineRows: Map<string, boolean>
  shortRows: Map<string, boolean>
  oneLineRows: Map<string, boolean>
  twoLineRows: Map<string, boolean>
}
/** The measuring passes' decisions of the layouts last shown (by layout key). */
const decisionsByLayout = new Map<string, PageDecisions>()
const KEPT_LAYOUTS = 12
function decisionsOf(layoutKey: string): PageDecisions {
  let decisions = decisionsByLayout.get(layoutKey)
  decisionsByLayout.delete(layoutKey)                       // last used = last in the map
  if (!decisions) decisions = { singleLineRows: new Map(), shortRows: new Map(), oneLineRows: new Map(), twoLineRows: new Map() }
  decisionsByLayout.set(layoutKey, decisions)
  for (const oldest of [...decisionsByLayout.keys()]) {
    if (decisionsByLayout.size <= KEPT_LAYOUTS) break
    decisionsByLayout.delete(oldest)
  }
  return decisions
}

const PARAGRAPH_SELECTOR = '.paged-paragraph, div.book-page-line'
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
 * The book pages' paging-engine decorate step (one per layout: it remembers what the measuring pass decided).
 * - A paragraph of up to three lines stays whole: no column or page starts with a paragraph's last line alone.
 * - `openingWord`: an opening word whose paragraph takes one line loses its notch (its box would reach below the paragraph).
 * Levelling the column ends is not done here: it is done on each drawn page (PagedView levelColumns), inside the page, so it
 * never moves a page start and the saved page starts stay valid.
 * The measuring flow is laid out when decorated, so it decides, by the line's `[data-index]`; a drawn page is decorated
 * before it is laid out, so it takes those decisions as they are. The decisions are kept per layout key for the session: the
 * pages of a layout reopened from this session's snapshot are drawn as they were measured; measured again, it starts clean
 * (the decisions are per measuring pass).
 */
/** The alt-TOC paths of a page's first and last line as one header: paths that differ only in their last part share one (`a · b - c`). */
export function pageHeaderText(first: string[], last: string[]): string {
  const all = [...new Set([...first, ...last])]
  const merged: { parent: string; lasts: string[] }[] = []
  for (const path of all) {
    const cut = path.lastIndexOf(' · ')
    const parent = cut < 0 ? '' : path.slice(0, cut), leaf = cut < 0 ? path : path.slice(cut + 3)
    const same = merged.find(entry => entry.parent === parent && parent !== '')
    if (same) same.lasts.push(leaf); else merged.push({ parent, lasts: [leaf] })
  }
  return merged.map(entry => (entry.parent ? `${entry.parent} · ` : '') + entry.lasts.join(' - ')).join('  |  ')
}

/** A drawn page's running header: the alt-TOC path(s) at the page (the main TOC is in the address bar), in the top margin. */
function addPageHeader(
  page: HTMLElement,
  getAltTocPaths: (line: number) => string[],
  ensureAltTocPaths?: (line: number) => Promise<unknown>,
): void {
  page.querySelector(':scope > .book-page-header')?.remove()
  const body = page.querySelector<HTMLElement>(':scope > .paged-page-body')
  const lines = [...(body?.querySelectorAll<HTMLElement>('[data-index]') ?? [])].map(row => Number(row.dataset.index)).filter(Number.isFinite)
  // a top margin too small for a line of header above the body: none (it would sit on the text)
  if (!body || lines.length === 0 || parseFloat(body.style.top) < 40) return
  const first = Math.min(...lines)
  const last = Math.max(...lines)
  const text = pageHeaderText(getAltTocPaths(first), getAltTocPaths(last))
  if (!text) {
    // The TOC at a line comes from the service: not known yet, the header is added once it is.
    if (ensureAltTocPaths) {
      void Promise.all([ensureAltTocPaths(first), ensureAltTocPaths(last)]).then(() => {
        if (page.isConnected && pageHeaderText(getAltTocPaths(first), getAltTocPaths(last))) addPageHeader(page, getAltTocPaths)
      }).catch(() => undefined)
    }
    return
  }
  // on the page number's header line (the paging engine's --paged-number-header-top: the middle of the top margin)
  const bodyTop = parseFloat(body.style.top)
  const header = page.ownerDocument.createElement('div')
  header.className = 'book-page-header'
  header.textContent = text
  Object.assign(header.style, { position: 'absolute', left: body.style.left, width: body.style.width, top: `${bodyTop / 2}px` })
  page.appendChild(header)
}

export function createBookPageDecorator(
  layoutKey: string,
  openingWord: boolean,
  getAltTocPaths?: (line: number) => string[],
  ensureAltTocPaths?: (line: number) => Promise<unknown>,
): (root: HTMLElement) => void {
  const decisions = decisionsOf(layoutKey)
  const { singleLineRows, shortRows, oneLineRows, twoLineRows } = decisions
  const rowIndex = (element: HTMLElement) => (element.closest<HTMLElement>('[data-index]') ?? element.querySelector<HTMLElement>('[data-index]'))?.dataset.index
  /** Reads then writes (one layout pass): `test` on each element, the class set by it, the decision kept by row. */
  const decide = (elements: HTMLElement[], className: string, decisions: Map<string, boolean>, test: (element: HTMLElement) => boolean) => {
    // the line-count classes together: either one turns the opening word plain, which could change the other's count
    const cleared = className === ONE_LINE_PARAGRAPH_CLASS || className === TWO_LINE_PARAGRAPH_CLASS ? [ONE_LINE_PARAGRAPH_CLASS, TWO_LINE_PARAGRAPH_CLASS] : [className]
    for (const element of elements) element.classList.remove(...cleared)
    const paragraphOf = (element: HTMLElement) => element.closest<HTMLElement>(PARAGRAPH_SELECTOR) ?? element
    const tails = elements.map(element => isCutAtFlowStart(paragraphOf(element)))
    const results = elements.map((element, i) => (tails[i] ? decisions.get(rowIndex(element) ?? '') ?? false : test(element)))
    elements.forEach((element, i) => {
      element.classList.toggle(className, results[i]!)
      const index = rowIndex(element)
      if (index !== undefined && !tails[i]) decisions.set(index, results[i]!)
    })
  }
  /** The paragraph classes by line count, from one height read per paragraph (one layout per call, not one per class). */
  const PARAGRAPH_CLASSES = [
    { className: SHORT_PARAGRAPH_CLASS, decisions: shortRows, test: (lines: number) => lines > 0 && lines < SHORT_PARAGRAPH_LINES + 0.9 },
    { className: ONE_LINE_PARAGRAPH_CLASS, decisions: oneLineRows, test: (lines: number) => lines > 0 && lines < 1.5 },
    { className: TWO_LINE_PARAGRAPH_CLASS, decisions: twoLineRows, test: (lines: number) => lines >= 1.5 && lines < 2.5 },
  ]
  const decideParagraphs = (paragraphs: HTMLElement[]) => {
    // only where one is set: a remove always rewrites the class attribute, which makes the browser lay the flow out again
    for (const paragraph of paragraphs)
      for (const { className } of PARAGRAPH_CLASSES) if (paragraph.classList.contains(className)) paragraph.classList.remove(className)
    // reads (one layout), then writes
    const reads = paragraphs.map(paragraph => {
      const index = rowIndex(paragraph)
      const isTail = isCutAtFlowStart(paragraph)
      return { index, isTail, lines: isTail ? 0 : linesTall(paragraph) }
    })
    paragraphs.forEach((paragraph, i) => {
      const { index, isTail, lines } = reads[i]!
      for (const { className, decisions, test } of PARAGRAPH_CLASSES) {
        const result = isTail ? decisions.get(index ?? '') ?? false : test(lines)
        paragraph.classList.toggle(className, result)
        if (index !== undefined && !isTail) decisions.set(index, result)
      }
    })
  }
  // one text row only: counted from the text's own boxes (the notch float is empty and holds the paragraph two rows tall)
  const isSingleLine = (word: HTMLElement) => {
    const paragraph = word.closest('.paged-paragraph') ?? word.closest('.book-page-line')
    if (!paragraph) return false
    // only the text after the word's box: the word (larger, lowered) and the notch float have tops of their own
    const range = paragraph.ownerDocument.createRange()
    range.setStartAfter(word)
    range.setEnd(paragraph, paragraph.childNodes.length)
    return new Set([...range.getClientRects()].filter(rect => rect.height > 2).map(rect => Math.round(rect.top))).size <= 1
  }
  /** Each notch as wide as its word and the space after it (the line under the word starts after it). */
  const sizeNotches = (root: HTMLElement) => {
    if (!root.isConnected) return
    const rootScale = root.offsetWidth > 0 ? root.getBoundingClientRect().width / root.offsetWidth || 1 : 1
    const range = root.ownerDocument.createRange()
    const sized = [...root.querySelectorAll<HTMLElement>(`.${OPENING_WORD_CLASS}`)].map(box => {
      const word = box.lastElementChild as HTMLElement | null
      const notch = box.querySelector<HTMLElement>(`:scope > .${NOTCH_CLASS}`)
      if (!word || !notch) return null
      range.setStartBefore(word)
      // the space after the word may sit in the next text node or inside the element that follows
      const walker = box.ownerDocument.createTreeWalker(box.closest('.book-page-line') ?? box.parentElement ?? box, NodeFilter.SHOW_TEXT)
      walker.currentNode = box
      // the first text node after the box (nextNode walks into the box first: its own word text)
      let after = walker.nextNode()
      while (after && box.contains(after)) after = walker.nextNode()
      if (after instanceof Text && /^\s/u.test(after.data)) range.setEnd(after, 1); else range.setEndAfter(word)
      return { notch, width: range.getBoundingClientRect().width / rootScale }
    })
    for (const entry of sized) if (entry) entry.notch.style.width = `${entry.width.toFixed(2)}px`
  }
  let scale = 1
  /** The paragraph's height in lines (0 when unknown): one box per part when a column cuts it; the boxes are in screen pixels
   *  (the pages are zoomed by a transform), the line height is not. */
  const linesTall = (paragraph: HTMLElement) => {
    const lineHeight = parseFloat(paragraph.ownerDocument.defaultView?.getComputedStyle(paragraph).lineHeight ?? '')
    if (!(lineHeight > 0)) return 0
    let height = 0
    for (const part of paragraph.getClientRects()) height += part.height
    return height / scale / lineHeight
  }
  return (root) => {
    scale = root.offsetWidth > 0 ? root.getBoundingClientRect().width / root.offsetWidth || 1 : 1
    const isMeasuring = root.classList.contains('paged-measure')
    // the measuring flow is in the document and laid out now; a drawn page is placed after it is decorated: sized on the next frame
    if (openingWord) {
      if (isMeasuring) sizeNotches(root)
      else root.ownerDocument.defaultView?.requestAnimationFrame(() => sizeNotches(root))
    }
    if (getAltTocPaths && root.classList.contains('paged-page')) addPageHeader(root, getAltTocPaths, ensureAltTocPaths)
    const paragraphs = [...root.querySelectorAll<HTMLElement>(PARAGRAPH_SELECTOR)]
    if (isMeasuring) decideParagraphs(paragraphs)
    else {
      const unknown: HTMLElement[] = []
      for (const paragraph of paragraphs) {
        const index = rowIndex(paragraph)
        if (index === undefined || !shortRows.has(index)) { unknown.push(paragraph); continue }
        for (const { className, decisions } of PARAGRAPH_CLASSES) paragraph.classList.toggle(className, decisions.get(index) ?? false)
      }
      // a line this decorator never measured (the pages came from a saved layout): measured once the page is laid out
      if (unknown.length > 0) root.ownerDocument.defaultView?.requestAnimationFrame(() => decideParagraphs(unknown))
    }
    const steps: { elements: HTMLElement[]; className: string; decisions: Map<string, boolean>; test: (element: HTMLElement) => boolean }[] = []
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
  }
}
