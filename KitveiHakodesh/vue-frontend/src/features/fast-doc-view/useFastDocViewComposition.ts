/**
 * An IME composes in the DOM. The typing before it is sent when it begins, and the word is one edit when it ends (useFastDocViewComposedWord.ts), over the range it
 * began on (checked against the text shown before it): whatever else is done meanwhile - an undo, a save, another view's edit - comes in
 * order between them. The DOM it changed is drawn from the file again.
 * Where it is drawn: in the caret's row, or, while the drawn caret is not the text's, in a box of its own (CaretState.composeBox).
 */
import { type ModelComposition, elementOfNode, ROOT_SELECTOR } from './fastDocViewEditorParts'
import { samePlace, placeOnly, isSavedWord, isLostRange } from './fastDocViewPlaces'
import { isOnMarksLine, moveIntoBreaksRun, heldForWord } from '@/features/notebooks/notebookDomText'
import type { Place } from './fastDocViewCaretState'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCompositionFunctions {
  holdWord: (word: ModelComposition) => () => void
  compositionDropped: () => void
  forgetDropped: () => void
}

export function useFastDocViewComposition({
  fastDocument, host, hostWindow, caretState, blockElement, elementShowing, caretAway, isKeptOutOfWindow, caretOutOfWindow, selectionPlaces, rangeOf, othersEdits,
  startPending, pendingInputs, replay, landingPlace, caretRect, waiting, replace, caretPlace, caretAfterDrawnEdit, cells, placeCaret, rowOf, undrawnIn, sendTyping,
  lostTypingCaret, browserTypesIn, isSelectionOverRows, modelRangeFor, virtualToTake, caretMoves, run, readFromDrawing, rangeNow, wordEnded, settleWord, endedUnknown,
  isBlockHeld, caretFormatAt,
}: Pick<EditorFunctions,
  'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'blockElement' | 'elementShowing' | 'caretAway' | 'isKeptOutOfWindow' | 'caretOutOfWindow' | 'selectionPlaces' |
  'rangeOf' | 'othersEdits' | 'startPending' | 'pendingInputs' | 'replay' | 'landingPlace' | 'caretRect' | 'waiting' | 'replace' | 'caretPlace' | 'caretAfterDrawnEdit' |
  'cells' | 'placeCaret' | 'rowOf' | 'undrawnIn' | 'sendTyping' | 'lostTypingCaret' | 'browserTypesIn' | 'isSelectionOverRows' | 'modelRangeFor' | 'virtualToTake' |
  'caretMoves' | 'run' | 'readFromDrawing' | 'rangeNow' | 'wordEnded' | 'settleWord' | 'endedUnknown' | 'isBlockHeld' | 'caretFormatAt'>) {
  /**
   * Undo pressed while a word is composed: the word goes from the page, and the browser's composition with it. VS Code has what the IME drew in its
   * model (nativeEditContext.ts _onType -> compositionType), so its undo takes it back. Chromium ends a composition whose node is replaced, and tells
   * nothing; a commit then comes as plain insertText, going on as a new composition, each with the whole word (tried in Chrome, 2026-12-25).
   */
  function takeComposed(): ModelComposition | null {
    const word = caretState.compositionStart, root = caretState.composedRoot
    if (word?.composed === undefined) return null
    leaveComposeBox()
    caretState.compositionStart = caretState.composedRoot = null
    if (root) {
      root.replaceChildren(...[...root.childNodes].map((node) => node.cloneNode(true)))
      caretAway()      // (the undo's caret is on its way: a word begun before it composes in its box)
    }
    if (word.drawnIn !== undefined && !isBlockHeld(word.drawnIn)) fastDocument.refetchBlocks([word.drawnIn])
    waiting.add(word)
    return word
  }

  /**
   * The word last dropped (compositionDropped) with a part of it saved, or about to be, till anything else is done. That part stays: VS Code takes nothing
   * out when a composition ends (cursor.ts CursorsController.endComposition; what the IME told last is in the model). The next composition, nothing done in
   * between, is that word going on, and so is text no key was pressed for: Chromium's commit then (tried in Chrome, 2026-12-25).
   */
  let droppedWord: { word: ModelComposition; moves: number } | null = null
  function forgetDropped(): void {
    const word = droppedWord?.word
    droppedWord = null
    if (word) letWordGo(word)
  }
  /** `word` is put in at a save, in its turn: its place moves with every edit till then, whatever becomes of its composition. The end of it, in what is returned. */
  function holdWord(word: ModelComposition): () => void {
    waiting.add(word)
    word.puts = (word.puts ?? 0) + 1
    return () => { word.puts!--; letWordGo(word) }
  }
  function letWordGo(word: ModelComposition): void {
    if (!word.puts && droppedWord?.word !== word) waiting.delete(word)
  }
  /** The IME composes where the browser has the selection: over a selection it may have taken out the root it began in. */
  function composedRootNow(): void {
    const node = caretState.compositionStart ? rangeNow()?.startContainer : null
    const root = (node && elementOfNode(node)?.closest(ROOT_SELECTOR)) ?? null
    if (root === caretState.composedRoot) return
    caretState.composedRoot = root
    browserTypesIn(root)
  }
  /** The caret's paragraph has no drawn caret: its row is not shown, or an edit's caret is on its way to another one. (Behind an edit in its own paragraph it composes there: the row is held till the word is in.) */
  function composesAway(): boolean {
    const selection = hostWindow.getSelection()
    if (!host.value || caretState.virtual || !selection || (selection.rangeCount > 0 && !selection.isCollapsed)) return false
    const landing = landingPlace(), away = caretOutOfWindow(), drawn = selectionPlaces()
    if (landing && drawn?.[0].block !== landing.block) return true
    if (away && !landing) caretState.lastCaret = away
    return !!away || (!drawn && (!!caretState.lastCaret || caretState.awaitingCaret > 0 || pendingInputs() > 0 || replay.pending))
  }
  /** Chromium reads the selection after compositionstart (input_method_controller.cc SetComposition: DispatchCompositionStartEvent, then InsertTextDuringCompositionWithEvents), so the IME writes where it is put here. */
  function composeInBox(): void {
    const root = host.value!, view = root.getBoundingClientRect(), caret = caretRect()
    const isCaretShown = !!caret && caret.bottom > view.top && caret.top < view.bottom
    caretState.composeBox?.remove()
    caretState.composeBox = hostWindow.document.createElement('div')
    caretState.composeBox.style.cssText = `position:fixed;z-index:1;top:${isCaretShown ? caret.top : view.top}px;left:${isCaretShown ? caret.left : view.left + view.width / 2}px;`
      + 'min-width:1px;min-height:1.5em;white-space:pre;background:Field;color:FieldText'
    root.append(caretState.composeBox)
    caretPlace.value = null
    hostWindow.getSelection()!.collapse(caretState.composeBox, 0)
  }

  function onCompositionStart() {
    const isAway = composesAway()
    const dropped = droppedWord
    const isAgain = dropped?.moves === caretMoves()
    forgetDropped()
    caretState.compositionStart = isAgain ? goOn(dropped!.word) : startComposition()
    caretState.compositionStart.others ??= othersEdits()
    if (isAway) { composeInBox(); return }
    // over two rows the IME would take the page's own parts between them out of the document: it composes at the selection's
    // start, and the model's one edit at the end takes what was selected (VS Code: the IME writes into a text area beside the
    // text, textAreaEditContextInput.ts, never into the lines; its first letter is an ordinary `type` over the model's selection:
    // textAreaEditContext.ts onType -> viewController.type)
    // over cells it would take the letters and paragraphs between the two ends: composed in the later cell, where the model puts it
    if (cells.isOver()) hostWindow.getSelection()!.collapseToEnd()
    else if (isSelectionOverRows()) {
      hostWindow.getSelection()!.collapseToStart()
      // an end outside the text (a footer, the space between pages): composed where the caret was last, as a key is typed there
      if (!caretState.compositionStart.selected && caretState.lastCaret && !selectionPlaces()) {
        const element = elementShowing(caretState.lastCaret)
        if (!element || isKeptOutOfWindow(element, caretState.lastCaret.offset)) { composeInBox(); return }
        placeCaret(element, caretState.lastCaret.offset, caretState.lastCaret.places)
      }
    }
    const at = selectionPlaces(), root = at && samePlace(at[0], at[1]) ? blockElement(at[0].block) : null
    if (root && isOnMarksLine(root, at![0].offset)) moveIntoBreaksRun(root)
    const caret = rangeNow(), within = caret && elementOfNode(caret.startContainer)?.closest(ROOT_SELECTOR)
    if (within) caretState.compositionStart.letGo = heldForWord(within, caret) ?? undefined
    composedRootNow()
    const drawnIn = selectionPlaces()?.[0].block
    if (drawnIn === undefined) return
    caretState.compositionStart.drawnIn = drawnIn
    caretState.compositionStart.row = rowOf(rangeNow()!.startContainer) ?? undefined
    if (!caretState.composedRoot) browserTypesIn(blockElement(drawnIn))
  }
  /** A word that was dropped (droppedWord) is composed on. */
  function goOn(word: ModelComposition): ModelComposition {
    caretState.userActs++
    sendTyping()
    word.composed = word.drawnIn = word.row = undefined
    word.behind = caretMoves()
    return word
  }
  function startComposition(): ModelComposition {
    caretState.userActs++
    // the caret's row lost the page's typing (a relayout drew the copy): not that stale row's offsets
    const typedTo = caretState.virtual ? null : lostTypingCaret()
    const drawn = caretState.virtual ? null : selectionPlaces()
    // Behind an edit, or before the caret an edit left is drawn (an Enter's new row): the drawing's caret is not the model's. The
    // text goes to the model's, as a key typed now does; not known yet, runNow tells it.
    if (!virtualToTake() && (startPending() || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending)) {
      // the user put the caret elsewhere since: where it is drawn, against the text shown there
      const landed = landingPlace(), model = modelRangeFor(caretMoves()) ?? (landed ? [landed, landed] : null)
      const places: [Place, Place] | null = model ? [{ ...model[0] }, { ...model[1] }] : drawn
      if (!model) readFromDrawing({ places })
      // The keys that wait go where the caret is now, not where it is drawn at their turn, behind the word, which the file does not have
      // (VS Code: nativeEditContext.ts _onType, each is in the model before it); the word after them (putWord). Unless an input pressed at this
      // same caret is still made, or puts it back: that one tells where it is; or its row does not show the file's text.
      const range = rangeNow(), isToBeTold = [...waiting].some(({ moves }) => moves === caretMoves())
      const isAsDrawn = !!range && !isToBeTold && !undrawnIn(range.startContainer) && !undrawnIn(range.endContainer)
      if (!model && places && isAsDrawn && !places.some(({ block }) => isBlockHeld(block))) {
        caretState.modelCaret = { ...placeOnly(places[1]), ...(!samePlace(...places) && { from: placeOnly(places[0]) }) }
        caretState.modelCaretMoves = caretMoves()
      }
      return { places, selected: null, behind: caretMoves() }
    }
    // The word goes on the typing's undo step when it goes on that typing
    const before = caretState.lastTyping
    if (before?.kind === 'insert' && drawn && samePlace(drawn[0], drawn[1]) && before.block === drawn[0].block && before.caret === drawn[0].offset)
      caretState.modelTypedTo = { place: placeOnly(drawn[0]), endsWithSpace: before.endsWithSpace }
    sendTyping()
    caretState.modelCaret = null      // the drawing's caret is the caret now
    if (typedTo) return { places: [{ ...typedTo, inModel: true }, { ...typedTo, inModel: true }], selected: null, behind: caretMoves() }
    const places: [Place, Place] | null = caretState.virtual ? null : drawn ?? (caretState.lastCaret ? [{ ...caretState.lastCaret }, { ...caretState.lastCaret }] : null)
    readFromDrawing({ places, selected: caretState.virtual })
    // a caret format at the caret (Bold pressed): the word gets it
    const format = drawn && samePlace(drawn[0], drawn[1]) ? caretFormatAt(drawn[0]) ?? undefined : undefined
    const started: ModelComposition = { places, selected: caretState.virtual, format, behind: caretMoves() }
    caretState.virtual = null
    return started
  }
  /** The word composed in a box is the text's from here: the box goes, and the caret with it (none is drawn till the word's own is). False: there was none. */
  function leaveComposeBox(): boolean {
    const box = caretState.composeBox
    if (!box) return false
    const node = hostWindow.getSelection()?.anchorNode, isIn = !node || box.contains(node)
    caretState.composeBox = null
    box.remove()
    if (isIn) caretAway()
    return true
  }
  /**
   * The root composed in was drawn again, moved or taken out by our code (rootReplaced): Chromium has dropped the composition
   * and tells nothing. Let go here, where it happens, so nothing after it - a key, a command, a click - finds the block
   * still held. The word comes again, in a composition begun anew or as a plain insertText: the caret goes where it began.
   */
  function compositionDropped(): void {
    const started = caretState.compositionStart
    leaveComposeBox()
    caretState.compositionStart = null
    caretState.composedRoot = null
    if (!started) return
    if (started.drawnIn !== undefined && !isBlockHeld(started.drawnIn)) fastDocument.refetchBlocks([started.drawnIn])
    // a save has put a part of it in, or is about to: that stays, the caret after it (droppedWord)
    if (started.isPut && caretMoves() === started.behind) {
      waiting.add(started)
      run(async () => {
        await settleWord(started)
        return isSavedWord(started) && !isLostRange(started) ? { ...started.places[1] } : null
      }, true, { places: null, keepsDropped: true })
      droppedWord = { word: started, moves: caretMoves() }
      caretState.keyLetter = null
      return
    }
    // the user put the caret elsewhere, or an edit still running leaves its caret (runNow)
    if (caretMoves() !== started.behind || pendingInputs() > 0 || isLostRange(started)) return
    const { places, selected } = started
    // the text it was composed over went with its first letter
    if (started.composed !== undefined && (selected || (places && !samePlace(places[0], places[1])))) {
      run(async () => {
        const range = selected ? await rangeOf(selected) : places
        return range && replace(range[0], range[1], '', { ofSelection: true })
      }, false, started)
    } else if (places) caretAfterDrawnEdit({ ...places[0], inModel: true })
  }
  function onCompositionEnd(event: CompositionEvent) {
    const started = caretState.compositionStart
    started?.letGo?.()
    // begun in a row whose paragraph was not drawn yet: the word is in no paragraph, and no drawing of one takes it away
    const drawnAt = caretState.composedRoot ? null : rangeNow()?.startContainer
    if (drawnAt?.nodeType === Node.TEXT_NODE && host.value?.contains(drawnAt) && !elementOfNode(drawnAt)?.closest(ROOT_SELECTOR)) (drawnAt as Text).remove()
    caretState.compositionStart = null
    caretState.composedRoot = null
    const wasAway = leaveComposeBox()
    const text = event.data ?? ''
    if (!started) { endedUnknown(text); return }
    wordEnded(started, text, wasAway)
  }

  return { droppedWord: () => droppedWord, forgetDropped, holdWord, composedRootNow, onCompositionStart, goOn, compositionDropped, onCompositionEnd, takeComposed }
}
