/**
 * A list marker typed as text at a paragraph's start, the Space after it included ("- ", "1. ", "א) "): the list it makes
 * (the "paragraph" edit's `list`), or null. As LibreOffice (sw/source/uibase/docvw/edtwin.cxx: on a Space, tried only
 * near the paragraph's start; sw/source/core/edit/autofmt.cxx: pBulletChar, GetDigitLevel - at most two digits, the
 * list's own start from the number typed). Both bullet characters make the first bullet of the library. A Hebrew letter
 * counts as its number (א 1 ... י 10): ours, LibreOffice reads Roman numerals only.
 */
export function typedListMarker(typed: string): string | null {
  if (typed === '- ' || typed === '* ') return 'bullet:•'
  const match = /^(?:(\d{1,2})|([א-י]))([.)]) $/.exec(typed)
  if (!match) return null
  const start = match[1] !== undefined ? Number(match[1]) : match[2]!.charCodeAt(0) - 'א'.charCodeAt(0) + 1
  return `new=${start}:number:${match[1] !== undefined ? 'decimal' : 'hebrew1'}:%1${match[3]}`
}
/** The longest marker ("10. "): a Space further on is never looked at. */
export const LONGEST_TYPED_LIST_MARKER = 4
