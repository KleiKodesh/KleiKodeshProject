/** Copy and cut of what is selected, as it was at the key: read from the file in its turn where the drawing does not tell it, a cut drawn at once where it does. */
import { inCopyEvent, startClipboardWriting, type ClipboardWriting, plainLettersHtml } from './fastDocViewClipboardWriting'
import type { CapturedSelection, CapturedCut, EditTurn, WaitingRange } from './fastDocViewEditorParts'
import { selectedText } from './fastDocViewSelectedDrawing'
import { RefusedAsChanged, FastDocViewTextChanged, type FastDocViewBeforeEdit, RefusedEdit, FastDocViewDrawnEditTakenBack } from './fastDocViewEditing'
import { isRefusal } from './fastDocViewRefusals'
import type { Place, VirtualSelection } from './fastDocViewCaretState'
import { readDrawing, readsAs } from '@/features/notebooks/notebookDomText'
import { samePlace, replacedOffset, sidesOfRange, caretOverCells, isEmptiedAt, caretOf, isLostRange } from './fastDocViewPlaces'
import { nextTick } from 'vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { FastDocViewEditAction, FastDocViewSelectionSides } from '@/webview-host/notebooksApi'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCopyAndCutFunctions {
  captureSelection: (isCut?: boolean) => CapturedSelection | null
  clipboardEnds: (from: Place, to: Place) => ReturnType<(start: Place, end: Place) => Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides; }>>
  cutOffsets: (start: Place, end: Place) => { cutOffset: number; cutEndOffset: number; }
  cutRange: (cut: CapturedCut, check: (start: Place, end: Place) => Promise<[Place, Place]>, written?: () => void) => Promise<Place | null>
  keptSelected: (selected: VirtualSelection | null, keyWork: () => Promise<Place | null>) => () => Promise<Place | null>
}

export function useFastDocViewCopyAndCut({
  session, host, hostWindow, caretState, kindAt, blockElement, selectionPlaces, opensNow, isWholeDocument, opensOf, refusals, unlessRefused, isNothing, ofSelected,
  isEmptyRange, copyEnds, checkRange, rangeOf, splices, sendTyping, takeBackTyping, takeBackDelete, drawnTextKnown, isSelectionOverRows, typeInPage, startPending,
  replay, queue, movesPressed, editHere, waiting, structureInPage, deleteLookInPage, cells, placeCaret, placesNow, caretMoves, leftAt, leftPlaces, run,
  readInTurn, readFromDrawing, editsOver, isFollowed, rangeInTurn, isSelectionToCome, isLeftLost, replacingAction, windowPresses, givesFocusBack, selectTarget,
}: Pick<EditorFunctions,
  'session' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'selectionPlaces' | 'opensNow' | 'isWholeDocument' | 'opensOf' | 'refusals' |
  'unlessRefused' | 'isNothing' | 'ofSelected' | 'isEmptyRange' | 'copyEnds' | 'checkRange' | 'rangeOf' | 'splices' | 'sendTyping' | 'takeBackTyping' |
  'takeBackDelete' | 'drawnTextKnown' | 'isSelectionOverRows' | 'typeInPage' | 'startPending' | 'replay' | 'queue' | 'movesPressed' | 'editHere' | 'waiting' |
  'structureInPage' | 'deleteLookInPage' | 'cells' | 'placeCaret' | 'placesNow' | 'caretMoves' | 'leftAt' | 'leftPlaces' | 'run' | 'readInTurn' |
  'readFromDrawing' | 'editsOver' | 'isFollowed' | 'rangeInTurn' | 'isSelectionToCome' | 'isLeftLost' | 'replacingAction' | 'windowPresses' |
  'givesFocusBack' | 'selectTarget'>) {
  /**
   * The selection to the clipboard. Resolves true once the clipboard holds it, false when that failed, and null when nothing of
   * the text is selected.
   */
  function copySelection(): Promise<boolean | null> {
    const captured = captureSelection()
    return captured ? inCopyEvent(hostWindow, (data) => copyCaptured(captured, startClipboardWriting(hostWindow, data, drawnOf(captured)))) : Promise.resolve(null)
  }
  /** The selection as it is now (a virtual one, or the text's): null when nothing is selected. */
  function captureSelection(isCut = false): CapturedSelection | null {
    const left = leftPlaces()      // (one that waited while the user moved on)
    const selected = left ? leftAt.get(movesPressed())?.selected ?? null : caretState.virtual
    const inTurn = left ?? rangeInTurn(), places = selected ? null : inTurn ?? placesNow()
    if (!selected && (!places || (isNothing(...places) && !(isCut && isEmptiedAt(places[0]))))) return null
    const drawn = !inTurn && places && places[0].block === places[1].block && !isSelectionOverRows() && !cells.isOver() ? selectedText(hostWindow.getSelection()!.getRangeAt(0)) : undefined
    return { selected, places: places ? [places[0], places[1]] : null, drawn, opens: selected && isWholeDocument(selected) ? undefined : opensOf(selected) }
  }

  /** The text of a captured selection as it is drawn: what a paste elsewhere finds until the service has answered (VS Code writes in the event: nativeEditContext.ts, ensureClipboardGetsEditorData). Of a virtual one nothing, its rows need not be drawn. */
  const drawnOf = ({ selected, drawn }: CapturedSelection): string => selected ? '' : drawn ?? hostWindow.getSelection()?.toString() ?? ''

  /** Copies a captured selection from the service. Queued on the edits at once (synchronously): an edit asked for after it is made after it. */
  function copyCaptured({ selected, places, drawn }: CapturedSelection, writing: ClipboardWriting): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let written = false
      readInTurn(async (asked) => {
        try {
          const range = selected ? await rangeOf(selected) : places
          if (!range) return
          if (range.some((end) => end.isLost)) throw new RefusedAsChanged()
          if (isEmptyRange(...range)) return      // replaced meanwhile (a Tab): nothing to copy, the clipboard stays
          try {
            await (await selectionForClipboard(writing, ...range, asked))()
          } catch (error) {
            // (a part of a paragraph the editor does not model: its letters as they are drawn)
            if (drawn === undefined || !isRefusal(error)) throw error
            await writing.give(drawn, plainLettersHtml(drawn))
          }
          written = true
        } finally { resolve(written) }
      }, { places, selected, isLoose: true }, writing.drop)      // (a copy takes what another view typed inside it too)
    })
  }

  /** Cuts a captured selection, queued as copyCaptured is. Resolves once the clipboard holds it, or it is not made: the selection is then as it was, if the user did nothing since. */
  function cutCaptured(cut: CapturedCut): Promise<void> {
    cut.writing ??= startClipboardWriting(hostWindow)
    try {
      if (cutInPage(cut)) return Promise.resolve()
    } catch (error) {
      cut.writing.drop()
      throw error
    }
    noteCut(cut)
    return new Promise<void>((resolve) => {
      run(async () => {
        let isMade = false, isOldText = false
        try {
          const caret = await cutRange(cut, checkRange, resolve)
          isMade = true
          return caret
        } catch (error) {
          isOldText = error instanceof FastDocViewTextChanged
          const kept = cut.places ?? (cut.selected && await rangeOf(cut.selected).catch(() => null))
          if (kept) editsOver(...kept)
          throw error
        } finally {
          resolve()
          if (!isMade && !isOldText && cut.selected) selectAgain(cut.selected, cut.acts!, cut.presses!)
        }
      }, false, undefined, undefined, undefined, undefined, { over: cut.writing?.drop })
    })
  }

  /**
   * A cut drawn in the frame of its key: over paragraphs as a delete over them is (replaceRangeInPage), in one as typing is; false: not one the page draws. In the document nothing goes before the
   * clipboard holds it (VS Code's order: clipboard.ts registerExecCommandImpl): the one edit reads the text and writes it in its turn, then deletes, and keys typed meanwhile
   * are made after it. Refused by the clipboard or the service: drawn from the file again and told, as every edit the page drew (drawnEditFailed).
   */
  function cutInPage(cut: CapturedCut): boolean {
    const { places, selected, acts } = cut
    // (an end beside a field, or at the document's edge: what is copied there takes reading the file first, copyEnds)
    const isPlainEnd = (place: Place) => {
      const element = blockElement(place.block), text = place.isDocumentEdge || place.isLost ? null : drawnTextKnown(place.block)
      const read = element && text !== null ? readDrawing(element) : null
      const typed = caretState.typing
      return !!read && readsAs(read, typed?.block === place.block ? typed.text : text!) && !read.some((pieces) => pieces.some((piece) => piece.part === 'field'))
    }
    if (selected || !places || acts !== undefined || !places.every(isPlainEnd)) return false
    const [start, end] = places, isInOne = start.block === end.block, opens = opensNow()
    if (isInOne ? cells.isOver() || !isSelectedNow(places) : kindAt(start.block) !== 'paragraph' || kindAt(end.block) !== 'paragraph') return false
    sendTyping()
    const was = drawnTextKnown(start.block)!
    const takeBack = isInOne ? takeBackTyping(was.slice(start.offset, end.offset)) : takeBackDelete(was.slice(start.offset), drawnTextKnown(end.block)!.slice(0, end.offset))
    // (begun at the key, as every copy; not drawn here, the cut in its turn goes on with it)
    const writing = cut.writing!
    const beforeEdit: FastDocViewBeforeEdit = async (action, read) => {
      if (action.action !== 'replace' && action.action !== 'text') throw new RefusedEdit()
      const { block, offset } = action, [endBlock, endOffset] = action.action === 'text' ? [block, offset + action.length] : [action.endBlock, action.endOffset]
      try {
        const { text, html } = await read(block, offset, endBlock, endOffset, { cutOffset: offset, cutEndOffset: endOffset })
        await writing.give(text, html)
      } catch (error) {
        if (opensNow() !== opens) throw error      // (another file: where the text was is not known)
        // Not copied, so not cut: the text back before what was typed since, all of which is made (text is never lost by it). Neither editor has a source for this:
        // LibreOffice deletes all the same (swdtflvr.cxx SwTransferable::Cut; transfer.cxx CopyToClipboard drops the error), VS Code is not told (textAreaEditContextInput.ts onCut).
        takeBack(action)
        throw new FastDocViewDrawnEditTakenBack(error)
      }
    }
    const turn: EditTurn = { beforeEdit, over: writing.drop }
    if (!(isInOne ? cutLineInPage(start, end, turn) : structureInPage('deleteByCut', start, end, undefined, '', turn))) return false
    caretState.userActs++
    return true
  }
  /** The DOM selects [start, end) now. */
  const isSelectedNow = ([start, end]: [Place, Place]) => { const now = selectionPlaces(false); return !!now && samePlace(now[0], start) && samePlace(now[1], end) }
  /** A cut inside one paragraph, drawn as a delete of the typing is and sent at once, a step of its own (cursorDeleteOperations.ts DeleteOperations.cut). */
  function cutLineInPage(start: Place, end: Place, turn: EditTurn): boolean {
    const range = hostWindow.getSelection()!.getRangeAt(0), root = blockElement(start.block)
    if (!root || !typeInPage('deleteByCut', '', start, end)) return false
    if (!deleteLookInPage(start, end)) {
      range.deleteContents()
      placeCaret(root, start.offset)
    }
    sendTyping(false, turn)
    return true
  }

  /** A cut asked for now (once: a queued one runs later): followed from here on. */
  function noteCut(cut: CapturedCut): void {
    if (movesPressed() === caretMoves()) caretState.virtual = null
    if (cut.acts !== undefined) return
    cut.acts = ++caretState.userActs
    cut.moves = movesPressed()
    cut.presses = windowPresses()
    cut.opens ??= opensOf(cut.selected)
    readFromDrawing(cut)
    waiting.add(cut)
  }

  /** A cut asked for now, made after the keys still waiting: of what is selected now, or, one of them may still move that, of what is in its turn. */
  function cutInTurn(data: DataTransfer | null): void {
    const make = (cut: CapturedCut) => { cutCaptured(cut).catch((error) => console.error('[FastDocView] a cut failed', error)) }
    if (isSelectionToCome()) {
      const writing = startClipboardWriting(hostWindow)
      queue({ type: 'action', data: null, cut: 'inTurn', writing, refusals: refusals(), action: () => {
        const cut = isLeftLost() ? null : captureSelection(true)
        if (cut) make({ ...cut, writing })
        else writing.drop()
      } })
      return
    }
    const captured = captureSelection(true)
    if (!captured) return
    const cut: CapturedCut = { ...captured, writing: startClipboardWriting(hostWindow, data, drawnOf(captured)) }
    if (!startPending() && caretState.awaitingCaret === 0 && !replay.pending) return make(cut)
    noteCut(cut)
    queue({ type: 'action', data: null, cut, writing: cut.writing, action: () => make(cut), refusals: refusals() })
  }

  /** The work of a key over a virtual selection: refused, it is selected again. */
  function keptSelected(selected: VirtualSelection | null, keyWork: () => Promise<Place | null>): () => Promise<Place | null> {
    const acts = caretState.userActs, presses = windowPresses()
    const work = unlessRefused(keyWork)
    return !selected ? work : async () => {
      try { return await work() } catch (error) {
        if (!(error instanceof FastDocViewTextChanged)) selectAgain(selected, acts, presses)
        throw error
      }
    }
  }

  /** An edit over a virtual selection was not made: selected again, unless something pressed after it waits (caretAfterKept) (the drawn rows alone would be the next key's), unless the user acted since (`acts`) or pressed the mouse anywhere in the window (`presses`: a ribbon field has the focus). */
  function selectAgain(selected: VirtualSelection, acts: number, presses: number): void {
    if (isFollowed()) return
    void nextTick(() => {
      const active = hostWindow.document.activeElement
      if (caretState.userActs !== acts || windowPresses() !== presses || (active && !host.value?.contains(active) && !givesFocusBack(active))) return
      host.value?.focus({ preventScroll: true })
      selectTarget({ selected, places: null }, null)
    })
  }

  /**
   * One cut: the range checked and its text read (`check`, `read`: refused where the delete would be, nothing is edited), the clipboard
   * written, then the text deleted - VS Code's order (clipboard.ts registerExecCommandImpl). Another window may edit during each wait: the range
   * moves with it (`waiting`), what was checked before a move is checked again, and the delete is made where the range is when its turn
   * comes; a range whose own text changed is not deleted (told). The caret after it, or null: no range.
   */
  async function cutRange(cut: CapturedCut, check: (start: Place, end: Place) => Promise<[Place, Place]>, written: () => void = () => {}): Promise<Place | null> {
    const writing = cut.writing!
    let caret: WaitingRange | null = null
    try {
      if (cut.selected) {
        const range = await rangeOf(cut.selected)
        if (!range) return null
        if (cut.selected.fate?.isReplaced) return range[0]      // replaced meanwhile (a Tab): nothing to cut, the clipboard stays
        // an end that is a place has moved with the blocks while the document's end was read
        const { start, end } = cut.selected
        cut.places = [{ ...(typeof start === 'string' ? range[0] : start) }, { ...(typeof end === 'string' ? range[1] : end) }]
      }
      if (!cut.places) return null
      if (isEmptiedAt(cut.places[0])) { showToast(t('notebooks.nothingLeftToCut')); return caretOf(cut.places[0]) }
      if (isEmptyRange(...cut.places)) return cut.places[0]
      // the file opened again since the key (a read here may be what did it): the numbers are other text's
      const isChanged = () => !!cut.isChanged || isLostRange({ places: cut.places }) || cut.opens !== opensNow()
      let write: (() => Promise<void>) | null = null
      while (!write) {
        const asked = splices()
        try {
          const checked = await check(...cut.places)
          const ready = await selectionForClipboard(writing, ...checked, undefined, true)
          if (isChanged()) throw new FastDocViewTextChanged()
          if (asked === splices()) [cut.places, write] = [checked, ready]
        } catch (error) {
          if (isChanged()) throw new FastDocViewTextChanged()
          if (asked === splices()) throw error      // else asked at a place that had moved
        }
      }
      await write()
      written()
      const [start, end] = cut.places!
      // (in a table the service says whether it is all of it: then the table goes)
      const action: FastDocViewEditAction = start.block === end.block && kindAt(start.block) === 'table'
        ? { action: 'replace', block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), lines: [''], ...sidesOfRange(start, end), ...ofSelected(start, end), isCut: true, ...(start.isCell && { isCell: true }) }
        : replacingAction(start, end, '', { ofSelection: true })
      if (isChanged()) throw new FastDocViewTextChanged()
      caret = { places: [{ ...start }, { ...start }], isLoose: true }
      waiting.add(caret)
      try {
        // (moved till its turn as every edit given is, editHere)
        const cellCaret = caretOverCells(await editHere(action, undefined, { opens: cut.opens, isChanged }))
        if (cellCaret) return cellCaret
      } catch (error) { throw isChanged() ? new FastDocViewTextChanged() : error }
      const [{ block, offset, places }] = caret.places!
      return { block, offset, places }
    } finally {
      writing.drop()
      waiting.delete(cut)
      if (caret) waiting.delete(caret)
    }
  }

  /**
   * [start, end) read from the service, and given to the clipboard when the result is called: its plain text and, as VS Code's copy writes text/html beside
   * text/plain (clipboardUtils.ts ClipboardEventUtils.setTextData), its HTML - Word-like paragraphs, headings, lists and run
   * formatting, built by the service in windows of blocks. Read after the edits queued before, in one call: a cut waits for it.
   * `cut`: refused where deleting the range would be.
   */
  async function selectionForClipboard(writing: ClipboardWriting, from: Place, to: Place, asked?: () => void, cut = false): Promise<() => Promise<void>> {
    const { start, end, sides } = await clipboardEnds(from, to)
    const answer = session.selectionCopy(start.block, start.offset, end.block, end.offset, cut ? { ...sides, ...cutOffsets(from, to) } : sides)
    asked?.()
    const { text, html } = await answer
    return () => writing.give(text, html)
  }

  /** What is asked for the clipboard: the ends in the file (copyEnds), and whether they are one cell. */
  async function clipboardEnds(from: Place, to: Place): ReturnType<typeof copyEnds> {
    const ends = await copyEnds(from, to)
    return from.isCell ? { ...ends, sides: { ...ends.sides, isCell: true } } : ends
  }
  const cutOffsets = (start: Place, end: Place) => ({ cutOffset: replacedOffset(start), cutEndOffset: replacedOffset(end) })

  function onCopyOrCut(event: ClipboardEvent, cut: boolean) {
    // behind what waits: of what is selected now, or in its turn where what waits may still move that
    if (isSelectionToCome() || (cut && !replay.typingNow && (caretState.awaitingCaret > 0 || replay.pending))) {
      event.preventDefault()
      event.stopPropagation()
      if (cut) { cutInTurn(event.clipboardData); return }
      const writing = startClipboardWriting(hostWindow)
      queue({ type: 'action', data: null, writing, action: () => {
        const captured = isLeftLost() ? null : captureSelection()
        if (captured) copyCaptured(captured, writing).catch((error) => console.error('[FastDocView] copying the selection failed', error))
        else writing.drop()
      } })
      return
    }
    // every copy of the text is the service's (text and HTML, as VS Code's copy handles the event itself): the drawing knows one of a run's two
    // sets of letters. What is no text of the document stays the browser's
    const captured = captureSelection(cut)
    if (!captured && !caretState.virtual && !isSelectionOverRows()) return
    event.preventDefault()
    event.stopPropagation()
    if (!captured) return
    const writing = startClipboardWriting(hostWindow, event.clipboardData, drawnOf(captured))
    ;(cut ? cutCaptured({ ...captured, writing }) : copyCaptured(captured, writing)).catch((error) => console.error('[FastDocView] copying the selection failed', error))
  }

  return { copySelection, captureSelection, cutInTurn, keptSelected, cutRange, clipboardEnds, cutOffsets, onCopyOrCut }
}
