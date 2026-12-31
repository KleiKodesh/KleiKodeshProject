/** Every place this view holds, taken through each edit of the document as it is told: its own edits' and other views' (VS Code: cursor.ts onModelContentChanged). */
import { watch, onScopeDispose } from 'vue'
import type { Place } from './fastDocViewCaretState'
import type { WaitingRange, CapturedCut, ModelComposition } from './fastDocViewEditorParts'
import { type FastDocViewSplice, textChangeAt, movedBlock, movedAction, followedPlace, spliceAfter, followedSelection, followedRange, shownAfter } from './fastDocViewTextChange'
import { isSavedWord, sameRange, inOrder, samePlace, withCell, isBefore, isWord } from './fastDocViewPlaces'
import { editTrail } from './editTrail'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewPlacesThroughEditsFunctions {
  othersEdits: () => number
  splices: () => number
}

export function useFastDocViewPlacesThroughEdits({
  options, fastDocument, caretState, count, selectionPlaces, isWholeDocument, undoUnknown, sentEdits, inRows, rowsNotDrawnYet, making, waiting, sidesOf, caretPlace,
  selectionMade, running, sentTyping, sentHolds, holdSent, sentInFlight, handOverTyping, typedRootDirty, keepRenumberedCaret, keepCaretBehind, keepUsersSelection, readIn,
  isReadWith, caretMoves, composedEdits, savedWordAfter, landedSelection, sentFormats, formatsAhead, untoldChange,
}: Pick<EditorFunctions,
  'options' | 'fastDocument' | 'caretState' | 'count' | 'selectionPlaces' | 'isWholeDocument' | 'undoUnknown' | 'sentEdits' | 'inRows' | 'rowsNotDrawnYet' | 'making' |
  'waiting' | 'sidesOf' | 'caretPlace' | 'selectionMade' | 'running' | 'sentTyping' | 'sentHolds' | 'holdSent' | 'sentInFlight' | 'handOverTyping' | 'typedRootDirty' |
  'keepRenumberedCaret' | 'keepCaretBehind' | 'keepUsersSelection' | 'readIn' | 'isReadWith' | 'caretMoves' | 'composedEdits' | 'savedWordAfter' | 'landedSelection' |
  'sentFormats' | 'formatsAhead' | 'untoldChange'>) {
  /** Other views' edits so far. */
  let othersEdits = 0
  /** Edits so far that moved places (onSpliced). */
  let splices = 0

  // The document drawn anew shorter (an "all" change): the caret's places stay inside it.
  watch(count, (blocks) => {
    const clamp = (place: Place | null) => !place || place.block < blocks ? place
      : blocks > 0 ? { block: blocks - 1, offset: 0 } : null
    caretPlace.value = clamp(caretPlace.value)
    caretState.lastCaret = clamp(caretState.lastCaret)
    caretState.modelCaret = clamp(caretState.modelCaret)
  })

  /** The cuts queued or running (in `waiting`): their ends move as every waiting place does. */
  const isCut = (waited: WaitingRange): waited is CapturedCut => 'acts' in waited
  /**
   * Another view's edit changed text a cut takes that its two ends do not tell of (followedRange): a paragraph between them, or, to the document's own
   * edge, any on that side. What it takes would not be what is on the clipboard.
   */
  function isInCut({ places, selected }: CapturedCut, { first, oldLast, newLast, textIn }: FastDocViewSplice): boolean {
    if (first === oldLast && first === newLast && textIn(first) === 'none') return false
    const [start, end] = places ?? [selected!.start, selected!.end]
    const startsAt = typeof start === 'string' || start.isDocumentEdge ? null : start.block
    const endsAt = typeof end === 'string' || end.isDocumentEdge ? null : end.block
    // (paragraphs put in alone, none changed: before `first`)
    if (oldLast < first) return (startsAt === null || first > startsAt) && (endsAt === null || first <= endsAt)
    return (startsAt === null || oldLast > startsAt) && (endsAt === null || first < endsAt)
  }

  // An edit renumbered the blocks (another window's, or an Enter / join drawn here): the editor's places move with them.
  // An undo and another view's edits reach this page as splices (onSpliced below, same-count text changes included:
  // useFastDocViewDocument's non-own branch). A change of the whole content (the 'all' change: reopened, replaced) is
  // not a splice: told on its own (onWholeChange), every flight unknown until it lands.
  onScopeDispose(fastDocument.onWholeChange((own) => {
    formatsAhead.clear()      // (all of it is read again, and where these are now is not told)
    sentInFlight.allUnknown()
    typedRootDirty()
    undoUnknown()
    // (our own undo before a cut of everything: what is there then is what it takes)
    for (const waited of waiting) if (isCut(waited) && !(own && !waited.places && isWholeDocument(waited.selected!))) waited.isChanged = true
    if (own) {      // (where it was is not told either: the places of what was pressed after the input that made it)
      for (const waited of [...waiting, ...(caretState.compositionStart ? [caretState.compositionStart] : [])]) if (isSavedWord(waited)) {
        for (const place of waited.places) place.isLost ??= 'unlessSame'
      }
      for (const range of waiting) if (running() && range.moves !== undefined && range.moves > running()!.moves) notToldIn(range)
      return
    }
    // another view's, and what it did is not told: nothing that waits goes in at its old place unless its paragraph says what it said
    othersEdits++
    for (const sent of sentEdits) if ('block' in sent.action) sent.isAllChanged = true
    if (caretState.typing) handOverTyping()
    for (const range of [...waiting, ...(caretState.compositionStart ? [caretState.compositionStart] : [])]) notToldIn(range)
    caretState.modelCaret = null
  }))
  function notToldIn({ places, selected }: WaitingRange): void {
    for (const place of [...places ?? [], ...(selected ? [selected.start, selected.end] : [])])
      if (typeof place !== 'string' && !place.isLost) place.isLost = 'unlessSame'
  }
  onScopeDispose(() => sentInFlight.clear())
  options.fastDocument.onSpliced((_first, oldLast, newLast, own, textChangeIn, replaced, inFile) => {
    // by the file's numbers, as what the edit did is told; and by the page's, which edits drawn here that the file does not have yet may have moved
    const told: FastDocViewSplice = { ...(inFile ?? { first: _first, oldLast, newLast }), textIn: textChangeIn ?? (() => null), replaced, isTextUnknown: inFile?.isTextUnknown }
    const shift = _first - told.first
    const full: FastDocViewSplice = oldLast - _first !== told.oldLast - told.first ? { first: _first, oldLast, newLast, textIn: () => null }
      : { first: _first, oldLast, newLast, textIn: (block) => told.textIn(block - shift), replaced: replaced && { ...replaced, endBlock: replaced.endBlock + shift }, isTextUnknown: told.isTextUnknown }
    // (another view's by the file's numbers: taken through the edits drawn here that the file does not have yet, below)
    let splice: FastDocViewSplice = own ? { first: _first, oldLast, newLast, textIn: () => 'none' } : told
    // An edit this view makes tells its own caret where it is after it; for all that the user pressed or put after that key, it is an edit
    // made before it like any other: this is the one place where it moves (once: its splice is told once)
    const made = own ? running() : null
    // (told by `textChangeIn`: one the page draws itself is not the edit being made. In which row, `word.row` says: the paragraph may be in another by now, by the Enters before)
    for (const { blocks } of formatsAhead) for (const one of blocks) {
      if (!own && textChangeAt(full, one.block) !== 'none') one.isOutdated = true      // (joined, split or typed in: the format itself waits for this drawing, placeToFormat)
      one.block = movedBlock(full, one.block)
    }
    if (own && textChangeIn && making()?.format) formatsAhead.delete(making()!.format!)      // (in the file now: its reply brings those blocks, right after this)
    const isDrawnThere = own && !!textChangeIn && !!making()?.isInRow
    const isLater = (moves: number | undefined) => !!made && moves !== undefined && moves > made.moves && !(isDrawnThere && oldLast === newLast && isReadWith(making()?.word?.row, moves))
    const change = made && inFile?.isTextUnknown ? untoldChange(made, full) : null
    // what the user selected after this view's edit was pressed, and any selection under another view's: moved with the text, and selected again as its row is drawn (keepSelectionMade), so
    // that a command finds it and its looks then; a frame later, when that is read, is late. (VS Code: the cursors move in the edit's own call, cursor.ts CursorsController.onModelContentChanged ->
    // oneCursor.ts readSelectionFromMarkers.) The selection an own edit was made on is gone with it
    const selected = selectionMade.value, isMoved = !!selected && selected.some(({ block }) => textChangeAt(full, block) !== 'none' || movedBlock(full, block) !== block)
    const movesSelection = isMoved && (!own || caretState.isUsersSelection || isLater(caretMoves()))
    // (typed in the page and told now: the rows showed it when this was selected)
    const isSelectedBehindTyping = movesSelection && own && !made && !!textChangeIn && [selectionPlaces(false)].some((shown) => shown && sameRange(shown, inOrder(...selected!)))
    rowsNotDrawnYet(full, own ? (row) => isDrawnThere && (making()?.word?.row ?? row) === row ? null : full : inRows(told, full), own && !textChangeIn)
    if (isLater(caretMoves())) keepUsersSelection(full)
    /** Typing not sent till now, and the edit as it comes to the file's text without it. */
    let handed: { waited: WaitingRange; splice: FastDocViewSplice } | null = null
    /** Another view's edit as it comes to a place put at `moves`: read in rows that show each word composed before it, in the file or not (VS Code composes in the model: nativeEditContext.ts _onType). */
    let behindWords = (_moves: number | undefined): FastDocViewSplice => splice
    editTrail('spliced', () => ({ first: _first, oldLast, newLast, typingBlock: caretState.typing?.block ?? null }))
    splices++
    typedRootDirty()      // an undo, a model edit or another view's: the typed row's truth is read again
    if (!own) {
      othersEdits++
      undoUnknown()      // this view's own edit: its result tells, after this
      // made in the file before the edits that wait: they move, and it comes after those the page shows as if it were made on them
      const composed = [...[...sentEdits].flatMap(({ action, isShown, isInRow, moves, word }) => isShown || !isInRow || moves === undefined ? [] : [{ action, moves, row: word?.row }]), ...composedEdits()]
        .sort((a, b) => a.moves - b.moves)
      for (const sent of sentEdits) {
        const { action } = sent, moved = movedAction(splice, action)
        if (moved) sent.action = moved
        else {
          sent.isLost = true
          if (action.action === 'text') sent.action = { ...action, block: movedBlock(splice, action.block) }      // (its paragraph, for taking it back)
        }
        const { joinedAt } = sent
        if (joinedAt && 'block' in action)
          sent.joinedAt = { ...joinedAt, ...followedPlace(splice, { block: action.block, offset: joinedAt.offset, places: joinedAt.places }), block: movedBlock(splice, joinedAt.block) }
        if (sent.isShown) splice = spliceAfter(splice, action, joinedAt)
      }
      if (caretState.typing && textChangeAt(splice, caretState.typing.block) !== 'none') {
        const { waited, action } = handOverTyping()
        handed = { waited, splice }
        splice = spliceAfter(splice, action)      // the page shows that typing
      }
      for (const waited of waiting) if (isCut(waited) && isInCut(waited, splice)) waited.isChanged = true
      const others = splice
      /** By the row a place was read in: the edit behind the first word, the first two... (each worked out once). */
      const behind = new Map<Element | undefined, { moves: number; splice: FastDocViewSplice }[]>()
      behindWords = (moves) => {
        if (moves === undefined || composed.length === 0) return others
        const row = readIn.get(moves)
        let after = behind.get(row)
        if (!after) {
          let splice = others
          behind.set(row, after = composed.filter((word) => isReadWith(word.row, moves)).map((word) => ({ moves: word.moves, splice: splice = spliceAfter(splice, word.action) })))
        }
        let last = after.length - 1
        while (last >= 0 && after[last]!.moves >= moves) last--
        return after[last]?.splice ?? others
      }
      keepCaretBehind(behindWords(caretMoves()))
    }
    const through = splice
    const moved = (index: number) => movedBlock(through, index)
    /** What this view puts in now was behind the caret (VS Code puts it in at the key, before the letters between go: cursor.ts type -> _executeEditOperation). */
    const staysBefore = ({ isBefore, block, offset, isLost }: Place): boolean => {
      const change = made && isBefore?.has(made.moves) && !isLost ? textChangeAt(full, block) : null
      return !!change && change !== 'none' && change.some((one) => one.length === 0 && one.offset === offset)
    }
    const followed = (place: Place, moves?: number): Place | null => { const splice = isLater(moves) ? full : behindWords(moves); const at = staysBefore(place) ? place : followedPlace(splice, place); return at && { ...place, ...at, ...(place.from && { from: { ...place.from, ...(followedPlace(splice, place.from) ?? { isLost: true as const }) } }) } }
    // all of it told on the text before the edit: worked out first, then put in place
    // (among paragraphs added or taken away, where is not told: no caret, keepCaretBehind)
    const kept = (place: Place): Place | null => followed(place, caretMoves()) ?? (oldLast === newLast ? place : null)
    const caret = caretPlace.value && kept(caretPlace.value)
    const last = caretState.lastCaret && kept(caretState.lastCaret)
    const selectedNext = movesSelection && (!own || isLater(caretMoves()) || isSelectedBehindTyping) ? followedSelection(!own ? behindWords(caretMoves()) : isSelectedBehindTyping ? splice : full, ...inOrder(...selected!)) : null
    const formatAt = caretState.caretFormat && followed(caretState.caretFormat.at, caretState.caretFormat.moves)
    const ranges: WaitingRange[] = [...new Set([...waiting, ...(caretState.compositionStart ? [caretState.compositionStart] : [])]), { places: landedSelection(), selected: caretState.virtual, isLoose: true, moves: caretMoves() }]
    const moves: [Place, Place | null][] = [], words: (() => void)[] = []
    /** What each goes through; the ends of what a later press took, inside what an undo changed: known once that is read. */
    const throughOf = new Map<Place, FastDocViewSplice>(), untold = new Set<Place>()
    const shown = new Map<Place, string | undefined>()
    /** `isLaterOne`: pressed after this view's own edit, so beside what that left, as if it had been made at once (another view's: beside what was there). */
    const moveSides = (caret: Place, through: FastDocViewSplice, isLaterOne: boolean) => {
      if (isLaterOne && [caret.sides?.backward, caret.sides?.forward].some((letter) => letter?.some(({ block }) => textChangeAt(through, block) !== 'none'))) caret.sides = undefined
      if (!own) caret.sides ??= sidesOf(caret)
      for (const letter of [caret.sides?.backward, caret.sides?.forward]) {
        if (!letter) continue
        const range = letter[0].isLost ? null : followedRange(through, ...letter)
        letter.forEach((edge, end) => moves.push([edge, range && range[end]!]))
      }
    }
    if (caretState.modelCaret) moveSides(caretState.modelCaret, isLater(caretState.modelCaretMoves) ? full : splice, isLater(caretState.modelCaretMoves))
    const model = caretState.modelCaret && followed(caretState.modelCaret, caretState.modelCaretMoves), typed = caretState.typedCaret && followed(caretState.typedCaret, own ? undefined : caretMoves())
    for (const waited of ranges) {
      if (isSavedWord(waited)) {
        words.push(savedWordAfter(waited, own ? told : splice))
        continue
      }
      const { places, selected, isLoose } = waited, isLaterOne = isLater(waited.moves ?? (waited as ModelComposition).behind)
      const through = waited === handed?.waited ? handed.splice : isLaterOne ? full : behindWords(waited.moves ?? (waited as ModelComposition).behind)
      if (places) {
        if (samePlace(places[0], places[1])) for (const caret of places) moveSides(caret, through, isLaterOne)
        const range = isLaterOne ? places.every(staysBefore) ? [{ ...places[0] }, { ...places[1] }] as const : followedSelection(through, ...places) : isLoose ? null : followedRange(through, ...places)
        // (once not known, an edit after it does not tell either)
        for (const place of places) { throughOf.set(place, through); if (isLaterOne && change && place.isLost !== true) untold.add(place) }
        places.forEach((place, end) => moves.push([place, place.isLost === true ? null : isLoose && !isLaterOne ? followedPlace(through, place) : range && range[end]!]))
      }
      if (selected) for (const edge of [selected.start, selected.end]) if (typeof edge !== 'string') moves.push([edge, followedPlace(through, edge)])
    }
    for (const move of words) move()
    if (!own) keepBefore(ranges, splice, behindWords)
    // with the text it was read from, as the others left it (checkEditable compares it)
    for (const [place, at] of moves) shown.set(place, place.shown === undefined || place.isLost === true ? place.shown : shownAfter(throughOf.get(place) ?? splice, place, place.shown, at))
    for (const [place, at] of moves.map(([place, at]) => [place, { shown: shown.get(place), ...(at ?? { block: moved(place.block), isLost: true as const,
      ...(change && untold.has(place) && { told: { change, block: place.block, offset: place.offset } }) }) }] as const)) Object.assign(place, at)
    caretPlace.value = caret
    if (movesSelection) selectionMade.value = !selectedNext || samePlace(...selectedNext) ? null : withCell(isBefore(selected![1], selected![0]) ? [selectedNext[1], selectedNext[0]] : selectedNext, selected!)
    caretState.lastCaret = last
    caretState.modelCaret = model
    caretState.typedCaret = typed
    if (caretState.caretFormat) caretState.caretFormat = formatAt && { ...caretState.caretFormat, at: formatAt }
    for (const waited of ranges) if (isWord(waited) && waited.drawnIn !== undefined) waited.drawnIn = moved(waited.drawnIn)      // (one that ended and waits too)
    if (caretState.typing) caretState.typing.block = moved(caretState.typing.block)
    if (caretState.lastTypedInto) caretState.lastTypedBlock = moved(caretState.lastTypedBlock)
    if (caretState.lastTyping) caretState.lastTyping = textChangeAt(splice, caretState.lastTyping.block) === 'none' ? { ...caretState.lastTyping, block: moved(caretState.lastTyping.block) } : null
    if (caretState.modelTypedTo) caretState.modelTypedTo = textChangeAt(splice, caretState.modelTypedTo.place.block) === 'none' ? { ...caretState.modelTypedTo, place: { ...caretState.modelTypedTo.place, block: moved(caretState.modelTypedTo.place.block) } } : null
    sentInFlight.spliced(splice.first, splice.oldLast, splice.newLast, own)
    sentFormats.spliced(splice.first, splice.oldLast, splice.newLast)
    sentTyping.clear()
    for (const held of sentHolds) {
      held.block = moved(held.block)
      holdSent(held.block, 1)
    }
    if (!own && newLast !== oldLast) keepRenumberedCaret(splice)
  })
  /** Another view took out the letters between a caret and what waits behind it, pressed before: the caret stays before that (Place.isBefore). `comes`: the edit as it comes to what was put at a count. */
  function keepBefore(ranges: readonly WaitingRange[], { first: block, oldLast, newLast }: FastDocViewSplice, comes: (moves: number) => FastDocViewSplice): void {
    if (oldLast !== block || newLast !== block) return
    /** By where the letters went, how far into them each stood. */
    const taken = new Map<number, { places: readonly [Place, Place]; moves: number; into: number }[]>()
    for (const { places, moves } of ranges) {
      if (!places || moves === undefined || places[0].isLost || places[0].block !== block || !samePlace(...places)) continue
      const change = textChangeAt(comes(moves), block)
      if (!change || change === 'none') continue
      const around = change.find((one) => one.length > 0 && places[0].offset >= one.offset && places[0].offset <= one.offset + one.length)
      if (!around) continue
      const into = places[0].offset - around.offset, there = taken.get(around.offset)
      if (there) there.push({ places, moves, into })
      else taken.set(around.offset, [{ places, moves, into }])
    }
    for (const carets of taken.values()) for (const { places, moves, into } of carets) {
      const behind = carets.filter((one) => one.into > into && one.moves < moves).map((one) => one.moves)
      if (behind.length) for (const place of places) place.isBefore = new Set([...place.isBefore ?? [], ...behind])
    }
  }

  return { othersEdits: () => othersEdits, splices: () => splices }
}
