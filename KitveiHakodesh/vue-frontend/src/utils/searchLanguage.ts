/** The library search's operator signs (queryWordSyntax / the service's UserSpaceFolderSearchQuery) and quotes for phrases. */
const LANGUAGE_SIGNS = /[*%~?^+=|"]/

/**
 * Whether text is read in the library search's query language by the library search: several words, or any
 * operator sign. A single plain word stays the substring search (the service decides the same).
 */
export function needsSearchLanguage(text: string): boolean {
  const typed = text.trim()
  return typed.split(/\s+/).filter(Boolean).length > 1 || LANGUAGE_SIGNS.test(typed)
}

/** Signs that are always the query language's; a '?' only before a letter (at a word's end it is punctuation). */
const OPERATORS = /[*%~^+=|]|\?(?=\p{L})/u
/** A phrase in quotes: from a word's start to a word's end. A '"' inside a word is an abbreviation's. */
const QUOTED_PHRASE = /(?:^|\s)"[^"\s].*"(?=\s|$)/

/**
 * Whether text typed in a document's search (book, commentary, PDF, FastDocView's reader) asks for the query language: an operator or a quoted phrase.
 * Anything else, several words included, is matched as it stands (searchPhrase.ts).
 */
export function hasSearchOperators(text: string): boolean {
  const typed = text.trim()
  return OPERATORS.test(typed) || QUOTED_PHRASE.test(typed)
}

/** The query language's options for typed text in a book: the words in order, next to each other. */
export const TYPED_SEARCH_LANGUAGE = { maxWordDistance: 0, requireOrdered: true } as const

/**
 * The query language's options for a document's search text, or null when it is matched as it stands. `opened`: the options of the
 * library / folder search that opened the document with this very text, not edited since; its rules stay (else its hit may not match).
 */
export function documentSearchLanguage<Language extends object>(text: string, opened: Language | null): Language | typeof TYPED_SEARCH_LANGUAGE | null {
  if (opened) return needsSearchLanguage(text) ? opened : null
  return hasSearchOperators(text) ? TYPED_SEARCH_LANGUAGE : null
}
