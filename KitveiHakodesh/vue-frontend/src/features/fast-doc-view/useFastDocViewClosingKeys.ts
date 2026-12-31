/** The keys that still wait when the page closes or the document is saved: made as edits then, without the drawing they waited for; what cannot be made is told. */
import type { ModelComposition, FastDocViewReplayedInput, TypedTextFields, CapturedCut } from './fastDocViewEditorParts'
import type { Place } from './fastDocViewCaretState'
import { placeOnly, samePlace, sidesOfRange, caretOverCells, sideOf, replacedOffset, isEmptiedAt } from './fastDocViewPlaces'
import { readDrawing, readsAs } from '@/features/notebooks/notebookDomText'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { RefusedEdit } from './fastDocViewEditing'
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewClosingKeysFunctions {
  replacingAction: (start: Place, end: Place, text: string, given?: TypedTextFields) => FastDocViewEditAction
  tellKeysDropped: (count: number) => void
  isClosing: () => boolean
  whenCaretsLetGo: () => Promise<void>
}

export function useFastDocViewClosingKeys({
  session, caretState, kindAt, blockElement, refusals, ofSelected, replay, queuedWritings, letInputGo, editHere, follow, selectedNow, modelRangeFor, caretMoves,
  leftPlaces, run, continuingTyping, typedInModel, holdWord, putWord, cutRange,
}: Pick<EditorFunctions,
  'session' | 'caretState' | 'kindAt' | 'blockElement' | 'refusals' | 'ofSelected' | 'replay' | 'queuedWritings' | 'letInputGo' | 'editHere' | 'follow' | 'selectedNow' |
  'modelRangeFor' | 'caretMoves' | 'leftPlaces' | 'run' | 'continuingTyping' | 'typedInModel' | 'holdWord' | 'putWord' | 'cutRange'>) {
  /** Keys taken at a save or a close (flushWaitingKeys) whose turn has not come: no input before them waits for its caret, which takes frames. */
  let closingInputs = 0
  let letCaretsGo = () => {}
  let caretsLetGo = new Promise<void>((resolve) => { letCaretsGo = resolve })
  const isClosing = () => closingInputs > 0
  const whenCaretsLetGo = () => caretsLetGo

  /**
   * Keys still waiting for their caret when the page closes: typed at the caret's last place as edits (text, Enter,
   * Backspace within the text typed here); anything else is dropped with a warning. `composing`: the word composed behind them, as far as it is.
   */
  function flushWaitingKeys(composing: ModelComposition | null): void {
    const keys = replay.takeAll()
    if (composing) {
      composing.isPut = true
      keys.push({ type: 'insertText', data: composing.composed!, word: composing, onTaken: holdWord(composing), moves: composing.behind })
    }
    if (keys.length === 0) return
    // (a cut is made at the close as well: closingCut)
    for (const input of keys) if (input.cut) queuedWritings.delete(input.writing!); else if (!input.word) letInputGo(input)
    // the keys pressed with one count of the user's caret moves go where the caret was then: one input like any other for each count, after
    // those given before it, before those given after it; the places of the later ones move with what the earlier ones do (onSpliced)
    const batches: { moves: number; keys: FastDocViewReplayedInput[] }[] = []
    for (const key of keys) {
      const moves = key.moves ?? caretMoves(), last = batches.at(-1)
      if (last?.moves === moves) last.keys.push(key)
      else batches.push({ moves, keys: [key] })
    }
    closingInputs += batches.length
    letCaretsGo()
    caretsLetGo = new Promise((resolve) => { letCaretsGo = resolve })
    let lost = 0
    batches.forEach(({ moves, keys }, index) => {
      const isLast = index === batches.length - 1
      const asked: [Place, Place] | null = leftPlaces(moves) ?? selectedNow() ?? (caretState.lastCaret && [{ ...caretState.lastCaret }, { ...caretState.lastCaret }])
      run(async () => {
        closingInputs--
        const isLost = (input: FastDocViewReplayedInput) => input.refusals !== undefined && input.refusals !== refusals()
        for (const input of keys) if (isLost(input)) {
          if (input.cut || input.word) letInputGo(input)
        }
        const places = modelRangeFor(moves) ?? asked
        const typed = await typeClosingKeys(keys.filter((input) => !isLost(input)), places, keys.filter((input) => isLost(input) && !(input.isRepeat && input.type !== 'insertText')).length)
        lost += typed.lost
        if (isLast && lost) tellKeysDropped(lost)      // one total
        const at = typed.caret
        if (!composing || !isLast) return at && { ...at, inModel: true }
        if (at && caretMoves() === moves) caretState.lastCaret = { ...placeOnly(at), inModel: true }
        return null      // the caret is the IME's
      }, true, { places: asked, isLoose: true, keepsDropped: true }, undefined, undefined, moves, { over: () => { for (const { writing } of keys) writing?.drop() } })
    })
  }

  /** Where the keys left at close go: the caret's last place in the file's text. Null: its paragraph shows a field the drawing counts otherwise, where typing is refused (checkEditable). */
  function closingCaret(at = caretState.lastCaret): Place | null {
    const element = at && !at.inModel ? blockElement(at.block) : null
    if (!at || !element) return at
    const drawn = readDrawing(element)
    if (!drawn.some((pieces) => pieces.some((piece) => piece.part === 'field'))) return at
    const known = session.knownText(at.block)
    return known !== undefined && readsAs(drawn, known) ? at : null
  }

  /** Keys (and cuts) that were not carried out: told, not only logged. */
  function tellKeysDropped(count: number): void {
    showToast(t('notebooks.keysDropped', { count }), { variant: 'error', duration: 6000 })
  }

  /**
   * Types keys left at close, in order, from `places`, a selection there replaced by the first (null: not known, they are dropped). A cut reads its range (documentEnd: a couple
   * of blocks) and writes the clipboard first: the keys after it are typed once that is done, so none overtakes it. A composed word the same.
   * Resolves once their edits are made, as every input does (told before that, the caret would go through them again: onSpliced); the edits a
   * close queues after it wait for these in the owner's queue anyway. Where they all left the caret (null: none was made), and how many were not made.
   */
  async function typeClosingKeys(keys: FastDocViewReplayedInput[], places: readonly [Place, Place] | null, dropped: number): Promise<{ caret: Place | null; lost: number }> {
    const sent: Promise<unknown>[] = []
    const ends = places && !places[0].isLost && !places[1].isLost ? places.map((place) => closingCaret(place)) : [null, null]
    let at = ends[0] ? ends[1]! : null, hasTyped = false
    let over = ends[0] && at && !samePlace(ends[0], at) ? ends[0] : null, isEmptied = !!places && isEmptiedAt(places[0])
    // the caret is told from where the first of them went in, which another view's edits move till they are made
    let base = (over ?? at) && { was: placeOnly((over ?? at)!), now: follow({ ...(over ?? at)! })[0] }
    const isMade = async () => {
      await Promise.all(sent)
      if (!at || !base) return
      const { was, now } = base
      at = { ...at, block: at.block + now.block - was.block, offset: at.block === was.block ? at.offset + now.offset - was.offset : at.offset, ...(now.isLost && { isLost: now.isLost }) }
    }
    const goesOnFrom = (place: Place | null) => { at = place; base = place && { was: placeOnly(place), now: follow({ ...place })[0] } }
    for (const input of keys) {
      const from = over, isNothingLeft = isEmptied
      over = null
      isEmptied = false
      if (input.cut && input.cut !== 'inTurn') {
        // not made (refused, its text changed, the clipboard or the service failed): the text is still there, and no key is typed before it
        goesOnFrom(await closingCut(input.cut))
        hasTyped = !!at
        if (!at) dropped++
        continue
      }
      if (input.word) {
        await isMade()
        const [before] = at ? follow({ ...at }) : [null]
        try {
          const after = await putWord(input.word, input.data ?? '', !!input.action, hasTyped ? before : null, closingReplace(input))
          goesOnFrom(after ?? before)
          hasTyped ||= !!after
        } catch (error) {
          console.warn('[FastDocView] a word composed while closing was not put in', { length: input.data?.length, error })
          goesOnFrom(before)
          dropped++
        } finally { input.onTaken?.() }
        continue
      }
      if (!at) { dropped++; continue }
      if (input.cut) {
        if (!from) continue      // nothing is selected in its turn
        await isMade()
        goesOnFrom(await closingCut({ selected: null, places: [{ ...from }, at], writing: input.writing }))
        hasTyped ||= !!at
        if (!at) dropped++
        continue
      }
      const place: Place = at
      if (isNothingLeft && input.type.startsWith('delete')) continue      // what was selected is gone already
      if (from) {
        const lines = input.type === 'insertText' || input.type === 'insertReplacementText' ? input.data ? [input.data] : null
          : input.type === 'insertParagraph' ? ['', ''] : input.type.startsWith('delete') ? [''] : null
        if (!lines) { dropped++; continue }
        hasTyped = true
        const made = sendClosing({ action: 'replace', block: from.block, offset: from.offset, endBlock: place.block, endOffset: place.offset, ...sidesOfRange(from, place), lines, ...ofSelected(from, place) }, input.type)
        sent.push(made)
        if (from.block === place.block && kindAt(from.block) === 'table') {      // over cells the service says where the caret is
          const after = await made, cellCaret = caretOverCells(after)
          if (!after || cellCaret) { goesOnFrom(cellCaret); continue }
        }
        at = lines.length === 1 ? { block: from.block, offset: from.offset + lines[0]!.length, places: lines[0] ? undefined : from.places }
          : kindAt(from.block) === 'table' ? { block: from.block, offset: from.offset + 1, places: 0 } : { block: from.block + 1, offset: 0, places: 0 }
        continue
      }
      hasTyped = true
      if ((input.type === 'insertText' || input.type === 'insertReplacementText') && input.data) {
        sent.push(sendClosing({ action: 'text', block: place.block, offset: place.offset, length: 0, text: input.data, ...sidesOfRange(place, place), ...continuingTyping(place, input.data) }, input.type))
        at = { block: place.block, offset: place.offset + input.data.length }
        typedInModel(at, input.data)
      } else if (input.type === 'insertParagraph') {
        if (kindAt(place.block) === 'table') {
          sent.push(sendClosing({ action: 'replace', block: place.block, offset: place.offset, endBlock: place.block, endOffset: place.offset, ...sidesOfRange(place, place), lines: ['', ''] }, input.type))
          at = { block: place.block, offset: place.offset + 1, places: 0 }
          continue
        }
        sent.push(sendClosing({ action: 'split', block: place.block, offset: place.offset, ...sideOf(place) }, input.type))
        at = { block: place.block + 1, offset: 0, places: 0 }
      } else if (input.type === 'deleteContentBackward' && (place.offset > 0 || place.places)) {
        // within the paragraph; a join at its start is dropped. Where the caret is after it only the service knows (a field, a character of one unit or two); refused: no key is typed after it
        const made = sendClosing({ action: 'deleteBeside', block: place.block, offset: place.offset, backward: true, ...sideOf(place) }, input.type)
        sent.push(made)
        const after = await made
        at = after && { block: place.block, offset: place.offset - (after.deletedLength ?? 0), places: after.caretPlacesBefore ?? undefined }
        // the keys after it are sent now, so at its place as it is now
        await isMade()
        goesOnFrom(at?.isLost ? null : at)
      } else dropped++
    }
    if (dropped) {
      console.warn(`[FastDocView] ${dropped} key(s) typed while closing were dropped`)
    }
    await isMade()
    // with those the service refused
    return { caret: hasTyped ? at : null, lost: dropped + (await Promise.all(sent)).filter((one) => !one).length }
  }

  /** putWord's edit at a close: no frames are awaited, as for the cut below. */
  const closingReplace = ({ type, data }: FastDocViewReplayedInput) => async (from: Place, to: Place, fields: TypedTextFields): Promise<Place> => {
    const start = closingCaret(from), end = closingCaret(to), text = data ?? ''
    if (!start || !end) throw new RefusedEdit()
    const [at] = follow({ ...start })
    const made = text || !samePlace(start, end) ? await sendClosing(replacingAction(start, end, text, fields), type) : null
    if (!made && (text || !samePlace(start, end))) throw new RefusedEdit()
    const cellCaret = caretOverCells(made)
    if (cellCaret) return cellCaret
    return { block: at.block, offset: at.offset + text.length }
  }

  /** The edit that puts one line in the place of [start, end). */
  function replacingAction(start: Place, end: Place, text: string, { ofSelection, ...typed }: TypedTextFields = {}): FastDocViewEditAction {
    const selection = ofSelection ? ofSelected(start, end) : {}
    return start.block === end.block && !start.isDocumentEdge && !end.isDocumentEdge
      ? { action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text, ...sidesOfRange(start, end), ...typed, ...selection }
      : { action: 'replace', block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end), lines: [text], ...selection }
  }

  /**
   * A cut left at close (cutRange). The caret's place after it; null: not made. No frames are awaited (a closing
   * window draws none): an end is checked by the drawing it was read from.
   */
  async function closingCut(cut: CapturedCut): Promise<Place | null> {
    try {
      return await cutRange(cut, async (start, end) => {
        for (const place of [start, end]) {
          if (place.isDocumentEdge || !place.drawn) continue
          const known = session.knownText(place.block)
          if (!(known === undefined ? place.drawn.every((pieces) => pieces.every((piece) => !piece.part)) : readsAs(place.drawn, known))) throw new RefusedEdit()
        }
        return [start, end]
      })
    } catch (error) {
      console.warn('[FastDocView] a cut typed while closing was not made', { places: cut.places, error })
      return null
    }
  }

  /** One edit of a key typed while closing: a throw or a rejection logged, the flush always goes on. Null: it was not made. */
  function sendClosing(action: FastDocViewEditAction, inputType: string): Promise<Awaited<ReturnType<typeof session.edit>> | null> {
    const failed = (error: unknown) => {
      console.error('[FastDocView] a key typed while closing was not saved', { inputType, action, error })
      return null
    }
    try {
      return editHere(action).catch(failed)
    } catch (error) {
      return Promise.resolve(failed(error))
    }
  }

  return { isClosing, whenCaretsLetGo, flushWaitingKeys, tellKeysDropped, replacingAction }
}
