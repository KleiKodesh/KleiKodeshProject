/**
 * The library marks what has a place of its own in the text but no length there (a picture, a symbol, a control, an insertion), so that an
 * edited page counts them beside the caret as the service does (DocxBlockHtmlRenderer.cs PlaceAttribute): the attribute last in the tag of the
 * one element drawn, else an element around what is drawn. Nothing else has a use for them: a view that is not edited and a copy take them
 * out, and have the text whole, not cut at a mark's tags. `kept`: it shows letters no press beside it takes (a content control, an insertion: the library's
 * DocxRangeContent.Item.IsKept).
 */
export const PLACE_SELECTOR = '[data-place], fdv-place'

const PLACE_MARK = /<\/?fdv-place(?: kept)?>| data-place(?:="kept")?(?=>)/g
export const KEPT_PLACE_SELECTOR = '[data-place="kept"], fdv-place[kept]'

export function withoutPlaceMarks(html: string): string {
  return html.includes('-place') ? html.replace(PLACE_MARK, '') : html
}

/** The same in a drawing, a copy of what is on the page. */
export function removePlaceMarks(drawing: HTMLElement): void {
  for (const marked of drawing.querySelectorAll('[data-place]')) marked.removeAttribute('data-place')
  for (const around of drawing.querySelectorAll('fdv-place')) around.replaceWith(...around.childNodes)
}

/**
 * How many marks a block's HTML has, and how many are drawn: with the same letters these alone say whether it is drawn from that HTML. A page adds copies (the header rows over a
 * cut table) and puts an object it places elsewhere in a template: removePageDrawing (pagedFlow.ts) takes the first out and the second back, and so it is counted.
 */
export const placeMarksIn = (html: string): number => html.includes('-place') ? (html.match(PLACE_MARK) ?? []).filter((mark) => mark !== '</fdv-place>').length : 0
export function placeMarksDrawn(root: Element): number {
  const marksIn = (part: ParentNode) => part.querySelectorAll(PLACE_SELECTOR).length
  const own = marksIn(root) - [...root.querySelectorAll('.paged-repeated-header')].reduce((sum, header) => sum + marksIn(header), 0)
  return [...root.querySelectorAll<HTMLTemplateElement>('template.paged-object-kept')].reduce((sum, kept) => kept.closest('.paged-repeated-header') ? sum : sum + marksIn(kept.content), own)
}
