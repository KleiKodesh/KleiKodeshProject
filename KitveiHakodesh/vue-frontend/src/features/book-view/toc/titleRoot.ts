/**
 * Whether the root of a book's TOC only says the book's title again. The library often writes the two
 * differently ('חידושי הרמב"ן על שבת' / 'חידושי רמב"ן על שבת'), so the texts are compared word by word:
 * the root is a repeat when every word of it is in the title, apart from quote marks, nikud, a leading
 * he or vav, full or short spelling, the forms of "Rabbi" and words that name nothing.
 * The service has the same rule for the paths it writes (SeforimDbTitleRoot.cs); titleRoot.cases.json tests both.
 */
const WORDS_THAT_NAME_NOTHING = new Set(['על', 'ספר', 'מסכת', 'חלק', 'שות', 'שאלות', 'ותשובות'])
const RABBI_FORMS = new Set(['ר', 'רב', 'רבי', 'רבינו', 'רבנו'])
// Quote marks and nikud (not the maqaf, which parts words)
const INSIDE_WORD_RE = /["'`\u00b4\u05f3\u05f4\u2018\u2019\u201c\u201d\u0591-\u05bd\u05bf-\u05c7]/g

function wordsOf(text: string): string[] {
  return text.replace(INSIDE_WORD_RE, '').split(/[^\p{L}\p{Nd}]+/u).filter(Boolean)
}

/** What two spellings of one word have in common. */
function keyOf(word: string): string {
  if (RABBI_FORMS.has(word)) return 'ר'
  if (word.length > 2 && /^[הו]/.test(word)) word = word.slice(1)
  return word.length <= 2 ? word : word[0] + word.slice(1, -1).replace(/[יו]/g, '') + word.at(-1)
}

export function rootRepeatsTitle(bookTitle: string, root: string): boolean {
  if (root === bookTitle) return true
  const rootWords = wordsOf(root).filter((word) => !WORDS_THAT_NAME_NOTHING.has(word))
  const titleWords = new Set(wordsOf(bookTitle).map(keyOf))
  return rootWords.length > 0 && rootWords.every((word) => titleWords.has(keyOf(word)))
}
