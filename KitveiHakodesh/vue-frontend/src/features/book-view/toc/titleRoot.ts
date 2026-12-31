/**
 * What the root of a book's TOC adds to the book's title, so that the book's name is not said twice. The
 * library often writes the two differently ('חידושי הרמב"ן על שבת' / 'חידושי רמב"ן על שבת'), so the texts
 * are compared word by word, apart from quote marks, nikud, a leading he or vav, full or short spelling,
 * the forms of "Rabbi" and words that name nothing.
 * The service has the same rule for the paths it writes (SeforimDbTitleRoot.cs); titleRoot.cases.json tests both.
 */
const WORDS_THAT_MAKE_A_NAME = 2
const WORDS_THAT_NAME_NOTHING = new Set(['על', 'ספר', 'מסכת', 'חלק', 'שות', 'שאלות', 'ותשובות'])
const RABBI_FORMS = new Set(['ר', 'רב', 'רבי', 'רבינו', 'רבנו'])
// Quote marks and nikud (not the maqaf, which parts words)
const INSIDE_WORD = '"\'`\u00b4\u05f3\u05f4\u2018\u2019\u201c\u201d\u0591-\u05bd\u05bf-\u05c7'
const INSIDE_WORD_RE = new RegExp(`[${INSIDE_WORD}]`, 'g')
const WORD_RE = new RegExp(`[\\p{L}\\p{Nd}][\\p{L}\\p{Nd}${INSIDE_WORD}]*`, 'gu')
const OUTER_SEPARATORS_RE = /^[ \-\u2013\u05be:,.]+|[ \-\u2013\u05be:,.]+$/g

interface Word { key: string; namesNothing: boolean; start: number; end: number }

function wordsOf(text: string): Word[] {
  return [...text.matchAll(WORD_RE)].map((match) => {
    const word = match[0].replace(INSIDE_WORD_RE, '')
    return { key: keyOf(word), namesNothing: WORDS_THAT_NAME_NOTHING.has(word), start: match.index, end: match.index + match[0].length }
  })
}

/** What two spellings of one word have in common. */
function keyOf(word: string): string {
  if (RABBI_FORMS.has(word)) return 'ר'
  if (word.length > 2 && /^[הו]/.test(word)) word = word.slice(1)
  return word.length <= 2 ? word : word[0] + word.slice(1, -1).replace(/[יו]/g, '') + word.at(-1)
}

/**
 * The part of the root that the title does not say: '' when every word of it is in the title; without the
 * title's beginning (two words of it or more, one after another) when the root has that and something else
 * ('ראש יוסף על חולין חלק א': 'חלק א'); otherwise the whole root.
 */
export function addedToTitle(bookTitle: string, root: string): string {
  if (root === bookTitle) return ''
  const words = wordsOf(root)
  const title = wordsOf(bookTitle).filter((word) => !word.namesNothing).map((word) => word.key)
  const named = words.filter((word) => !word.namesNothing)
  if (!named.length) return root
  if (named.every((word) => title.includes(word.key))) return ''

  for (let first = 0; first < words.length; first++) {
    let matched = 0
    let last = first
    for (let i = first; i < words.length && matched < title.length; i++) {
      const word = words[i]!
      if (word.key === title[matched] && !word.namesNothing) { matched++; last = i }
      else if (i === first || !word.namesNothing) break
    }
    if (matched < WORDS_THAT_MAKE_A_NAME) continue
    while (first > 0 && words[first - 1]!.namesNothing) first-- // 'ספר', 'שו"ת' before the name
    return [root.slice(0, words[first]!.start), root.slice(words[last]!.end)]
      .map((part) => part.replace(OUTER_SEPARATORS_RE, '')).filter(Boolean).join(' ')
  }
  return root
}
