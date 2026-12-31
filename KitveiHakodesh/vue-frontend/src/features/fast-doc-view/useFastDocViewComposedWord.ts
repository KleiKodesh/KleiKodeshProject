/** The word an IME composed, as an edit: put in when it ends, or as far as it is when the document is saved meanwhile, and found again when the rest of it comes. */
import type { ModelComposition, WaitingRange, TypedTextFields } from './fastDocViewEditorParts'
import { isWord, sidesOfRange, isLostRange, placeOnly, isSavedWord, samePlace } from './fastDocViewPlaces'
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import type { Place } from './fastDocViewCaretState'
import { RefusedEdit } from './fastDocViewEditing'
import { type FastDocViewSplice, textChangeAt, followedRange, shownAfter, movedBlock, textChangesBetween } from './fastDocViewTextChange'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewComposedWordFunctions {
  putWord: (word: ModelComposition, text: string, isEnded: boolean, typedAt: Place | null, put: (start: Place, end: Place, fields: TypedTextFields) => Promise<Place>) => Promise<Place | null>
  wordEnded: (started: ModelComposition, text: string, wasAway?: boolean) => void
  settleWord: (word: ModelComposition) => Promise<void>
  endedUnknown: (text: string) => void
  wordAtCaret: () => ModelComposition | undefined
  composedEdits: () => { action: FastDocViewEditAction; moves: number; row?: Element; }[]
  savedWordAfter: (word: ModelComposition & { places: [Place, Place]; }, splice: FastDocViewSplice) => () => void
}

export function useFastDocViewComposedWord({
  session, fastDocument, caretState, count, selectionPlaces, refusals, rangeOf, splices, viewSent, pendingInputs, replay, queue, caretSoon, sentEdits, waiting, replace,
  follow, running, sentHolds, holdSent, releaseSent, modelRangeFor, caretMoves, run, settleLost, continuingTyping, typedInModel, holdWord, isBlockHeld, caretFormatAt,
  caretFormatFields,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'caretState' | 'count' | 'selectionPlaces' | 'refusals' | 'rangeOf' | 'splices' | 'viewSent' | 'pendingInputs' | 'replay' | 'queue' |
  'caretSoon' | 'sentEdits' | 'waiting' | 'replace' | 'follow' | 'running' | 'sentHolds' | 'holdSent' | 'releaseSent' | 'modelRangeFor' | 'caretMoves' | 'run' |
  'settleLost' | 'continuingTyping' | 'typedInModel' | 'holdWord' | 'isBlockHeld' | 'caretFormatAt' | 'caretFormatFields'>) {
  /** The word the drawn caret stands behind, composed or ended and waiting: the file does not have it yet, and it leaves the caret itself. */
  const wordAtCaret = () => caretState.compositionStart ?? [...waiting].find((waited): waited is ModelComposition => isWord(waited) && waited.behind === caretMoves())
  /** What the rows show in place of what waits, no edit given for it yet; `moves`: the caret moves counted when it began. */
  function composedEdits(): { action: FastDocViewEditAction; moves: number; row?: Element }[] {
    const given = new Set([...sentEdits].map(({ word }) => word))
    return [...new Set<WaitingRange>([...waiting, ...(caretState.compositionStart ? [caretState.compositionStart] : [])])].flatMap((waited) => {
      const { places, composed } = waited
      if (composed === undefined || (isWord(waited) && (waited.drawnIn === undefined || given.has(waited))) || !places || places.some(({ isLost }) => isLost) || places[0].block !== places[1].block) return []
      return [{ action: { action: 'text', block: places[0].block, offset: places[0].offset, length: places[1].offset - places[0].offset, text: composed, ...sidesOfRange(...places) }, ...(isWord(waited) ? { moves: waited.behind, row: waited.row } : { moves: waited.typedAt! }) }]
    })
  }

  function wordEnded(started: ModelComposition, text: string, wasAway = false): void {
    waiting.add(started)
    started.composed = text
    // the row composed in shows the text before the file has it: held until then, as typing sent
    const held = started.drawnIn === undefined ? null : { block: started.drawnIn }
    if (held) { holdSent(held.block, 1); sentHolds.add(held) }
    const letGo = () => { waiting.delete(started); if (held) releaseSent(held) }
    const putIn = () => putComposed(started, text, letGo)
    // composed in no row: the one it goes in is brought into view first, as for a key typed there (onBeforeInput). The drawn caret alone: no edit left it
    // there (modelCaret), or putComposed would put the word in anew beside what a save has put in of it
    const place = started.places?.[0]
    if (wasAway && place && !isLostRange(started) && caretMoves() === started.behind && pendingInputs() === 0 && caretState.awaitingCaret === 0 && !replay.pending) caretSoon(placeOnly(place))
    // keys queued before it go first (their caret is its place)
    if (caretState.awaitingCaret > 0 || replay.pending) queue({ type: 'insertText', data: text, action: putIn, word: started, onTaken: letGo, refusals: refusals(), sent: viewSent(), moves: started.behind })
    else putIn()
  }

  /** The word composed put in the file, in its turn: whole (`ended`), or as much of it as there is now (a save): the rest then takes its place. */
  function putComposed(started: ModelComposition, text: string, ended?: () => void): void {
    if (!ended) started.isPut = true
    const taken = ended ?? holdWord(started)
    run(async () => {
      const changed: Place[] = []
      try {
        const after = await putWord(started, text, !!ended, null, (start, end, fields) => {
          for (let index = start.block; index <= Math.min(end.block, start.block + 100); index++) changed.push(follow({ block: index, offset: 0 })[0])
          return replace(start, end, text, fields)
        })
        return ended ? after : null
      } finally {
        taken()
        const others = [...new Set(changed.map(({ block }) => block))].filter((index) => index !== started.drawnIn)
        if (others.length) fastDocument.refetchBlocks(others)
      }
    }, true, { places: null, keepsDropped: true }, undefined, undefined, started.behind)
  }
  /**
   * The one way a word gets into the file: at its end (`isEnded`), at a save while it is composed, and at a close; `put` makes the edit. Nothing of it
   * there yet: it goes where the keys right before it left the caret (`typedAt`) or an edit since it began did, else over the range it began on. Once
   * something of it is saved it replaces that, wherever any caret is. Its place not known any more: refused. The caret after it; null: nothing to put in.
   */
  async function putWord(word: ModelComposition, text: string, isEnded: boolean, typedAt: Place | null, put: (start: Place, end: Place, fields: TypedTextFields) => Promise<Place>): Promise<Place | null> {
    await settleWord(word)
    const isSaved = isSavedWord(word)
    // nothing new to put in: no place is needed, though another view typed in the word since
    if (isSaved && word.saved === text) return isLostRange(word) ? null : { ...word.places[1] }
    const model = isSaved ? null : typedAt ? [typedAt, typedAt] as const : modelRangeFor(word.behind)
    const range: readonly [Place, Place] | null = model ?? (isLostRange(word) ? null : word.selected ? await rangeOf(word.selected) : word.places)
    if (!range) {
      if (text) throw new RefusedEdit()      // told: the word is in no place
      return null
    }
    // (copies: the edit itself moves the word's own places)
    const start = { ...range[0] }, end = { ...range[1] }
    if (!isSaved && !text && samePlace(start, end)) return end
    const format = word.format ?? caretFormatAt(start)      // (Bold pressed at that caret meanwhile: as a key typed there)
    if (format) caretState.caretFormat = null
    const now = running()
    if (now) now.word = word
    const after = await put(start, end, { ...continuingTyping(isSaved ? end : start, text), ...(format ? caretFormatFields(format) : {}), ofSelection: !isSaved })      // (what a save put in is the word's own)
      .finally(() => { if (now) now.word = undefined })
    typedInModel(after, text)
    if (!isEnded) await wordSaved(word, text, after)
    return after
  }
  /** `text`, what there is of the word, is in the file up to `after`; with what its paragraph says then, to find it by (settleWord). */
  async function wordSaved(word: ModelComposition, text: string, after: Place): Promise<void> {
    const places: [Place, Place] = [{ block: after.block, offset: after.offset - text.length, inModel: true }, { ...placeOnly(after), inModel: true }]
    Object.assign(word, { saved: text, places, selected: null })
    const asked = splices()
    const said = await session.paragraphText(after.block)
    if (asked === splices()) for (const place of places) place.shown = said
  }
  /** The saved word's place after `splice`, put in when called. Lost: another edit took of its letters. Not told what the edit did: settleWord looks. */
  function savedWordAfter(word: ModelComposition & { places: [Place, Place] }, splice: FastDocViewSplice): () => void {
    const { places } = word, { block } = places[0]
    const isUnknown = splice.first === splice.oldLast && splice.first === splice.newLast && block === splice.first && textChangeAt(splice, block) === null
    const range = isUnknown ? null : followedRange(splice, ...places)
    const shown = isUnknown || !range || places[0].shown === undefined ? places[0].shown : shownAfter(splice, places[0], places[0].shown)
    return () => places.forEach((place, end) => {
      if (isUnknown) place.isLost ??= 'unlessSame'
      else if (range) Object.assign(place, range[end], { shown })
      else Object.assign(place, { block: movedBlock(splice, place.block), isLost: true })
    })
  }
  /** The word's place looked for in its paragraph as it is now: where an edit was not told, by what the paragraph said. Not there: lost. */
  async function settleWord(word: ModelComposition): Promise<void> {
    if (!isSavedWord(word)) return settleLost(word)
    for (;;) {
      if (word.places.some((place) => place.isLost === true)) return
      const asked = splices(), [start, end] = word.places, { block, shown } = start
      const text = block < count() ? await session.paragraphText(block) : ''
      if (asked !== splices()) continue
      const change = shown === undefined || shown === text ? 'none' as const : textChangesBetween(shown, text)
      const range = followedRange({ first: block, oldLast: block, newLast: block, textIn: () => change }, start, end)
      if (range && text.slice(range[0].offset, range[1].offset) === word.saved)
        word.places = [{ ...range[0], inModel: true, shown: text }, { ...range[1], inModel: true, shown: text }]
      else start.isLost = end.isLost = true
      return
    }
  }

  /**
   * An IME ended with no beginning told: the page shows a word that is in no text. Never ignored: it goes where the model's caret is known
   * to be, else the user is told; the row is drawn from the file again.
   */
  function endedUnknown(text: string): void {
    if (!text) return
    const drawnIn = selectionPlaces()?.[0], shownIn: WaitingRange | null = drawnIn ? { places: [drawnIn, drawnIn] } : null
    const moves = caretMoves()
    console.warn('[FastDocView] an IME ended that was not known to run', { length: text.length, drawnIn: drawnIn?.block })
    if (shownIn) waiting.add(shownIn)
    run(async () => {
      try {
        const at = modelRangeFor(moves)
        if (!at) throw new RefusedEdit()
        return await replace(...at, text, { ofSelection: true })
      } finally {
        if (shownIn) waiting.delete(shownIn)
        if (drawnIn && !isBlockHeld(drawnIn.block)) fastDocument.refetchBlocks([drawnIn.block])
      }
    })
  }

  return { wordAtCaret, composedEdits, wordEnded, putComposed, putWord, savedWordAfter, settleWord, endedUnknown }
}
