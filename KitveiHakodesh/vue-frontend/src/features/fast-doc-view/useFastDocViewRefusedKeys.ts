/** After an edit refused because its text changed meanwhile: the keys that waited then, and a held key's repeats, were for the text as it was. They are not made, and that is told. */
import { elementOfNode } from './fastDocViewEditorParts'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE } from './fastDocViewEditableParts'
import { useDebounceFn } from '@vueuse/core'
import type { Place } from './fastDocViewCaretState'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewRefusedKeysFunctions {
  refusals: () => number
  unlessRefused: (work: () => Promise<Place | null>) => () => Promise<Place | null>
  noteKeyLost: (isRepeat: boolean, count?: number) => void
  noteRefused: () => void
  deselect: () => void
  placeLost: (moves: number) => void
  isPlaceLost: (moves: number) => boolean
  placeFound: () => void
}

export function useFastDocViewRefusedKeys({
  host, hostWindow, caretState, isKeyRepeat, tellKeysDropped, caretMoves, noCaret,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'isKeyRepeat' | 'tellKeysDropped' | 'caretMoves' | 'noCaret'>) {
  /** How many such refusals were told. */
  let refusals = 0
  let keysLost = 0
  function noteRefused(): void { refusals++; caretState.isHeldOff = true }
  /**
   * What was selected is of a text that is gone: the caret alone stays, so that the user selects anew (put back, it would be refused again and again;
   * its drawn rows alone would be less than was selected).
   */
  function deselect(): void {
    caretState.virtual = null
    const selection = hostWindow.getSelection()
    if (!selection || selection.isCollapsed || !host.value?.contains(selection.anchorNode)) return
    const ends: [Node | null, number][] = [[selection.focusNode, selection.focusOffset], [selection.anchorNode, selection.anchorOffset]]
    const inText = ends.find(([node]) => node && host.value!.contains(node) && elementOfNode(node)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`))
    if (inText) selection.collapse(...inText)
    else selection.collapseToStart()
  }
  const tellKeysLost = useDebounceFn(() => { if (keysLost) tellKeysDropped(keysLost); keysLost = 0 }, 100)
  /** A key pressed before the refusal is not carried out (`count`: that many letters); told, but for a held key's repeats that type nothing. */
  function noteKeyLost(isRepeat: boolean, count = 1): void {
    if (isRepeat || count === 0) return
    keysLost += count
    void tellKeysLost()
  }
  /** A key's work, not done when an edit asked for before it was refused meanwhile. */
  function unlessRefused(work: () => Promise<Place | null>): () => Promise<Place | null> {
    const asked = refusals, isRepeat = isKeyRepeat()
    return async () => {
      if (asked === refusals) return work()
      noteKeyLost(isRepeat)
      return null
    }
  }

  /** The caret moves counted when a key was pressed whose place is not known in the file opened again. */
  let lostAt = -1
  /**
   * Such a key is refused: there is no caret till the user puts one, and whatever else was pressed before they do is refused with it (isPlaceLost, asked where every edit has its turn: editHere). Each was meant
   * for what the key before it left. VS Code has no such case: its edits are made at the key.
   */
  function placeLost(moves: number): void {
    lostAt = Math.max(lostAt, moves)
    if (caretMoves() !== moves) return      // (they have put one since)
    caretState.modelCaret = caretState.lastCaret = caretState.typedCaret = null
    noCaret()
  }

  return { placeLost, placeFound: () => { lostAt = -1 }, isPlaceLost: (moves: number) => moves <= lostAt, refusals: () => refusals, noteRefused, deselect, noteKeyLost, unlessRefused }
}
