/** The history's rules, as Chromium's (2e1ddd3dc1) has them. No storage and no screen here. */
import type { Visit } from './visitHistory'

/** A longer pause between two visits of a day is marked in the list (history constants.ts BROWSING_GAP_TIME). */
const BROWSING_GAP_MS = 15 * 60 * 1000

export function dayStart(time: number): number {
  return new Date(time).setHours(0, 0, 0, 0)
}

export function nextDayStart(time: number): number {
  const day = new Date(time)
  day.setHours(0, 0, 0, 0)
  return day.setDate(day.getDate() + 1)
}

/** history_list.ts needsTimeGap_: in a search, between days; else after a long pause within a day. */
export function hasTimeGapAfter(rows: readonly Visit[], index: number, isSearch: boolean): boolean {
  const row = rows[index]
  const next = rows[index + 1]
  if (!row || !next) return false
  const isSameDay = dayStart(row.time) === dayStart(next.time)
  return isSearch ? !isSameDay : isSameDay && row.time - next.time > BROWSING_GAP_MS
}

/** Words of a query: single ones, and quoted phrases. null: no query. */
export type VisitQuery = { words: string[]; phrases: string[][] } | null

/** Letters with their gershayim inside; no vowel points, one kind of quote mark. */
function wordsOf(text: string): string[] {
  const plain = text.toLowerCase().replace(/[\u0591-\u05c7]/g, (c) => (c === '\u05be' ? ' ' : ''))
    .replace(/[\u05f4\u201c\u201d]/g, '"').replace(/[\u05f3\u2018\u2019]/g, "'")
  return plain.match(/[\p{L}\p{M}\p{N}]+(?:["'][\p{L}\p{M}\p{N}]+)*/gu) ?? []
}

export function parseQuery(query: string): VisitQuery {
  if (!query.trim()) return null
  const phrases: string[][] = []
  const rest = query.replace(/(^|\s)"([^"]+)"(?=\s|$)/g, (_all, _before, phrase: string) => {
    const words = wordsOf(phrase)
    if (words.length) phrases.push(words)
    return ' '
  })
  return { words: wordsOf(rest), phrases }
}

/** query_parser.cc: a word of three letters or more matches the start of a word, a shorter one a whole word. */
const matchesWord = (word: string, wanted: string) => (wanted.length >= 3 ? word.startsWith(wanted) : word === wanted)

/** Every word and phrase of the query is in the title or the address (url_database.cc GetTextMatchesWithAlgorithm). */
export function matchesQuery(visit: Visit, query: VisitQuery): boolean {
  if (!query) return true
  if (!query.words.length && !query.phrases.length) return false
  const words = wordsOf([visit.title, visit.webUrl, visit.localFilePath, ...(visit.categoryPath ?? [])].filter(Boolean).join(' '))
  return query.words.every((wanted) => words.some((word) => matchesWord(word, wanted)))
    && query.phrases.every((phrase) => words.some((_, at) => phrase.every((wanted, i) => words[at + i] === wanted)))
}

/** searched_label.ts: the searched text is bold wherever it stands in the title. */
export function boldParts(title: string, query: string): { text: string; bold: boolean }[] {
  const wanted = query.trim()
  if (!wanted) return [{ text: title, bold: false }]
  return title.split(new RegExp(`(${wanted.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'giu'))
    .map((text, i) => ({ text, bold: i % 2 === 1 })).filter((part) => part.text)
}
