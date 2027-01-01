/** Undo and redo, in their turn, and where what waits stands after one that changed the text at more than one place. */
import type { RunningInput, ModelComposition } from './fastDocViewEditorParts'
import { type FastDocViewSplice, replacedBetween, followedSelection, shownAfter } from './fastDocViewTextChange'
import type { UntoldChange, Place } from './fastDocViewCaretState'
import { domText } from '@/features/notebooks/notebookDomText'
import { RefusedEdit } from './fastDocViewEditing'
import { samePlace, isLostRange, placeOnly } from './fastDocViewPlaces'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewUndoFunctions {
  untoldChange: (made: RunningInput, splice: FastDocViewSplice) => UntoldChange
  undoOrRedo: (redo: boolean, steps?: number, sent?: number, word?: ModelComposition | null, isToldLost?: boolean) => void
  settleChanges: ({ changes, caret }: RunningInput) => Promise<void>
  readBesideLater: (made: RunningInput) => Promise<void>
}

export function useFastDocViewUndo({
  options, caretState, kindAt, count, blockElement, selectionPlaces, textOfCaretBlock, rangeOf, othersEdits, textKnownHere, viewSent, movesPressed, editHere, waiting,
  running, undrawnIn, modelCaretFor, caretMoves, run, continuingTyping, sentFormats, isPlaceLost, placeFound, modelSelectionFor,
  host, hostWindow, selectedNow, placeLost, reopenedAt,
}: Pick<EditorFunctions,
  'options' | 'caretState' | 'kindAt' | 'count' | 'blockElement' | 'selectionPlaces' | 'textOfCaretBlock' | 'rangeOf' | 'othersEdits' | 'textKnownHere' | 'viewSent' |
  'movesPressed' | 'editHere' | 'waiting' | 'running' | 'undrawnIn' | 'modelCaretFor' | 'caretMoves' | 'run' | 'continuingTyping' | 'sentFormats' | 'isPlaceLost' | 'placeFound' | 'modelSelectionFor' | 'host' | 'hostWindow' |
  'selectedNow' | 'placeLost' | 'reopenedAt'>) {
  function untoldChange(made: RunningInput, splice: FastDocViewSplice): UntoldChange {
    let was: string[] | null = splice.oldLast < splice.first ? null : []
    for (let block = splice.first; was && block <= splice.oldLast; block++) {
      const element = blockElement(block)
      const text = made.changes.length > 0 ? undefined : made.texts.get(block) ?? textKnownHere(block)
        ?? (element && !undrawnIn(element) && kindAt(block) === 'paragraph' ? domText(element) : undefined)
      if (text === undefined) was = null
      else was.push(text)
    }
    const change: UntoldChange = { splice, was, others: othersEdits() }
    made.changes.push(change)
    return change
  }
  /** Before an undo pressed before the user's last caret move: the texts around what was pressed after it, to tell what it changed there. */
  async function readBesideLater(made: RunningInput): Promise<void> {
    const places = [...waiting].filter(({ moves }) => moves !== undefined && moves > made.moves).flatMap(({ places }) => places ?? [])
    if (caretMoves() > made.moves) places.push(...selectionPlaces() ?? [])
    const blocks = new Set(places.flatMap(({ block }) => [block - 1, block, block + 1]).filter((block) => block >= 0 && block < count() && kindAt(block) === 'paragraph'))
    for (const block of blocks) {
      const text = await textOfCaretBlock(block)
      if (text !== undefined) made.texts.set(block, text)
    }
  }
  /** The places inside what the undo changed put where that left them, and a click to come in a row not drawn since (undrawnRows) (once; not known: lost, the keys that go there are refused and told). */
  async function settleChanges({ changes, caret }: RunningInput): Promise<void> {
    if (changes.length !== 1) return
    const change = changes[0]!, { splice, was, others } = change
    const isMeant = (place: Place) => place.told?.change === change
    if (!was || others !== othersEdits()) return
    try {
      const read = await replacedBetween(splice.first, was, splice.newLast, async (block) => {
        const text = await textOfCaretBlock(block)
        if (text === undefined) throw new RefusedEdit()
        return text
      }, caret)
      if (others !== othersEdits()) return
      Object.assign(splice, read)
    } catch (error) {      // the undo is made: what it changed there stays not known
      console.warn('[FastDocView] what an undo changed was not read', { first: splice.first, error })
      return
    }
    for (const { places } of waiting) {
      if (!places?.every(isMeant)) continue
      const range = followedSelection(splice, places[0].told!, places[1].told!)
      const shown = places.map(({ told, shown }, end) => shown === undefined ? undefined : shownAfter(splice, told!, shown, range?.[end]))
      if (range) places.forEach((place, end) => Object.assign(place, range[end], { isLost: undefined, told: undefined, sides: undefined, shown: shown[end] }))
    }
  }
  /** The word is an undo step of its own: not on the step of the typing right before it (VS Code: cursorTypeEditOperations.ts shouldPushStackElementBetween), and nothing came after. */
  function isOwnStep(word: ModelComposition): boolean {
    const at = modelCaretFor(word.behind) ?? word.places?.[0]
    return !word.isPut && word.others === othersEdits() && !(at && continuingTyping(at, word.composed!).continuesUndoStep)
  }

  /**
   * Nothing in the text was undone or made again: the caret stays, for what is pressed behind it (VS Code: no edit, no cursor set), where the input before left it, else where it was at the key (`places`, moved since). Null: not
   * known, and what is pressed behind it is refused when the file was opened again meanwhile.
   */
  function caretAsItWas(moves: number, places: readonly [Place, Place] | null): Place | null {
    const caret = modelCaretFor(moves)
    if (caret) return { ...caret, from: modelSelectionFor(moves)?.from, isStanding: true }
    if (!places) return null
    if (places.some(({ isLost }) => isLost)) {
      if (moves <= reopenedAt()) placeLost(moves)
      return null
    }
    const [start, end] = places.map((place) => ({ ...placeOnly(place), inModel: true })) as [Place, Place]
    return samePlace(start, end) ? { ...end, isStanding: true } : places[0].isPoint ? { ...start, from: end, isStanding: true } : { ...end, from: start, isStanding: true }
  }

  /**
   * `sent`: viewSent at the key (one that waited: at its press). `word`: composed when undo was pressed (takeComposed). `isToldLost`: a key had been refused and told when it was pressed, its place not known: an undo needs
   * no caret, and is made (VS Code: by the model alone); pressed before that it was meant for that key, and is refused as it was (placeLost).
   */
  function undoOrRedo(redo: boolean, steps = 1, sent = viewSent(), word: ModelComposition | null = null, isToldLost = isPlaceLost(movesPressed())): void {
    sentFormats.forget()
    const moves = movesPressed()
    const places = moves === caretMoves() && !word && !caretState.virtual && !modelCaretFor(moves) && hostWindow.document.activeElement === host.value ? selectedNow() : null
    if (moves === caretMoves()) caretState.virtual = null
    run(async () => {
      if (word) {
        waiting.delete(word)
        const isOwn = isOwnStep(word)
        caretState.modelTypedTo = null
        if (isOwn && --steps === 0) {
          const range = isLostRange(word) ? null : word.selected ? await rangeOf(word.selected) : word.places
          const at = modelCaretFor(word.behind)
          return at ?? (range && (samePlace(...range) ? { ...range[1] } : { ...range[1], from: range[0] }))
        }
      }
      const result = await editHere({ action: redo ? 'redo' : 'undo', steps }, undefined, { isToldLost })
      // where the undo step itself keeps it, a selection whose text it took out or that it formatted selected again (VS Code editStack.ts SingleModelEditStackElement.undo:
      // beforeCursorState; LibreOffice undobj.cxx SwUndRng::SetPaM)
      if (result.keepsCaret) { options.headersUndone?.(result); return caretAsItWas(moves, places) }
      const { caretBlock, caretOffset, caretPlacesBefore, selectionStartBlock, selectionStartOffset, selectionStartPlacesBefore } = result
      if (caretBlock < 0) return caretAsItWas(moves, places)
      placeFound()      // (the undo's caret: what is pressed behind it goes there)
      if (running()) running()!.caret = { block: caretBlock, offset: caretOffset ?? 0 }
      const from: Place | undefined = selectionStartBlock == null ? undefined : { block: selectionStartBlock, offset: selectionStartOffset ?? 0, places: selectionStartPlacesBefore ?? undefined, inModel: true }
      return { block: caretBlock, offset: caretOffset ?? 0, places: caretPlacesBefore ?? undefined, inModel: true, from }
    }, !!word, { places, isLoose: true }, undefined, sent, moves, { isUndo: true })
  }

  return { untoldChange, settleChanges, readBesideLater, undoOrRedo }
}
