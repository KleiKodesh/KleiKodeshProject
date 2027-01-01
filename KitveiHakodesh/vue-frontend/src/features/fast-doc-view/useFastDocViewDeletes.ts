/** Text put in over a selection, and what Backspace and Delete take: a character, a thing without letters, the break between two paragraphs. One edit each. */
import type { Place, CaretSides } from './fastDocViewCaretState'
import type { TypedTextFields, WaitingRange } from './fastDocViewEditorParts'
import type { FastDocViewPastedParagraph, FastDocViewEditResult } from '@/webview-host/notebooksApi'
import { sidesOfRange, replacedOffset, caretOverCells, sideOf, whereItIs } from './fastDocViewPlaces'
import { pastedTextLines } from './fastDocViewPasteText'
import { RefusedEdit } from './fastDocViewEditing'
import { textChangesBetween } from './fastDocViewTextChange'
import { placesAt } from '@/features/notebooks/notebookDomText'
import { isHiddenParagraph, startsAfterHidden } from './fastDocViewHiddenParagraphs'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewDeletesFunctions {
  replace: (start: Place, end: Place, text: string, typed?: TypedTextFields) => Promise<Place>
  replaceLines: (start: Place, end: Place, lines: string[], paragraphs?: FastDocViewPastedParagraph[], { ofSelection, isPasted, ...typed }?: TypedTextFields) => Promise<Place>
  insertLines: (start: Place, end: Place, text: string) => Promise<Place>
  sidesOf: ({ block, offset, places }: Place) => CaretSides
  deleteCharacter: (at: Place, backward: boolean, atEdge?: () => Promise<Place>) => Promise<Place>
  deleteBeside: <T>(caret: Place, side: keyof CaretSides, work: (at: Place) => Promise<T>) => Promise<T | Place>
  deleteBefore: (at: Place) => Promise<Place>
  deleteAfter: (at: Place) => Promise<Place>
  deleteBackward: (caret: Place) => Promise<Place>
  deleteForward: (caret: Place) => Promise<Place>
}

export function useFastDocViewDeletes({
  kindAt, blockElement, isNothing, ofSelected, nextParagraph, previousParagraph, checkEditable, checkRange, textAt, isListItem, leaveList, editHere, waiting, follow,
}: Pick<EditorFunctions,
  'kindAt' | 'blockElement' | 'isNothing' | 'ofSelected' | 'nextParagraph' | 'previousParagraph' | 'checkEditable' | 'checkRange' | 'textAt' | 'isListItem' | 'leaveList' |
  'editHere' | 'waiting' | 'follow'>) {
  /** `typed`: fields of a one-paragraph "text" edit (a caret format, a continued typing step). */
  function replace(start: Place, end: Place, text: string, typed?: TypedTextFields): Promise<Place> {
    return replaceLines(start, end, [text], undefined, typed)
  }

  /**
   * [start, end) becomes `lines`: within one paragraph one "text" edit, else one "replace" from end to end - only the two
   * ends are checked (the blocks between need not be mounted; the service checks them).
   */
  async function replaceLines(start: Place, end: Place, lines: string[], paragraphs?: FastDocViewPastedParagraph[], { ofSelection, isPasted, ...typed }: TypedTextFields = {}): Promise<Place> {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)      // moved with what other views do while its paragraphs are read
    try {
      ;[start, end] = await checkRange(start, end, waited)
      // (an end that is the document's goes in a "replace" only; a caret format in a "text", or an Enter at a caret)
      const takesEdge = !!(start.isDocumentEdge || end.isDocumentEdge) && !isNothing(start, end) && Object.keys(typed).length === 0
      const selection = ofSelection ? ofSelected(start, end) : {}
      const startsInTable = kindAt(start.block) === 'table'
      let made: FastDocViewEditResult | null = null
      if (start.block === end.block && lines.length === 1 && !paragraphs && !takesEdge && !(isPasted && startsInTable && !isNothing(start, end))) {
        if (!isNothing(start, end) || lines[0]!.length > 0)
          made = await editHere({ action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text: lines[0]!, ...sidesOfRange(start, end), ...typed, ...selection })
      } else {
        const range = { block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end) }
        made = await editHere(paragraphs ? { action: 'replace', ...range, lines, paragraphs, ...selection } : { action: 'replace', ...range, lines, ...(lines.length === 2 && lines.every((line) => !line) && typed), ...selection })
      }
      const cellCaret = caretOverCells(made)
      if (cellCaret) return cellCaret
      // new lines in a table's cell are paragraphs of that cell: the same block. (A selection from a table's very start to a
      // later block takes the whole table out: the lines are paragraphs of the document then.)
      // (what stood before the text taken out stands before the caret; a new paragraph has nothing before its text)
      const left = lines.length > 1 ? { places: 0 } : lines[0] ? {} : { places: start.places }
      if (startsInTable && (start.block === end.block || start.offset > 0))
        return { ...left, block: start.block, offset: start.offset + lines.reduce((length, line) => length + line.length, lines.length - 1) }
      return lines.length === 1
        ? { block: start.block, offset: start.offset + lines[0]!.length, ...left }
        : { block: start.block + lines.length - 1, offset: lines.at(-1)!.length, ...left }
    } finally {
      waiting.delete(waited)
    }
  }

  /** Pasted text as plain lines over [start, end), the selection: a vertical tab / form feed breaks a line; other control characters but the tab dropped. */
  function insertLines(start: Place, end: Place, text: string): Promise<Place> {
    return replaceLines(start, end, pastedTextLines(text), undefined, { ofSelection: true, isPasted: true })
  }

  /**
   * Backspace or Delete with nothing selected, within a paragraph: right after a field that is a range of text, or right before one, the field goes and its text stays
   * (LibreOffice delete.cxx SwWrtShell::DelLeft / DelRight: the character there is the field mark's own), else one character. The service tells which, and how long the character is: a key typed ahead has no drawing to ask, nor its paragraph's text.
   */
  async function deleteCharacter(at: Place, backward: boolean, atEdge?: () => Promise<Place>): Promise<Place> {
    const isThing = backward && !!at.places      // (what stands between the caret and the letter goes first)
    const [caret, last] = follow({ ...at }, isThing ? { ...at } : { ...at, offset: backward ? at.offset - 1 : at.offset, places: undefined })
    const { deletedLength = 0, caretPlacesBefore, isAtParagraphEdge } = await editHere({ action: 'deleteBeside', block: at.block, offset: at.offset, backward, ...sideOf(at) })
    if (isAtParagraphEdge && atEdge) return atEdge()
    const left = !backward || !deletedLength ? caret : last
    // (the letter's last unit, the ones before it gone with it; behind what draws nothing: the whole letter)
    if (left === last) last.offset -= isThing ? deletedLength : deletedLength - 1
    if (caretPlacesBefore != null) left.places = caretPlacesBefore
    return left
  }

  /**
   * A Backspace (`side` backward) or a Delete, made beside the letter the caret stood at when the key was pressed (VS Code takes it at the key:
   * cursorDeleteOperations.ts deleteLeft / deleteRight), whatever another view typed right there since. That view took the letter out itself:
   * nothing is left to delete, never the letter that stands there now.
   */
  async function deleteBeside<T>(caret: Place, side: keyof CaretSides, work: (at: Place) => Promise<T>): Promise<T | Place> {
    // (a picture or the like before the caret: no letter)
    const letter = side === 'backward' && caret.places ? undefined : (caret.sides ??= sidesOf(caret))[side]
    if (!letter) return work(caret)
    const isTaken = () => !caret.isLost && letter.some((edge) => edge.isLost)
    if (isTaken()) return caret
    const at = letter[side === 'backward' ? 1 : 0]      // moved with the caret's (onSpliced) while the work reads
    Object.assign(at, { inModel: caret.inModel, shown: at.block === caret.block ? caret.shown : undefined })
    try { return await work(at) } catch (error) {
      if (error instanceof RefusedEdit && isTaken()) return caret
      throw error
    }
  }
  function sidesOf({ block, offset, places }: Place): CaretSides {
    return { backward: offset > 0 ? [{ block, offset: offset - 1 }, { block, offset }] : block > 0 ? [{ block: block - 1, offset: Infinity }, { block, offset }] : undefined,
      forward: [{ block, offset, places }, { block, offset: offset + 1 }] }
  }

  const deleteBackward = (caret: Place): Promise<Place> => deleteBeside(caret, 'backward', deleteBefore)
  const deleteForward = (caret: Place): Promise<Place> => deleteBeside(caret, 'forward', deleteAfter)

  async function deleteBefore(at: Place): Promise<Place> {
    const drawn = kindAt(at.block) === 'table' && at.offset > 0 && !at.places ? blockElement(at.block) : null
    if (drawn && startsAfterHidden(drawn, at.offset)) return at
    if (at.offset > 0 || at.places) {
      const { shown, offset } = at
      await checkEditable(at)
      const text = await textAt(at)
      if (!at.places && !at.inModel && shown !== undefined && text[at.offset - 1] !== shown[offset - 1]) {      // another view's edit there, not drawn here yet
        const [change, other] = textChangesBetween(shown, text)
        if (other || change!.length > 0 || change!.offset !== offset) return at      // it took the letter out
        at.offset = offset      // it typed right after the letter
      }
      return deleteCharacter(at, true, at.offset === 0 ? () => deleteAtStart(at) : undefined)      // (nothing seen before it: the paragraph's start)
    }
    return deleteAtStart(at)
  }
  /** A Backspace at a paragraph's start. */
  async function deleteAtStart(at: Place): Promise<Place> {
    // at a list item's start the marker goes first (LibreOffice edtwin.cxx KEY_BACKSPACE), the next Backspace joins
    if (await whereItIs(at, isListItem)) return leaveList(at.block)
    const previous = previousParagraph(at.block)
    // (after a hidden paragraph: nothing, as Word; the letters typed next would stand in it unseen)
    if (previous < 0 || isHiddenParagraph(kindAt(previous), blockElement(previous)) || kindAt(previous) === 'table' || kindAt(at.block) === 'table') return at      // a table is never joined to the text beside it
    const [to] = follow({ block: previous, offset: 0, inModel: at.inModel })
    to.offset = await checkEditable(to)
    await checkEditable(at)
    const { caretPlacesBefore } = await editHere({ action: 'join', block: to.block })
    return { ...to, places: caretPlacesBefore ?? undefined }
  }

  async function deleteAfter(at: Place): Promise<Place> {
    const shown = at.inModel ? undefined : at.shown?.[at.offset]
    const length = await checkEditable(at)
    const text = await textAt(at)
    if (shown !== undefined && text[at.offset] !== shown) return at      // (as in deleteBefore)
    if (at.offset < length) return deleteCharacter(at, false)
    // a picture or the like after the last letter goes first; not drawn here, only the service knows of one
    const element = blockElement(at.block)
    if (!element || placesAt(element, at.offset, text) > (at.places ?? 0)) return deleteCharacter(at, false, () => joinNext(at))
    return joinNext(at)
  }
  async function joinNext(at: Place): Promise<Place> {
    const next = nextParagraph(at.block)
    if (next <= at.block || kindAt(next) === 'other' || kindAt(next) === 'table' || kindAt(at.block) === 'table') return at
    // (one hidden whole has no drawing to hold beside the file's text; it is joined as it is, its text hidden still, as Word)
    if (!isHiddenParagraph(kindAt(next), blockElement(next))) await checkEditable({ block: next, offset: 0, inModel: at.inModel })
    await editHere({ action: 'join', block: at.block })
    return at
  }

  return { replace, replaceLines, insertLines, deleteCharacter, deleteBeside, sidesOf, deleteBackward, deleteForward, deleteBefore, deleteAfter }
}
