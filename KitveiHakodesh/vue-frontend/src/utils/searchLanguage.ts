/** The library search's operator signs (queryWordSyntax / the service's UserSpaceFolderSearchQuery) and quotes for phrases. */
const LANGUAGE_SIGNS = /[*%~?^+=|"]/

/**
 * Whether typed text is read in the library search's query language: several words, or any
 * operator sign. A single plain word stays the substring search (the service decides the same).
 */
export function needsSearchLanguage(text: string): boolean {
  const typed = text.trim()
  return typed.split(/\s+/).filter(Boolean).length > 1 || LANGUAGE_SIGNS.test(typed)
}
