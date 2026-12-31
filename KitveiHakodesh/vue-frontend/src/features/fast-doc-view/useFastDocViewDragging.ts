/** What the user selects while keys pressed before it are still made: a selection dragged on, and a caret or a selection of the user's put back where the edits before it left its text. */
import type { Place } from './fastDocViewCaretState'
import { type FastDocViewSplice, textChangeAt, movedBlock, followedSelection } from './fastDocViewTextChange'
import { samePlace, sameRange } from './fastDocViewPlaces'
import { domText } from '@/features/notebooks/notebookDomText'
import { rowTextRoot } from './fastDocViewEditableParts'
import type { UndrawnRow } from './fastDocViewEditorParts'
import { useEventListener } from '@vueuse/core'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewDraggingFunctions {
  placesNow: (keepsDrawing?: boolean) => [Place, Place] | null
  selectedNow: () => [Place, Place] | null
  usersSelection: () => [Place, Place] | null
  readIn: Map<number, Element>
  keepUsersSelection: (splice: FastDocViewSplice) => void
  isReadWith: (row: Element | undefined, moves: number | undefined) => boolean
}

export function useFastDocViewDragging({
  host, hostWindow, caretState, blockElement, placeOf, selectionPlaces, landingPlace, isInText, running, placeNow, noCaret, rowOf, blockShownIn, undrawnIn, inputs,
  modelCaretFor, modelSelectionFor, caretMoves, wordAtCaret, userMovedCaret, isSelectedBackward, run, rangeNow,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'blockElement' | 'placeOf' | 'selectionPlaces' | 'landingPlace' | 'isInText' | 'running' | 'placeNow' | 'noCaret' | 'rowOf' |
  'blockShownIn' | 'undrawnIn' | 'inputs' | 'modelCaretFor' | 'modelSelectionFor' | 'caretMoves' | 'wordAtCaret' | 'userMovedCaret' | 'isSelectedBackward' | 'run' |
  'rangeNow'>) {
  /** What was selected when it was pressed: a click inside that gives it up only after pointerup (Chromium), so till then it says nothing new. */
  let selectedAtPress: [Place, Place] | null = null
  /** An own edit changes or moves the paragraph the user's selection is in: it is put back where the edit moves it, once its rows are drawn (its places move in `waiting`). */
  function keepUsersSelection(splice: FastDocViewSplice): void {
    if (caretState.keptSelection?.moves === caretMoves() || wordAtCaret() || caretState.virtual || hostWindow.document.activeElement !== host.value) return
    const drawn = selectionPlaces()      // (the rows are still as before the edit)
    if (!drawn || drawn.every(({ block }) => textChangeAt(splice, block) === 'none' && movedBlock(splice, block) === block)) return
    putBackSoon(drawn, drawn)
  }
  /** `isBackward` given: the drag's own (dragMoved); the drawn selection does not begin where it was begun. */
  function putBackSoon(places: readonly [Place, Place], drawn: readonly [Place, Place], isBackward?: boolean): void {
    const moves = caretMoves(), own = places.map((place) => ({ ...place })) as [Place, Place]
    const kept = caretState.keptSelection = { places: own, drawn: [{ ...drawn[0] }, { ...drawn[1] }], range: new StaticRange(rangeNow()!), moves, isBackward: isBackward ?? isSelectedBackward(), caret: null as Place | null, isBegunElsewhere: isBackward !== undefined, dragMoves: caretState.dragMoves }
    const shown = own.map((place) => place.shown)
    run(async () => {
      const model = modelCaretFor(moves)      // an input before it left it there
      if (model) return { ...model, from: modelSelectionFor(moves)?.from, isKept: true }
      if (caretState.keptSelection !== kept || caretMoves() !== moves) return null
      const inFile = await Promise.all(own.map(placeNow))
      if (caretState.keptSelection !== kept) return null      // (dragged on while they were read)
      if (inFile.includes(null)) { noCaret(); return null }
      const [from, caret] = kept.isBackward ? [inFile[1]!, inFile[0]!] : [inFile[0]!, inFile[1]!]
      return kept.caret = { ...caret, isKept: true, ...(!samePlace(from, caret) && { from }) }
    }, true, { places: own, isLoose: true })
    if (places !== drawn) own.forEach((place, end) => { place.shown = shown[end] })      // (followed from a row not drawn yet: what that shows is not where they are)
    void inputs().then(() => { if (caretState.keptSelection === kept) caretState.keptSelection = null })
  }
  /** Not put back any more: the user has selected otherwise. */
  function letSelectionBe(): void {
    if (caretState.keptSelection?.caret) {
      caretState.keptSelection.caret.isLost = true
      if (caretState.modelCaretMoves === caretState.keptSelection.moves) caretState.modelCaret = null
    }
    caretState.keptSelection = null
  }
  /**
   * The mouse is down and what it had selected is being put back (from its landing on the selection is the editor's, placeCaretWhenDrawn), but the rows it was read in are still there and
   * something else is selected: the drag goes on. VS Code: each move of the mouse is the cursor's state at once (mouseHandler.ts _onMouseDownThenMove -> viewController.ts
   * dispatchMouse, _moveToSelect).
   */
  function isDraggedOn(): boolean {
    if (!caretState.dragPointer || caretState.keptSelection?.moves !== caretMoves()) return false
    const { range, drawn, places, isBegunElsewhere } = caretState.keptSelection, root = host.value
    if (isBegunElsewhere || !root?.contains(range.startContainer) || !root.contains(range.endContainer)) return false
    const now = selectionPlaces(false)
    return !!now && !sameRange(now, drawn) && !sameRange(now, places)
  }
  /**
   * The mouse is down and the row the drag was begun in was drawn again: the browser drags on from that row's start, till the selection is put back. Where the mouse is now is the drag's
   * moving end, its beginning the kept one's (VS Code: cursorMoveCommands.ts CursorMoveCommands.moveTo in selection mode keeps selectionStart, after a double or triple click the
   * whole word or line: `word`, `line`). Null: the mouse has not moved on.
   */
  function dragMoved(): [Place, Place] | null {
    const selection = hostWindow.getSelection(), node = selection?.focusNode, root = host.value
    if (!caretState.dragPointer || !caretState.keptSelection || caretState.keptSelection.moves !== caretMoves() || caretState.keptSelection.dragMoves === caretState.dragMoves || !root || !node || !isInText(node)) return null
    const { range, drawn: before, places, isBackward, isBegunElsewhere } = caretState.keptSelection
    if (!isBegunElsewhere && root.contains(range.startContainer) && root.contains(range.endContainer)) return null
    const drawnAt = placeOf(node, selection.focusOffset), row = rowOf(node)!
    if (!drawnAt || undrawnIn(node)) return null
    // (the rows may have their old numbers yet; its text is known, to find it again when an edit that waits changes it)
    const to: Place = { ...drawnAt, block: blockShownIn(row), shown: domText(rowTextRoot(row)!) }
    // (where a place that waits for an undo's change is, is not known yet: where it was)
    const isAfter = (end: number) => { const { block, offset } = places[end]!.isLost ? before[end]! : places[end]!; return to.block < block || (to.block === block && to.offset < offset) }
    const last = places[isBackward ? 0 : 1]
    let from = places[isBackward ? 1 : 0]
    if (samePlace(to, last)) return null
    // a word or a paragraph clicked, and the first move from it: all of it stays, whichever way
    if (caretState.clicks > 1 && caretState.keptSelection.dragMoves === caretState.movesAtPress) from = places[isAfter(0) ? 1 : 0]
    const at = places.indexOf(from), isBefore = isAfter(at)
    const ends = (from: Place): [Place, Place] => isBefore ? [to, { ...from }] : [{ ...from }, to]
    const moved = ends(from)
    letSelectionBe()
    putBackSoon(moved, ends(before[at]!), isBefore)
    return moved
  }
  /** The row the user's caret was read in, by the count of their caret moves: a word that waits is drawn in the row it was composed in alone, though another shows its paragraph too. */
  const readIn = new Map<number, Element>()
  /** What was put at `moves` was read in the row that shows a word (`row`: where it was composed; none: every row shows it). */
  const isReadWith = (row: Element | undefined, moves: number | undefined): boolean => {
    const read = moves === undefined ? undefined : readIn.get(moves)
    return !row || !read || read === row
  }
  /** The user's selection in the file's places, an end in a row not drawn yet through the edits it does not show: put there once drawn. Null: nothing to follow. */
  function usersSelection(): [Place, Place] | null {
    if (caretState.compositionStart || caretState.virtual) return null
    const isDragged = isDraggedOn()
    const draggedOn = isDragged ? null : dragMoved()
    if (isDragged || draggedOn) caretState.isUsersSelection = true
    if (draggedOn) return draggedOn
    const range = caretState.isUsersSelection ? rangeNow() : null, row = range && rowOf(range.startContainer)
    if (!range) return null
    if (caretState.keptSelection?.moves === caretMoves()) {
      if (!selectionPlaces(false)) return null
      if (!isDragged) return caretState.keptSelection.places      // (as it was, or its row drawn again took it, till it is put back)
      letSelectionBe()
    }
    if (row) readIn.set(caretMoves(), row)
    // (the ends' places after this: reading one goes over a table's text, and at most keys every row shows every edit)
    const atStart = undrawnIn(range.startContainer), rows = [atStart, range.collapsed ? atStart : undrawnIn(range.endContainer)] as const
    if (!rows[0] && !rows[1]) return null
    const drawn = selectionPlaces()
    if (!drawn) return null
    /** `ends`, both in `row`, through the edits it does not show. */
    const through = (row: UndrawnRow | undefined, ends: [Place, Place]): [Place, Place] => {
      if (!row) return [{ ...ends[0] }, { ...ends[1] }]
      let at = ends.map(({ offset, places, within }): Place => ({ block: row.was, offset, places, within })) as [Place, Place]
      for (const splice of row.splices) {
        const next = at[0].isLost ? null : followedSelection(splice, ...at), change = running()?.changes.find((one) => one.splice === splice)
        at = at.map((place, end) => next ? { ...place, ...next[end]! }
          : { ...place, block: movedBlock(splice, place.block), isLost: true, shown: row.shown, ...(change && !place.isLost && { told: { change, block: place.block, offset: place.offset } }) }) as [Place, Place]
      }
      return at
    }
    const moved: [Place, Place] = rows[0] === rows[1] ? through(rows[0], drawn) : [through(rows[0], [drawn[0], drawn[0]])[0], through(rows[1], [drawn[1], drawn[1]])[1]]
    putBackSoon(moved, drawn)
    return moved
  }

  /** What an input made now acts on: the user's selection, in the file's places where the rows do not show the edits before it yet. */
  function placesNow(keepsDrawing = true): [Place, Place] | null {
    const followed = usersSelection(), drawn = selectionPlaces(keepsDrawing)
    // (at the same offsets, and the rows show the letters there: read from the rows like any other)
    const isShown = (place: Place) => { const element = place.isLost ? null : blockElement(place.block); return !!element && place.shown === domText(element) }
    if (!followed || !drawn || (sameRange(followed, drawn) && followed.every(isShown))) return drawn
    return followed.map((place) => ({ ...place, inModel: true })) as [Place, Place]
  }

  /** The same, null while the caret an edit left is still landing: the drawing shows the one before (a caret put since is the user's). */
  const selectedNow = () => landingPlace() ? null : placesNow()
  // VS Code sets the cursor from the mouse explicitly: a click or touch puts the caret where it lands, queued keys follow it
  useEventListener(host, 'pointerdown', ({ pointerId: id, isPrimary, buttons }: PointerEvent) => {
    caretState.selectionActs++
    userMovedCaret()
    if (caretState.dragPointer && caretState.dragPointer.id !== id && !isPrimary) return      // (a second finger)
    caretState.dragPointer = { id, buttons }
    caretState.movesAtPress = caretState.dragMoves
    caretState.toldSelection = null      // (a press where the caret stands already is told by nothing else: readUntoldSelection)
    caretState.movesAtLanding = null
    selectedAtPress = selectionPlaces(false)
  })
  // A drag ends as VS Code's (globalPointerMoveMonitor.ts startMonitoring): its pointer is up, or moves with other buttons (it went up where nothing told of it). And at a key, onKeyDown.
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], (event: PointerEvent) => { if (event.pointerId === caretState.dragPointer?.id) endDrag() }, { capture: true })
  useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
    if (event.pointerId !== caretState.dragPointer?.id) return
    if (event.buttons !== caretState.dragPointer.buttons) endDrag()
    else if (event.pointerType !== 'touch' && event.buttons & 1) caretState.dragMoves++      // (a finger scrolls, another button selects nothing)
  }, { capture: true, passive: true })
  function endDrag(): void {
    if (!caretState.dragPointer) return
    // where it ended: its selectionchange comes after this
    const drawn = selectionPlaces(false)
    if (drawn && !(selectedAtPress && sameRange(drawn, selectedAtPress))) usersSelection()
    caretState.dragPointer = null
  }

  return { keepUsersSelection, readIn, isReadWith, usersSelection, placesNow, selectedNow, endDrag }
}
