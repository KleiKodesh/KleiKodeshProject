/**
 * What a word is to a notebook's find: \w \W \b \B of an expression, rewritten for JavaScript, whose own know the letters a-z only, so that
 * no Hebrew letter is part of a word there. The service reads them by the very same rule (FastDocView DocxScriptExpression.cs, where its
 * sources are named: LibreOffice's search, ICU's word boundaries): an abbreviation such as ayin-quote-alef is one word, a vowel point belongs
 * to its letter. Checked on one table on both sides (vsCodeFindWords.test.ts). Letters beyond the first plane are no part of a word, as in .NET.
 */
/** Letters and marks of Unicode 17 that .NET 10 does not know, written out on both sides: whose tables are newer decides nothing (DocxScriptExpression.cs NewLetters, NewMarks). */
const NEW_LETTERS = String.raw`\u088F\u0C5C\u0CDC\uA7CE\uA7CF\uA7D2\uA7D4\uA7F1`
const NEW_MARKS = String.raw`\u1ACF-\u1ADD\u1AE0-\u1AEB`
const LETTER = NEW_LETTERS + String.raw`\p{L}\p{Nl}\u00B8\u02C2-\u02C5\u02D2-\u02D7\u02DE\u02DF\u02E5-\u02EB\u02ED\u02EF-\u02FF\u055A-\u055C\u055E\u058A\u05F3\u24B6-\u24E9\uA708-\uA716\uA720\uA721\uA789\uA78A\uAB5B`
const HEBREW = String.raw`\u05D0-\u05EA\u05EF-\u05F2\uFB1D\uFB1F-\uFB28\uFB2A-\uFB36\uFB38-\uFB3C\uFB3E\uFB40\uFB41\uFB43\uFB44\uFB46-\uFB4F`
const MID_BOTH = String.raw`.'\u2018\u2019\u2024\uFE52\uFF07\uFF0E`
const FIRST_PLANE = String.raw`(?![\u{10000}-\u{10FFFF}])`
const oneOf = (characters: string) => `(?:${FIRST_PLANE}[${characters}])`

/** \w: a letter, a mark, a digit, a letter number, a connector, the two joiners (ICU's, but for its circled letters). */
const WORD_CHARACTERS = NEW_LETTERS + NEW_MARKS + String.raw`\p{L}\p{M}\p{Nd}\p{Nl}\p{Pc}\u200C\u200D`
const WORD = oneOf(WORD_CHARACTERS)
const NOT_WORD = String.raw`(?:[^${WORD_CHARACTERS}]|[\u{10000}-\u{10FFFF}])`

const IN_WORD = oneOf(String.raw`${LETTER}\p{Nd}\p{Pc}\u202F`)
const MARK = oneOf(NEW_MARKS + String.raw`\p{M}\p{Cf}`)
const MID_LETTER = String.raw`[${MID_BOTH}\u00B7\u0387\u055F\u05F4\u2027\uFE13]`
const MID_NUMBER = String.raw`[${MID_BOTH},;\u037E\u0589\u060C\u060D\u066C\u07F8\u2044\uFE10\uFE14\uFE50\uFE54\uFF0C\uFF1B]`
const SPACE = String.raw`[ \u1680\u2000-\u2006\u2008-\u200A\u205F\u3000]`
const L = oneOf(LETTER)
const H = `[${HEBREW}]`
const N = oneOf(String.raw`\p{Nd}`)
const M = `${MARK}*`
/** No word ends here (DocxScriptExpression.Inside). */
const INSIDE = `(?<=${IN_WORD}${M})(?:${IN_WORD}|(?<=${L}${M})${MID_LETTER}${M}${L}|(?<=${H}${M})(?:'|"${M}${H})|(?<=${N}${M})${MID_NUMBER}${M}${N})`
  + `|(?<=${L}${M}${MID_LETTER}${M})${L}|(?<=${H}${M}"${M})${H}|(?<=${N}${M}${MID_NUMBER}${M})${N}`
  + String.raw`|(?<=[^\n-\r\u0085\u2028\u2029])${MARK}|(?<=${SPACE})${SPACE}`

/** The whole word box's letters, digits and marks. */
export const WORD_PARTS = new RegExp(`[${NEW_LETTERS}${NEW_MARKS}\\p{L}\\p{N}\\p{M}]`, 'u')

/** `source` (an expression JavaScript has parsed) with its word escapes written out. */
export function withWordsWritten(source: string): string {
  if (!/\\[wWbB]/.test(source)) return source
  let made = ''
  for (let i = 0; i < source.length; i++) {
    const char = source[i]!
    if (char === '\\') {
      const next = source[++i]!
      made += next === 'w' ? WORD : next === 'W' ? NOT_WORD : next === 'b' ? `(?!${INSIDE})` : next === 'B' ? `(?=${INSIDE})` : char + next
    } else if (char === '[') {
      const isNegated = source[i + 1] === '^'
      if (isNegated) i++
      let others = ''
      const words = new Set<string>()
      for (i++; source[i] !== ']'; i++) {
        if (source[i] !== '\\') { others += source[i]; continue }
        const next = source[++i]!
        if (next === 'w') words.add(WORD)
        else if (next === 'W') words.add(NOT_WORD)
        else others += '\\' + next
      }
      if (words.size === 0) { made += `[${isNegated ? '^' : ''}${others}]`; continue }
      const members = [...words, ...(others ? [`[${others.startsWith('^') ? '\\' : ''}${others}]`] : [])].join('|')
      made += isNegated ? `(?:(?!${members})[^])` : `(?:${members})`
    } else made += char
  }
  return made
}
