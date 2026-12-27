/**
 * Blanks and tabs in the HTML of a copy, for all who read it. Word knows no white-space, only its own marks, and writes them itself so: repeated blanks
 * as no-break ones and a blank in mso-spacerun, a tab in mso-tab-count (FastDocView's scripts/word-copied-blanks-probe.ps1; blanks alone fall together
 * there, marked too). The tab stays a tab character, which a browser and LibreOffice keep by white-space; LibreOffice reads that on a paragraph only
 * (svxcss1.cxx ParseCSS1_white_space, swhtml.cxx SwHTMLParser::NewPara SetPreserveSpaces). Read back by fastDocViewPasteHtml.ts; the service's
 * own HTML has the same (DocxClipboardHtml.cs WithBlanksKept).
 */
const PIECE = /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+/g
/** The paragraphs whose blanks the drawing keeps (WordDocumentHtmlStylesheet.cs, MarkupWindowedDocument.cs .text-line). */
const PARAGRAPH = /^<(?:p|h[1-6])[\s>]|^<\w+\s[^>]*class="[^"]*\b(?:word-paragraph-block|text-line)\b/i
const LINE_EDGE = 'br|p|h[1-6]|div|li|ul|ol|table|tbody|thead|tfoot|tr|td|th'
const isLineEdge = new RegExp(`^</?(?:${LINE_EDGE})[\\s>/]`, 'i')
const lineEndsHere = new RegExp(`(?:</(?!(?:${LINE_EDGE})>)\\w+>)*</?(?:${LINE_EDGE})[\\s>/]`, 'iy')

/** `isStart`: before it stands a blank or the line's start, `isEnd`: after it the line's end - there one blank alone would be lost too. */
const markedBlanks = (text: string, isStart: boolean, isEnd: boolean) => text.replace(/\t| +/g, (blanks, at: number) => {
  if (blanks === '\t') return '<span style="mso-tab-count:1">\t</span>'
  const isFirst = isStart && at === 0, isLast = isEnd && at + blanks.length === text.length
  if (blanks.length === 1 && !isFirst && !isLast) return blanks
  return `<span style="mso-spacerun:yes">${'&nbsp;'.repeat(Math.max(blanks.length - 1, 1))}${blanks.length > 1 ? ' ' : ''}</span>`
})

/** Raised or lowered text as the page draws it (FastDocView WordRunFormatting.ToCss). */
const DRAWN_RAISE = /(vertical-align:(?:super|sub);)font-size:[\d.]+(?:pt|%);line-height:0;/

/** (Raised text goes out with its run's own size, which stands around it: the smaller one is the page's drawing of it, and pasted it would be the text's size.) */
export function withBlanksKept(html: string): string {
  let drawings = 0      // inside an <svg>: no spans there
  let isStart = true      // (Word drops one blank a copied part of a line begins with; one at its end it keeps)
  return html.replace(PIECE, (piece, at: number) => {
    if (piece[0] !== '<') {
      if (drawings > 0 || piece.includes('\n')) return piece
      lineEndsHere.lastIndex = at + piece.length
      const marked = markedBlanks(piece, isStart, lineEndsHere.test(html))
      isStart = piece.endsWith(' ')
      return marked
    }
    if (isLineEdge.test(piece)) isStart = true
    if (/^<svg\b/i.test(piece) && !piece.endsWith('/>')) drawings++
    else if (/^<\/svg\b/i.test(piece)) drawings--
    if (!PARAGRAPH.test(piece) || /style="[^"]*white-space/i.test(piece)) return piece.replace(DRAWN_RAISE, '$1')
    return / style="/i.test(piece) ? piece.replace(/ style="/i, ' style="white-space: pre-wrap; ') : piece.replace(/^<\w+/, '$& style="white-space: pre-wrap"')
  })
}
