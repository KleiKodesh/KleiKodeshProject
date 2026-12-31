import type { PDFDocumentProxy } from 'pdfjs-dist'
import { foldFinals, MAX_NUMBER_WORDS, isSpelledNumberWord, readSpelledNumber } from './hebrewSpelledNumber'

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
  const list = header.replace(/[\p{Cc}־•·]/gu, ' ').replace(/[׳״"']/g, '').split(/\s+/).map((w) => repairHebrew(w.replace(EDGE_PUNCT, ''))).filter((w) => w && !isNumber(w))
  // Letter-spaced words ("p r k", OCR of wide type): three or more single letters in a row are one word.
  const out: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 3) out.push(run.join(''))
    else out.push(...run)
    run = []
  }
  for (const word of list) {
    if (/^[א-ת]$/.test(word)) run.push(word)
    else {
      flush()
      out.push(word)
    }
  }
  flush()
  return out
}

/** Words that name a section in seforim headers; the word after it is the section's number or name. */
const SECTION_WORDS = new Set(['פרק', 'סימן', 'שער', 'חלק', 'מאמר', 'פרשת', 'פרשה', 'הלכות', 'מסכת', 'אות', 'דרוש', 'כלל', 'דף'])
/** Section words followed by a name, never by a number that may be repaired ("hilchot Shabbat" is not "sheva"). */
const NAMED_SECTIONS = new Set(['פרשת', 'פרשה', 'הלכות', 'מסכת'])
/** Abbreviations printed in headers (the geresh is already dropped), written out in titles. */
const SECTION_ABBREVIATIONS: Record<string, string> = { 'סי': 'סימן' }

const FOLDED_SECTION_WORDS = new Map([...SECTION_WORDS].map((w) => [foldFinals(w), w]))
const FOLDED_ABBREVIATIONS = new Map(Object.entries(SECTION_ABBREVIATIONS).map(([a, w]) => [foldFinals(a), w]))
/** One-letter prefixes glued to a section word ("ba-perek", "she-siman"). */
const PREFIXES = 'שבוהל'

/**
 * The section word a header word is (written out), or null: the word itself, the part after a
 * hyphen ("oc-si", OCR glue), final letters folded, a one-letter prefix allowed.
 */
function sectionWordOf(word: string): string | null {
  const part = foldFinals(word.split(/[-–—]/).pop()!)
  const direct = FOLDED_SECTION_WORDS.get(part) ?? FOLDED_ABBREVIATIONS.get(part)
  if (direct) return direct
  return part.length >= 4 && PREFIXES.includes(part[0]!) ? FOLDED_SECTION_WORDS.get(part.slice(1)) ?? null : null
}

/** Amud markers (ayin-alef / ayin-bet, the gershayim already dropped): the number before one is a daf. */
const AMUD_MARKERS = new Set(['עא', 'עב'])

/**
 * "section word + next word" (e.g. perek X; a number written in words is taken whole) when the
 * header has a section word; else "daf N"
 * when it has a number followed by an amud marker (daf books print "daf" as a bare dalet or
 * not at all); else null.
 */
function sectionTitle(w: string[]): string | null {
  const at = w.findIndex((word, i) => sectionWordOf(word) != null && i + 1 < w.length)
  if (at < 0) {
    const amud = w.findIndex((word, i) => i > 0 && AMUD_MARKERS.has(word) && hebrewNumberValue(w[i - 1]!) != null)
    return amud < 0 ? null : `דף ${w[amud - 1]}`
  }
  const keyword = sectionWordOf(w[at]!)!
  const parts = w[at + 1]!.split(/[^א-תA-Za-z0-9]+/).filter(Boolean)
  const after = w.slice(at + 2, at + 1 + MAX_NUMBER_WORDS)
  const repair = !NAMED_SECTIONS.has(keyword)
  // A number in words is one or more words, joined by a hyphen or not.
  const whole = readSpelledNumber([...parts, ...after], repair)
  if (whole && whole.length >= parts.length) return `${keyword} ${whole.text}`
  // A range ("X-Y": the page ends X and starts Y) is titled by its last part.
  const name = parts.pop()
  const last = name && readSpelledNumber([name, ...after], repair)
  if (last) return `${keyword} ${last.text}`
  return name ? `${keyword} ${name}` : null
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
  'א': 1, 'ב': 2, 'ג': 3, 'ד': 4, 'ה': 5, 'ו': 6, 'ז': 7, 'ח': 8, 'ט': 9, 'י': 10, 'כ': 20, 'ל': 30,
  'מ': 40, 'נ': 50, 'ס': 60, 'ע': 70, 'פ': 80, 'צ': 90, 'ק': 100, 'ר': 200, // final letters are never numerals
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
function numberedChapterTitles(split: (string[] | null)[], strict: boolean): (string | null)[] | null {
  // Only a number right after a word (the book's name, often misread): not after another number
  // (page counters printed beside the chapter), not after a section word, and not a daf (a
  // number before an amud marker).
  const numbers = split.map((w) => {
    const found = new Set<number>()
    w?.forEach((word, k) => {
      const before = w[k - 1]
      const n = hebrewNumberValue(word)
      if (!n || !before || hebrewNumberValue(before) != null || AMUD_MARKERS.has(w[k + 1] ?? '')) return
      if (SECTION_WORDS.has(before) || before in SECTION_ABBREVIATIONS || before === 'עמוד') return
      found.add(n)
    })
    return found
  })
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
  // are not chapters. `strict`: fewer than five, or chapters over 40 header pages long on
  // average, may be stray numbers (offered to the reader instead of added).
  if (starts.length < 3 || starts.length > headerPages.length / 4) return null
  if (strict && (starts.length < 5 || headerPages.length / starts.length > 40)) return null
  const titles: (string | null)[] = split.map(() => null)
  let s = 0
  for (let page = starts[0]!.page; page < split.length; page++) {
    while (s + 1 < starts.length && starts[s + 1]!.page <= page) s++
    if (split[page]) titles[page] = `פרק ${hebrewNumberText(starts[s]!.chapter)}`
  }
  return titles
}

/** A title's section word and its number, in letters or (`spelled`) in words. */
function parseTitle(title: string): { word: string; value: number | null; spelled: boolean } {
  const [word, ...name] = title.split(' ')
  const letters = name.length === 1 ? hebrewNumberValue(name[0]!) : null
  const spelled = letters == null ? readSpelledNumber(name) : null
  return { word: word!, value: letters ?? spelled?.value ?? null, spelled: spelled != null }
}

/**
 * Numbered sections ("siman N") come in rising order: per section word, only the entries on the
 * longest rising run of numbers stay (the rest are OCR misreadings or stray lines; numbers in
 * words may start again at one, in a book of several parts); where most
 * of a word's entries are numbered, its unnumbered ones (unreadable numbers) go too; and an
 * entry repeating the number before it is merged into it.
 */
function inNumberSequence(entries: HeaderOutlineEntry[]): HeaderOutlineEntry[] {
  const parsed = entries.map((entry) => ({ entry, ...parseTitle(entry.title) }))
  const drop = new Set<HeaderOutlineEntry>()
  const words = new Set(parsed.map((p) => p.word))
  for (const word of words) {
    const own = parsed.filter((p) => p.word === word)
    const numbered = own.filter((p) => p.value != null)
    if (numbered.length < own.length * 0.7) continue
    for (const p of own) if (p.value == null) drop.add(p.entry)
    const parts: (typeof numbered)[] = [[]]
    numbered.forEach((p, i) => {
      // One, then two, after three entries or more: the next part of the book.
      if (p.spelled && p.value === 1 && numbered[i + 1]?.value === 2 && parts.at(-1)!.length >= 3) parts.push([])
      parts.at(-1)!.push(p)
    })
    for (const part of parts) {
      // Longest non-decreasing run (patience sorting with back links).
      const tails: number[] = []
      const prev: number[] = []
      part.forEach((item, i) => {
        let lo = 0
        let hi = tails.length
        while (lo < hi) {
          const mid = (lo + hi) >> 1
          if (part[tails[mid]!]!.value! <= item.value!) lo = mid + 1
          else hi = mid
        }
        prev[i] = lo > 0 ? tails[lo - 1]! : -1
        tails[lo] = i
      })
      const onRun = new Set<number>()
      for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]!) onRun.add(i)
      part.forEach((p, i) => {
        if (!onRun.has(i)) drop.add(p.entry)
      })
    }
  }
  const kept = entries.filter((e) => !drop.has(e))
  // The same number may be spelled in two ways.
  const key = (e: HeaderOutlineEntry) => {
    const { word, value, spelled } = parseTitle(e.title)
    return spelled ? `${word} ${value}` : e.title
  }
  return kept.filter((e, i) => i === 0 || key(e) !== key(kept[i - 1]!))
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

/** Generated entries, and whether the rules are sure of them (else the reader decides). */
export interface HeaderOutline {
  entries: HeaderOutlineEntry[]
  sure: boolean
}

/**
 * Turns each page's running header (null = none) into TOC entries. The first sure result of
 * these rules wins; when none is sure, the first unsure one is returned (sure: false) for the
 * reader to accept or skip.
 * 1. Section words ("perek X", "siman Y", "daf N"): sure when the numbers form a rising run, or
 *    the sections are long (10+ header pages each on average).
 * 2. The parsha names (Chumashim): sure.
 * 3. Chapters numbered with no section word: sure with five or more chapters, 40 header pages
 *    or fewer each; fewer or longer ones are unsure.
 * 4. Otherwise words on most pages of a side (the book's name) and page numbers are dropped and
 *    the rest is the title: always unsure, and only for the final result (`final`): it changes
 *    its mind as pages arrive.
 * Interim updates (final = false) report sure results only.
 */
function editDistanceAtMost(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]! <= most
}
const editDistanceAtMost1 = (a: string, b: string) => editDistanceAtMost(a, b, 1)

/**
 * OCR'd headers: each misread copy of a word the book repeats (the running title, "perek") becomes that word, so the
 * misreadings do not look like new sections. A word of 4+ letters seen far less often than a word one letter away (two,
 * from 6 letters) is taken as a misreading of it. Short words are left alone: they are mostly numbers. So are numbers in
 * words: a short chapter seven ("shevi'i") is not a misread long chapter four ("revi'i").
 */
function mergeMisreadings(split: (string[] | null)[]): (string[] | null)[] {
  const count = new Map<string, number>()
  for (const w of split) for (const word of w ?? []) count.set(word, (count.get(word) ?? 0) + 1)
  const frequent = [...count].filter(([word, n]) => word.length >= 4 && n >= 3).sort((a, b) => b[1] - a[1])
  const canonical = new Map<string, string>()
  for (const [word, n] of count) {
    if (word.length < 4 || isSpelledNumberWord(word)) continue
    const target = frequent.find(([other, m]) => other !== word && m >= Math.max(3, n * 2) && editDistanceAtMost(word, other, word.length >= 6 ? 2 : 1))
    if (target) canonical.set(word, target[0])
  }
  return split.map((w) => w && w.map((word) => canonical.get(word) ?? word))
}

// Section results that look like running headers or OCR noise rather than a series: a lone
// title on a real book (the book's own name), unnumbered titles that are misspelled
// copies of each other, or several kinds of section mixed (siman beside daf or shaar).
function doubtfulSections(entries: HeaderOutlineEntry[], pageCount: number): boolean {
  if (entries.length === 1) return pageCount >= 40
  const kinds = new Map<string, number>()
  for (const e of entries) kinds.set(e.title.split(' ')[0]!, (kinds.get(e.title.split(' ')[0]!) ?? 0) + 1)
  if (Math.max(...kinds.values()) < entries.length * 0.75) return true
  const unnumbered = [...new Set(entries.filter((e) => parseTitle(e.title).value == null).map((e) => e.title.split(' ').slice(1).join(' ')))].filter((t) => t.length >= 4)
  for (let i = 0; i < unnumbered.length; i++)
    for (let j = i + 1; j < unnumbered.length; j++) if (editDistanceAtMost1(unnumbered[i]!, unnumbered[j]!)) return true
  return false
}

/**
 * `ocr`: the headers were read from page images: words with no Hebrew letter (page numbers, scan specks read as
 * symbols) are dropped and misread copies of the book's repeated words merged.
 */
export function analyzeHeaders(headers: (string | null)[], final = true, ocr = false): HeaderOutline {
  const none: HeaderOutline = { entries: [], sure: false }
  let unsure: HeaderOutline | null = null
  const offer = (entries: HeaderOutlineEntry[] | null) => {
    if (!unsure && entries && entries.length >= 2) unsure = { entries, sure: false }
  }
  let split = headers.map((h) => (h ? words(h) : null))
  if (ocr) split = mergeMisreadings(split.map((w) => w && w.filter((word) => /[א-ת]/.test(word))).map((w) => (w?.length ? w : null)))
  const withHeader = split.filter(Boolean).length

  const sectionTitles = split.map((w) => (w ? sectionTitle(w) : null))
  if (sectionTitles.filter(Boolean).length >= Math.max(2, withHeader * 0.3)) {
    const raw = entriesFrom(sectionTitles)
    if (raw) {
      const entries = inNumberSequence(raw)
      const numbered = entries.filter((e) => parseTitle(e.title).value != null).length
      if (entries.length && (numbered >= entries.length * 0.7 || entries.length <= withHeader * 0.1) && !doubtfulSections(entries, headers.length))
        return { entries, sure: true }
      offer(entries)
    }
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
    if (entries.length && !(entries.length === 1 && headers.length >= 40)) return { entries, sure: true }
  }

  // Chapters given only as a number beside the book's name.
  const strictChapters = numberedChapterTitles(split, true)
  const strictEntries = strictChapters && entriesFrom(strictChapters)
  if (strictEntries && !(strictEntries.length === 1 && headers.length >= 40)) return { entries: strictEntries, sure: true }
  if (!final) return none
  const looseChapters = numberedChapterTitles(split, false)
  if (looseChapters) offer(entriesFrom(looseChapters))
  if (unsure) return unsure

  const titles = split.map((w, i) => {
    if (!w) return null
    const kept = w.filter((word) => !constantBySide[i % 2]!.has(word))
    // Letter-numbers are page counters and chapter numbers; the last word is kept even when
    // it reads as one (a name such as Noach or Bo is also a valid number).
    const named = kept.filter((word, k) => k === kept.length - 1 || !isHebrewNumber(word))
    if (named.length === 1 && isHebrewNumber(named[0]!)) return null
    const title = named.join(' ')
    // Punctuation, stray marks and undecoded fonts are no title.
    return (title.match(/[\u05d0-\u05ea]/g)?.length ?? 0) >= 3 ? title : null
  })
  offer(entriesFrom(onlyRepeated(titles)))
  return unsure ?? none
}

/** The sure entries only (as the scan adds them without asking). */
export function headerOutlineFromHeaders(headers: (string | null)[], final = true, ocr = false): HeaderOutlineEntry[] {
  const result = analyzeHeaders(headers, final, ocr)
  return result.sure ? result.entries : []
}

type HeaderChunk = { pageIndex: number; header: string | null }
type WithPageHeaders = PDFDocumentProxy & { streamPageHeaders(params?: { zone?: number }): ReadableStream<HeaderChunk> }

/** How often (ms) the entries are rebuilt while headers stream in. */
/** Below this share of pages with a text line at the top, the book counts as scanned (its tops are read by OCR). */
const MIN_TEXT_SHARE = 0.3
const UPDATE_EVERY_MS = 250
/** Pages read before the first interim update. */
const MIN_PAGES_FOR_UPDATE = 50

/**
 * Builds the TOC from the running headers as they stream from the PDF.js worker (our fork's
 * streamPageHeaders: one page at a time, rendering served in between). `onUpdate` gets the
 * whole entry list so far and the pages read, at most every UPDATE_EVERY_MS and once at the end. Stops (and
 * cancels the worker's scan) as soon as `isCurrent()` is false. `onUpdate` only ever gets sure
 * entries; returns the final analysis (sure, or unsure for the reader to decide), or null when
 * stopped.
 */
export async function streamHeaderOutline(
  doc: PDFDocumentProxy,
  isCurrent: () => boolean,
  onUpdate: (entries: HeaderOutlineEntry[], pagesDone: number, pagesTotal: number) => void,
  ocrLines?: (pages: number[]) => AsyncIterable<{ pageIndex: number; line?: string | null }>,
): Promise<HeaderOutline | null> {
  const headers: (string | null)[] = new Array(doc.numPages).fill(null)
  const reader = (doc as WithPageHeaders).streamPageHeaders().getReader()
  let lastUpdate = performance.now()
  let pagesDone = 0
  let ocr = false
  const update = (done: number, total: number) => {
    // Too few pages judge the book's name and sections badly (rows would come and go).
    if (done >= MIN_PAGES_FOR_UPDATE && performance.now() - lastUpdate >= UPDATE_EVERY_MS) {
      lastUpdate = performance.now()
      onUpdate(headerOutlineFromHeaders(headers, false, ocr), done, total)
    }
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (!isCurrent()) {
        void reader.cancel()
        return null
      }
      if (done) break
      headers[value.pageIndex] = value.header
      update(++pagesDone, doc.numPages)
    }
  } finally {
    reader.releaseLock()
  }
  // A scanned book (most pages without a text line at the top): the service reads those pages' tops by OCR.
  const missing = headers.flatMap((h, i) => (h ? [] : [i]))
  if (ocrLines && missing.length > doc.numPages * (1 - MIN_TEXT_SHARE)) {
    ocr = true
    let ocrDone = 0
    for await (const { pageIndex, line } of ocrLines(missing)) {
      if (!isCurrent()) return null
      headers[pageIndex] = line?.trim() || null
      update(++ocrDone, missing.length)
    }
    if (!isCurrent()) return null
  }
  const result = analyzeHeaders(headers, true, ocr)
  onUpdate(result.sure ? result.entries : [], doc.numPages, doc.numPages)
  return result
}
