/** The virtual selection (Ctrl+A, Ctrl+Shift+Home / End; CaretState.virtual): its ends, and the DOM selection drawn for it, where its rows are; and any two places selected in the drawing. */
import type { Edge, Place, VirtualSelection } from './fastDocViewCaretState'
import { shallowRef, type ShallowRef } from 'vue'
import { elementOfNode, ROOT_SELECTOR, ALL_PLACES } from './fastDocViewEditorParts'
import { BLOCK_ROW, rowTextRoot, rowBlock } from './fastDocViewEditableParts'
import { domText } from '@/features/notebooks/notebookDomText'
import { samePlace } from './fastDocViewPlaces'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewVirtualSelectionFunctions {
  selectPlaces: (start: Place, end: Place) => boolean
  selectVirtual: (start: Edge, end: Edge, draw: (selection: Selection, root: HTMLElement) => void, opens?: number, isBackward?: boolean) => void
  drawVirtual: (given: Pick<VirtualSelection, 'start' | 'end' | 'isBackward'>, selection: Selection, root: HTMLElement) => void
  selectDocument: () => void
  virtualShown: () => boolean
  virtualEnds: ShallowRef<Place[], Place[]>
  hasVirtualFallen: ({ shown }: VirtualSelection) => boolean
  keepVirtual: (kept: VirtualSelection) => void
  drawnSelection: () => { range: StaticRange; inside: Node[]; } | null
}

export function useFastDocViewVirtualSelection({
  host, hostWindow, caretState, blockElement, elementShowing, placeOf, opensOfPlaces, revealCaretLine, cells, selectionRests, placeCaret, sendTyping, modelCaretFor,
  modelSelectionFor, caretMoves, leftAt, rangeNow, caretToEdge,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'blockElement' | 'elementShowing' | 'placeOf' | 'opensOfPlaces' | 'revealCaretLine' | 'cells' | 'selectionRests' | 'placeCaret' |
  'sendTyping' | 'modelCaretFor' | 'modelSelectionFor' | 'caretMoves' | 'leftAt' | 'rangeNow' | 'caretToEdge'>) {
  /** The DOM selection is still the one drawn for the virtual selection (else the user selected something else). */
  function virtualShown(): boolean {
    const shown = caretState.virtual?.shown
    const selection = hostWindow.getSelection()
    if (!shown || !selection || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    return range.startContainer === shown.start[0] && range.startOffset === shown.start[1]
      && range.endContainer === shown.end[0] && range.endOffset === shown.end[1]
  }

  /** Selects from `start` to `end`; the DOM shows the mounted part (`draw` selects it). */
  function selectVirtual(start: Edge, end: Edge, draw: (selection: Selection, root: HTMLElement) => void, opens = opensOfPlaces([start, end]), isBackward = false): void {
    sendTyping()
    caretState.modelCaret = null      // a selection made now (by the user or put back by code) is where the next key goes
    caretState.virtual = { start, end, shown: null, fate: { isReplaced: false }, opens, isBackward }
    virtualEnds.value = [start, end].filter((edge): edge is Place => typeof edge !== 'string')
    showVirtual(caretState.virtual, draw)
  }
  function showVirtual(made: VirtualSelection, draw: (selection: Selection, root: HTMLElement) => void): void {
    const root = host.value
    const selection = hostWindow.getSelection()
    if (!root || !selection) return
    draw(selection, root)
    if (selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    drawnSelection = drawnNow(range, root)
    made.shown = { start: [range.startContainer, range.startOffset], end: [range.endContainer, range.endOffset], inside: drawnSelection.inside }
    selectionRests()
  }
  /** `range` as it is drawn, and what holds its ends: where the browser puts them once their drawing goes. */
  function drawnNow(range: Range, root: HTMLElement): { range: StaticRange; inside: Node[] } {
    const inside: Node[] = []
    for (const node of [range.startContainer, range.endContainer])
      for (let above = node.parentNode; above && root.contains(above); above = above.parentNode) inside.push(above)
    return { range: new StaticRange(range), inside }
  }
  /** Draws a virtual selection from its ends, as far as their rows are drawn; its caret (`isBackward`: the start) stays the end the browser moves. */
  function drawVirtual({ start, end, isBackward }: Pick<VirtualSelection, 'start' | 'end' | 'isBackward'>, selection: Selection, root: HTMLElement): void {
    const [anchor, caret] = isBackward ? [end, start] : [start, end]
    const drawn = [anchor, caret].find((edge): edge is Place => typeof edge !== 'string' && !!blockElement(edge.block))
    if (!drawn) { selection.selectAllChildren(root); return }
    if (typeof anchor !== 'string' && typeof caret !== 'string' && blockElement(anchor.block) && blockElement(caret.block)) { selectPlaces(anchor, caret); return }
    placeCaret(blockElement(drawn.block)!, drawn.offset, drawn.places)
    const { focusNode, focusOffset } = selection
    const edge = drawn === start ? root.childNodes.length : 0
    if (!focusNode) return
    if (drawn === caret) selection.setBaseAndExtent(root, edge, focusNode, focusOffset)
    else selection.extend(root, edge)
  }
  /** The places a virtual selection ends at: their rows drawn again, it is shown again (keepVirtual). */
  const virtualEnds = shallowRef<Place[]>([])
  /**
   * The DOM's selection is what a row or page taken out, or moved into another one, left of the one shown: the browser puts an end whose node goes in what held it,
   * and there it stays when the node is back. Any other one the user made
   * (by touch, a page drawn again before its selectionchange comes).
   */
  function hasVirtualFallen({ shown }: VirtualSelection): boolean {
    const range = rangeNow()
    if (!shown || !range) return false
    const { start, end, inside } = shown, isGone = !start[0].isConnected || !end[0].isConnected
    // (rows taken out or put in where an end stands on the text as a whole: its count of them moves)
    /** `was`: the end shown, at `node` now. Still there, or left by its row. */
    const isLeft = ([was, at]: [Node, number], node: Node, offset: number) => (node === was && (offset === at || node === host.value))
      // (what holds the rows holds no caret of the user's; inside a row it may)
      || (inside.includes(node) && (isGone || !elementOfNode(node)?.closest(ROOT_SELECTOR)))
    return isLeft(start, range.startContainer, range.startOffset) && isLeft(end, range.endContainer, range.endOffset)
  }
  /**
   * The row or page a virtual selection was drawn in was drawn again or taken out, which takes the DOM's selection with it: shown again, never the user's own
   * selection for that (VS Code: the selection is the model's, the view only draws it: cursor.ts CursorsController.getSelections). Shown without a row of one
   * of its ends (drawVirtual): shown from there once that row is back.
   */
  function keepVirtual(kept: VirtualSelection): void {
    const { shown } = kept
    if (caretState.dragPointer || !shown || !hasVirtualFallen(kept)) return
    const isRowBack = [kept.start, kept.end].some((edge) => {
      const element = typeof edge === 'string' ? null : blockElement(edge.block)
      return !!element && !element.contains(shown.start[0]) && !element.contains(shown.end[0])
    })
    if (!virtualShown() || isRowBack) showVirtual(kept, (selection, root) => drawVirtual(kept, selection, root))
  }

  /** Ctrl+A: in a table its cell first, then the table (select.cxx SwWrtShell::SelAll), then the document. */
  function selectAll(): void {
    const inTable = caretState.virtual ? null : cells.allStep()
    if (!inTable) { selectDocument(); return }
    const [start, end] = inTable
    caretState.isUsersSelection = true
    hostWindow.getSelection()!.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
  }
  function selectDocument(): void {
    selectVirtual('documentStart', 'documentEnd', (selection, root) => selection.selectAllChildren(root))
  }

  /** Ctrl+Shift+Home / End: the selection reaches the document's start / end from where it is anchored now. */
  function extendToDocumentEdge(toEnd: boolean, movesBefore = caretMoves()): void {
    const selection = hostWindow.getSelection()
    const { anchorNode, anchorOffset = 0 } = selection ?? {}
    if (!anchorNode) return
    // in a table: to the end (start) of its cell's text (run in LibreOffice: FastDocView NOTES.md, "Selecting table cells")
    const inCell = caretState.virtual || anchorLeftAt(movesBefore) ? null : cells.textEdge(toEnd)
    if (inCell) { selection!.extend(inCell.node, inCell.offset); revealCaretLine(); return }
    const anchor = anchorLeftAt(movesBefore) ?? placeOf(anchorNode, anchorOffset, true)
    if (!anchor) return
    // (back to where Select All begins: nothing is selected, the caret there; cursorMoveCommands.ts selectAll)
    if (!toEnd && anchor === 'documentStart') {
      caretToEdge('documentStart', caretMoves())
      return
    }
    selectVirtual(toEnd ? anchor : 'documentStart', toEnd ? 'documentEnd' : anchor, (shown, root) => {
      const edge = toEnd ? root.childNodes.length : 0
      if (typeof anchor === 'string') { shown.selectAllChildren(root); return }
      const element = blockElement(anchor.block)
      if (element?.contains(anchorNode)) { shown.setBaseAndExtent(anchorNode, anchorOffset, root, edge); return }
      if (element) placeCaret(element, anchor.offset, anchor.places)
      else {
        // its row out of the window: all the rows, or, when it is past them, none (from the text next to that edge: no collapsed selection, which is a caret)
        const rows = root.querySelectorAll<HTMLElement>(BLOCK_ROW), last = rows[toEnd ? rows.length - 1 : 0], text = last && rowTextRoot(last)
        if (!text || (toEnd ? anchor.block < rowBlock(last) : anchor.block > rowBlock(last))) { shown.setBaseAndExtent(root, root.childNodes.length - edge, root, edge); return }
        placeCaret(text, toEnd ? domText(text).length : 0, toEnd ? ALL_PLACES : 0)
      }
      shown.extend(root, edge)
    }, undefined, !toEnd)
  }
  /** Where the selection a key pressed at `moves` acts on was begun: VS Code's selectionStart, which stays (cursorCommon.ts SingleCursorState.move); null: the drawing's. */
  function anchorLeftAt(moves: number): Edge | null {
    const selected = leftAt.get(moves)?.selected ?? caretState.virtual
    return selected ? (selected.isBackward ? selected.end : selected.start) : modelSelectionFor(moves)?.from ?? modelCaretFor(moves)
  }
  /** The DOM selection as the editor's own was drawn (selectPlaces, selectVirtual). */
  let drawnSelection: ReturnType<typeof drawnNow> | null = null

  /** Selects [start, end) in the drawn rows; false when a row is not drawn. */
  function selectPlaces(start: Place, end: Place): boolean {
    const endElement = elementShowing(end)
    const startElement = start.block === end.block ? endElement : elementShowing(start)
    const selection = hostWindow.getSelection()
    if (!startElement || !endElement || !selection) return false
    caretState.isUsersSelection = false
    placeCaret(endElement, end.offset, end.places)
    if (selection.rangeCount === 0) return false
    const endRange = selection.getRangeAt(0)
    const [endNode, endOffset] = [endRange.startContainer, endRange.startOffset]
    placeCaret(startElement, start.offset, start.places)
    selection.extend(endNode, endOffset)
    cells.putBack(!samePlace(start, end) && !!(start.isCell ?? end.isCell))      // (put back backwards, the selection's start is `end`)
    drawnSelection = drawnNow(selection.getRangeAt(0), host.value!)
    selectionRests()
    return true
  }

  return { virtualShown, selectVirtual, drawVirtual, virtualEnds, hasVirtualFallen, keepVirtual, selectAll, selectDocument, extendToDocumentEdge, anchorLeftAt, selectPlaces,
    drawnSelection: () => drawnSelection }
}
