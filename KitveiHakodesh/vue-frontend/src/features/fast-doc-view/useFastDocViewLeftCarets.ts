/** The model's caret, by the user's moves counted when a key was pressed: a key that waits acts where the caret was at its press, wherever the user has put it since. */
import type { Place, VirtualSelection } from './fastDocViewCaretState'
import { samePlace, inOrder, isLostRange, isBefore } from './fastDocViewPlaces'
import type { LeftRange } from './fastDocViewEditorParts'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewLeftCaretsFunctions {
  modelRangeFor: (moves: number) => [Place, Place] | null
  caretMoves: () => number
  leftPlaces: (moves?: number) => [Place, Place] | null
  modelCaretFor: (moves: number) => Place | null
  movesPressed: () => number
  leftAt: Map<number, LeftRange>
  virtualToTake: () => VirtualSelection | null
  modelSelectionFor: (moves: number) => { from: Place; caret: Place } | null
  leaveAt: (moves: number, places: readonly [Place, Place] | null, isBackward?: boolean) => LeftRange
  userMovedCaret: (was?: [Place, Place] | null) => void
}

export function useFastDocViewLeftCarets({
  caretState, pendingInputs, replay, pressedAt, waiting, readIn, selectedNow, wordAtCaret, selectionIsDrawn, isSelectedBackward,
}: Pick<EditorFunctions,
  'caretState' | 'pendingInputs' | 'replay' | 'pressedAt' | 'waiting' | 'readIn' | 'selectedNow' | 'wordAtCaret' | 'selectionIsDrawn' | 'isSelectedBackward'>) {
  /** The user's caret moves counted when the input made now was pressed: every edit, caret and place it takes is of then. */
  const movesPressed = () => pressedAt() ?? caretMoves
  /** The model caret for an input queued when `moves` caret moves were counted: modelCaret, or once that is a later move's, where it was left (leftAt); null: not known. */
  const modelCaretFor = (moves: number): Place | null => caretState.modelCaret && caretState.modelCaretMoves === moves ? { ...caretState.modelCaret, from: undefined, inModel: true } : toldAt(moves)?.caret ?? null
  /** The model's selection an input queued then acts on, from where it was begun to its caret; null: a caret, or not known. */
  const modelSelectionFor = (moves: number): { from: Place; caret: Place } | null => {
    const caret = modelCaretFor(moves), left = toldAt(moves)
    const from = caretState.modelCaret && caretState.modelCaretMoves === moves ? caretState.modelCaret.from : left && !samePlace(left.from, left.caret) ? left.from : null
    return caret && from ? { from: { ...from, inModel: true }, caret } : null
  }
  /** What a key queued then replaces: the selection put back (modelCaret's `from`; its place lost: the key is refused), else the model's caret, twice. */
  function modelRangeFor(moves: number): [Place, Place] | null {
    const caret = modelCaretFor(moves), selection = modelSelectionFor(moves)
    if (!selection) return caret && [caret, caret]
    const [start, end] = inOrder(selection.from, selection.caret)
    return [start === selection.caret ? { ...start, isPoint: true } : start, end]
  }
  /** The virtual selection an input takes now; null when it is one an undo put back and an input before this one takes it (the model's caret is known). */
  const virtualToTake = () => pendingInputs() > 0 && modelCaretFor(caretMoves) ? null : caretState.virtual
  /**
   * Counts the user's own caret moves (a click, a touch, a navigation key, a selection made): an edit queued before one
   * leaves the caret where the user put it (VS Code sets the cursor from the mouse explicitly), not where the edit ends.
   */
  let caretMoves = 0
  /**
   * Where the caret (or the selection) was when the user moved it on while keys waited (replay) or were being made, by the count they were pressed with: they
   * go there one after another, and the caret stays where the user put it (VS Code: a key edits at the cursor of its moment, cursor.ts
   * type -> _executeEditOperation, and the click moves the cursor after it).
   */
  const leftAt = new Map<number, LeftRange>()
  /** `places` null: not known, the keys that go there are refused and told. `isBackward`: the caret is the start. */
  function leaveAt(moves: number, places: readonly [Place, Place] | null, isBackward = false): LeftRange {
    forgetLeft(moves)
    const lost: Place = { block: 0, offset: 0, isLost: true }
    const [start, end] = places ?? [lost, lost]
    const left = { places: [{ ...start, inModel: true }, { ...end, from: undefined, inModel: true }] as [Place, Place], isLoose: true, moves, isBackward }
    leftAt.set(moves, left)
    waiting.add(left)      // moved with the edits made before those keys
    return left
  }
  /** leftAt's selection, from where it was begun to its caret, once its places are known. */
  function toldAt(moves: number): { from: Place; caret: Place } | null {
    const left = leftAt.get(moves)
    if (!left || isLostRange(left)) return null
    const [start, end] = left.places
    return left.isBackward ? { from: { ...end }, caret: { ...start } } : { from: { ...start }, caret: { ...end } }
  }
  function forgetLeft(moves: number): void {
    const left = leftAt.get(moves)
    if (left) waiting.delete(left)
    leftAt.delete(moves)
  }
  /** Where the input made now goes when the user has moved the caret since it was pressed; null: they have not. */
  function leftPlaces(moves = movesPressed()): [Place, Place] | null {
    if (moves === caretMoves) return null
    const { places } = leftAt.get(moves) ?? leaveAt(moves, null)
    return [{ ...places[0] }, { ...places[1] }]
  }
  /** `was`: where the caret or the selection was before it, when the drawing shows the new place already. */
  function userMovedCaret(was: [Place, Place] | null = null): void {
    caretState.isCaretPut = true
    const model = modelRangeFor(caretMoves), selection = modelSelectionFor(caretMoves), isBackward = !!selection && isBefore(selection.caret, selection.from)
    if (replay.pending) {
      const kept = !model && caretState.keptSelection?.moves === caretMoves ? caretState.keptSelection : null, word = model || kept ? null : wordAtCaret()?.places      // (the keys before a word go before it)
      leaveAt(caretMoves, model ?? kept?.places ?? word ?? was ?? selectedNow() ?? (caretState.lastCaret && [caretState.lastCaret, caretState.lastCaret]), model ? isBackward : kept?.isBackward ?? (!word && isSelectedBackward()))
    }
    else if (pendingInputs() > 0 || caretState.awaitingCaret > 0) leaveAt(caretMoves, model, isBackward)      // (the inputs being made tell it: runNow; a caret that lands when its row is drawn: a key that selects from there)
    else {
      for (const moves of [...leftAt.keys()]) forgetLeft(moves)
      readIn.clear()
    }
    if (!replay.pending && pendingInputs() === 0 && caretState.caretFormat?.moves !== caretMoves) caretState.caretFormat = null
    caretMoves++
    caretState.isAwayAtFocus = false
    caretState.isUsersSelection = true
    // keys still queued from before the move keep their model caret (modelCaretFor: by the count they were queued with)
    const caret = pendingInputs() > 0 ? caretState.modelCaret : null
    selectionIsDrawn()
    caretState.modelCaret = caret
  }

  return { modelCaretFor, modelSelectionFor, modelRangeFor, virtualToTake, caretMoves: () => caretMoves, leftAt, leaveAt, leftPlaces, userMovedCaret, movesPressed }
}
