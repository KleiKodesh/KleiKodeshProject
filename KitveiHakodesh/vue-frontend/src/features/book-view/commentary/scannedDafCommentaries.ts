/**
 * The commentaries printed on the Talmud's scanned daf itself: over the scan (the book view's
 * PDF mode) the commentary panels leave them out - the reader already sees them on the page.
 * Matched by the group's title: "<commentary> [על] [a word more] <tractate>" (the commentary list
 * drops the "על"; Hagahot HaBach's title may carry a word more).
 */
const PRINTED_ON_THE_DAF = ['רש"י', 'תוספות', 'הגהות הב"ח']

export function isPrintedOnScannedDaf(commentaryTitle: string, bookTitle: string): boolean {
  if (!bookTitle || !commentaryTitle.endsWith(' ' + bookTitle)) return false
  const name = commentaryTitle.slice(0, -bookTitle.length - 1).replace(/ על$/, '')
  return PRINTED_ON_THE_DAF.some((printed) => name === printed || name.startsWith(printed + ' '))
}
