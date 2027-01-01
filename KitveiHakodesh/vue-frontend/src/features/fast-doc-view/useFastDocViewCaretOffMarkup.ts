/** The caret put out of what is drawn only (a page's mark, a list's label, the section's mark at the document's end), where nothing can be typed. */
import { EDIT_TRAIL_ON } from './editTrail'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, BLOCK_ROW, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import { positionBeforeEmptyDrawnPart, domText } from '@/features/notebooks/notebookDomText'
import type { Place } from './fastDocViewCaretState'
import { ALL_PLACES, elementOfNode } from './fastDocViewEditorParts'
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { paragraphBesideTable } from './fastDocViewNestedTableEdge'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCaretOffMarkupFunctions {
  caretOutOfBodyMarkup: (at: Place) => Place | null
  caretOutOfLabel: (before?: boolean) => boolean
  caretBeforeMark: () => boolean
  caretOffTableSide: () => boolean
}

export function useFastDocViewCaretOffMarkup({
  host, hostWindow, caretState, kindAt, blockElement, previousParagraph, isEmptySectionEnd, selectionRests, placeCaret, textKnownHere,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'previousParagraph' | 'isEmptySectionEnd' | 'selectionRests' | 'placeCaret' | 'textKnownHere'>) {
  // A caret right after a note's reference mark stands before it (VS Code injected text, cursor stops Left): where the
  // model types. Tried once per place: a browser that puts it back is left alone (typeInPage then types via the model).
  let markStopTried: Node | null = null
  function caretBeforeMark(): boolean {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || caretState.compositionStart || !host.value?.contains(anchor)) return false
    if (EDIT_TRAIL_ON && (hostWindow as unknown as { __fdvNoMarkStop?: boolean }).__fdvNoMarkStop) return false
    const root = (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    const moved = root && positionBeforeEmptyDrawnPart(root, anchor, selection.anchorOffset)
    if (!moved || markStopTried === anchor) { if (!moved) markStopTried = null; return false }
    markStopTried = anchor
    selection.collapse(moved.node, moved.offset)
    selectionRests()
    return true
  }
  /**
   * A caret in body-level markup (the final section break: a block of kind 'other', drawn but not text) goes to the end of
   * the paragraph before, where a key can be typed (Word keeps the caret out of the section mark; VS Code's cursor is always
   * on a text position). The place it went to, or null (not in such markup, or the paragraph before's text not known here).
   */
  function caretOutOfBodyMarkup(at: Place): Place | null {
    if (kindAt(at.block) !== 'other') return null
    const previous = previousParagraph(at.block)
    const text = previous >= 0 ? textKnownHere(previous) : undefined
    if (text === undefined) return null
    const place = { block: previous, offset: text.length, places: ALL_PLACES }
    const element = blockElement(previous)
    if (element) placeCaret(element, Math.min(place.offset, domText(element).length), ALL_PLACES)
    return place
  }

  /** The same now, for a key pressed before the `selectionchange` that would do it: an arrow past the last letter stops in the section's mark. */
  function caretOffMarkup(): void {
    const selection = hostWindow.getSelection(), node = selection?.isCollapsed && !caretState.compositionStart ? selection.anchorNode : null
    const row = node && host.value?.contains(node) ? elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW) : null
    if (row && kindAt(rowBlock(row)) === 'other') caretOutOfBodyMarkup({ block: rowBlock(row), offset: 0 })
  }

  /**
   * A caret in a list label goes to the item's start: the browser's Home (and a click on the label) puts it inside the
   * label, which is locked - no key reaches the text from there, not even an arrow. True when it was moved.
   * `before`: a caret right before the label too (an arrow stops there): on any key but a navigation key, or an arrow would never get past.
   */
  function caretOutOfLabel(before = false): boolean {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || caretState.compositionStart || !host.value?.contains(anchor)) return false
    const next = before ? anchor.childNodes[selection.anchorOffset] : undefined
    const label = next?.nodeType === Node.ELEMENT_NODE && (next as Element).matches('.list-marker') ? next as Element
      : (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest('.list-marker')
    // the label's own paragraph: a table's cells are one block, an offset in it would be the cell before's end
    const paragraph = label?.closest<HTMLElement>(PARAGRAPH_SELECTOR) ?? label?.parentElement
    if (!paragraph) return false
    placeCaret(paragraph, 0)
    return true
  }

  /**
   * A caret beside the section break an empty paragraph ends with (a click on its line: it is drawn after the paragraph)
   * goes into the paragraph: from beside it the browser makes Enter a line break. On Enter only: an arrow may stop there.
   */
  function caretOffSectionBreak(): void {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || caretState.compositionStart || !host.value?.contains(anchor)) return
    const element = anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement
    const row = element?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    const paragraph = root?.querySelector<HTMLElement>(PARAGRAPH_SELECTOR)
    if (!root || !paragraph || paragraph.contains(anchor)) return
    if (kindAt(rowBlock(row)) === 'paragraph' && isEmptySectionEnd(root)) placeCaret(paragraph, 0)
  }

  /** A caret beside a table that stands in a cell (an arrow up or down, a click) goes into the paragraph it counts as being in. True when it was moved. */
  function caretOffTableSide(): boolean {
    const selection = hostWindow.getSelection(), anchor = selection?.anchorNode
    if (!selection?.isCollapsed || anchor?.nodeType !== Node.ELEMENT_NODE || caretState.compositionStart || !host.value?.contains(anchor)) return false
    const row = (anchor as Element).closest<HTMLElement>(BLOCK_ROW), root = row && rowTextRoot(row)
    const paragraph = root && paragraphBesideTable(root, anchor, selection.anchorOffset)
    if (!paragraph) return false
    placeCaret(paragraph, 0)
    return true
  }

  return { caretOffTableSide, caretBeforeMark, caretOutOfBodyMarkup, caretOffMarkup, caretOutOfLabel, caretOffSectionBreak }
}
