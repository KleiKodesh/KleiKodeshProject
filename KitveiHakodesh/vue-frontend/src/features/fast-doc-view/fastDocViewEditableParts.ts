/**
 * The editing shape of FastDocView text (the coming editing step): a row is never its own editing host. The scroller's
 * row container becomes the one contenteditable host, so the caret crosses rows; each block's text root carries
 * `FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE` (where a block's typed text starts), and every part drawn rather than typed is
 * marked contenteditable="false" - the library's (in the block HTML) and the DOM the directives add (tab spans).
 */

/** On a block's text element when the view is editable: the root of that block's typed text. */
export const FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE = 'data-fast-doc-view-text-root'

/**
 * The parts of a block's HTML that are drawn, not typed: field results, note marks, list labels, tab fills,
 * pictures, shapes, charts, math, form controls, breaks. In editable text the caret never enters them.
 */
export const FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR = [
  '[data-field]', '[class^="field-"]', '[class*=" field-"]',
  '.note-reference', '.note-mark', '.footnote-marker', '.list-marker', '.te-label', '.tab', '.toc-leader',
  'img', 'svg', '.word-picture', '.word-shape', '.word-chart', '.word-art', '[data-fontwork]', '[data-autogrow]',
  '.omath', '.odf-formula', '.form-checkbox', '.image-placeholder', '.unsupported',
  '.page-break', '.column-break', '.section-break',
].join(',')

/** Marks every `selector` match inside `root` contenteditable="false" when `root` is an editable block's text root. */
export function lockDrawnPartsIfEditable(root: Element, selector: string): void {
  if (!root.hasAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE)) return
  for (const element of root.querySelectorAll(selector)) element.setAttribute('contenteditable', 'false')
}

/** `editable` was switched on a drawn row: its `selector` matches locked or unlocked to follow (nothing redrawn). */
export function syncDrawnPartLocks(root: Element, selector: string): void {
  if (root.hasAttribute(FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE)) lockDrawnPartsIfEditable(root, selector)
  else for (const element of root.querySelectorAll(selector)) element.removeAttribute('contenteditable')
}
