/** The inputs that become edits, one behind the other: each reads its place when its turn comes, and the caret goes where its edit leaves it. */
import type { WaitingRange, RunningInput } from './fastDocViewEditorParts'
import type { Place, Edge } from './fastDocViewCaretState'
import { isLostRange, placeOnly, inOrder, isBefore, isSavedWord, whereItIs } from './fastDocViewPlaces'
import { RefusedAsChanged, FastDocViewPlaceChanged, FastDocViewTextChanged, FastDocViewPlaceOutsideParagraph } from './fastDocViewEditing'
import { domText, CELL_MARK } from '@/features/notebooks/notebookDomText'
import { nextTick } from 'vue'
import { editTrail } from './editTrail'
import { showToast } from '@/composables/useToast'
import { paragraphNow } from './fastDocViewReopened'
import { caretAfterTextChanges, textChangesBetween } from './fastDocViewTextChange'
import { failureText, isRefusal, documentRefusal } from './fastDocViewRefusals'
import { t } from '@/i18n'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewInputQueueFunctions {
  follow: (start: Place, end?: Place) => readonly [Place, Place]
  run: (work: () => Promise<Place | null>, keepsTyping?: boolean, at?: WaitingRange, opens?: number, sent?: number, moves?: number, made?: { isUndo?: boolean; isStanding?: boolean; over?: () => void }) => void
  pendingInputs: () => number
  inputs: () => Promise<void>
  readInTurn: (work: (asked: () => void) => Promise<void>, at?: WaitingRange, over?: () => void) => void
  readFromDrawing: (given: WaitingRange) => void
  editsOver: (start: Place, end: Place) => void
  isFollowed: () => boolean
  asInput: (work: () => void, over: () => void) => void
  running: () => RunningInput | null
  readsToAsk: () => number
  settleLost: (given: WaitingRange) => Promise<void>
  tellInputsWait: () => void | undefined
}

export function useFastDocViewInputQueue({
  session, fastDocument, caretState, kindAt, count, blockElement, opensOf, noteRefused, deselect, isNothing, placeInFile, textAt, textOfCaretBlock, viewSent, movingInputs,
  placeCaretWhenDrawn, waiting, replay, caretPlace, selectionMade, sendTyping, forgetKept, placesNow, caretMoves, leftAt, leaveAt, movesPressed, selectionRests, isClosing,
  whenCaretsLetGo, forgetDropped, settleChanges, readBesideLater, asBefore, noCaret,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'caretState' | 'kindAt' | 'count' | 'blockElement' | 'opensOf' | 'noteRefused' | 'deselect' | 'isNothing' | 'placeInFile' | 'textAt' |
  'textOfCaretBlock' | 'viewSent' | 'movingInputs' | 'placeCaretWhenDrawn' | 'waiting' | 'replay' | 'caretPlace' | 'selectionMade' | 'sendTyping' | 'forgetKept' |
  'placesNow' | 'caretMoves' | 'leftAt' | 'leaveAt' | 'movesPressed' | 'selectionRests' | 'isClosing' | 'whenCaretsLetGo' | 'forgetDropped' | 'settleChanges' |
  'readBesideLater' | 'asBefore' | 'noCaret'>) {
  /** session.opens when the queued work running now was asked for (null: none runs). */
  let workOpens: number | null = null
  let pendingInputs = 0
  /** Copies waiting or read. They change nothing, so the drawing is the model's all the same and a key that moves goes by it at once; only an edit goes after them. */
  let pendingReads = 0
  /** Those of them not asked of the owner yet, whose places an edit drawn now would move under them. One asked for has its turn there before that edit's (useNotebookDocument.ts enqueue): what is typed is drawn, however long the answer takes. */
  let readsToAsk = 0
  /** Told to who holds the document, so what waits here is counted as unsaved from the key press on. */
  const tellInputsWait = () => session.inputsWait?.(pendingInputs > 0 || replay.waiting)
  /** The places the input running now follows till it is done. */
  const followedByInput: WaitingRange[] = []
  function follow(start: Place, end = start): readonly [Place, Place] {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)
    followedByInput.push(waited)
    return [start, end]
  }

  let running: RunningInput | null = null

  let inputs: Promise<void> = Promise.resolve()
  /** Settles when the last queued input's edit work is done - never waits for its caret (animation frames stop in a hidden window). */
  let editsDone: Promise<void> = Promise.resolve()

  /** `work`, which makes no edit, behind the inputs asked for before it, and counted as one of them till it is done (`over`). */
  function asInput(work: () => void, over: () => void): void {
    pendingInputs++
    tellInputsWait()
    inputs = inputs.then(work).finally(() => { pendingInputs--; tellInputsWait(); over() })
  }
  /**
   * `keepsTyping`: the work is typing that may continue the model's typing step (modelTypedTo); any other work ends it.
   * `at`: the places it was asked at, moved till it is done; not known any more when its turn comes: refused and told.
   * `opens`: session.opens when what it acts on was chosen (editHere). `sent`: viewSent at the key (a key that waited: at its press).
   * `moves`: the caret moves counted when its key was pressed. `made`: more of the input (running); `isStanding`: what is selected stays selected (a format, a copy).
   */
  function run(work: () => Promise<Place | null>, keepsTyping = false, at: WaitingRange = { places: null }, opens = opensOf(null), sent = viewSent(), moves = movesPressed(), made: { isUndo?: boolean; isStanding?: boolean; over?: () => void } = {}): void {
    if (!at.keepsDropped) forgetDropped()
    if (!('behind' in at)) readFromDrawing(at)      // (a composition's were read when it began)
    asBefore(at.places ?? [])
    at.moves = moves
    waiting.add(at)
    sendTyping()
    caretState.lastTyping = null
    pendingInputs++
    const moving = { moves }
    if (!made.isStanding) movingInputs.add(moving)
    selectionRests()
    tellInputsWait()
    let workEnded!: () => void
    editsDone = new Promise<void>((resolve) => { workEnded = () => { workOpens = null; resolve() } })
    const inTurn = async () => {
      if (!keepsTyping) caretState.modelTypedTo = null
      const now: RunningInput = running = { moves, isUndo: made.isUndo, changes: [], texts: new Map(), opens: at.places?.[0]?.opens }
      refusedOver = null
      try {
        const caret = await workNow(now)
        // (made at a place of the file before: only the owner knows where that is)
        return caret && now.opens !== undefined && caret.opens === undefined && !caret.isKept ? { ...caret, isLost: true as const } : caret
      } catch (error) {
        refusedOver = now.over ?? null
        throw error
      } finally { running = null }
    }
    const workNow = async (now: RunningInput) => {
      // (loose, and its paragraph cannot be read: the place stays lost, and the work, which has more to end than its edit, tells what it could not do)
      await settleLost(at).catch((error) => {
        if (!at.isLoose) throw error
        console.error('[FastDocView] the paragraph of a place could not be read', error)
      })
      if (!at.isLoose && !at.selected?.fate?.isReplaced && isLostRange(at)) throw new RefusedAsChanged()
      if (now.isUndo && ([...waiting].some((one) => one.moves !== undefined && one.moves > moves) || caretMoves() > moves)) await readBesideLater(now)
      const caret = await work()
      if (now.changes.length > 0) {
        // the caret moves with what other views do while the texts are read
        const landing: WaitingRange = { places: caret && [caret.from ?? caret, caret], isLoose: true }
        waiting.add(landing)
        try { await settleChanges(now) } finally { waiting.delete(landing) }
      }
      return caret
    }
    inputs = inputs.then(() => {
      const held = selectionMade.value
      workOpens = opens
      // an edit changes its offsets; what this work itself selected stays
      return runNow(inTurn, workEnded, moves, sent, made.isStanding).finally(() => { if (selectionMade.value === held) selectionMade.value = null })
    }).finally(() => {
      pendingInputs--
      made.over?.()
      movingInputs.delete(moving)
      tellInputsWait()
      forgetKept()
      workEnded()
      waiting.delete(at)
      for (const followed of followedByInput.splice(0)) waiting.delete(followed)
    })
  }
  /** A read of the text at `at`, after the edits asked for before it and before those asked for after it. `work` calls `asked` once it has asked the owner (readsToAsk). `over`: called when it is over, however it ends. Nothing waits for it but them and a close: no caret, selection or undo step changes with it. */
  function readInTurn(work: (asked: () => void) => Promise<void>, at: WaitingRange = { places: null }, over?: () => void): void {
    readFromDrawing(at)
    at.moves = movesPressed()
    waiting.add(at)
    sendTyping()
    pendingReads++
    readsToAsk++
    let isToAsk = true
    const asked = () => { if (isToAsk) readsToAsk--; isToAsk = false }
    let readEnded!: () => void
    editsDone = new Promise<void>((resolve) => { readEnded = resolve })      // (a close waits for it, as for an edit)
    inputs = inputs.then(async () => {
      try {
        await settleLost(at).catch((error) => console.error('[FastDocView] the paragraph of a place could not be read', error))
        await work(asked)
      } catch (error) { tellFailed(error) }
    }).finally(() => {
      asked()
      pendingReads--
      over?.()
      waiting.delete(at)
      readEnded()
    })
  }
  /** After another view changed the whole content: the places whose paragraph still says what it said when they were read are where they were. */
  async function settleLost({ places, selected }: WaitingRange): Promise<void> {
    for (const place of [...places ?? [], ...(selected ? [selected.start, selected.end] : [])])
      if (typeof place !== 'string' && place.isLost === 'unlessSame' && place.was) {
        const typed = place.shown ?? place.was.typed, now = await paragraphNow({ ...place.was, typed }, count(), textOfCaretBlock)
        place.was = undefined
        if (now) Object.assign(place, { isLost: undefined, block: now.block, offset: caretAfterTextChanges(place.offset, textChangesBetween(typed, now.text)) })
      } else if (typeof place !== 'string' && place.isLost === 'unlessSame' && place.shown !== undefined && place.block < count()
          && await session.paragraphText(place.block) === place.shown) place.isLost = undefined
  }
  /**
   * The ends of `range`, read from the drawing now, take the text it shows with them: an IME may draw in it before their turn. Once: ends that
   * wait already were moved with their text (onSpliced), and the drawing may not show that yet.
   */
  function readFromDrawing({ places, selected }: WaitingRange): void {
    const followed = new Set<Edge>([...waiting].flatMap((range) => [...range.places ?? [], ...(range.selected ? [range.selected.start, range.selected.end] : [])]))
    for (const place of [...places ?? [], ...(selected ? [selected.start, selected.end] : [])]) {
      if (followed.has(place)) continue
      const element = typeof place === 'string' ? null : blockElement(place.block)
      if (typeof place !== 'string') place.shown = element ? domText(element) : undefined
    }
  }

  /** The count of the last input that failed: where the ones pressed with it go is not known by them any more. */
  let refusedAt = -1
  /** The selection the input that failed last was over (editsOver), moved with every edit till runNow has ended; null: over none. */
  let refusedOver: readonly [Place, Place] | null = null
  /** The input running now takes the text [start, end). */
  function editsOver(start: Place, end: Place): void {
    if (running && !isNothing(start, end)) running.over = follow(start, end)
  }
  /** Something pressed after the input running now waits behind it. */
  const isFollowed = () => pendingInputs > 1 || replay.pending
  /**
   * The input running was over a selection and is not made (refused, or the clipboard took nothing): the text stays, and what was pressed behind it goes after that text, never in its
   * place, though it is still selected in the drawing: as behind a cut the page drew (takeBackDrawn). Null: nothing waits (it stays selected), or it was over none. VS Code has no such
   * case: its edits are made at the key.
   */
  async function caretAfterKept(): Promise<Place | null> {
    if (!refusedOver || !isFollowed()) return null
    const at = [refusedOver[1], placesNow()?.[1]].find((place) => place && !place.isLost)
    if (!at) return null
    try {
      const place = placeOnly(at.inModel ? at : await placeInFile(at)), [start] = refusedOver
      if (kindAt(place.block) !== 'table') return place
      // over cells: behind the text of the later one, where a letter typed over them goes (LibreOffice wrtsh1.cxx SwWrtShell::Insert, NormalizePam); its end may stand anywhere in it
      const text = await textAt(place), from = start.isLost || start.block !== place.block ? place : start.inModel ? start : await placeInFile(start)
      if (text === undefined || !(start.isCell || text.slice(from.offset, place.offset).includes(CELL_MARK))) return place
      const next = text.indexOf(CELL_MARK, place.offset)
      return { ...place, isCell: undefined, offset: next < 0 ? text.length : next }
    } catch (error) {
      console.warn('[FastDocView] where the text not taken out ends could not be read', error)
      return placeOnly(at)
    }
  }
  async function runNow(work: () => Promise<Place | null>, workEnded: () => void, moves: number, sent: number, isStanding = false): Promise<void> {
    try {
      let caret: Place | null
      try {
        caret = await work()
        // the model's caret moves with the edit (VS Code: the cursor state after the edit), for the keys queued before
        // any user move since; the user put the caret elsewhere since this was queued: it stays there (not placed)
        // never over a model caret set from a later move (a Ctrl+End that ran before this edit ended)
        // (a copy says nothing of it: it is where the input before left it)
        if (moves >= caretState.modelCaretMoves && (caret || !isStanding)) {
          // (a selection too: what an undo selects again, and the user's own put back once its rows are drawn. Till it is drawn again nothing else says where it is)
          caretState.modelCaret = !caret || caret.isLost ? null
            : { ...placeOnly(caret), isEmptied: caret.isEmptied, sides: caret.isKept && caret.sides, from: caret.from && { ...placeOnly(caret.from), isLost: caret.from.isLost } }
          caretState.modelCaretMoves = moves
        }
        // (the keys that wait from before that move go on from here)
        if (caret && leftAt.has(moves)) {
          const { isEmptied } = caret
          const [start, end] = inOrder(caret.from ?? caret, caret).map((place) => ({ ...placeOnly(place), isLost: place.isLost, isEmptied }))
          leaveAt(moves, [start!, end!], !!caret.from && isBefore(caret, caret.from))
        }
        if (caretMoves() !== moves || caret?.isStanding) caret = null
        else if (caret) {
          caretState.lastCaret = placeOnly(caret)      // keys flushed after this edit are typed where it left the caret
          // a row drawn again now keeps this caret (keepCaret), not where the typing before this edit left it
          caretState.typedCaret = null
          if (caretPlace.value) caretPlace.value = caretState.lastCaret
          caretState.virtual = null
          // an IME started behind this edit: its text goes where the edit left the caret, as a key typed then does. (VS Code's
          // composed text is typed into the model at its cursor at each update: nativeEditContext.ts _onType -> ViewController.type,
          // or compositionType when characters beside the cursor are replaced.)
          if (caretState.compositionStart?.behind === moves && !isSavedWord(caretState.compositionStart)) {
            const at: Place = { ...caret, inModel: true }
            Object.assign(caretState.compositionStart, { places: caret.from ? inOrder({ ...caret.from, inModel: true }, at) : [at, at], selected: null })
          }
        }
      } finally {
        workEnded()
      }
      if (!caret) return
      const landing: WaitingRange = { places: [caret.from ?? caret, caret], isLoose: true }
      waiting.add(landing)
      try {
        await nextTick()
        // the edit's blocks are fetched from the file: the caret goes in once its paragraph shows the file's text
        const text = await whereItIs(caret, textOfCaretBlock)
        const fromText = caret.from && caret.from.block !== caret.block ? await whereItIs(caret.from, textOfCaretBlock) : undefined
        if (caretMoves() !== moves) return
        const placed = placeCaretWhenDrawn(caret, text, fromText, sent)
        placed.catch((error) => console.error('[FastDocView] placing the caret failed', { caret, error }))
        await (isClosing() ? null : Promise.race([placed, whenCaretsLetGo()]))
      } finally {
        waiting.delete(landing)
      }
    } catch (error) {
      const kept = await caretAfterKept()
      caretState.modelCaret = kept && moves >= caretState.modelCaretMoves ? kept : null
      if (caretState.modelCaret) caretState.modelCaretMoves = moves
      if (kept && leftAt.has(moves)) leaveAt(moves, [kept, kept])
      refusedAt = moves
      if (error instanceof FastDocViewTextChanged) {
        noteRefused()
        if (caretMoves() === moves) deselect()      // else the user chose another place since
        // (where the caret is in the file opened again is not known: what is pressed behind it is refused too, never made where the drawing still shows a caret)
        if (error instanceof FastDocViewPlaceChanged && caretMoves() === moves) noCaret()
      }
      tellFailed(error)
    }
  }
  /** Tells the user why what they asked for was not made. */
  function tellFailed(error: unknown): void {
    // the drawing and the file disagree (the service refused a place past the paragraph, by its code): that block is
    // drawn from the file again, so the keys after this one are typed against the file's text, never refused one by one
    if (error instanceof FastDocViewPlaceOutsideParagraph) {
      // the service's own account kept visible (a run editor's offset bug would show here, not only a page drift)
      editTrail('place outside the paragraph', () => ({ first: error.first, last: error.last, detail: error.detail }))
      if (import.meta.env.DEV) console.warn('[FastDocView] an edit place was past the paragraph\'s text: drawn from the file again', { first: error.first, last: error.last, detail: error.detail })
      fastDocument.refetchRange(error.first, error.last)
      showToast(failureText(error, t))      // what was typed or pasted is not in the text: told, never silently lost
      return
    }
    if (isRefusal(error)) showToast(failureText(error, t), documentRefusal(error, t) === null ? undefined : { variant: 'error', duration: 6000 })
    else {
      if (!(error instanceof FastDocViewTextChanged)) console.error('[FastDocView] edit failed', error)
      showToast(failureText(error, t), { variant: 'error', duration: 6000 })
    }
  }

  return { asInput, run, readInTurn, settleLost, readFromDrawing, refusedAt: () => refusedAt, editsOver, isFollowed, running: () => running, inputs: () => inputs,
    editsDone: () => editsDone, workOpens: () => workOpens, pendingInputs: () => pendingInputs, pendingReads: () => pendingReads, readsToAsk: () => readsToAsk, follow,
    tellInputsWait }
}
