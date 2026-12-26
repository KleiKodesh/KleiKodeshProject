import { computed, shallowReactive, watch } from 'vue'
import type { PdfScroller } from './usePdfScroller'
import type { PdfDocumentSearch } from './usePdfDocumentSearch'

/** One match of the current search (the service's search: usePdfDocumentSearch): its page and which match on it. */
export interface PdfSearchHit {
  pageIndex: number
  /** The match's number on its page (0-based), as the service counted it. */
  matchIndex: number
}

export interface PdfSearchSnippet {
  before: string
  match: string
  after: string
}

/** The find controller's fields this panel reads and sets (pdf_find_controller.js; not in its types). */
interface FindControllerInternals {
  pageMatches: number[][]
  pageMatchesLength: number[][]
  _matchesCountTotal: number
  /** A new search waits to start (its matches still the old search's). */
  _dirtyMatch: boolean
  _highlightMatches: boolean
  _scrollMatches: boolean
  _selected: { pageIdx: number; matchIdx: number }
  _offset: { pageIdx: number | null; matchIdx: number | null; wrapped: boolean }
}

/** A page's text as the find controller's offsets count it, with each text item's place. */
interface PageText {
  text: string
  /** Offsets where a line ends (the item before had hasEOL). */
  eols: number[]
  /** Each item's start offset in `text`, ascending. */
  starts: number[]
  items: { str: string; x: number; y: number; size: number; width: number }[]
}

/**
 * Characters with nothing to show: control and format characters, private-use and unassigned
 * code points, the replacement character and empty-box glyphs. Some PDFs' fonts map their marks
 * to these; drawn, they are boxes.
 */
const GARBAGE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}�□▯]/gu
/**
 * A run of 2+ stray quote / punctuation marks with no letter next to it ('''''). Latin and
 * general marks only: Hebrew geresh, gershayim, maqaf and sof pasuq (U+05BE..U+05F4) are kept.
 */
const MARK_RUN = /(?<![\p{L}\p{M}\p{N}])["'`´‘-‟′-‷.,;:!?*~^_|\\/\-]{2,}(?![\p{L}\p{M}\p{N}])/gu
/**
 * A snippet piece for display: garbage as white space, white-space runs as one space. Applied
 * to each piece AFTER it is cut at the match's offsets, so the offsets and the mark stay right.
 */
const clean = (s: string) => s.replace(GARBAGE, ' ').replace(MARK_RUN, ' ').replace(/\s+/g, ' ')

/** The item holding offset `pos` (the last one starting at or before it). */
function itemAt(page: PageText, pos: number): number {
  let lo = 0
  let hi = page.starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (page.starts[mid]! <= pos) lo = mid
    else hi = mid - 1
  }
  return lo
}

const copyCache = new WeakMap<PageText, boolean[]>()
/**
 * Per item: it repeats the text of one of the items just before it, in the same font size, at the
 * same place (within 15% of the font size) - the find controller's findDrawnCopies rule.
 */
function copyItemsOf(page: PageText): boolean[] {
  let out = copyCache.get(page)
  if (out) return out
  out = page.items.map((item, i) => {
    if (!item.str.trim()) return false
    const tolerance = Math.max(0.5, item.size * 0.15)
    for (let j = i - 1; j >= 0 && j >= i - COPY_LOOKBACK; j--) {
      const other = page.items[j]!
      if (
        other.str === item.str &&
        Math.abs(other.size - item.size) <= tolerance &&
        Math.abs(other.x - item.x) <= tolerance &&
        Math.abs(other.y - item.y) <= tolerance
      ) return true
    }
    return false
  })
  copyCache.set(page, out)
  return out
}

/** Characters of context before a match / after it: the side bar row shows three lines (CSS
 *  line clamp); the match early on the first line, and enough after it to fill all three even in
 *  a wide panel (searchSnippet.ts keeps the same numbers). */
const CONTEXT_BEFORE = 40
const CONTEXT_AFTER = 300
/** How many items back a copy of the same text drawn at the same place is looked for. */
const COPY_LOOKBACK = 16

/**
 * The search-results side panel's data: every match of the toolbar's current search (the service's search,
 * usePdfDocumentSearch, in document order) and a snippet of text around each.
 *
 * Snippets are read only for the rows the panel shows: the find controller finds the match on that one page
 * (ensurePageMatches - an offset into the page's ORIGINAL text, mapped back from its normalized text), and the
 * page's text is read as the controller reads it (getTextContent with disableNormalization). Its "\n" after each
 * hasEOL item is NOT in the original offsets (normalize() maps it out), so the text here is the items' text only,
 * the line ends kept aside.
 *
 * Copies: some PDFs draw the same text several times a fraction of a point apart (a fake bold). PDF.js's find
 * controller (our fork) already leaves those copies out of its matches; the snippets leave them out too
 * (copyItemsOf, the same rule), so the context is not the same words repeated.
 */
export function usePdfSearchResults(pdf: PdfScroller, search: PdfDocumentSearch) {
  /** Every match of the current search, in document order. */
  const hits = computed<PdfSearchHit[]>(() => {
    const matches = search.matches.value
    const out: PdfSearchHit[] = new Array(matches.total)
    for (let k = 0; k < matches.total; k++) {
      const m = matches.at(k)!
      out[k] = { pageIndex: m.row, matchIndex: m.occurrence }
    }
    return out
  })
  /** The search is still going through pages. */
  const searching = computed(() => search.isSearching.value)
  /** A search is on (a query typed). */
  const hasQuery = computed(() => search.query.value.trim() !== '')
  /** Extracted page texts, by page index. */
  const pageTexts = shallowReactive(new Map<number, PageText>())
  /** Pages whose matches the controller has found (their offsets readable), by page index. */
  const matchedPages = shallowReactive(new Set<number>())
  const pending = new Set<number>()
  let textGeneration = 0

  function resetTexts() {
    textGeneration++
    pageTexts.clear()
    matchedPages.clear()
    pending.clear()
  }
  // Pages moved / deleted / pasted: page indexes change, and so does their text.
  pdf.eventBus.on('pagesedited', resetTexts)
  watch(pdf.pdfDocument, resetTexts)
  // A new search (or more words to mark): the controller finds its matches anew.
  watch(search.marksGeneration, () => matchedPages.clear())

  async function loadPageText(pageIndex: number) {
    const doc = pdf.pdfDocument.value
    if (!doc || pending.has(pageIndex)) return
    pending.add(pageIndex)
    const generation = textGeneration
    try {
      const [found, content] = await Promise.all([
        search.marks.ensurePageMatches(pageIndex),
        doc.getPage(pageIndex + 1).then((page) => page.getTextContent({ disableNormalization: true })),
      ])
      if (generation !== textGeneration) return
      const out: PageText = { text: '', eols: [], starts: [], items: [] }
      for (const item of content.items) {
        if (!('str' in item)) continue
        out.starts.push(out.text.length)
        const [a = 0, b = 0, , , x = 0, y = 0] = item.transform as number[]
        out.items.push({ str: item.str, x, y, size: Math.hypot(a, b) || 1, width: item.width })
        out.text += item.str
        if (item.hasEOL) out.eols.push(out.text.length)
      }
      pageTexts.set(pageIndex, out)
      if (found) matchedPages.add(pageIndex)
    } catch (error) {
      console.error(`usePdfSearchResults: page ${pageIndex + 1}'s text or matches could not be read`, error)
      if (generation === textGeneration) pageTexts.set(pageIndex, { text: '', eols: [], starts: [], items: [] })
    } finally {
      if (generation === textGeneration) pending.delete(pageIndex)
    }
  }

  /** The hit's offset and length in its page's text (the controller's match), or null when not found there. */
  function placeOf(hit: PdfSearchHit): { pos: number; len: number } | null {
    const matches = search.marks.pageMatches[hit.pageIndex]
    const lengths = search.marks.pageMatchesLength[hit.pageIndex]
    if (!matches?.length) return null
    const i = Math.min(search.markOf(hit.pageIndex, hit.matchIndex), matches.length - 1)
    return { pos: matches[i] ?? 0, len: lengths?.[i] ?? 0 }
  }

  /** The text around a hit (null until its page's text is in); line breaks as spaces. */
  function snippetOf(hit: PdfSearchHit): PdfSearchSnippet | null {
    const page = pageTexts.get(hit.pageIndex)
    if (page === undefined || !matchedPages.has(hit.pageIndex)) {
      void loadPageText(hit.pageIndex)
      return null
    }
    const place = placeOf(hit)
    if (!place) return null
    const { pos, len } = place
    const { text, eols, starts, items } = page
    const copies = copyItemsOf(page)
    const eolSet = new Set(eols)
    // text[a, b) as shown: copies of text drawn twice left out, a space at each line end,
    // garbage characters as spaces and white-space runs as one (clean).
    const flat = (a: number, b: number, gapBefore = false) => {
      let out = ''
      let prev: PageText['items'][number] | null = null
      // A piece starting right at an item: the gap to the shown item before it counts too (the
      // space between the match and the word after it).
      const first = itemAt(page, a)
      if (gapBefore && starts[first] === a) for (let j = first - 1; j >= 0 && !prev; j--) if (!copies[j]) prev = items[j]!
      for (let k = first; k < items.length && starts[k]! < b; k++) {
        const s0 = starts[k]!
        const item = items[k]!
        const s1 = s0 + item.str.length
        if (!copies[k]) {
          // Some PDFs draw each letter as its own item and leave the spaces out as gaps (the
          // text layer shows them by position): a gap of a fifth of the font size between two
          // items on one line is shown as a space.
          if (prev && s0 >= a && Math.abs(prev.y - item.y) < item.size / 2) {
            const gap = Math.min(Math.abs(prev.x - (item.x + item.width)), Math.abs(item.x - (prev.x + prev.width)))
            if (gap > item.size / 5) out += ' '
          }
          out += text.slice(Math.max(a, s0), Math.min(b, s1))
          prev = item
        }
        if (eolSet.has(s1) && s1 > a && s1 < b) out += ' '
      }
      return clean(out)
    }
    // Context counted in CLEAN text: garbage and copies do not use it up, so read on past them
    // (in steps) until there are CONTEXT_BEFORE / CONTEXT_AFTER shown characters, or the page ends.
    const STEP = 24
    const matchEnd = pos + len
    let start = pos
    while (start > 0 && flat(start, pos).trim().length < CONTEXT_BEFORE) start = Math.max(0, start - STEP)
    let end = matchEnd
    while (end < text.length && flat(matchEnd, end).trim().length < CONTEXT_AFTER) end = Math.min(text.length, end + STEP)
    // Whole words at the edges where there is room.
    if (start > 0) {
      const space = text.indexOf(' ', start)
      if (space !== -1 && space < pos) start = space + 1
    }
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end)
      if (space > matchEnd) end = space
    }
    return {
      before: (start > 0 ? '…' : '') + flat(start, pos) + (eolSet.has(pos) ? ' ' : ''),
      match: flat(pos, matchEnd),
      after: (eolSet.has(matchEnd) ? ' ' : '') + flat(matchEnd, end, true) + (end < text.length ? '…' : ''),
    }
  }

  /** Make a hit the current match and show it (later steps go on from it). */
  function select(hit: PdfSearchHit) {
    const index = search.matches.value.indexOf(hit.pageIndex, hit.matchIndex)
    if (index >= 0) search.select(index)
  }

  return { hits, searching, hasQuery, snippetOf, select }
}
