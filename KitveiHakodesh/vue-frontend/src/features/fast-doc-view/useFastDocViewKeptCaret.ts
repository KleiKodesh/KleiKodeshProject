/** The user's caret or selection kept behind an edit of another view, and in a file that is opened again: where its text is then, or no caret where that is not known. */
import type { Place } from './fastDocViewCaretState'
import { whereItIs, placeOnly, samePlace } from './fastDocViewPlaces'
import { caretAfterTextChanges, textChangesBetween, type FastDocViewSplice, movedBlock, textChangeAt, followedPlace } from './fastDocViewTextChange'
import { paragraphNow, type DrawnBefore, type ParagraphBefore, type ParagraphsNow, type ViewBefore } from './fastDocViewReopened'
import { domText } from '@/features/notebooks/notebookDomText'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewKeptCaretFunctions {
  placeNow: (place: Place) => Promise<Place | null>
  noCaret: () => void
  keepRenumberedCaret: (splice: FastDocViewSplice) => void
  keepCaretBehind: (splice: FastDocViewSplice) => void
  forgetKept: () => void
  caretChanges: () => number
  asBefore: (places: readonly Place[]) => void
}

export function useFastDocViewKeptCaret({
  session, host, hostWindow, caretState, count, blockElement, selectionPlaces, textOfCaretBlock, viewSent, startPending, pendingInputs, replay, making, sentEdits, waiting, sentInFlight,
  textKnownHere,
  modelCaretFor, modelSelectionFor, modelRangeFor, opensNow, caretMoves, isInputWaiting, isSelectedBackward, run, drawingsOf, restoreSelection,
}: Pick<EditorFunctions,
  'session' | 'host' | 'hostWindow' | 'caretState' | 'count' | 'blockElement' | 'selectionPlaces' | 'textOfCaretBlock' | 'viewSent' | 'startPending' | 'pendingInputs' | 'replay' |
  'making' | 'sentEdits' | 'waiting' | 'sentInFlight' | 'textKnownHere' | 'modelCaretFor' | 'modelSelectionFor' | 'modelRangeFor' | 'opensNow' | 'caretMoves' | 'isInputWaiting' | 'isSelectedBackward' | 'run' |
  'drawingsOf' | 'restoreSelection'>) {
  /** Where a kept place is now, its change found from the texts when it was not told (another view's undo); null: not known. */
  async function placeNow(place: Place): Promise<Place | null> {
    const text = await whereItIs(place, textOfCaretBlock)
    if (place.isLost && (text === undefined || place.shown === undefined || place.told && place.told.change.splice.oldLast !== place.told.change.splice.newLast)) return null
    const offset = place.isLost ? caretAfterTextChanges(place.offset, textChangesBetween(place.shown!, text!)) : place.offset
    // found from the texts: the letters it stood between are not known, those beside it now are its own
    return { ...placeOnly(place), isEmptied: place.isEmptied, sides: place.isLost ? undefined : place.sides, offset: Math.min(offset, text?.length ?? offset) }
  }
  function noCaret(): void {
    caretState.isCaretGone = true
    caretState.isCaretPut = false
    if (selectionPlaces()) hostWindow.getSelection()?.removeAllRanges()
  }

  /**
   * Another view added or took away paragraphs above the caret's: it is in the row of another paragraph once the rows show their new
   * numbers, so it is put back at its own (VS Code: a cursor's line number moves with the lines above, oneCursor.ts readSelectionFromMarkers).
   */
  function keepRenumberedCaret(splice: FastDocViewSplice): void {
    if (caretState.compositionStart || caretState.virtual || startPending() || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending || hostWindow.document.activeElement !== host.value) return
    const drawn = selectionPlaces()      // (the rows still have the numbers from before)
    if (!drawn || drawn.some(({ block }) => block <= splice.oldLast)) return
    const isBackward = isSelectedBackward()
    const [start, end] = drawn.map((place) => ({ ...placeOnly(place), block: movedBlock(splice, place.block) })) as [Place, Place]
    run(async () => samePlace(start, end) ? { ...end, isKept: true } : isBackward ? { ...start, from: end, isKept: true } : { ...end, from: start, isKept: true },
      true, { places: [start, end], isLoose: true, keepsDropped: true })
    start.shown = end.shown = undefined      // (read from the rows as they are drawn now: other paragraphs)
  }

  /** Times another view changed the caret's paragraph: a caret landing there waits for a text that is not coming. */
  let caretChanges = 0
  /** The caret or selection to put back after those edits, while an input for it waits. */
  let keptRange: { places: readonly [Place, Place]; moves: number; isBackward: boolean; isGone: boolean } | null = null
  /** Put back, and nothing waits any more: the next edit of another view starts from where the caret is then. */
  function forgetKept(): void {
    if (pendingInputs() === 0 && caretState.awaitingCaret === 0 && !replay.pending) keptRange = null
  }
  /**
   * Another view changes the paragraph the caret (or a selection's end) is in: its row is drawn again, and the caret goes in where the
   * edit moved it (VS Code: the cursor's state is the model's, drawn after the edit). An input like any other: the keys typed before the
   * row is drawn wait for it.
   */
  function keepCaretBehind(splice: FastDocViewSplice): void {
    if (caretState.compositionStart) return      // the caret is the IME's; the word's place moves
    if (caretState.virtual) {
      const kept = caretState.virtual, edge = [kept.start, kept.end].find((one): one is Place => typeof one !== 'string')
      if (!edge || textChangeAt(splice, edge.block) === 'none' || hostWindow.document.activeElement !== host.value) return
      caretState.keptVirtual = kept
      restoreSelection({ selected: kept, places: null }, [edge, edge], drawingsOf([edge.block, edge.block]), caretState.userActs, viewSent())
        .catch((error) => console.error('[FastDocView] a selection was not put back after another view\'s edit', error))
        .finally(() => { if (caretState.keptVirtual === kept) caretState.keptVirtual = null })
      return
    }
    const moves = caretMoves(), isBehind = startPending() || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending
    if (keptRange && (!isBehind || keptRange.moves !== moves)) keptRange = null
    let drawn = keptRange?.places ?? null, isBackward = keptRange?.isBackward ?? false
    if (!drawn) {
      const caret = isBehind ? caretState.lastCaret : caretState.typedCaret
      const shown = isBehind ? null : selectionPlaces()
      drawn = caret && (isBehind || shown) ? [{ ...caret }, { ...caret }] : shown
      isBackward = drawn === shown && isSelectedBackward()      // (oneCursor.ts readSelectionFromMarkers: selection.getDirection)
    }
    const ends: readonly Place[] = (isBehind ? modelRangeFor(moves) : null) ?? drawn ?? []
    if (!drawn || ends.every(({ block }) => textChangeAt(splice, block) === 'none')) return
    caretChanges++
    const isGone = !!keptRange?.isGone || ((!!splice.replaced || splice.oldLast !== splice.newLast) && drawn.some((place) => !followedPlace(splice, place)))
    const shownBefore = keptRange && drawn.map((place) => place.shown)
    const kept = keptRange = { places: drawn, moves, isBackward, isGone }
    run(async () => {
      const model = modelCaretFor(moves)      // an input before it left it there
      if (model) return { ...model, from: modelSelectionFor(moves)?.from, isKept: true }
      if (kept.isGone) {
        if (caretMoves() !== moves) return null      // the user has put one since
        noCaret()
        return null
      }
      // the change not told (another view's undo): what the paragraph said, beside what it says
      const inFile = async (place: Place): Promise<Place> => await placeNow(place) ?? placeOnly(place)
      const isCaret = samePlace(kept.places[0], kept.places[1])
      const end = await inFile(kept.places[1])
      if (isCaret) return { ...end, isKept: true }
      const start = await inFile(kept.places[0])
      return kept.isBackward ? { ...start, from: end, isKept: true } : { ...end, from: start, isKept: true }
    }, true, { places: drawn, isLoose: true, keepsDropped: true })
    // its places moved through the edits before this one: the text with them as it was then, not the row as it is drawn now
    if (shownBefore) drawn.forEach((place, end) => { place.shown = shownBefore[end] })
  }
  /** What the row drawn of block `block` says: with the letters on their way, and without them. */
  function textsOfRow(block: number): [string, string] | undefined {
    const element = blockElement(block), typing = caretState.typing?.block === block ? caretState.typing : null
    const typed = typing?.text ?? textKnownHere(block) ?? (element ? domText(element) : undefined)
    return typed === undefined ? undefined : [typed, sentInFlight.textWithout(block) ?? typing?.sentText ?? typed]
  }
  /** The paragraphs drawn from `block` on, both ways, as far as the rows stand side by side. */
  function drawnAround(block: number): DrawnBefore {
    const drawn = new Map<number, readonly string[]>()
    for (const step of [-1, 1]) for (let at = step < 0 ? block : block + 1; at >= 0 && at < count() && blockElement(at); at += step) drawn.set(at, textsOfRow(at)!)
    return drawn
  }
  function paragraphBefore(block: number, drawn: DrawnBefore): ParagraphBefore | null {
    const texts = drawn.get(block) ?? textsOfRow(block)
    return texts ? { block, typed: texts[0]!, inFile: texts[1]!, before: block > 0 ? drawn.get(block - 1)?.[0] : null, after: block + 1 < count() ? drawn.get(block + 1)?.[0] : null, drawn, count: count() } : null
  }
  /** `drawn` by the numbers of the file, which has not the Enters drawn here yet. */
  function beforeDrawnEdits(drawn: DrawnBefore): { drawn?: DrawnBefore; count: number } {
    let rows = [...drawn], all = count()
    for (const { action, isShown } of [making(), ...sentEdits].filter((one) => one !== null).reverse()) {
      if (!isShown || action.action === 'text') continue
      if (action.action !== 'split') return { count: all }      // (which paragraphs it took is not told here)
      const { block } = action
      const halves = [block, block + 1].map((half) => rows.find(([at]) => at === half)?.[1])
      rows = rows.flatMap(([at, texts]) => at !== block ? at === block + 1 ? [] : [[at > block ? at - 1 : at, texts]] : halves[1] ? [[at, [0, 1].map((k) => halves[0]![k]! + halves[1]![k]!)]] : [])
      all--
    }
    return { drawn: new Map(rows), count: all }
  }
  /** The paragraphs of the caret, or of what was selected, in the file as it was before it was opened again last. */
  let before: readonly (ParagraphBefore | null)[] = []
  /** That caret or selection while its paragraph is looked for: till then the browser's caret stands where the rows, drawn anew under it, have left it. */
  let sought: { moves: number; ends: readonly Place[] } | null = null
  /** `places`, read from the rows now: one in a row that shows the file as it was (`opens`) is looked for in its turn when it is in one of those paragraphs. One in a row drawn anew already is the caret's own, while that is looked for. */
  function asBefore(places: readonly Place[]): void {
    const isLeftOver = !!sought && sought.moves === caretMoves() && places.length === 2 && places.every((place) => place.opens === undefined && !place.isLost && !place.inModel)
    if (isLeftOver) {
      for (const [end, place] of places.entries()) Object.assign(place, sought!.ends[end], { isLost: before[end] ? 'unlessSame' : true, was: before[end] ?? undefined, shown: before[end]?.typed })
      return
    }
    for (const place of places) {
      const was = place.opens === undefined ? null : before.find((one) => one?.block === place.block)
      if (was) Object.assign(place, { opens: undefined, isLost: 'unlessSame', was })
    }
  }
  /** The file is opened again: the caret, or what is selected, stays in its paragraph, where that is now; not found there, there is none till the user puts it. Returned: the paragraphs asked for. */
  function keepCaretOverReopening(opened: Promise<ParagraphsNow>): ViewBefore {
    const nothing = { asked: [], count: count() }
    if (caretState.compositionStart || caretState.virtual || !selectionPlaces()) return nothing
    const moves = caretMoves(), places = isInputWaiting() ? modelRangeFor(moves) ?? (caretState.lastCaret && [caretState.lastCaret, caretState.lastCaret] as const) : caretState.typedCaret ? [caretState.typedCaret, caretState.typedCaret] as const : selectionPlaces()
    if (!places || places.some(({ isLost }) => isLost)) return nothing
    const drawn = drawnAround(places[0].block)
    const isBackward = !samePlace(...places) && isSelectedBackward(), were = places.map(({ block }) => paragraphBefore(block, drawn)), ends = places.map(placeOnly)
    // An Enter or a join the page drew is still on its way: the file has not these paragraphs yet. They are looked for once it is made, and what is typed there finds them by their text (placeNow)
    const isAhead = [making(), ...sentEdits].some((one) => one?.isShown && one.action.action !== 'text')
    // What waits is numbered as the file was: in the caret's paragraph it goes where that is now (`isAhead`: looked for in its turn, settleLost); where any other is nobody knows, and what is to be done there is refused
    const opensBefore = opensNow()
    before = were
    const seeks = sought = { moves, ends }
    void opened.then((found) => {
      if (opensNow() === opensBefore) return
      const places = new Set([...[...waiting].flatMap((one) => [...one.places ?? []]), caretState.modelCaret, caretState.lastCaret, caretState.typedCaret])
      for (const place of places) if (place) {
        const was = were.find((one) => one?.block === place.block)
        if (was && isAhead) { Object.assign(place, { isLost: 'unlessSame', was }); continue }
        const now = was && found.get(was.block)?.now
        if (!now || (now.text !== was.inFile && now.text !== was.typed && was.typed !== was.inFile)) { place.isLost = true; continue }
        place.block = now.block
        if (now.text !== was.inFile && now.text !== was.typed) place.offset = caretAfterTextChanges(place.offset, textChangesBetween(was.inFile, now.text))
      }
    })
    run(async () => {
      const found = await opened
      await session.settled()      // (what was on its way, another window's too, moves it on)
      if (caretMoves() !== moves) return null
      const now: Place[] = []
      for (const [end, was] of were.entries()) {
        const known = was && !isAhead ? found.get(was.block) : undefined
        const block = was && (known && !known.isCut ? known.now : await paragraphNow(was, count(), textOfCaretBlock))?.block
        const text = typeof block === 'number' ? await textOfCaretBlock(block) : undefined      // (with the letters that were on their way, if they went in)
        if (!was || typeof block !== 'number' || text === undefined) break
        now.push({ ...ends[end]!, opens: undefined, block, offset: Math.min(caretAfterTextChanges(ends[end]!.offset, textChangesBetween(was.typed, text)), text.length), inModel: true })
      }
      if (now.length < 2) {
        for (const { places } of waiting) for (const place of places ?? []) place.isLost = true      // (what was pressed meanwhile: there, too)
        caretState.typedCaret = caretState.lastCaret = null
        noCaret()
        return null
      }
      const [start, end] = now as [Place, Place]
      return samePlace(start, end) ? { ...end, isKept: true } : isBackward ? { ...start, from: end, isKept: true } : { ...end, from: start, isKept: true }
    }, true, { places: null, keepsDropped: true }, undefined, undefined, undefined, { over: () => { if (sought === seeks) sought = null } })
    return isAhead ? { ...beforeDrawnEdits(drawn), asked: [] } : { asked: were.filter((was) => was !== null), drawn, count: count() }
  }

  return { keepRenumberedCaret, keepCaretBehind, forgetKept, caretChanges: () => caretChanges, keepCaretOverReopening, placeNow, noCaret, asBefore }
}
