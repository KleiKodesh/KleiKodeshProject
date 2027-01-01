/** A key that moves the caret taken in its turn, behind the edits still on their way: from the caret they leave in the text, not from the drawing's. And the caret to an end of the document or of a selection whose ends are not drawn. */
import { nextTick } from 'vue'
import type { VirtualSelection, Edge, Place } from './fastDocViewCaretState'
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { domPosition, domPositionBeside, type MovedInText, stepOverThing, thingsNear, placesBehindAll, crossesCellParagraph, CELL_MARK, moveToLineEnd } from '@/features/notebooks/notebookDomText'
import { elementOfNode, type WaitingRange } from './fastDocViewEditorParts'
import { placeOnly, samePlace, isTextKind, inOrder, isBefore, isSavedWord } from './fastDocViewPlaces'
import { FastDocViewStaleFetchError } from './useFastDocViewDocument'
import { textChangeBetween, caretAfterTextChange } from './fastDocViewTextChange'
import { TextWithThings } from './fastDocViewTextWithThings'
import { wordRight, wordLeft } from './fastDocViewWordOperations'
import { characterStep, moveOverDrawnRows } from './fastDocViewTypingInFlight'
import { editTrail } from './editTrail'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewMovesInTurnFunctions {
  wordStep: (from: Place, forward: boolean, textOf: (block: number) => string | undefined) => Place | null
  caretToEdge: (edgeNow: Edge | (() => Promise<Edge>), moves: number, ends?: readonly Edge[]) => void
  textWithThingsOf: (block: number, text: string, offset: number) => TextWithThings
}

export function useFastDocViewMovesInTurn({
  options, fastDocument, host, hostWindow, caretState, kindAt, count, blockElement, elementShowing, selectionPlaces, documentEnd, placeOfEdge, elementOfHtml,
  textOfCaretBlock, sendTyping, textKnownHere, queue, placeCaretWhenDrawn, caretSoon, waiting, selectionMade, caretOutOfBodyMarkup, caretOutOfLabel, selectionRests, inputs,
  modelCaretFor, modelSelectionFor, modelRangeFor, caretMoves, leftAt, leaveAt, leftPlaces, selectionIsDrawn, isSelectedBackward, run, isRtlAt,
  lockedAtCaret, caretStepHere, wordMoveHere, cellMoveHere, lineMoveHere, pageMoveHere, pageLines, shownRoot, placeOf, drawnOffset, nextFrame,
}: Pick<EditorFunctions,
  'options' | 'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'count' | 'blockElement' | 'elementShowing' | 'selectionPlaces' | 'documentEnd' |
  'placeOfEdge' | 'elementOfHtml' | 'textOfCaretBlock' | 'sendTyping' | 'textKnownHere' | 'queue' | 'placeCaretWhenDrawn' | 'caretSoon' | 'waiting' | 'selectionMade' |
  'caretOutOfBodyMarkup' | 'caretOutOfLabel' | 'selectionRests' | 'inputs' | 'modelCaretFor' | 'modelSelectionFor' | 'modelRangeFor' | 'caretMoves' |
  'leftAt' | 'leaveAt' | 'leftPlaces' | 'selectionIsDrawn' | 'isSelectedBackward' | 'run' | 'isRtlAt' | 'lockedAtCaret' | 'caretStepHere' | 'wordMoveHere' | 'cellMoveHere' |
  'lineMoveHere' | 'pageMoveHere' | 'pageLines' | 'shownRoot' | 'placeOf' | 'drawnOffset' | 'nextFrame'>) {
  /**
   * A move from a selection whose ends may not be drawn (VS Code cursorMoveOperations.ts): Left / Right end at its start or its end (moveLeft, moveRight), by the direction of the paragraph its
   * caret is in (cursorMoveCommands.ts _moveLeft, _moveRight: getTextDirection of the cursor's line); Up goes from its start and Down from its end (moveUp, moveDown), the others from the caret. Not the
   * browser's move: it goes by what is drawn, on a page also by the paragraphs hidden there.
   */
  function moveFromVirtual({ start, end, isBackward }: VirtualSelection, move: NonNullable<ReturnType<typeof caretMoveOf>>): void {
    const { direction, granularity } = move, isStep = granularity === 'character', moves = caretMoves()
    const ends = [start, end].map((edge) => typeof edge === 'string' ? edge : { ...edge }) as [Edge, Edge], caret = ends[isBackward ? 0 : 1]!
    const isToEnd = async () => isStep ? (direction === 'right') !== await isRtlIn(caret) : granularity === 'line' ? direction === 'forward' : !isBackward
    caretToEdge(async () => ends[await isToEnd() ? 1 : 0], moves, ends)
    if (!isStep) queue({ type: 'action', data: null, action: () => moveInTurn(move, moves) })
  }
  /** The direction of the paragraph `edge` is in, read from the file where it is not drawn. */
  async function isRtlIn(edge: Edge): Promise<boolean> {
    const place = typeof edge === 'string' ? await placeOfEdge(edge) : edge
    if (elementShowing(place)) return placeIsRtl(place)
    const { html, kind } = fastDocument.blockAt(place.block) ?? (await fastDocument.readBlocks(place.block, 1))[0] ?? {}
    if (html === undefined) return placeIsRtl(place)
    const root = elementOfHtml(html), paragraphs = root.querySelectorAll(PARAGRAPH_SELECTOR)
    const node = kind === 'table' ? domPosition(root, place.offset)?.node ?? [...paragraphs].at(-1) : paragraphs[0]
    const told = node && elementOfNode(node)?.closest('[dir]')
    return told ? told.getAttribute('dir') === 'rtl' : placeIsRtl(place)
  }

  /** The caret to an end of the document or of a virtual selection (Ctrl+Home / Ctrl+End, a move from Select All; landed there: the rows are windowed). `ends`: the places it may be, moved with the edits meanwhile. */
  function caretToEdge(edgeNow: Edge | (() => Promise<Edge>), moves: number, ends: readonly Edge[] = []): void {
    const kept = ends.filter((edge) => typeof edge !== 'string').map((place): WaitingRange => ({ places: [place, place], isLoose: true }))
    for (const one of kept) waiting.add(one)
    landAtEdge(edgeNow, moves).catch((error) => console.error('[FastDocView] moving the caret to the edge failed', error)).finally(() => { for (const one of kept) waiting.delete(one) })
  }
  async function landAtEdge(edgeNow: Edge | (() => Promise<Edge>), moves: number): Promise<void> {
    caretState.awaitingCaret++      // keys typed from the key on wait for the caret at the edge
    selectionRests()
    // `moves`: counted at the key: a move since is the user's caret, not overridden
    try {
      sendTyping()
      if (caretMoves() === moves) caretState.virtual = null
      // the keys queued before this one first (VS Code: Ctrl+End reads the model, which already holds every key typed):
      // the document's end is read after them, else a key still queued lands after the caret (an Enter split it off)
      await inputs().catch(() => {})
      const readEdge = async (): Promise<[Edge, Place]> => {
        const edge = typeof edgeNow === 'function' ? await edgeNow() : edgeNow
        return [edge, edge === 'documentStart' ? { block: 0, offset: 0 } : edge === 'documentEnd' ? await documentEnd() : { ...placeOnly(edge), isLost: edge.isLost }]
      }
      const [edge, place] = await readEdge().catch((error: unknown) => {
        if (!(error instanceof FastDocViewStaleFetchError)) throw error
        return readEdge()      // an edit landed meanwhile: once more
      })
      if (caretMoves() !== moves) {      // the user put the caret elsewhere since: the keys typed before that go here
        leaveAt(moves, [place, place])
        return
      }
      // the model's caret moves there (VS Code: Ctrl+End sets the cursor in the model): keys typed from here go after it
      caretState.modelCaret = place
      caretState.modelCaretMoves = moves
      if (typeof edge === 'string') options.scrollToIndex(place.block, edge === 'documentEnd' ? 'end' : 'start')
      await placeCaretWhenDrawn(place)
    } finally {
      caretState.awaitingCaret--
    }
  }

  /**
   * A navigation key's move as the selection can make it (Selection.modify), or null. VS Code moves the model's cursor
   * (cursorMoveCommands.ts CursorMoveCommands.moveTo / _moveLeft / moveToBeginningOfLine / moveToEndOfLine, cursor.ts
   * setStates): here the drawing is the model's once the queued inputs are in, so the move runs in turn after them.
   */
  function caretMoveOf(event: KeyboardEvent): { alter: 'move' | 'extend'; direction: 'left' | 'right' | 'backward' | 'forward'; granularity: 'character' | 'word' | 'line' | 'lineboundary'; times: number } | null {
    const alter = event.shiftKey ? 'extend' : 'move'
    const control = event.ctrlKey || event.metaKey
    switch (event.key) {
      case 'ArrowLeft': return { alter, direction: 'left', granularity: control ? 'word' : 'character', times: 1 }
      case 'ArrowRight': return { alter, direction: 'right', granularity: control ? 'word' : 'character', times: 1 }
      case 'ArrowUp': return control ? null : { alter, direction: 'backward', granularity: 'line', times: 1 }
      case 'ArrowDown': return control ? null : { alter, direction: 'forward', granularity: 'line', times: 1 }
      case 'Home': return control ? null : { alter, direction: 'backward', granularity: 'lineboundary', times: 1 }
      case 'End': return control ? null : { alter, direction: 'forward', granularity: 'lineboundary', times: 1 }
      case 'PageUp': return { alter, direction: 'backward', granularity: 'line', times: pageLines() }
      case 'PageDown': return { alter, direction: 'forward', granularity: 'line', times: pageLines() }
      default: return null
    }
  }

  function placeIsRtl(place: Place): boolean {
    const root = elementShowing(place)
    if (!root) return hostWindow.getComputedStyle(host.value ?? hostWindow.document.body).direction === 'rtl'
    // a table's cells have their own; elsewhere the block's one paragraph (its text is not walked)
    const node = kindAt(place.block) === 'table' ? domPosition(root, place.offset)?.node ?? [...root.querySelectorAll(PARAGRAPH_SELECTOR)].at(-1) : root.querySelector(PARAGRAPH_SELECTOR)
    return isRtlAt(root, node ?? root)
  }

  /**
   * A navigation key taken in turn (inputs were still pending): it starts from the caret the inputs left in the model
   * (cursor.ts: moves read the model's cursor state, cursorMoveCommands.ts). A character step is computed in the model; a
   * row, page, line-edge or word move uses the drawn rows of that paragraph, from the DOM caret placed at the model's
   * caret first. The result is the model caret again with the count the move was queued with (modelCaretMoves =
   * movesBefore), so the keys after it take the model path to the same place.
   */
  /**
   * Ctrl+Left / Ctrl+Right from `from`: VS Code's word moves (wordOperations.ts CursorWordLeft = WordStartFast, CursorWordEndRight
   * = WordEnd; cursorWordOperations.ts moveWordLeft / moveWordRight) on the model's text. The keys are visual: in a
   * right-to-left paragraph Left goes forward (as the browser moves the caret). Null when a text is not known here.
   */
  function wordMoveFrom(from: Place, direction: 'left' | 'right' | 'backward' | 'forward'): Place | null {
    const forward = direction === 'forward' ? true : direction === 'backward' ? false : (direction === 'right') !== placeIsRtl(from)
    return wordStep(from, forward, textKnownHere)
  }
  /** The paragraph's drawing may show a change that its text does not have, or not yet have one. */
  const movedInText: MovedInText = (drawn, now) => {
    const change = textChangeBetween(drawn, now)
    return (at) => caretAfterTextChange(at, change)
  }
  /** `place` over the picture or the like beside it; null: none is there, as far as its paragraph is drawn. */
  function overThing(place: Place, forward: boolean): Place | null {
    const element = blockElement(place.block)
    const text = textKnownHere(place.block)
    const places = element && stepOverThing(element, place.offset, place.places ?? 0, forward, text, text === undefined ? undefined : movedInText)
    return places === null ? null : { block: place.block, offset: place.offset, ...(places && { places }) }
  }
  /** A word's move; a picture or the like is a word of its own (as in deleteWordFrom). */
  function wordStep(from: Place, forward: boolean, textOf: (block: number) => string | undefined): Place | null {
    const read = new Map<number, TextWithThings | undefined>()
    const lineOf = (block: number) => {
      if (!read.has(block)) { const text = textOf(block); read.set(block, text === undefined ? undefined : textWithThingsOf(block, text, block === from.block ? from.offset : block < from.block ? text.length : 0)) }
      return read.get(block)
    }
    const at = { block: from.block, offset: lineOf(from.block)?.indexOf(from) ?? from.offset }, text = (block: number) => lineOf(block)?.text
    const to = forward ? wordRight(at, text, fastDocument.blockCount.value) : wordLeft(at, text)
    return to && { block: to.block, ...lineOf(to.block)!.placeAt(to.offset) }
  }
  /** `text`, the model's of `block`, with a letter for each picture or the like as far as the paragraph is drawn: read once, for all the letters of a word at `offset` (in a table those beside it alone). */
  function textWithThingsOf(block: number, text: string, offset: number): TextWithThings {
    const element = blockElement(block)
    return new TextWithThings(text, element ? thingsNear(element, text, offset, movedInText) : [])
  }

  /** A character or word move from `range`, its caret at `caret`, in the model's text; null: not such a move, or a text is not known here. */
  function modelMove(move: NonNullable<ReturnType<typeof caretMoveOf>>, range: [Place, Place], caret = range[1]): Place | null {
    if (move.alter !== 'move') return null
    // VS Code's WordOperations over the paragraphs' model text (fastDocViewWordOperations.ts wordLeft / wordRight)
    if (move.granularity === 'word') return wordMoveFrom(caret, move.direction)
    if (move.granularity !== 'character') return null
    const forward = move.direction === 'forward' ? true : move.direction === 'backward' ? false
      : (move.direction === 'right') !== placeIsRtl(caret)
    // from a selection the first step goes to its end on that side (cursorMoveOperations.ts moveLeft / moveRight: hasSelection)
    const isSelection = !range[0].isLost && !samePlace(...range)
    let place: Place | null = isSelection ? range[forward ? 1 : 0] : caret
    for (let i = isSelection ? 1 : 0; i < move.times && place; i++) {
      const from: Place = place, to = overThing(from, forward) ?? characterStep(from, forward, textKnownHere, fastDocument.blockCount.value)
      if (!to || forward || (to.block === from.block && to.offset === from.offset)) { place = to; continue }
      // going back, behind all that stands there
      const element = blockElement(to.block), text = textKnownHere(to.block), places = element ? placesBehindAll(element, to.offset, text, text === undefined ? undefined : movedInText) : 0
      place = { ...to, ...(places && { places }) }
    }
    return place
  }
  /**
   * Where a move by the drawn lines goes from `from`, once its row shows the text as it is now, for a key pressed before the user put the caret elsewhere, where it stays: the browser is asked with the page's own selection,
   * given back in the same turn. Null: not told (the row is not drawn, its line goes on elsewhere, the focus is not in the text, a word is being composed). VS Code: cursorMoveCommands.ts `_moveToLineEnd`, by the lines laid out.
   */
  async function moveAsDrawn(from: Place, move: NonNullable<ReturnType<typeof caretMoveOf>>): Promise<Place | null> {
    const isTable = kindAt(from.block) === 'table', isByLines = move.granularity === 'line'
    if (isByLines && isTable) return null
    for (let tries = 0; tries < 20; tries++) {
      await (tries === 0 ? nextTick() : nextFrame())
      const root = from.isLost || caretState.compositionStart ? null : shownRoot(from), text = textKnownHere(from.block)
      if (!root || text === undefined) return null
      const offset = drawnOffset(from, root, text, tries), at = offset === null ? null : domPositionBeside(root, offset, from.places ?? 0)
      if (!at) continue
      const selection = hostWindow.getSelection()!, { anchorNode, anchorOffset, focusNode, focusOffset } = selection
      if (!anchorNode || !focusNode || root.closest('[contenteditable="true"]') !== hostWindow.document.activeElement) return null
      selection.collapse(at.node, at.offset)
      const locked = isByLines ? null : lockedAtCaret()
      if (locked) moveToLineEnd(selection, locked, move.direction === 'forward', false)
      else for (let i = 0; i < move.times; i++) selection.modify('move', move.direction, move.granularity)
      const to = selection.focusNode, toOffset = selection.focusOffset
      const place = to && (options.isShownAt?.(to, toOffset) ?? true) ? placeOf(to, toOffset) : null
      selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset)
      // (into a table, or over what holds no text: not the browser's, lineMoveHere)
      return place && (place.block === from.block || kindAt(place.block) === 'paragraph') ? place : null
    }
    return null
  }

  function moveInTurn(move: NonNullable<ReturnType<typeof caretMoveOf>>, movesBefore: number): void {
    const left = leftPlaces(movesBefore)
    if (left) {      // the user has moved the caret since: only the keys after this move go by it
      const isBackward = leftAt.get(movesBefore)!.isBackward, caret = left[isBackward ? 0 : 1], from = left[isBackward ? 1 : 0]
      run(async () => {
        const { block } = caret
        for (const beside of [block - 1, block, block + 1])
          if (beside >= 0 && beside < count() && isTextKind(kindAt(beside)) && textKnownHere(beside) === undefined) await textOfCaretBlock(beside)
        const isByRows = move.granularity === 'line' || move.granularity === 'lineboundary'
        // (without Shift, up from a selection's start and down from its end: cursorMoveOperations.ts moveUp, moveDown)
        const byRows = isByRows && await moveAsDrawn(move.alter === 'move' && move.granularity === 'line' ? left[move.direction === 'backward' ? 0 : 1] : caret, move)
        if (move.alter === 'extend') {      // (the selection's start stays: cursorCommon.ts SingleCursorState.move)
          const to = caret.isLost || from.isLost ? null : isByRows ? byRows || null : modelMove({ ...move, alter: 'move' }, [caret, caret], caret)
          // (over a table's cells, or out of its table, the keys select cells: not told by the text alone)
          const isPlain = !!to && [from, caret, to].every(({ block }) => kindAt(block) !== 'table' || block === from.block)
            && (kindAt(from.block) !== 'table' || !crossesCellParagraph((textKnownHere(from.block) ?? CELL_MARK).slice(Math.min(from.offset, to.offset), Math.max(from.offset, to.offset))))
          leaveAt(movesBefore, isPlain ? inOrder(from, to!) : null, isPlain && isBefore(to!, from))
          return null
        }
        const place = caret.isLost ? null : isByRows ? byRows || null : modelMove(move, left, caret)
        leaveAt(movesBefore, place && [place, place])
        return null
      }, true, { places: left, isLoose: true })
      return
    }
    const from = modelCaretFor(movesBefore), range = modelRangeFor(movesBefore)
    const setModel = (place: Place) => {
      caretState.modelCaret = place
      caretState.modelCaretMoves = movesBefore
      caretState.virtual = null
      selectionMade.value = null
      // a word begun behind the move, before it was made: it goes here
      const at = caretState.compositionStart?.behind === movesBefore && !isSavedWord(caretState.compositionStart) ? modelRangeFor(movesBefore) : null
      if (at) Object.assign(caretState.compositionStart!, { places: [{ ...at[0] }, { ...at[1] }], selected: null })
    }
    const place = range && modelMove(move, range, from!)
    if (place) {
      editTrail('move in turn, model', () => ({ from, to: place }))
      setModel(place)
      caretSoon(place)
      return
    }
    const isSelection = !!range && !range[0].isLost && !samePlace(...range)
    const selection = selectionPlaces(false)
    const isShown = (places: readonly [Place, Place] | null) => !!selection && !!places && samePlace(selection[0], places[0]) && samePlace(selection[1], places[1])
    const isShownAsMade = !range || isSelectedBackward() === !!range[0].isPoint      // (selected from its other end, its caret would move the wrong one)
    // a selection an undo put back and drawn is extended as it is drawn (cursorCommon.ts SingleCursorState.move: selectionStart stays, the
    // position moves); drawn in part (its start scrolled away): its end moves alone, and it is selected from its start again
    const atModel = move.alter === 'extend' && isSelection ? !caretState.virtual && isShownAsMade && (isShown(range) || isShown(selectionMade.value)) : !!from && isShown([from, from])
    const anchor = move.alter === 'extend' && isSelection && !atModel ? placeOnly(modelSelectionFor(movesBefore)!.from) : null
    // up from a selection: from its start (cursorMoveOperations.ts moveUp)
    const origin = move.alter === 'move' && isSelection && move.granularity === 'line' && move.direction === 'backward' ? range[0] : from
    const domMove = () => {
      const selection = hostWindow.getSelection()
      const extend = move.alter === 'extend' && !anchor, down = move.direction === 'forward', locked = lockedAtCaret()
      const line = move.granularity === 'line' && (move.times === 1 ? lineMoveHere(down, extend) : pageMoveHere(down, extend, move.times) && (caretState.awaitingCaret > 0 ? 'waiting' : 'moved'))
      if (line === 'waiting') { caretState.virtual = null; return }      // the model's caret is set where it lands
      const isStep = (move.direction === 'left' || move.direction === 'right')
        && (move.granularity === 'character' ? caretStepHere(move.direction, extend) : move.granularity === 'word' && wordMoveHere(move.direction, extend))
        || (extend && move.granularity === 'lineboundary' && !!cellMoveHere(move.direction === 'forward' ? 'textEnd' : 'textStart'))
      if (!line && !isStep)
        if (move.granularity === 'lineboundary' && locked) moveToLineEnd(selection!, locked, down, extend)
        else for (let i = 0; i < move.times; i++) selection?.modify(anchor ? 'move' : move.alter, move.direction, move.granularity)
      caretOutOfLabel()
      let places = selectionPlaces()
      if (!places) { selectionIsDrawn(); caretState.virtual = null; return }
      // a move landing in body-level markup (the final section break): the caret goes to the paragraph before's end, where
      // a key can be typed (Word keeps the caret out of the section mark; VS Code's cursor is always on a text position)
      if (move.alter === 'move' || anchor) {
        const place = caretOutOfBodyMarkup(places[1])
        if (place) places = [place, place]
      }
      if (anchor) {
        const place = { ...placeOnly(places[1]), from: anchor }
        setModel(place)
        caretSoon(place)
      } else if (move.alter === 'move') setModel(places[1])
      else { selectionIsDrawn(); caretState.virtual = null }   // a selection made: the DOM's, as a user's own selection
      editTrail('move in turn, drawn rows', () => ({ from, to: places }))
    }
    moveOverDrawnRows({
      from: origin, atModel, domMove, setModel, caretSoon,
      placeAt: (place) => placeCaretWhenDrawn(place),
      isMoved: () => caretMoves() !== movesBefore,
      gaveUp: () => console.warn('[FastDocView] a queued move was not made: the caret\'s row was not drawn', { from, move }),
    }).catch((error: unknown) => console.error('[FastDocView] a queued move failed', { from, error }))
  }

  return { moveFromVirtual, caretToEdge, caretMoveOf, wordStep, textWithThingsOf, moveInTurn }
}
