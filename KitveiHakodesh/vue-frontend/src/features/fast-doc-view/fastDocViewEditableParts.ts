/**
 * The editing shape of FastDocView text (the coming editing step): a row is never its own editing host. The scroller's
 * row container becomes the one contenteditable host, so the caret crosses rows; each block's text root carries
 * `FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE` (where a block's typed text starts), and every part drawn rather than typed is
 * marked contenteditable="false" - the library's (in the block HTML) and the DOM the directives add (tab spans).
 */
import { PLACE_SELECTOR } from './fastDocViewPlaceMarks'

/** On a block's text element when the view is editable: the root of that block's typed text. */
export const FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE = 'data-fast-doc-view-text-root'

/** The ghost text of an inline suggestion (useFastDocViewInlineCompletion): drawn in the line, never its text. */
export const GHOST_TEXT_CLASS = 'fast-doc-view-ghost-text'

/** A page or column break of a .docx (w:br w:type="page" / "column"): drawn, never entered, one '\n' of the text (notebookDomText.ts lockedText). */
export const FAST_DOC_VIEW_BREAK_SELECTOR = '.page-break, .column-break'

/** Around a field that is one character of its paragraph's text (the library's DocxNoteFields.DrawnClass). */
export const FAST_DOC_VIEW_FIELD_CLASS = 'field-object'
/** Around a field whose text is the paragraph's own and that is no link (the library's DocxNoteFields.DrawnRangeClass): typed in, its two ends known. */
export const FAST_DOC_VIEW_RANGE_FIELD_CLASS = 'range-field'

/** The empty line a page draws for a paragraph mark that stands after a break (pagedFlow.ts markLine): the page's, never text. */
export const PAGE_MARK_LINE_CLASS = 'paged-mark-line'
/** The line of a paragraph's own mark: not the ones a page draws before a break without text (pagedFlow.ts markBreaksWithoutText). */
export const PAGE_LAST_MARK_LINE = `.${PAGE_MARK_LINE_CLASS}:not(.paged-mark-before)`
/** The <br> that holds the empty line after a manual break ending a paragraph (the library's WordLastLineHtml): no character of the text. */
export const LAST_LINE_CLASS = 'last-line'
/** Around it where the paragraph mark's line is not as high as the break's run: the line then stands outside that run. */
export const MARK_LINE_CLASS = 'mark-line'
/** Takes out of `root` the lines after a last break, but `kept`. */
export function removeLastLines(root: Element, kept?: Element): void {
  for (const line of [...root.getElementsByClassName(LAST_LINE_CLASS)]) if (line !== kept) (line.parentElement!.classList.contains(MARK_LINE_CLASS) ? line.parentElement! : line).remove()
}
/** On a break of the file that LibreOffice counts with the one beside it: hidden on the pages, still a character of the text (pagedFlow.ts joinWaitingBreaks). */
export const PAGE_BREAK_JOINED_SELECTOR = '.paged-break-joined'

/**
 * The parts of a block's HTML that are drawn, not typed: field results, note marks, list labels, tab fills,
 * pictures, shapes, charts, math, form controls, breaks. In editable text the caret never enters them.
 */
export const FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR = [
  // (a field that is one character is one of these: FAST_DOC_VIEW_FIELD_CLASS)
  '[data-field]', '[class^="field-"]', '[class*=" field-"]',
  '.note-reference', '.note-mark', '.footnote-marker', '.list-marker', '.te-label', '.tab', '.toc-leader',
  'img', 'svg', '.word-picture', '.word-shape', '.word-chart', '.word-art', '[data-fontwork]', '[data-autogrow]',
  '.omath', '.odf-formula', '.form-checkbox', '.image-placeholder', '.unsupported',
  FAST_DOC_VIEW_BREAK_SELECTOR, '.section-break', `.${PAGE_MARK_LINE_CLASS}`,
  // the header rows a page repeats over a table cut by the page before: a copy (pagedFlow.ts repeatHeaderOverCut)
  '.paged-repeated-header',
  `.${GHOST_TEXT_CLASS}`,
  // what has a place of its own and no letter: nothing is typed in it; the second, the rest of one a page break cuts (pagedFlow.ts liftBreak)
  PLACE_SELECTOR, '[data-paged-of-place]',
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

/**
 * A block's row in either view: the continuous view's scroller row ([data-index], its text root inside it) or a block
 * drawn on a page of the Pages view (.paged-block[data-block], its own text root; a block cut by a page edge is drawn on
 * both pages).
 */
export const BLOCK_ROW = '[data-index], .paged-block[data-block]'
/** The block a row draws. */
export const rowBlock = (row: HTMLElement) => Number(row.dataset.index ?? row.dataset.block)
/**
 * Whether the two ends of a range stand in two drawn rows: two blocks, or one block that a page's edge cuts, in the copies of two pages.
 * What lies between them in the document is then not the text between them (the hidden rest of a copy, the pages' footers and headers), so
 * nothing the browser does by itself to such a range is right: it is copied, cut, typed over and composed over by the model.
 */
export function isOverRows(range: { startContainer: Node; endContainer: Node }): boolean {
  if (range.startContainer === range.endContainer) return false
  const [start, end] = [range.startContainer, range.endContainer].map((node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest(BLOCK_ROW) ?? null)
  return start !== end
}
/** A row's text root (the row itself on a page). */
export const rowTextRoot = (row: HTMLElement) => row.matches(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ? row : row.querySelector<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)

/** A note's reference mark in a block's HTML (the library's <sup class="note-reference" data-note-kind data-note-id>). */
export const NOTE_REFERENCE = '.note-reference[data-note-kind]'

/**
 * The note references of one drawn copy of a block, in body order (`kind`: only that kind). Every copy of a block cut by a
 * page edge is the whole block, clipped (pagedFlow), so the place among them is the same in each copy; only the header rows
 * a page repeats over a cut table (.paged-repeated-header, a copy) are not the block's own and are left out.
 */
export function blockNoteReferences(row: Element, kind?: string): HTMLElement[] {
  const selector = kind === undefined ? NOTE_REFERENCE : `.note-reference[data-note-kind="${kind}"]`
  return [...row.querySelectorAll<HTMLElement>(selector)].filter((element) => !element.closest('.paged-repeated-header'))
}

/**
 * A double click on a field that is one character selects it, a word of its own (LibreOffice: SwCursor::SelectWordWT, swcrsr.cxx, the word boundary around the
 * field's one character). The browser selects nothing there: its own word selection does not go into a part that is not typed in. True when it did.
 */
export function selectClickedField(event: MouseEvent, selection: Selection | null): boolean {
  const field = event.button === 0 && !event.shiftKey ? (event.target as Element | null)?.closest?.(`.${FAST_DOC_VIEW_FIELD_CLASS}`) : null
  const parent = field?.parentNode
  if (!parent || !selection) return false
  const at = [...parent.childNodes].indexOf(field as ChildNode)
  selection.setBaseAndExtent(parent, at, parent, at + 1)
  return true
}

/**
 * What the key pressed asks for. Beside a part that is not typed in (a picture) Chromium takes the caret for one in plain text and gives Enter as a line break
 * (editor_command.cc: insertNewline makes a paragraph only where the selection's node is richly editable); Enter is a paragraph wherever the caret is, Shift+Enter a break.
 */
export const pressedInputType = (type: string, isPlainEnter: boolean): string => type === 'insertLineBreak' && isPlainEnter ? 'insertParagraph' : type
/** An Enter that asks for a new paragraph, as Chromium's keys do (editing_behavior.cc kKeyboardCodeKeyDownEntries: with Shift alone a line break). */
export const isParagraphEnter = (event: KeyboardEvent): boolean => event.key === 'Enter' && (!event.shiftKey || event.altKey)
