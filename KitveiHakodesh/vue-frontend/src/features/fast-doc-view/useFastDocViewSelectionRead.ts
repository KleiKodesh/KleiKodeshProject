/** The page's selection read whenever it changes: whose it is (the user's, the editor's, or what the browser made of a row drawn again), and the caret and the selection kept when their drawing goes. */
import type { Place } from './fastDocViewCaretState'
import { useEventListener } from '@vueuse/core'
import { rowTextRoot, BLOCK_ROW } from './fastDocViewEditableParts'
import { placeCaret as putCaret, domText } from '@/features/notebooks/notebookDomText'
import { samePlace, isTextKind, inOrder } from './fastDocViewPlaces'
import { isEditRefused } from '@/webview-host/notebooksApi'
import { elementOfNode } from './fastDocViewEditorParts'
import { watch } from 'vue'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewSelectionReadFunctions {
  placeCaret: (root: HTMLElement, offset: number, places?: number) => number
  selectionRests: () => void
  isInText: (node: Node) => boolean
  isInputWaiting: () => boolean
  noteUntoldMove: () => void
  readUntoldSelection: () => void
}

export function useFastDocViewSelectionRead({
  session, fastDocument, host, hostWindow, caretState, kindAt, count, blockElement, elementShowing, placeOf, seenRange, selectionPlaces, isNothing, previousParagraph,
  pendingInputs, replay, landingPlace, caretPlace, selectionMade, textRange, cells, commandRange, caretOffTableSide, caretBeforeMark, caretOutOfBodyMarkup, caretOutOfLabel, notRenumbered,
  rowOf, lostTypingCaret, caretMoves, usersSelection, virtualShown, virtualEnds, hasVirtualFallen, keepVirtual, selectPlaces, drawnSelection, userMovedCaret,
  isSelectedBackward, rangeNow, selectFromUndrawn, dropCaretFormatAwayFrom,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'count' | 'blockElement' | 'elementShowing' | 'placeOf' | 'seenRange' | 'selectionPlaces' |
  'isNothing' | 'previousParagraph' | 'pendingInputs' | 'replay' | 'landingPlace' | 'caretPlace' | 'selectionMade' | 'textRange' | 'cells' | 'commandRange' |
  'caretOffTableSide' | 'caretBeforeMark' | 'caretOutOfBodyMarkup' | 'caretOutOfLabel' | 'notRenumbered' | 'rowOf' | 'lostTypingCaret' | 'caretMoves' | 'usersSelection' | 'virtualShown' |
  'virtualEnds' | 'hasVirtualFallen' | 'keepVirtual' | 'selectPlaces' | 'drawnSelection' | 'userMovedCaret' | 'isSelectedBackward' | 'rangeNow' | 'selectFromUndrawn' |
  'dropCaretFormatAwayFrom'>) {
  /**
   * The blocks the selection ends in, read when the cache does not hold them: the pages draw from their own, so a block on the screen
   * may have left it (the background layout read on through the document) - then nothing here knew what the caret stands in.
   */
  function readSelectionEnds([start, end]: [Place, Place]): void {
    for (const block of new Set([start.block, end.block])) if (block < count() && kindAt(block) === undefined)
      void fastDocument.readBlocks(block, 1).catch((error) => console.warn('[FastDocView] reading the block of the caret failed', error))
  }

  // The selection's place is read once for each change and handed to all it concerns (VS Code cursor.ts
  // _emitStateChangedIfNecessary: one state, one event; LibreOffice crsrsh.cxx UpdateCursor: one call of m_aChgLnk).
  useEventListener(hostWindow.document, 'selectionchange', readSelection)
  /** In a row's text (an empty paragraph too), where the browser puts an end the user selects. One whose drawing went is in the text's root itself, or outside the rows. */
  function isInText(node: Node): boolean {
    const row = rowOf(node), root = row && rowTextRoot(row)
    return !!root && node !== root && root.contains(node) && !!host.value?.contains(row)
  }
  /**
   * A row or page is about to be drawn again: what the user selected in it and the browser has not told of (selectionchange, a task of its own) is read while its drawing is there;
   * after it the DOM has the row's start in place of it, and a drag goes on from there. VS Code: a press and each move of the mouse are the cursor's in the event itself (mouseHandler.ts
   * MouseDownOperation.start, _onMouseDownThenMove -> viewController.ts dispatchMouse), and drawing a line again changes nothing of them.
   */
  function readUntoldSelection(): void {
    if (!(caretState.isUsersSelection || caretState.dragPointer) || caretState.compositionStart) return      // (a drag goes on also while what it had selected is put back)
    const now = rangeNow(), was = caretState.toldSelection, root = host.value
    if (!now || !root) return
    if (was && now.startContainer === was.startContainer && now.startOffset === was.startOffset && now.endContainer === was.endContainer && now.endOffset === was.endOffset) {
      if (caretState.keptSelection) caretState.keptSelection.dragMoves = caretState.dragMoves      // (moved, and nothing else selected by it)
      return
    }
    // (what a row drawn again a moment ago left in place of it is not in the text, isInText. The mouse moved since: its own end alone, dragMoved)
    const isMoved = caretState.dragPointer && caretState.keptSelection && caretState.keptSelection.dragMoves !== caretState.dragMoves
    if ((isMoved ? [hostWindow.getSelection()!.focusNode!] : [now.startContainer, now.endContainer]).every(isInText)) readSelection()
  }
  /** The DOM selection as an input that waits, or the editor itself, left it (`range` null: there was none in the text, as in a file just opened); `isFocused`: the text had the focus then. */
  let restingSelection: { range: StaticRange | null; moves: number; isFocused: boolean } | null = null
  /** Called wherever the editor puts the selection, and where the browser moves the caret with what it draws. */
  function selectionRests(): void {
    if (caretState.isCaretGone && rangeNow()) caretState.isCaretPut = true
    const selected = isInputWaiting() ? rangeNow() : null, range = selected && host.value?.contains(selected.startContainer) ? selected : null
    restingSelection = isInputWaiting() ? { range: range && new StaticRange(range), moves: caretMoves(), isFocused: hostWindow.document.activeElement === host.value } : null
  }
  const isInputWaiting = () => pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending
  function placeCaret(root: HTMLElement, offset: number, places?: number): number {
    const seen = putCaret(root, offset, places)
    selectionRests()
    return seen
  }
  /**
   * While inputs wait: something else is selected than they left, and no press or key said so (the handles of a touch screen, a screen reader): the user's own move, as one of those (isMovedUntold:
   * the same with nothing waiting). What the browser made of a row drawn again is none: the place it was at is not in the text any more.
   */
  function noteUntoldMove(): void {
    if (restingSelection?.moves !== caretMoves() || !isInputWaiting() || replay.typingNow || caretState.dragPointer || caretState.compositionStart || caretState.virtual) return
    const { range: was, isFocused } = restingSelection, now = rangeNow()
    if (!now) return
    if (!was) {      // (a caret where the focus came to the text is the browser's own)
      if ((now.collapsed && !isFocused) || ![now.startContainer, now.endContainer].every(isInText)) return
      userMovedCaret()
      selectionRests()
      return
    }
    if ((now.startContainer === was.startContainer && now.startOffset === was.startOffset && now.endContainer === was.endContainer && now.endOffset === was.endOffset)) return
    if (![was.startContainer, was.endContainer, now.startContainer, now.endContainer].every(isInText)) return
    const start = placeOf(was.startContainer, was.startOffset), end = placeOf(was.endContainer, was.endOffset)
    const from = placeOf(now.startContainer, now.startOffset), to = placeOf(now.endContainer, now.endOffset)
    if (start && end && from && to && samePlace(start, from) && samePlace(end, to)) { selectionRests(); return }      // (put in another copy of its paragraph: useFastDocViewPagedEditing.ts showCaret)
    userMovedCaret(start && end && [start, end])
    selectionRests()
  }
  /**
   * The same behind typing the page drew, nothing waiting: what is selected is not where the last key left the caret (`typedCaret`), in a row that shows that key. Else the next drawing of the
   * row would put the caret back there (keepCaret). VS Code: a selection its text area reports that is not the one it set (textAreaEditContextInput.ts _installSelectionChangeListener).
   */
  function noteMoveFromTyping(): void {
    const at = caretState.typedCaret
    if (!at || isInputWaiting() || caretState.dragPointer || caretState.compositionStart || caretState.virtual || notRenumbered().length > 0 || lostTypingCaret()) return
    const now = rangeNow()
    if (!now || ![now.startContainer, now.endContainer].every(isInText)) return
    const place = placeOf(now.startContainer, now.startOffset)
    if (place && (!now.collapsed || place.block !== at.block || place.offset !== at.offset)) userMovedCaret()
  }
  function readSelection(): void {
    if (caretState.isCaretGone && !caretState.isCaretPut) {
      const at = selectionPlaces()
      if (at && at[0].block === 0 && at[0].offset === 0 && samePlace(...at)) {
        hostWindow.getSelection()!.removeAllRanges()
        return
      }
    }
    noteUntoldMove()
    noteMoveFromTyping()
    const isFallen = !!caretState.virtual && !virtualShown() && hasVirtualFallen(caretState.virtual)
    if (isFallen && hostWindow.document.activeElement === host.value) {
      keepVirtual(caretState.virtual!)
      return      // (this runs again for what is shown now)
    }
    if (caretOutOfLabel() || caretOffTableSide() || caretBeforeMark()) return       // the selection moved: this runs again for the new place
    if (isMovedUntold()) {
      caretState.isUsersSelection = true
      selectionMade.value = null
    }
    // dragged on after what it had selected was put back: the user's again, and what an input before it left at this press is over (another may still wait)
    if (caretState.dragPointer && !caretState.isUsersSelection && !caretState.keptSelection && caretState.awaitingCaret === 0 && caretState.movesAtLanding !== null && caretState.dragMoves !== caretState.movesAtLanding) {
      caretState.isUsersSelection = true
      selectionMade.value = null
      if (caretState.modelCaretMoves === caretMoves()) caretState.modelCaret = null
    }
    if (cells.keepEnds()) { selectionRests(); return }      // (its end put where it may stand: this runs again for it)
    const followed = usersSelection(), places = followed ?? selectionPlaces(false)
    caretState.toldSelection = seenRange() && new StaticRange(seenRange()!)
    // a click or an arrow into the section mark: the caret goes to the text before it (this runs again for the new place)
    if (places && hostWindow.getSelection()?.isCollapsed && caretOutOfBodyMarkup(places[0])) return
    dropCaretFormatAwayFrom(places)
    // the selection moved while no input waits and no caret is landing: the user's (Ctrl+A, a find landing, a note jump,
    // a touch) - the next key goes there, not where the last queued edit left the model's caret
    if (pendingInputs() === 0 && caretState.awaitingCaret === 0 && !replay.pending) caretState.modelCaret = null
    if (caretState.virtual && caretState.virtual !== caretState.keptVirtual && !isFallen && !virtualShown()) caretState.virtual = null
    if (places) caretState.isCaretGone = false
    if (!landingPlace()) {
      caretPlace.value = places && isNothing(...places) ? places[0] : null
      // the user's own, in rows that show the file: kept as the editor's is when they are drawn again, till it is put elsewhere
      if (caretState.isUsersSelection && places) selectionMade.value = followed || caretPlace.value || caretState.virtual ? null : isSelectedBackward() ? [places[1], places[0]] : places
      if (caretPlace.value) caretState.lastCaret = caretPlace.value
    }
    // (the selection gone to a field of the ribbon leaves it as it was)
    if (places) {
      const range = commandRange(places)
      textRange.value = range
      readSelectionEnds(range)
      cells.draw()
    }
    if (places) knowTextsAhead(places)
  }
  /**
   * The texts the next key needs, fetched ahead so that the page draws it at once: the caret's paragraph, the one Backspace or Delete joins it with, or both ends of a
   * selection. VS Code's model holds every line (cursorMoveOperations.ts leftPosition, which a delete at a line's start goes by, asks it for the line before).
   */
  function knowTextsAhead([start, end]: [Place, Place]): void {
    // only of a fresh block: a stale drawing's kind (a whole redraw under way) may name a block that is no paragraph
    // now, which the service refuses. Best effort (the first key reads it anyway): a failure is a warning
    const know = async (block: number, isText: (kind: string | undefined) => boolean): Promise<string | undefined> => {
      if (block < 0 || block >= count() || !isText(kindAt(block)) || !fastDocument.isBlockFresh(block)) return
      try { return session.knownText(block) ?? await session.paragraphText(block) } catch (error) {
        if (!isEditRefused(error)) console.warn('[FastDocView] reading a paragraph of the selection ahead failed', error)
      }
    }
    const isParagraph = (kind: string | undefined) => kind === 'paragraph'
    if (start.block !== end.block) {
      void know(start.block, isParagraph)
      void know(end.block, isParagraph)
      return
    }
    if (start.offset === 0 && end.offset === 0) void know(previousParagraph(start.block), isParagraph)
    const moves = caretMoves()
    void know(start.block, isTextKind).then((text) => {
      if (text === undefined || end.offset !== text.length || caretMoves() !== moves || !samePlace(start, end)) return
      let next = end.block + 1
      while (kindAt(next) === 'other') next++
      void know(next, isParagraph)
    })
  }
  /**
   * The editor's own selection is still drawn, and something else is selected: the user moved it with nothing said before (the handles of a touch screen, a screen reader; a press and a key
   * say so, userMovedCaret). An end whose drawing is gone (its row drawn again, the other view) and that stands in what held it was left there by the browser: no move, it is selected
   * again (keepCaret). Anywhere else the user put it. VS Code takes a selection its text area reports, when no
   * mouse or key made it (a Braille display), as the cursor's own too: textAreaEditContextInput.ts _installSelectionChangeListener (Chrome; not while composing, nor
   * within 100 ms of its own change), textAreaEditContext.ts onSelectionChangeRequest -> viewController.setSelection.
   */
  function isMovedUntold(): boolean {
    const root = host.value, was = drawnSelection()
    const made = selectionMade.value
    if (!made || caretState.isUsersSelection || !root || !was || caretState.compositionStart || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending) return false
    const now = rangeNow()
    const isInRow = (node: Node) => root.contains(node) && !!elementOfNode(node)?.closest(BLOCK_ROW)
    if (!now || !isInRow(now.startContainer) || !isInRow(now.endContainer)) return false
    // the same place in another drawing of its block is no move (a block cut between two pages is drawn on both, useFastDocViewPagedEditing.ts showCaret)
    const isSameText = (node: Node, offset: number, nowNode: Node, nowOffset: number) => {
      const from = placeOf(node, offset), to = placeOf(nowNode, nowOffset)
      return !!from && !!to && samePlace(from, to)
    }
    const [start, end] = inOrder(...made)
    const isMoved = (own: Place, node: Node, offset: number, nowNode: Node, nowOffset: number) => {
      if (isInRow(node)) return (node !== nowNode || offset !== nowOffset) && !isSameText(node, offset, nowNode, nowOffset)
      if (node === root) return true      // (its own row was not drawn, and it stands in one now)
      const at = was.inside.includes(nowNode) ? null : placeOf(nowNode, nowOffset)
      return !!at && !samePlace(own, at)
    }
    const { startContainer, startOffset, endContainer, endOffset } = was.range
    return isMoved(start, startContainer, startOffset, now.startContainer, now.startOffset) || isMoved(end, endContainer, endOffset, now.endContainer, now.endOffset)
  }
  const keptPlace = () => landingPlace() ?? caretPlace.value ?? selectionMade.value?.[1] ?? null
  const blockOf = (place: Place | null | undefined) => place && fastDocument.blockAt(place.block)
  watch([() => blockOf(keptPlace()), () => blockOf(selectionMade.value?.[0]), ...[0, 1].map((end) => () => blockOf(virtualEnds.value[end]))], () => keepCaret(keptPlace()), { flush: 'post' })
  /** The caret put back at `place` when its drawing went away (its row or page drawn again) while the host has the focus. */
  function keepCaret(place: Place | null): void {
    const root = host.value
    if (!root || hostWindow.document.activeElement !== root) return
    if (caretState.composeBox) return      // (the IME's caret: taken out of the box, Chromium ends the composition and tells nothing; tried in Chrome, 2026-12-25)
    if (isMovedUntold()) { readSelection(); return }      // (its selectionchange, a task of its own, is still to come: a row drawn again before it would take what the user selected)
    if (selectionMade.value && !caretState.compositionStart) { keepSelectionMade(...selectionMade.value); return }
    if (caretState.dragPointer && caretState.keptSelection?.moves === caretMoves()) return      // (what is dragged is put back soon; a caret here meanwhile would read as the mouse's, dragMoved)
    if (caretState.virtual) { keepVirtual(caretState.virtual); return }
    if (!place) return
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const anchorElement = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
    if (anchor && root.contains(anchor) && anchor.isConnected && anchorElement?.closest(BLOCK_ROW)) return
    // the editor's own typing wins: its caret (typedCaret, set as each key is typed) over a place read from the selection
    // before the row was drawn again, which may lag the last key (VS Code: the cursor is the model's, not the DOM's)
    const at = caretState.typedCaret && caretState.typedCaret.block === place.block && !caretState.compositionStart ? caretState.typedCaret : place
    const element = blockElement(at.block)
    if (element) placeCaret(element, Math.min(at.offset, domText(element).length), at.places)
  }

  /** The editor's own selection selected again when the drawing does not show it. Its end scrolled away: not till it is drawn. */
  function keepSelectionMade(start: Place, end: Place): void {
    const shown = caretState.virtual ? null : selectionPlaces(false)
    // (one put back backward stands from its end)
    const isShown = caretState.virtual ? virtualShown() : !!shown && [[start, end], [end, start]].some(([from, to]) => samePlace(shown[0], from!) && samePlace(shown[1], to!))
    if (isShown || caretState.dragPointer || !elementShowing(end)) return
    const isUsers = caretState.isUsersSelection
    if (selectPlaces(start, end)) { caretState.isUsersSelection = isUsers; return }
    // keys on their way take the model's selection, which a selection made now would drop (selectVirtual)
    if (pendingInputs() === 0 && caretState.awaitingCaret === 0 && start.block !== end.block) selectFromUndrawn(start, end)
  }

  return { isInText, readUntoldSelection, selectionRests, isInputWaiting, placeCaret, noteUntoldMove, keptPlace, keepCaret }
}
