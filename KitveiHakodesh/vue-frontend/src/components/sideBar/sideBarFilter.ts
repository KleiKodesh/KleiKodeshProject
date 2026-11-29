import { removeDiacriticsForSearch } from '@/utils/hebrewTextProcessing'

const normalize = (text: string) => removeDiacriticsForSearch(text).toLowerCase()

/** The side bar lists' search box rule: every word of `filter` (no diacritics, any case) is in
 *  the given texts together. An empty filter matches everything. */
export function matchesAllWords(filter: string, ...texts: string[]): boolean {
  const words = normalize(filter).split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const text = normalize(texts.join(' '))
  return words.every((word) => text.includes(word))
}
