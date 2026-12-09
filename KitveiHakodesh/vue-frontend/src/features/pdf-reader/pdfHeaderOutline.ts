import type { PDFDocumentProxy } from 'pdfjs-dist'

/** One generated TOC entry: a running-header text and the first page (0-based) it heads. */
export interface HeaderOutlineEntry {
  title: string
  pageIndex: number
}

/** Words on more than this share of a side's headers are the book's name, not a section. */
const CONSTANT_SHARE = 0.4
/** Titles that change on more than this share of their pages are a counter, not sections. */
const MAX_CHANGE_SHARE = 0.6

const EDGE_PUNCT = /^[\s.,:;\-–—()[\]{}"'״׳*]+|[\s.,:;\-–—()[\]{}"'״׳*]+$/g
const isNumber = (word: string) => /^[\d.,:;\-–—()[\]]+$/.test(word)
/** A Hebrew letter-number up to 999 (page / leaf counters). */
const isHebrewNumber = (word: string) =>
  /^ת*[קרשת]?[יכלמנסעפצ]?[א-ט]?$/.test(word.replace(/[ךםןףץ]/g, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' })[c]!)) && word.length <= 4

/**
 * Old Hebrew fonts without a Unicode map come out as Latin-1 (Windows-1255 codes read as
 * Latin-1): a word made only of those letters is mapped back to Hebrew.
 */
const repairHebrew = (word: string) =>
  /[א-ת]/.test(word) ? word : word.replace(/[à-ú]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xe0 + 0x5d0))

function words(header: string): string[] {
  return header.replace(/\p{Cc}/gu, ' ').split(/\s+/).map((w) => repairHebrew(w.replace(EDGE_PUNCT, ''))).filter((w) => w && !isNumber(w))
}

/** Words that name a section in seforim headers; the word after it is the section's number or name. */
const SECTION_WORDS = new Set(['פרק', 'סימן', 'שער', 'חלק', 'מאמר', 'פרשת', 'פרשה', 'הלכות', 'מסכת', 'אות', 'דרוש', 'כלל'])

/** "section word + next word" (e.g. perek X) when the header has a section word, else null. */
function sectionTitle(w: string[]): string | null {
  const at = w.findIndex((word, i) => SECTION_WORDS.has(word) && i + 1 < w.length)
  if (at < 0) return null
  // A range ("X-Y": the page ends X and starts Y) is titled by its last part.
  const name = w[at + 1]!.split(/[^א-תA-Za-z0-9]+/).filter(Boolean).pop()
  return name ? `${w[at]} ${name}` : null
}

/** One entry per change of title; pages without a title keep the previous section. */
function entriesFrom(titles: (string | null)[]): HeaderOutlineEntry[] | null {
  const entries: HeaderOutlineEntry[] = []
  let last = ''
  let withTitle = 0
  titles.forEach((title, pageIndex) => {
    if (!title) return
    withTitle++
    if (title === last) return
    last = title
    entries.push({ title, pageIndex })
  })
  return withTitle && entries.length <= Math.max(3, withTitle * MAX_CHANGE_SHARE) ? entries : null
}

/**
 * Turns each page's running header (null = none) into TOC entries.
 * 1. Seforim headers name the section ("perek X", "siman Y"): when enough pages do, that alone
 *    is the title - commentary names printed in the same line are ignored.
 * 2. Otherwise words on most pages (the book's name) and page numbers are dropped and the rest
 *    is the title. Even and odd pages are judged apart (the name on one side, the section on
 *    the other).
 */
export function headerOutlineFromHeaders(headers: (string | null)[]): HeaderOutlineEntry[] {
  const split = headers.map((h) => (h ? words(h) : null))
  const withHeader = split.filter(Boolean).length

  const sectionTitles = split.map((w) => (w ? sectionTitle(w) : null))
  if (sectionTitles.filter(Boolean).length >= Math.max(2, withHeader * 0.3)) {
    const entries = entriesFrom(sectionTitles)
    if (entries) return entries
  }

  const constantBySide = [0, 1].map((side) => {
    const pages = split.filter((w, i): w is string[] => !!w && i % 2 === side)
    const count = new Map<string, number>()
    for (const w of pages) for (const word of new Set(w)) count.set(word, (count.get(word) ?? 0) + 1)
    return new Set([...count].filter(([, n]) => pages.length >= 4 && n > pages.length * CONSTANT_SHARE).map(([w]) => w))
  })
  const titles = split.map((w, i) => {
    if (!w) return null
    let kept = w.filter((word) => !constantBySide[i % 2]!.has(word))
    // Page counters sit at the line's ends.
    while (kept.length > 1 && isHebrewNumber(kept[0]!)) kept = kept.slice(1)
    while (kept.length > 1 && isHebrewNumber(kept[kept.length - 1]!)) kept = kept.slice(0, -1)
    return kept.join(' ') || null
  })
  return entriesFrom(titles) ?? []
}

type WithPageHeaders = PDFDocumentProxy & { getPageHeaders(params?: { zone?: number }): Promise<(string | null)[] | null> }

/** Builds the TOC from the running headers; the scan runs in the PDF.js worker (our fork's getPageHeaders). */
export async function buildHeaderOutline(doc: PDFDocumentProxy): Promise<HeaderOutlineEntry[]> {
  const headers = await (doc as WithPageHeaders).getPageHeaders()
  return headers ? headerOutlineFromHeaders(headers) : []
}
