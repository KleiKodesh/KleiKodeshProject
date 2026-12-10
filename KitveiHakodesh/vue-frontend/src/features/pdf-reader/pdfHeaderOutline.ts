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
  // Maqaf and bullets separate words; geresh / gershayim are dropped (OCR scatters them).
  return header.replace(/[\p{Cc}־•·]/gu, ' ').replace(/[׳״]/g, '').split(/\s+/).map((w) => repairHebrew(w.replace(EDGE_PUNCT, ''))).filter((w) => w && !isNumber(w))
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

/** The weekly Torah portions: Chumash headers name them (often beside the sefer and perek). */
const PARSHIYOT = 'בראשית|נח|לך לך|וירא|חיי שרה|תולדות|ויצא|וישלח|וישב|מקץ|ויגש|ויחי|שמות|וארא|בא|בשלח|יתרו|משפטים|תרומה|תצוה|כי תשא|ויקהל|פקודי|ויקרא|צו|שמיני|תזריע|מצורע|אחרי מות|קדושים|אמור|בהר|בחקתי|במדבר|נשא|בהעלתך|שלח|קרח|חקת|בלק|פינחס|מטות|מסעי|דברים|ואתחנן|עקב|ראה|שופטים|כי תצא|כי תבוא|נצבים|וילך|האזינו|וזאת הברכה'.split('|')
/** Spelling variants seen in print, mapped to the names above. */
const PARSHA_VARIANTS: Record<string, string> = { 'פנחס': 'פינחס', 'בחוקתי': 'בחקתי', 'בהעלותך': 'בהעלתך', 'חוקת': 'חקת', 'תצווה': 'תצוה', 'פקודי': 'פקודי' }

/** Edit distance, stopping early above `max`. */
function within(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      best = Math.min(best, row[j]!)
    }
    if (best > max) return false
    prev = row
  }
  return prev[b.length]! <= max
}

/**
 * The parsha a header names, or null. Short names (Noach, Bo, Tzav) must match a whole word
 * exactly; longer ones allow one OCR-misread letter, or sit glued inside a longer word. The
 * last match wins: the parsha follows the sefer name and perek in the line.
 */
function parshaTitle(w: string[], constant: Set<string>): string | null {
  let found: string | null = null
  let foundCost = 2
  const tokens = [...w, ...w.slice(1).map((word, k) => `${w[k]} ${word}`)]
  for (const token of tokens) {
    const plain = PARSHA_VARIANTS[token] ?? token
    for (const name of PARSHIYOT) {
      let cost = 2
      if (plain === name) cost = 0
      // The sefer's name (constant) only counts as a whole word, never glued or misread.
      else if (name.length >= 4 && !constant.has(name) && (within(plain, name, 1) || (plain.length > name.length && plain.includes(name)))) cost = 1
      // An exact name beats a near one; among equals the later word wins.
      if (cost <= foundCost && cost < 2) {
        found = name
        foundCost = cost
      }
    }
  }
  return found
}

const LETTER_VALUES: Record<string, number> = {
  'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ך': 20, 'ל': 30,
  'מ': 40, 'ם': 40, 'נ': 50, 'ן': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'ף': 80, 'צ': 90, 'ץ': 90, 'ק': 100, 'ר': 200,
}

/** The value of a Hebrew letter-number up to 299 (letters in falling order; 15/16 as tet-vav / tet-zayin), else null. */
function hebrewNumberValue(word: string): number | null {
  word = word.replace(/["']/g, '') // OCR keeps the gershayim as a quote inside the number
  if (!word || word.length > 3) return null
  let total = 0
  let last = Infinity
  for (const letter of word) {
    const value = LETTER_VALUES[letter]
    if (value == null) return null
    if (value > last || (value === last && value < 100)) return null
    total += value
    last = value
  }
  return total
}

function hebrewNumberText(value: number): string {
  let out = ''
  for (const [letter, v] of [['ר', 200], ['ק', 100]] as const) {
    while (value >= v) {
      out += letter
      value -= v
    }
  }
  if (value === 15) return `${out}טו`
  if (value === 16) return `${out}טז`
  for (const [letter, v] of [['ר', 200], ['ק', 100], ['צ', 90], ['פ', 80], ['ע', 70], ['ס', 60], ['נ', 50], ['מ', 40], ['ל', 30], ['כ', 20], ['י', 10], ['ט', 9], ['ח', 8], ['ז', 7], ['ו', 6], ['ה', 5], ['ד', 4], ['ג', 3], ['ב', 2], ['א', 1]] as const) {
    while (value >= v) {
      out += letter
      value -= v
    }
  }
  return out
}

/**
 * Chapters numbered with no section word ("<book> <chapter> <page>"): follows numbers that
 * step up by one (or two, past a misread start). A page starts chapter N+1 when it and the
 * next page with a header both show N+1 (a page number, which changes on every page, is not
 * taken for a chapter); the first chapter is a number on two pages in a row. Chapters averaging
 * under four header pages are a leaf counter (daf books), not chapters. Returns one title per page, or null when
 * the book does not read this way.
 */
function numberedChapterTitles(split: (string[] | null)[]): (string | null)[] | null {
  const numbers = split.map((w) => new Set((w ?? []).map(hebrewNumberValue).filter((n): n is number => n != null && n > 0)))
  const headerPages = split.flatMap((w, i) => (w ? [i] : []))
  /** Chapter starts in page order. */
  const starts: { chapter: number; page: number }[] = []
  let current: number | null = null
  headerPages.forEach((page, k) => {
    const at = (j: number) => (headerPages[j] == null ? new Set<number>() : numbers[headerPages[j]!]!)
    const here = numbers[page]!
    const next = at(k + 1)
    if (current == null) {
      const first = [...here].filter((n) => next.has(n)).sort((a, b) => a - b)[0]
      if (first != null) {
        current = first
        starts.push({ chapter: first, page })
      }
      return
    }
    // The next chapter (confirmed by the next page, or the one after it when that one is
    // misread), or up to two further when the chapters in between were misread.
    const step = here.has(current + 1) && (next.has(current + 1) || at(k + 2).has(current + 1))
      ? current + 1
      : [current + 2, current + 3].find((n) => here.has(n) && next.has(n))
    if (step == null) return
    // Chapters jumped over start where they were first seen, if they were seen at all.
    const from = starts.at(-1)!.page
    for (let skipped = current + 1; skipped < step; skipped++) {
      const seen = headerPages.find((p) => p > from && p < page && numbers[p]!.has(skipped) && p > starts.at(-1)!.page)
      if (seen != null) starts.push({ chapter: skipped, page: seen })
    }
    starts.push({ chapter: step, page })
    current = step
  })
  // A leaf counter (both sides of a leaf show it) also steps by one: chapters that short
  // are not chapters.
  if (starts.length < 3 || starts.length > headerPages.length / 4) return null
  const titles: (string | null)[] = split.map(() => null)
  let s = 0
  for (let page = starts[0]!.page; page < split.length; page++) {
    while (s + 1 < starts.length && starts[s + 1]!.page <= page) s++
    if (split[page]) titles[page] = `פרק ${hebrewNumberText(starts[s]!.chapter)}`
  }
  return titles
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
 * One entry per change of title, where a new title counts only once the next page with a
 * title agrees (one misread header does not open a section). The entry starts at its first page.
 */
function confirmedEntries(titles: (string | null)[]): HeaderOutlineEntry[] {
  const entries: HeaderOutlineEntry[] = []
  let current: string | null = null
  let pending: HeaderOutlineEntry | null = null
  titles.forEach((title, pageIndex) => {
    if (!title) return
    if (title === current) pending = null
    else if (title === pending?.title) {
      entries.push(pending)
      current = title
      pending = null
    } else pending = { title, pageIndex }
  })
  return entries
}

/** A title seen on one page only is a misread (OCR), not a section. */
function onlyRepeated(titles: (string | null)[]): (string | null)[] {
  const seen = new Map<string, number>()
  for (const title of titles) if (title) seen.set(title, (seen.get(title) ?? 0) + 1)
  return titles.map((title) => (title && seen.get(title)! > 1 ? title : null))
}

/**
 * Turns each page's running header (null = none) into TOC entries.
 * 1. Seforim headers name the section ("perek X", "siman Y"): when enough pages do, that alone
 *    is the title - commentary names printed in the same line are ignored.
 * 2. Otherwise (only when `final`: it is unsteady on part of the book) words on most pages (the book's name) and page numbers are dropped and the rest
 *    is the title. Even and odd pages are judged apart (the name on one side, the section on
 *    the other).
 */
export function headerOutlineFromHeaders(headers: (string | null)[], final = true): HeaderOutlineEntry[] {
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

  // Chumashim: the parsha is the section. The sefer's name heads every page and is often a
  // parsha's name too (Bereishit, Shemot): its first occurrence in the line is dropped.
  const withoutFirstConstant = (w: string[], side: Set<string>) => {
    const dropped = new Set<string>()
    return w.filter((word) => !side.has(word) || dropped.has(word) || !dropped.add(word))
  }
  const parshaTitles = split.map((w, i) => (w ? parshaTitle(withoutFirstConstant(w, constantBySide[i % 2]!), constantBySide[i % 2]!) : null))
  if (parshaTitles.filter(Boolean).length >= Math.max(2, withHeader * 0.3)) {
    const entries = confirmedEntries(parshaTitles)
    if (entries.length) return entries
  }
  // Chapters given only as a number beside the book's name.
  const chapterTitles = numberedChapterTitles(split)
  if (chapterTitles) {
    const entries = entriesFrom(chapterTitles)
    if (entries) return entries
  }

  // The generic guess below changes its mind as pages arrive: only for the final result.
  if (!final) return []

  const titles = split.map((w, i) => {
    if (!w) return null
    const kept = w.filter((word) => !constantBySide[i % 2]!.has(word))
    // Letter-numbers are page counters and chapter numbers; the last word is kept even when
    // it reads as one (a name such as Noach or Bo is also a valid number).
    const named = kept.filter((word, k) => k === kept.length - 1 || !isHebrewNumber(word))
    if (named.length === 1 && isHebrewNumber(named[0]!)) return null
    return named.join(' ') || null
  })
  return entriesFrom(onlyRepeated(titles)) ?? []
}

type HeaderChunk = { pageIndex: number; header: string | null }
type WithPageHeaders = PDFDocumentProxy & { streamPageHeaders(params?: { zone?: number }): ReadableStream<HeaderChunk> }

/** How often (ms) the entries are rebuilt while headers stream in. */
const UPDATE_EVERY_MS = 250
/** Pages read before the first interim update. */
const MIN_PAGES_FOR_UPDATE = 50

/**
 * Builds the TOC from the running headers as they stream from the PDF.js worker (our fork's
 * streamPageHeaders: one page at a time, rendering served in between). `onUpdate` gets the
 * whole entry list so far and the pages read, at most every UPDATE_EVERY_MS and once at the end. Stops (and
 * cancels the worker's scan) as soon as `isCurrent()` is false. Returns the final entries,
 * or null when stopped.
 */
export async function streamHeaderOutline(
  doc: PDFDocumentProxy,
  isCurrent: () => boolean,
  onUpdate: (entries: HeaderOutlineEntry[], pagesDone: number) => void,
): Promise<HeaderOutlineEntry[] | null> {
  const headers: (string | null)[] = new Array(doc.numPages).fill(null)
  const reader = (doc as WithPageHeaders).streamPageHeaders().getReader()
  let lastUpdate = performance.now()
  let pagesDone = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (!isCurrent()) {
        void reader.cancel()
        return null
      }
      if (done) break
      headers[value.pageIndex] = value.header
      pagesDone++
      // Too few pages judge the book's name and sections badly (rows would come and go).
      if (pagesDone >= MIN_PAGES_FOR_UPDATE && performance.now() - lastUpdate >= UPDATE_EVERY_MS) {
        lastUpdate = performance.now()
        onUpdate(headerOutlineFromHeaders(headers, false), pagesDone)
      }
    }
  } finally {
    reader.releaseLock()
  }
  const entries = headerOutlineFromHeaders(headers)
  onUpdate(entries, pagesDone)
  return entries
}
