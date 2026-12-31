/** Ctrl+Backspace and Ctrl+Delete: to the word's edge, as VS Code finds it (fastDocViewWordOperations.ts). */
import type { Place } from './fastDocViewCaretState'
import { lineAround } from '@/features/notebooks/notebookDomText'
import { deleteWordLeftFrom, deleteWordRightTo } from './fastDocViewWordOperations'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewWordDeletesFunctions {
  wordEdge: (text: string, offset: number, backward: boolean) => number
  deleteWordAt: (caret: Place, backward: boolean) => Promise<Place | null>
}

export function useFastDocViewWordDeletes({
  checkEditable, textAt, replace, deleteBeside, deleteBefore, deleteAfter, textWithThingsOf,
}: Pick<EditorFunctions,
  'checkEditable' | 'textAt' | 'replace' | 'deleteBeside' | 'deleteBefore' | 'deleteAfter' | 'textWithThingsOf'>) {
  // The first typing of a notebook just made: the caret goes where it ended, then the keys typed meanwhile.
  /** One input typed as edits at `at` (the model's place), the place after it returned; an input of another kind is told. */
  /** The previous / next word edge from `offset` in `text` (spaces skipped first): Ctrl+Backspace / Ctrl+Delete in the model. */
  /** A word delete at a caret, as VS Code's (at a paragraph's edge: the join a Backspace / Delete makes there). */
  const deleteWordAt = (caret: Place, backward: boolean): Promise<Place | null> => deleteBeside(caret, backward ? 'backward' : 'forward', (at) => deleteWordFrom(at, backward))
  async function deleteWordFrom(at: Place, backward: boolean): Promise<Place | null> {
    if (!backward || at.offset > 0) await checkEditable(at)
    const whole = textWithThingsOf(at.block, await textAt(at), at.offset), from = whole.indexOf(at)
    const line = lineAround(whole.text, from)
    let edge = line.start + wordEdge(whole.text.slice(line.start, line.end), from - line.start, backward)
    // one whose text is not edited is not taken: the spaces between it and the caret go
    if (whole.thingAt(backward ? edge : edge - 1)?.isKept && edge !== from) edge += backward ? 1 : -1
    if (edge === from) return backward ? deleteBefore(at) : deleteAfter(at)
    const to: Place = { block: at.block, ...whole.placeAt(edge) }
    return backward ? replace(to, at, '') : replace(at, to, '')
  }

  /** Where a word delete from `offset` ends: VS Code's deleteWordLeft / deleteWordRight (fastDocViewWordOperations.ts). */
  function wordEdge(text: string, offset: number, backward: boolean): number {
    return backward ? deleteWordLeftFrom(text, offset) : deleteWordRightTo(text, offset)
  }

  return { deleteWordAt, wordEdge }
}
