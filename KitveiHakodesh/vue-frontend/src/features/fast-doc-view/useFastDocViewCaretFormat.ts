/** A format set with nothing selected, for the text typed there next (CaretState.caretFormat). */
import type { Place, CaretFormat } from './fastDocViewCaretState'
import { samePlace } from './fastDocViewPlaces'
import { ref, type Ref } from 'vue'
import type { CapturedSelection, WaitingRange, TypedTextFields } from './fastDocViewEditorParts'
import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCaretFormatFunctions {
  caretFormatAt: (at: Place | null | undefined) => CaretFormat | null
  caretFormatFields: (pending: CaretFormat) => TypedTextFields
  caretFormatVersion: Ref<number, number>
  setCaretFormat: (target: CapturedSelection | null, format: FastDocViewRunFormat, clear: boolean, isSet?: () => void) => boolean
  caretFormatHere: () => { format: FastDocViewRunFormat; clear: boolean; } | null
  dropCaretFormatAwayFrom: (places: [Place, Place] | null) => void
}

export function useFastDocViewCaretFormat({
  caretState, selectionPlaces, pendingInputs, replay, movesPressed, waiting, modelRangeFor, caretMoves, asInput, inTurn, captureFormatTarget,
}: Pick<EditorFunctions,
  'caretState' | 'selectionPlaces' | 'pendingInputs' | 'replay' | 'movesPressed' | 'waiting' | 'modelRangeFor' | 'caretMoves' | 'asInput' | 'inTurn' | 'captureFormatTarget'>) {
  /** The caret format for a caret at `at` (null: none, or it was set at another place). */
  const caretFormatAt = (at: Place | null | undefined) => (at && caretState.caretFormat && samePlace(caretState.caretFormat.at, at) ? caretState.caretFormat : null)
  /** The selection is at `places` now (null: not in the text). */
  function dropCaretFormatAwayFrom(places: [Place, Place] | null): void {
    if (!caretState.caretFormat) return
    // keys still queued before it (no user move since): their redraws move the drawn caret on to the format's place
    // (or keys pressed after it and before the user's move)
    if (pendingInputs() > 0 || replay.pending && caretState.caretFormat.moves !== caretMoves()) return
    if (places && (!samePlace(places[0], caretState.caretFormat.at) || !samePlace(places[1], caretState.caretFormat.at))) caretState.caretFormat = null
  }
  /** Bumped when a caret format is set after the keys queued before it: the ribbon reads its looks again. */
  const caretFormatVersion = ref(0)
  /** A run format set at a collapsed caret: kept for the next typed text (true), or the target is not a caret (false). */
  function setCaretFormat(target: CapturedSelection | null, format: FastDocViewRunFormat, clear: boolean, isSet: () => void = () => {}): boolean {
    const caret = !target?.selected && target?.places ? target.places : null
    if (!caret || !samePlace(caret[0], caret[1])) return false
    // keys still queued (Ctrl+B right after typing): set where they leave the caret, in turn after them (VS Code runs a
    // command on the model's cursor once the edits before it are in)
    if (pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending) {
      const moves = movesPressed(), at: WaitingRange = { places: [{ ...caret[0] }, { ...caret[1] }], isLoose: true }
      inTurn(() => {
        at.moves = moves
        waiting.add(at)
        // counted as a queued input once chained (not before: the replay waits while inputs are pending): the keys typed
        // meanwhile queue behind it and take it (the model-path run below)
        asInput(() => {
          try {
            // (the user moved the caret since: for the keys pressed after it and before that)
            const now = caretMoves() === moves ? captureFormatTarget()?.places : modelRangeFor(moves) ?? at.places
            if (!now || !samePlace(now[0], now[1]) || now[1].isLost) return
            placeCaretFormat({ ...now[1] }, format, clear, moves)
            caretFormatVersion.value++
          } catch (error) {
            console.error('[FastDocView] setting the caret format after the queued keys failed', error)
          }
        }, () => { waiting.delete(at); isSet() })
      }, false, isSet, at)
      return true
    }
    placeCaretFormat(caret[0], format, clear)
    isSet()
    return true
  }
  function placeCaretFormat(at: Place, format: FastDocViewRunFormat, clear: boolean, moves = caretMoves()): void {
    const caret = [at, at] as const
    const before = clear ? null : caretFormatAt(caret[0])
    caretState.caretFormat = { at: caret[0], format: { ...before?.format, ...format }, clear: before?.clear ?? clear, moves }
  }
  /** The caret format at the caret now (a collapsed selection at its place), for the ribbon to show. */
  function caretFormatHere(): { format: FastDocViewRunFormat; clear: boolean } | null {
    const places = caretState.caretFormat ? selectionPlaces(false) : null
    return places && samePlace(places[0], places[1]) ? caretFormatAt(places[0]) : null
  }
  /** The edit fields of a caret format (a text edit typed at its place). */
  const caretFormatFields = (pending: CaretFormat) => ({ ...pending.format, ...(pending.clear ? { clearFormat: true } : {}) })

  return { caretFormatAt, dropCaretFormatAwayFrom, caretFormatVersion, setCaretFormat, caretFormatHere, caretFormatFields }
}
