/** Final letters as their base form (OCR swaps them; words are compared folded). */
export const foldFinals = (word: string) => word.replace(/[ךםןףץ]/g, (c) => ({ ך: 'כ', ם: 'מ', ן: 'נ', ף: 'פ', ץ: 'צ' })[c]!)

const UNITS: Record<number, string> = {
  1: 'ראשון ראשונה אחד אחת', 2: 'שני שניה שנים שניים שתים שתיים', 3: 'שלישי שלישית שלש שלשה שלוש שלושה',
  4: 'רביעי רביעית ארבע ארבעה', 5: 'חמישי חמשי חמישית חמש חמשה חמישה', 6: 'ששי שישי ששית שישית שש ששה שישה',
  7: 'שביעי שביעית שבע שבעה', 8: 'שמיני שמינית שמונה שמנה', 9: 'תשיעי תשיעית תשע תשעה',
}
const TENS: Record<number, string> = {
  20: 'עשרים', 30: 'שלשים שלושים', 40: 'ארבעים', 50: 'חמשים חמישים', 60: 'ששים שישים', 70: 'שבעים', 80: 'שמונים שמנים', 90: 'תשעים',
}
const valuesByWord = (table: Record<number, string>) =>
  new Map(Object.entries(table).flatMap(([value, words]) => words.split(' ').map((w): [string, { value: number; word: string }] => [foldFinals(w), { value: Number(value), word: w }])))
const UNIT_WORDS = valuesByWord(UNITS)
const TEN_WORDS = valuesByWord(TENS)
const TEN_ALONE = new Set(['עשירי', 'עשירית', 'עשר', 'עשרה'])
/** The second word of 11-19. */
const TEEN = new Set(['עשר', 'עשרה'])

const HUNDRED_WORDS = new Map([['מאה', 100], ['מאתימ', 200], ['מאתיימ', 200]])
/** After a unit: "three hundreds". */
const HUNDREDS = 'מאות'

/** The word itself, or without the "the" / "and" before it. */
const find = <T>(map: Map<string, T>, word: string) => map.get(word) ?? (/^[הו]/.test(word) ? map.get(word.slice(1)) : undefined)

/** A word that is a number, or part of one. */
export function isSpelledNumberWord(word: string): boolean {
  const folded = foldFinals(word)
  return !!find(UNIT_WORDS, folded) || !!find(TEN_WORDS, folded) || !!find(HUNDRED_WORDS, folded) || folded === HUNDREDS || TEN_ALONE.has(folded.replace(/^[הו](?=עש)/, ''))
}

interface SpelledNumber {
  value: number
  text: string
  length: number
}

/** One letter replaced: how OCR misreads a letter. */
const oneLetterReplaced = (a: string, b: string) => a.length === b.length && [...a].filter((c, i) => c !== b[i]).length === 1

/** The most words a number takes ("shlosh meot ve-esrim ve-echad"). */
export const MAX_NUMBER_WORDS = 4

/**
 * The number written in words that `words` starts with (1-999: "shlishi", "shlosha asar", "esrim ve-echad",
 * "shnayim ve-esrim", "mea ve-esrim"), its text and how many words it takes; null when they start with none. `repair`: a
 * misread unit before "asar" is read as the one unit it can be.
 */
export function readSpelledNumber(words: string[], repair = false): SpelledNumber | null {
  const [first, second] = words.map(foldFinals)
  if (!first) return null
  const units = second === HUNDREDS ? find(UNIT_WORDS, first)?.value : undefined
  const hundreds = units != null && units >= 3 ? units * 100 : find(HUNDRED_WORDS, first)
  if (hundreds == null) return readBelowHundred(words, repair)
  const length = units != null ? 2 : 1
  const text = words.slice(0, length).join(' ')
  const [next, ...others] = words.slice(length)
  const joined = !!next?.startsWith('ו')
  const rest = next ? readBelowHundred([joined ? next.slice(1) : next, ...others], repair) : null
  // Without "and" only ten and up follows ("mea esrim"); a lone unit may be the next words of the header.
  if (!rest || (!joined && rest.value < 10)) return { value: hundreds, text, length }
  return { value: hundreds + rest.value, text: `${text} ${joined ? 'ו' : ''}${rest.text}`, length: length + rest.length }
}

function readBelowHundred(words: string[], repair: boolean): SpelledNumber | null {
  const [first, second] = words.map(foldFinals)
  if (!first) return null
  const pair = (value: number) => ({ value, text: `${words[0]} ${words[1]}`, length: 2 })
  const one = (value: number) => ({ value, text: words[0]!, length: 1 })
  const unit = find(UNIT_WORDS, first)
  if (second && TEEN.has(second)) {
    if (unit) return pair(10 + unit.value)
    if (repair) {
      const near = [...UNIT_WORDS].filter(([word]) => oneLetterReplaced(word, first)).map(([, u]) => u)
      if (near.length && near.every((u) => u.value === near[0]!.value)) return { value: 10 + near[0]!.value, text: `${near[0]!.word} ${words[1]}`, length: 2 }
    }
  }
  const and = second?.startsWith('ו') ? second.slice(1) : ''
  if (unit) {
    const tens = TEN_WORDS.get(and)
    return tens ? pair(tens.value + unit.value) : one(unit.value)
  }
  const tens = find(TEN_WORDS, first)
  if (tens) {
    const more = UNIT_WORDS.get(and)
    return more ? pair(tens.value + more.value) : one(tens.value)
  }
  return TEN_ALONE.has(first.replace(/^ה/, '')) ? one(10) : null
}
