/** Selected text dragged, and text dropped in the document: one edit where it is put, and it goes from where it was. */
import type { Place } from './fastDocViewCaretState'
import { crossesCellParagraph, domText } from '@/features/notebooks/notebookDomText'
import { type WaitingRange, elementOfNode } from './fastDocViewEditorParts'
import { FAST_DOC_VIEW_RANGE_FIELD_CLASS, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR } from './fastDocViewEditableParts'
import { isHiddenParagraph } from './fastDocViewHiddenParagraphs'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

export function useFastDocViewDragAndDrop({
  session, hostWindow, caretState, kindAt, blockElement, placeOf, selectionPlaces, opensOf, unlessRefused, checkRange, isSelectionOverRows, viewSent, waiting, replace,
  insertLines, isOverCells, run, clipboardEnds, cutOffsets, inTurn,
}: Pick<EditorFunctions,
  'session' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'placeOf' | 'selectionPlaces' | 'opensOf' | 'unlessRefused' | 'checkRange' | 'isSelectionOverRows' |
  'viewSent' | 'waiting' | 'replace' | 'insertLines' | 'isOverCells' | 'run' | 'clipboardEnds' | 'cutOffsets' | 'inTurn'>) {
  /** What a drag's end puts in the text or takes out of it (`beforeinput` deleteByDrag, then insertFromDrop). */
  function dragInput(event: InputEvent, type: string, text: string): void {
    const range = event.getTargetRanges()[0], from = range && placeOf(range.startContainer, range.startOffset), to = range && placeOf(range.endContainer, range.endOffset)
    const places: [Place, Place] | null = from && to ? [from, to] : null, moved = dragged
    dragged = type === 'deleteByDrag' ? places : null
    if (dragged) hostWindow.setTimeout(() => { if (dragged === places) dragged = null })
    if (type === 'insertFromDrop' && places) dropText(text, places, moved)
  }

  /** Whether what the browser would delete from [start, end) is for the model to say: over a table's edge (goesOverTable), or over paragraphs hidden whole, whose text would go unseen. */
  function goesOverTableEdge(start: Place, end: Place): boolean {
    if (goesOverTable(start, end)) return true
    for (let block = start.block + 1; block < end.block; block++) if (isHiddenParagraph(kindAt(block), blockElement(block))) return true
    return false
  }
  /** Whether [start, end) leaves a table, enters one, or goes over the edge of a cell's paragraph. */
  function goesOverTable(start: Place, end: Place): boolean {
    if (start.block !== end.block) return kindAt(start.block) === 'table' || kindAt(end.block) === 'table'
    if (kindAt(start.block) !== 'table') return false
    const element = blockElement(start.block)
    return !!element && crossesCellParagraph(domText(element).slice(start.offset, end.offset))
  }

  /**
   * What a drag moves, between the browser's `deleteByDrag` and the `insertFromDrop` right after it, in the same task (Chromium drag_controller.cc DragController::ConcludeEditDrag makes both) and not a moment longer: dropped on another
   * editor (the find box, a note's field), nothing follows here and it stays, whatever is dropped here later. (LibreOffice: only the drop that copied it deletes, swdtflvr.cxx SwTransferable::PrivateDrop; VS Code holds it for one drag, dnd.ts _onEditorMouseDrop.)
   */
  let dragged: [Place, Place] | null = null
  /**
   * Text dropped at `at`, which the drop says, not the caret (VS Code dnd.ts _onEditorMouseDrop, dragAndDropCommand.ts), and then `moved`, where it was dragged from, taken out: what cannot be taken out is
   * not put in, as a cut is refused, and a drop that is refused leaves it where it was (LibreOffice swdtflvr.cxx SwTransferable::PrivateDrop copies first too, and deletes only if that was done).
   */
  function dropText(text: string, at: [Place, Place], moved: [Place, Place] | null): void {
    const opens = opensOf(null), sent = viewSent()
    let end: Place | null = null
    const insert = unlessRefused(async () => {
      if (moved) {
        const taken = await checkRange(...moved), { start, end, sides } = await clipboardEnds(...taken)
        await session.selectionCopy(start.block, start.offset, end.block, end.offset, { ...sides, ...cutOffsets(...taken) })
      }
      return (end = await insertLines(at[0], at[1], text))
    })
    const remove = moved && (async () => {
      if (!end) return null
      const caret: WaitingRange = { places: [{ ...end, inModel: true }, { ...end, inModel: true }], isLoose: true }
      waiting.add(caret)
      try { await replace(moved[0], moved[1], '', { ofSelection: true }) } finally { waiting.delete(caret) }
      return caret.places?.[1] ?? null
    })
    inTurn(() => run(insert, false, { places: at }, opens, sent), false, undefined, { places: at })
    if (moved && remove) inTurn(() => run(remove, false, { places: moved }, opens, sent), false, undefined, { places: moved })
  }

  /**
   * Selected text dragged: inside one row the browser's own move. Over two rows it would take what stands between them out of the document
   * and put it in as text (a page's footer, the lines a page holds hidden), what is not drawn it does not have, and it moves text only: a
   * picture, a note's mark or a field among it would be gone. Something else dragged while text is selected (a picture beside it): Chromium
   * deletes the selected text at the drop. Cells would go as the text between two places, a cell's paragraphs without what is
   * between them, a field or a link as its text alone. None of these drags begins.
   * (LibreOffice moves cells as cells: swdtflvr.cxx SwTransferable::PrivateDrop; not made here.)
   */
  function onDragStart(event: DragEvent): void {
    const selection = hostWindow.getSelection()
    if (caretState.virtual) { event.preventDefault(); return }
    if (!selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    // (a tab is text there)
    const isInOne = () => !!elementOfNode(range.commonAncestorContainer)?.closest(`.${FAST_DOC_VIEW_RANGE_FIELD_CLASS}, a[href]`)
    const hasDrawn = () => isInOne() || [...range.cloneContents().querySelectorAll(`${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}, .${FAST_DOC_VIEW_RANGE_FIELD_CLASS}, a[href]`)].some((part) => !part.matches('.tab'))
    const places = selectionPlaces()
    if (!range.intersectsNode(event.target as Node) || isSelectionOverRows() || isOverCells.value || !places || goesOverTable(...places) || hasDrawn()) event.preventDefault()
  }

  return { dragInput, goesOverTableEdge, onDragStart }
}
