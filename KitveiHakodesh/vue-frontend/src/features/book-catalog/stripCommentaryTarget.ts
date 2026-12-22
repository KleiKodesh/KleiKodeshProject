// Cards show the path under the title, so the word "על" in "<commentary> על <book>" is
// dropped; the book's name stays (issue #452: "רש"י על בראשית" -> "רש"י בראשית").
// "על התורה" is kept whole — it names the work itself.
const ON_WORD = /\s+על\s+(?!התורה(?:\s|$))/

/** Title without the word "על" before the book it comments on, unless it is "על התורה". */
export function stripCommentaryTarget(title: string): string {
  return title.replace(ON_WORD, ' ')
}
