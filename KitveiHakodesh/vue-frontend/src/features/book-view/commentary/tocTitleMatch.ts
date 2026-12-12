/**
 * Finds, in one book's TOC, the section that matches a place in another text - by the
 * titles of the place's path (root first: e.g. ['פרק ראשון', 'דף ב.']).
 *
 * Titles are compared after normalising what differs between editions of the same
 * text: niqqud and teamim, quotes and gershayim, punctuation, filler words (פרק, דף,
 * סימן, על, ...), and the ways a daf side is written (ב. / ב עמוד א / ב ע"א). Digits
 * become Hebrew numerals, so "סימן 12" and "סימן יב" agree.
 *
 * The leaf title must match; among the entries whose title matches, the one whose
 * ancestors match the place's ancestors best wins (ties: the earlier entry). With no
 * entry for the leaf, the place's parent is tried, and so on up: a commentary with
 * one entry per chapter still follows a text divided by verse.
 */
import type { TocEntry } from '@/webview-host/queries.types'

/** Words that only label a title's kind (dropped before comparing). */
const FILLER_WORDS = new Set([
  'על', 'פרק', 'פרקים', 'דף', 'דפים', 'סימן', 'סימנים', 'הלכה', 'הלכות', 'מסכת', 'ספר',
  'פרשת', 'פרשה', 'פסוק', 'משנה', 'סעיף', 'עמוד', 'שער', 'מאמר', 'חלק',
])

/** "פרק ראשון" and "פרק א" are the same chapter. */
const ORDINALS = new Map([
  ['ראשון', 'א'], ['ראשונה', 'א'], ['שני', 'ב'], ['שנייה', 'ב'], ['שניה', 'ב'], ['שלישי', 'ג'], ['שלישית', 'ג'],
  ['רביעי', 'ד'], ['רביעית', 'ד'], ['חמישי', 'ה'], ['חמישית', 'ה'], ['שישי', 'ו'], ['שישית', 'ו'], ['ששי', 'ו'],
  ['שביעי', 'ז'], ['שביעית', 'ז'], ['שמיני', 'ח'], ['שמינית', 'ח'], ['תשיעי', 'ט'], ['תשיעית', 'ט'],
  ['עשירי', 'י'], ['עשירית', 'י'],
])

const ONES = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט']
const TENS = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ']
const HUNDREDS = ['', 'ק', 'ר', 'ש', 'ת', 'תק', 'תר', 'תש', 'תת', 'תתק']

/** 1..999 as Hebrew numerals (15 = טו, 16 = טז); other numbers stay digits. */
function hebrewNumeral(n: number): string {
  if (!(n > 0 && n < 1000)) return String(n)
  const rest = n % 100
  const tail = rest === 15 ? 'טו' : rest === 16 ? 'טז' : TENS[Math.floor(rest / 10)]! + ONES[rest % 10]!
  return HUNDREDS[Math.floor(n / 100)]! + tail
}

/** A title as the words that identify it. */
export function normalizeTocTitle(title: string): string[] {
  let text = title
    .normalize('NFC')
    .replace(/[֑-ׇ]/g, '') // niqqud, teamim, maqaf
    // A daf side: "ב." "ב:" "ע"א" "ע"ב" "עמוד א" -> the side letter as its own word.
    // (\b knows ASCII letters only: the end of a Hebrew word is "no letter follows".)
    .replace(/(^|[^\p{L}])ע["״']?א(?!\p{L})/gu, '$1 א ')
    .replace(/(^|[^\p{L}])ע["״']?ב(?!\p{L})/gu, '$1 ב ')
    .replace(/\./g, ' א ')
    .replace(/:/g, ' ב ')
    .replace(/["'״׳`]/g, '')
    .replace(/\d+/g, (digits) => ` ${hebrewNumeral(Number(digits))} `)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  text = text.toLowerCase()
  return text
    .split(' ')
    .filter((word) => word && !FILLER_WORDS.has(word))
    .map((word) => ORDINALS.get(word) ?? word)
}

const keyOf = (title: string) => normalizeTocTitle(title).join(' ')

/** The entry and its ancestors, root first. */
export function tocChain(entries: readonly TocEntry[], entry: TocEntry): TocEntry[] {
  const byId = new Map(entries.map((e) => [e.id, e]))
  const chain: TocEntry[] = []
  const seen = new Set<number>()
  let current: TocEntry | undefined = entry
  while (current && !seen.has(current.id)) {
    seen.add(current.id)
    chain.unshift(current)
    current = current.parentId == null ? undefined : byId.get(current.parentId)
  }
  return chain
}

/** A TOC prepared for matching: each entry's key, and the entries by key. */
export interface TocMatchIndex {
  entries: readonly TocEntry[]
  byKey: Map<string, TocEntry[]>
  keyById: Map<number, string>
  parentById: Map<number, number | null>
}

export function buildTocMatchIndex(entries: readonly TocEntry[]): TocMatchIndex {
  const byKey = new Map<string, TocEntry[]>()
  const keyById = new Map<number, string>()
  const parentById = new Map<number, number | null>()
  for (const entry of entries) {
    const key = keyOf(entry.text)
    keyById.set(entry.id, key)
    parentById.set(entry.id, entry.parentId)
    if (!key || entry.lineIndex == null) continue
    const list = byKey.get(key)
    if (list) list.push(entry)
    else byKey.set(key, [entry])
  }
  return { entries, byKey, keyById, parentById }
}

/** The keys of an entry's ancestors (nearest first). */
function ancestorKeys(index: TocMatchIndex, entry: TocEntry): string[] {
  const keys: string[] = []
  const seen = new Set<number>()
  let parent = entry.parentId
  while (parent != null && !seen.has(parent)) {
    seen.add(parent)
    const key = index.keyById.get(parent)
    if (key) keys.push(key)
    parent = index.parentById.get(parent) ?? null
  }
  return keys
}

/**
 * The entry of `index` matching the place whose path (root first) is `path`, or null.
 * `path` is titles, so it can come from a book's TOC, a PDF outline or a document's headings.
 */
export function matchTocPath(index: TocMatchIndex, path: readonly string[]): TocEntry | null {
  const keys = path.map(keyOf)
  for (let leaf = keys.length - 1; leaf >= 0; leaf--) {
    const candidates = keys[leaf] ? index.byKey.get(keys[leaf]!) : undefined
    if (!candidates?.length) continue
    if (candidates.length === 1) return candidates[0]!
    // Several entries share the title (every chapter has a "דף ב"): score by ancestors.
    const wanted = keys.slice(0, leaf).filter(Boolean).reverse() // nearest first
    let best: TocEntry | null = null
    let bestScore = -1
    for (const candidate of candidates) {
      const theirs = ancestorKeys(index, candidate)
      let score = 0
      for (let i = 0; i < wanted.length; i++) {
        // A nearer ancestor counts more; an ancestor anywhere in the chain still counts.
        if (theirs.includes(wanted[i]!)) score += wanted.length - i
      }
      if (score > bestScore) {
        bestScore = score
        best = candidate
      }
    }
    return best
  }
  return null
}
