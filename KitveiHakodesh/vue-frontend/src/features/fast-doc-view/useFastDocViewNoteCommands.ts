/** Footnotes and endnotes from the text's side: a note put in at the caret, the caret at its mark, and edits of what stands beside the text (a note's or a header's), made in turn with the text's. */
import type { FastDocViewNoteKind, FastDocViewNoteKindProperties, FastDocViewNoteEdit, FastDocViewSelectionCopy, FastDocViewEditAction, FastDocViewEditResult } from '@/webview-host/notebooksApi'
import type { Place } from './fastDocViewCaretState'
import { RefusedEdit } from './fastDocViewEditing'
import { sideOf } from './fastDocViewPlaces'
import { BLOCK_ROW, blockNoteReferences } from './fastDocViewEditableParts'
import { domText } from '@/features/notebooks/notebookDomText'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { isRefusal, failureText } from './fastDocViewRefusals'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

export function useFastDocViewNoteCommands({
  options, fastDocument, hostWindow, caretState, nextFrame, kindAt, blockElement, checkEditable, formatRefusal, pendingInputs, movesPressed, revealCaretLine, bringIn,
  editHere, follow, caretPlace, selectionMade, placeCaret, placesNow, inputs, modelCaretFor, leftPlaces, run, readInTurn, rangeInTurn, inTurn,
}: Pick<EditorFunctions,
  'options' | 'fastDocument' | 'hostWindow' | 'caretState' | 'nextFrame' | 'kindAt' | 'blockElement' | 'checkEditable' | 'formatRefusal' | 'pendingInputs' | 'movesPressed' |
  'revealCaretLine' | 'bringIn' | 'editHere' | 'follow' | 'caretPlace' | 'selectionMade' | 'placeCaret' | 'placesNow' | 'inputs' | 'modelCaretFor' | 'leftPlaces' | 'run' |
  'readInTurn' | 'rangeInTurn' | 'inTurn'>) {
  /**
   * Insert footnote / endnote (doc.insertFootnote Ctrl+Alt+F, doc.insertEndnote Ctrl+Alt+D, as Word's): a reference at the
   * caret - a selection's end - and an empty note; `inserted` gets the new note (its paragraph and place among the
   * paragraph's references) for its editor.
   */
  function insertNote(inserted: (block: number, ordinal: number) => void, kind: FastDocViewNoteKind = 'footnote'): void {
    inTurn(() => {
      const left = leftPlaces()
      const places = left ?? rangeInTurn() ?? (caretState.virtual ? null : placesNow())
      const asked = places?.[1] ?? caretPlace.value ?? caretState.lastCaret
      if (!asked) return
      let at: Place = { ...asked }
      let made = -1
      const moves = movesPressed(), isBehind = !left && pendingInputs() > 0
      run(async () => {
        // behind an edit (an undo): where that edit left the caret, not where the drawing had it at the press
        ;[at] = follow((isBehind ? modelCaretFor(moves) : null) ?? at)
        // the Pages view may show a block the continuous view's cache no longer has: asked then, not refused
        const kindHere = kindAt(at.block) ?? (await fastDocument.readBlocks(at.block, 1))[0]?.kind
        if (kindHere !== 'paragraph') throw new RefusedEdit()
        await checkEditable(at)
        const result = await editHere({ action: 'insertNote', block: at.block, offset: at.offset, ...sideOf(at), noteKind: kind })
        made = result.noteOrdinal ?? -1
        return { ...at, places: (at.places ?? 0) + 1 }      // behind the mark (wrtsh1.cxx SwWrtShell::InsertFootnote: put in as a character; only the way into the note steps back over it)
      }, false, { places: [at, at], isLoose: true })
      // once the caret is back in the text drawn again: placed later, it would take the focus from the note
      void inputs().then(() => { if (made >= 0) inserted(at.block, made) })
    })
  }

  /** Word's "Footnote and Endnote" dialog applied: the notes of `kind` in every section get `value` - one undo step, in its turn. */
  function setNoteProperties(kind: FastDocViewNoteKind, value: FastDocViewNoteKindProperties): void {
    run(async () => {
      await editHere({ action: 'noteProperties', noteKind: kind, notePosition: value.position, noteFormat: value.format, noteStart: value.start, noteRestart: value.restart })
      return null
    })
  }

  /**
   * Word's Next / Previous Footnote (Endnote) inside the caret's row: the caret put just before the first reference mark
   * of `kind` after the caret (forward) or the last one before it - compared as DOM positions, so a mark the caret stands
   * right after counts as before it (the mark has no text length). False when the row has none there.
   */
  function caretToNoteReferenceInRow(from: Place, kind: FastDocViewNoteKind, forward: boolean): boolean {
    const element = blockElement(from.block)
    const row = element?.closest(BLOCK_ROW)
    if (!element || !row) return false
    let selection = hostWindow.getSelection()
    // the DOM caret went elsewhere (a menu was pressed): put back where the editor knows it was
    if (!selection || selection.rangeCount === 0 || !element.contains(selection.focusNode)) {
      placeCaret(element, Math.min(from.offset, domText(element).length), from.places)
      selection = hostWindow.getSelection()
      if (!selection || selection.rangeCount === 0 || !element.contains(selection.focusNode)) return false
    }
    const caret = hostWindow.document.createRange()
    caret.setStart(selection.focusNode!, selection.focusOffset)
    const references = blockNoteReferences(row, kind)
    const before = (reference: HTMLElement) => caret.comparePoint(reference.parentNode!, Array.prototype.indexOf.call(reference.parentNode!.childNodes, reference) as number)
    const target = forward ? references.find((reference) => before(reference) > 0) : [...references].reverse().find((reference) => before(reference) < 0)
    if (!target) return false
    caretBeforeReference(target)
    return true
  }

  /** The caret just before a reference mark (the place Word's Next Footnote lands on). */
  function caretBeforeReference(reference: HTMLElement): void {
    const parent = reference.parentNode!
    selectionMade.value = null
    hostWindow.getSelection()?.collapse(parent, Array.prototype.indexOf.call(parent.childNodes, reference) as number)
  }

  /**
   * Word's Next / Previous Footnote (Endnote) into block `block`: its first (forward) or last reference mark of `kind`, the
   * row brought into view and waited for (a row mounts a frame later). False when it has none or was not drawn in 60 frames.
   */
  async function caretToNoteReference(block: number, kind: FastDocViewNoteKind, forward: boolean): Promise<boolean> {
    bringIn(block)
    for (let tries = 0; tries < 60; tries++) {
      const row = blockElement(block)?.closest(BLOCK_ROW)
      if (row) {
        const references = blockNoteReferences(row, kind)
        const target = forward ? references[0] : references[references.length - 1]
        if (!target) return false
        caretBeforeReference(target)
        revealCaretLine()
        return true
      }
      await nextFrame()
    }
    return false
  }

  /**
   * Edits inside a note (useFastDocViewNoteField), one undo step, in their turn; the body's caret is left alone. `note`: read
   * when the turn comes (an edit before it may have moved the paragraph). False: not made, the reason shown.
   */
  const editNote = (note: () => { block: number; ordinal: number; noteId: number; noteKind: FastDocViewNoteKind }, noteEdits: FastDocViewNoteEdit[]) => editBesideText(() => ({ action: 'note', ...note(), noteEdits }))
  /** A selection in a note, a header or a footer for the clipboard, read after the edits given before it. */
  const copyBesideText = (read: () => Promise<FastDocViewSelectionCopy>): Promise<FastDocViewSelectionCopy> =>
    new Promise((resolve, reject) => { readInTurn(async (asked) => { try { const answer = read(); asked(); resolve(await answer) } catch (error) { reject(error) } }) })
  /** The same of any edit beside the body's text: a header or footer typed in, put on or taken out. */
  function editBesideText(action: () => FastDocViewEditAction): Promise<boolean> {
    return new Promise((resolve) => {
      run(async () => {
        const made = action()
        try {
          const result = await editHere(made)
          if (result.unformattedRuns > 0) showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          resolve(true)
        } catch (error) {
          resolve(false)
          // (what is typed or deleted is told as in the body, not as a format)
          const isFormat = 'noteEdits' in made && made.noteEdits?.some(({ action }) => action === 'format' || action === 'paragraph')
          const refusal = isFormat ? formatRefusal(error) : isRefusal(error) ? failureText(error, t) : null
          if (!refusal) throw error
          showToast(refusal, { variant: 'error', duration: 6000 })
        }
        return null
      })
    })
  }
  /** Undo / redo pressed while a note is typed in: the document's own steps, the body's caret left alone. Resolves with what they did, null: not made. */
  function undoInNote(redo: boolean, steps = 1): Promise<FastDocViewEditResult | null> {
    return new Promise((resolve) => {
      run(async () => {
        try {
          const result = await editHere({ action: redo ? 'redo' : 'undo', steps })
          resolve(result)
          if (result.keepsCaret) options.headersUndone?.(result)
        } catch (error) { resolve(null); throw error }
        return null
      })
    })
  }

  return { insertNote, setNoteProperties, caretToNoteReferenceInRow, caretToNoteReference, editNote, copyBesideText, editBesideText, undoInNote }
}
