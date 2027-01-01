/** What a find landed on, or what was selected when the focus went to a field: shown while the text has not the focus, and selected again when it comes back. */
import type { Place } from './fastDocViewCaretState'
import { cellRanges } from './useFastDocViewCellSelection'
import { domPosition } from '@/features/notebooks/notebookDomText'
import { useEventListener } from '@vueuse/core'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewFoundSelectionFunctions {
  selectionIsDrawn: () => void
  landedSelection: () => [Place, Place] | null
}

export function useFastDocViewFoundSelection({
  host, hostWindow, caretState, elementShowing, caretAway, selectionPlaces, placeOfEdge, caretPlace, selectionMade, selectPlaces, userMovedCaret, isSelectedBackward,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'elementShowing' | 'caretAway' | 'selectionPlaces' | 'placeOfEdge' | 'caretPlace' | 'selectionMade' | 'selectPlaces' |
  'userMovedCaret' | 'isSelectedBackward'>) {
  /** The selection is the drawing's now: the user's, or one a key that waited its turn made (no move after the keys behind it). */
  function selectionIsDrawn(): void {
    caretState.typedCaret = null
    selectionMade.value = null
    caretState.modelCaret = null
    if (landedSelection) drawInactiveSelection(null)
    landedSelection = null
    isSelectionFound = false
  }

  /**
   * Find landed on a match (a user command): the selection is the match at once, as VS Code's find sets the editor's
   * selection (findModel.ts _setCurrentFindMatch: setSelection, then revealRangeInCenterIfOutsideViewport). The find box
   * keeps the focus (VS Code: the selection is drawn inactive meanwhile; closeFindWidget then calls editor.focus(),
   * findController.ts closeFindWidget). Here the page has one DOM selection and it follows the focus, so while the focus
   * is outside the text the match is drawn as an inactive selection (a CSS highlight) and the DOM selection is set when
   * the text gets the focus back; with the focus in the text it is set at once. Keys queued meanwhile go to the match.
   */
  let landedSelection: [Place, Place] | null = null
  /** The held selection's caret is at its start. */
  let isHeldBackward = false
  /** The selection is where a find put it: VS Code's cursor moved by the program, not by the user (CursorChangeReason.Explicit). */
  let isSelectionFound = false
  const INACTIVE_SELECTION = 'fast-doc-view-inactive-selection'
  function drawInactiveSelection(places: [Place, Place] | null): void {
    const registry = (hostWindow as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
    const HighlightClass = (hostWindow as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!registry || !HighlightClass) { if (places) console.warn('[FastDocView] no CSS highlights: the find match is not drawn as a selection'); return }
    registry.delete(INACTIVE_SELECTION)
    if (!places) return
    const startElement = elementShowing(places[0]), endElement = elementShowing(places[1])
    // cells: each by itself, not the text between them too
    const ofCells = startElement && startElement === endElement ? cellRanges(startElement, [places[0].offset, places[1].offset], !!places[0].isCell) : []
    if (ofCells.length) { registry.set(INACTIVE_SELECTION, new HighlightClass(...ofCells)); return }
    const start = startElement && domPosition(startElement, places[0].offset)
    const end = endElement && domPosition(endElement, places[1].offset)
    if (!start || !end) { console.warn('[FastDocView] the find match\'s rows are not drawn: no inactive selection', places); return }
    const range = hostWindow.document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    registry.set(INACTIVE_SELECTION, new HighlightClass(range))
  }
  function landOnMatch(places: [Place, Place]): void {
    userMovedCaret()
    isSelectionFound = true
    isHeldBackward = false
    caretState.lastCaret = places[1]
    if (hostWindow.document.activeElement === host.value) {
      if (selectPlaces(places[0], places[1])) return
      console.warn('[FastDocView] the find match was not selected: its row is not drawn', places)
    }
    landedSelection = places
    drawInactiveSelection(places)
  }
  /** The held selection drawn where it stands now: its page was brought in since. */
  const drawHeld = () => { if (landedSelection) drawInactiveSelection(landedSelection) }
  /**
   * The find bar takes the focus: the DOM selection goes with it, so the text's selection is kept and drawn inactive until the
   * text gets the focus back. Returns it (null: none in the text, or all of it is selected).
   */
  function holdSelection(): [Place, Place] | null {
    if (landedSelection || caretState.virtual) return landedSelection
    const places = selectionPlaces()
    if (!places) return null
    landedSelection = places
    isHeldBackward = isSelectedBackward()
    caretState.lastCaret = places[1]
    drawInactiveSelection(places)
    return places
  }
  /** The cells held since `from` was read (findSelection) are at these places now, as the find that searches in them knows: a row or a column another view put in or took out says it for no single place. */
  function moveHeldCells(from: Pick<Place, 'block' | 'offset'>, start: Pick<Place, 'block' | 'offset'>, end: Pick<Place, 'block' | 'offset'>): void {
    if (!landedSelection || landedSelection[0] !== from) return
    const known = { isLost: undefined, told: undefined, sides: undefined, shown: undefined, drawn: undefined }
    Object.assign(landedSelection[0], known, { block: start.block, offset: start.offset })
    Object.assign(landedSelection[1], known, { block: end.block, offset: end.offset })
    drawInactiveSelection(landedSelection)
  }
  /** The selection for find / replace, active or held, `active`: its caret's end; the caret's last place when there is none. */
  async function findSelection(): Promise<{ start: Place; end: Place; active?: Place } | null> {
    if (caretState.virtual) return { start: await placeOfEdge(caretState.virtual.start), end: await placeOfEdge(caretState.virtual.end) }
    const places = landedSelection ?? selectionPlaces()
    if (places) return { start: places[0], end: places[1], active: (landedSelection ? isHeldBackward : isSelectedBackward()) ? places[0] : places[1] }
    const caret = caretPlace.value ?? caretState.lastCaret
    return caret ? { start: caret, end: caret } : null
  }
  useEventListener(host, 'focus', () => {
    const places = landedSelection
    if (!places) {
      if (caretState.isAwayAtFocus) caretAway()
      return
    }
    caretState.isAwayAtFocus = false
    landedSelection = null
    drawInactiveSelection(null)
    if (!selectPlaces(places[0], places[1])) console.warn('[FastDocView] the find match was not selected: its row is not drawn', places)
  })

  return { selectionIsDrawn, landedSelection: () => landedSelection, isSelectionFound: () => isSelectionFound, landOnMatch, drawHeld, holdSelection, moveHeldCells, findSelection }
}
