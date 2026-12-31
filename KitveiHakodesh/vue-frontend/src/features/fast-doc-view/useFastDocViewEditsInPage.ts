/** Edits the page draws itself at the key and sends after: an Enter, a join, a deletion over one or several paragraphs. Taken back when the service does not make them. */
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import type { Place } from './fastDocViewCaretState'
import type { EditTurn, TakeBack, WaitingRange } from './fastDocViewEditorParts'
import { placesAt, splitDrawnParagraph, joinDrawnParagraphs, cutDrawnParagraphs } from '@/features/notebooks/notebookDomText'
import { sideOf, placeOnly, isSavedWord, sidesOfRange } from './fastDocViewPlaces'
import { FastDocViewDrawnEditTakenBack } from './fastDocViewEditing'
import { drawWithoutLook } from './fastDocViewFormatDrawing'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewEditsInPageFunctions {
  structureInPage: (type: string, start: Place | null, end: Place | null, sent?: number, text?: string, turn?: EditTurn) => boolean
  deleteLookInPage: (start: Place, end: Place) => boolean
  caretAfterDrawnEdit: (place: Place, sent?: number) => void
}

export function useFastDocViewEditsInPage({
  session, fastDocument, caretState, kindAt, count, blockElement, endOfDrawn, opensNow, opensOf, refusals, isNothing, ofSelected, nextParagraph, previousParagraph, viewSent,
  pendingInputs, readsToAsk, caretSoon, editHere, waiting, selectionMade, placeCaret, sendTyping, takeBackDelete, takeBackSplit, takeBackJoin, drawnEditFailed,
  drawnParagraphText, caretMoves,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'caretState' | 'kindAt' | 'count' | 'blockElement' | 'endOfDrawn' | 'opensNow' | 'opensOf' | 'refusals' | 'isNothing' | 'ofSelected' |
  'nextParagraph' | 'previousParagraph' | 'viewSent' | 'pendingInputs' | 'readsToAsk' | 'caretSoon' | 'editHere' | 'waiting' | 'selectionMade' | 'placeCaret' | 'sendTyping' |
  'takeBackDelete' | 'takeBackSplit' | 'takeBackJoin' | 'drawnEditFailed' | 'drawnParagraphText' | 'caretMoves'>) {
  /** `refusals` when the caret was put back where a drawn edit not made was (sendDrawn): those skipped behind that one do not move it. */
  let caretBackAt = 0

  /** The last block a join changes, counted before the page draws it (the page's count then still has it). */
  let joinLast: number | null = null

  /** The edit's shape as the notebook counts it: the page's block count, and the last block it changes. */
  function shapeOf(action: FastDocViewEditAction): { before: number; last: number } {
    const before = count()
    switch (action.action) {
      // a note: its paragraph's page alone (the endnotes after the text are drawn again by notesChanged)
      case 'text': case 'split': case 'insertTable': case 'splitCell': case 'note': case 'deleteBeside': return { before, last: action.block }
      // a table deleted (its last rows or columns too): the block after takes its place
      case 'table': return { before, last: action.command.startsWith('delete') ? Math.min(action.block + 1, before - 1) : action.block }
      case 'replace': case 'format': case 'style': case 'createStyle': case 'paragraph': case 'sortParagraphs': case 'replaceMatches': case 'replaceEach': case 'replacePlain': return { before, last: action.endBlock }
      case 'join': {
        const last = joinLast ?? nextParagraph(action.block)
        joinLast = null
        return { before, last }
      }
      default: return { before, last: -1 }
    }
  }
  /**
   * Enter, a join, or a delete over paragraphs, drawn by the page when the paragraphs it changes are known and shown as
   * their text: the cache spliced at once (only the changed blocks; the rest renumbered), then one edit to the service.
   */
  function structureInPage(type: string, start: Place | null, end: Place | null, sent = viewSent(), text = '', turn?: EditTurn): boolean {
    if (pendingInputs() > 0 || readsToAsk() > 0 || caretState.compositionStart || caretState.virtual || !start || !end || opensOf(null) !== opensNow()) return false
    if (start.within !== undefined || end.within !== undefined) return false
    if (!isNothing(start, end)) return replaceRangeInPage(type, start, end, text, turn)
    if (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteContentForward') return false
    sendTyping()
    let first: number, second: number
    if (type === 'insertParagraph') first = second = start.block
    else if (type === 'deleteContentBackward') {
      if (start.offset !== 0 || start.places) return false
      first = previousParagraph(start.block)
      second = start.block
    } else {
      first = start.block
      second = first + 1
      while (kindAt(second) === 'other') second++
    }
    const firstText = first >= 0 ? drawnParagraphText(first) : null
    const secondText = second < count() ? drawnParagraphText(second) : null
    const firstElement = blockElement(first), secondElement = blockElement(second)
    if (firstText === null || secondText === null || !firstElement || !secondElement) return false
    if (type === 'deleteContentForward' && (start.offset !== firstText.length || placesAt(firstElement, start.offset) > (start.places ?? 0))) return false
    caretState.lastTyping = null
    let caret: Place
    let joinedAt: Place | undefined
    let action: FastDocViewEditAction
    let takeBack: TakeBack | undefined
    if (type === 'insertParagraph') {
      const halves = splitDrawnParagraph(firstElement, start.offset, start.places)
      if (!halves) return false
      fastDocument.drawLocally(first, first, [{ kind: 'paragraph', html: halves[0] }, { kind: 'paragraph', html: halves[1] }])
      session.drawLocally(first, 1, 2, [[first, firstText.slice(0, start.offset)], [first + 1, firstText.slice(start.offset)]])
      action = { action: 'split', block: first, offset: start.offset, ...sideOf(start) }
      caret = { block: first + 1, offset: 0, places: 0 }      // (before a picture that begins it)
      takeBack = takeBackSplit
    } else {
      const joined = joinDrawnParagraphs(firstElement, secondElement)
      if (joined === null) return false
      // the markup between stays, after the joined paragraph
      const between: { kind: string; html: string }[] = []
      for (let index = first + 1; index < second; index++) {
        const block = fastDocument.blockAt(index)
        if (!block) return false
        between.push({ kind: block.kind, html: block.html })
      }
      // the join's extent counted before the page draws it (its count then has one block less)
      joinLast = second
      fastDocument.drawLocally(first, second, [{ kind: 'paragraph', html: joined }, ...between])
      session.drawLocally(first, second - first + 1, 1 + between.length, [[first, firstText + secondText]])
      action = { action: 'join', block: first }
      caret = endOfDrawn(first, firstElement)
      joinedAt = { ...caret, block: second }
      takeBack = takeBackJoin(caret, type === 'deleteContentForward' ? secondText.slice(0, 1) : '', between.length)
    }
    // keys typed from now wait for the caret in its row (counted at once, before the row mounts)
    caretAfterDrawnEdit(caret, sent)
    sendDrawn(action, takeBack, joinedAt)
    joinLast = null
    return true
  }

  function sendDrawn(action: FastDocViewEditAction, takeBack?: TakeBack, joinedAt?: Place, turn?: EditTurn): void {
    // where the caret goes if it is refused: the page shows what was before it then (a split's offset; what was joined, at its seam)
    const place: Place | null = joinedAt ?? ('block' in action ? { block: action.block, offset: 'offset' in action ? action.offset : 0, places: 'placesBefore' in action ? action.placesBefore : undefined } : null)
    const undrawn: WaitingRange = { places: place && [{ ...placeOnly(place), inModel: true }, { ...placeOnly(place), inModel: true }], isLoose: true }
    const moves = caretMoves()
    waiting.add(undrawn)
    let sent: Promise<unknown>
    try {
      sent = editHere(action, { origin: fastDocument.origin, takeBack }, { joinedAt, beforeEdit: turn?.beforeEdit })
    } catch (error) {
      sent = Promise.reject(error)
    }
    sent.catch((error) => {
      drawnEditFailed(error)
      if (error instanceof FastDocViewDrawnEditTakenBack) return      // (the caret has moved with the text)
      const at = undrawn.places?.[1]
      if (at && !at.isLost && caretMoves() === moves && caretBackAt !== refusals()) {
        caretAfterDrawnEdit(at)
        // a word begun behind it goes there too, as behind any edit (runNow)
        if (caretState.compositionStart?.behind === moves && !isSavedWord(caretState.compositionStart)) Object.assign(caretState.compositionStart, { places: [{ ...at }, { ...at }], selected: null })
      }
      caretBackAt = refusals()
    }).finally(() => { waiting.delete(undrawn); turn?.over() })
  }

  /** A delete over paragraphs (Backspace, Delete, cut over a selection), or `text` typed over them: its two ends known as shown; the rows between need not be mounted. */
  function replaceRangeInPage(type: string, start: Place, end: Place, text: string, turn?: EditTurn): boolean {
    const typed = type === 'insertText' || type === 'insertReplacementText' ? text : ''
    if (!(type.startsWith('delete') || typed && !/[\r\n]/.test(typed)) || start.block === end.block) return false
    sendTyping()
    const startText = drawnParagraphText(start.block), endText = drawnParagraphText(end.block)
    const firstElement = blockElement(start.block), lastElement = blockElement(end.block)
    if (!firstElement || !lastElement || startText === null || endText === null) return false
    const html = cutDrawnParagraphs(firstElement, start.offset, lastElement, end.offset, typed, end.block === start.block + 1, start.places, end.places)
    if (html === null) return false
    caretState.lastTyping = null
    fastDocument.drawLocally(start.block, end.block, [{ kind: 'paragraph', html }])
    session.drawLocally(start.block, end.block - start.block + 1, 1, [[start.block, startText.slice(0, start.offset) + typed + endText.slice(end.offset)]])
    caretAfterDrawnEdit(typed ? { block: start.block, offset: start.offset + typed.length } : start)
    sendDrawn({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, ...sidesOfRange(start, end), lines: [typed], ...ofSelected(start, end) }, takeBackDelete(startText.slice(start.offset), endText.slice(0, end.offset)), undefined, turn)
    return true
  }

  /** A delete inside a paragraph that takes all the text of a look, its typing noted (typeInPage): drawn here, as the service will, the caret in the look beside it (drawWithoutLook). False: the browser draws it. */
  function deleteLookInPage(start: Place, end: Place): boolean {
    const root = blockElement(start.block)
    const paragraph = root?.firstElementChild
    if (!root || !paragraph || root.childNodes.length !== 1 || kindAt(start.block) !== 'paragraph') return false
    const html = drawWithoutLook(root.innerHTML, start.offset, end.offset)
    if (html === null) return false
    root.innerHTML = html
    placeCaret(root, start.offset)
    return true
  }

  /** The caret of an edit the page drew: the model's at once (an IME or a command begun before its row is drawn starts there), drawn soon. */
  function caretAfterDrawnEdit(place: Place, sent = viewSent()): void {
    caretState.modelCaret = place
    caretState.modelCaretMoves = caretMoves()
    selectionMade.value = null
    caretSoon(place, sent)
  }

  return { shapeOf, structureInPage, deleteLookInPage, caretAfterDrawnEdit }
}
