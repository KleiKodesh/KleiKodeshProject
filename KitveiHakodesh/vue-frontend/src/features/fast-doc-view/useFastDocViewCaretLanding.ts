/** The caret put where an edit leaves it once its row is drawn, and its line brought into view, unless the reader has scrolled on since. */
import type { Place } from './fastDocViewCaretState'
import { placeOnly } from './fastDocViewPlaces'
import type { WaitingRange } from './fastDocViewEditorParts'
import { nextTick } from 'vue'
import { domText } from '@/features/notebooks/notebookDomText'
import { caretBox, drawnCaretBox } from './fastDocViewCaretLines'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCaretLandingFunctions {
  viewSent: () => number
  bringIn: (index: number, offset?: number) => void
  revealCaretLine: () => void
  shownCaretBox: (node: Node, offset: number) => DOMRect | null
  placeCaretWhenDrawn: (place: Place, text?: string, fromText?: string, sent?: number) => Promise<boolean>
  caretSoon: (place: Place, sent?: number) => void
  landingPlace: () => Place | null
  caretRect: () => DOMRect | null
}

export function useFastDocViewCaretLanding({
  options, host, hostWindow, caretState, framesReleased, isDrawingStopped, nextFrame, blockElement, elementShowing, placeOf, leaveCaretUndrawn, isKeptOutOfWindow,
  caretOutOfWindow, drawnOffset, waiting, replay, caretPlace, selectionMade, forgetKept, caretChanges, caretMoves, pendingInputs, selectPlaces, readUntoldSelection,
  selectionRests, placeCaret, isBlockHeld, selectFromUndrawn,
}: Pick<EditorFunctions,
  'options' | 'host' | 'hostWindow' | 'caretState' | 'framesReleased' | 'isDrawingStopped' | 'nextFrame' | 'blockElement' | 'elementShowing' | 'placeOf' |
  'leaveCaretUndrawn' | 'isKeptOutOfWindow' | 'caretOutOfWindow' | 'drawnOffset' | 'waiting' | 'replay' | 'caretPlace' | 'selectionMade' | 'forgetKept' | 'caretChanges' |
  'caretMoves' | 'pendingInputs' | 'selectPlaces' | 'readUntoldSelection' | 'selectionRests' | 'placeCaret' | 'isBlockHeld' | 'selectFromUndrawn'>) {
  let scrolledAway = 0
  const viewSent = () => (options.viewSent?.() ?? 0) + scrolledAway

  /**
   * The reader scrolled (the bar, touch, the middle button, keys). While an edit's caret or its page (bringIn) is on its way, a scroll that leaves the
   * caret off the screen stands, as a jump does. One that leaves it on the screen can be the browser's own, showing the letter typed.
   */
  function readerMoved(): void {
    if (pendingInputs() === 0 && caretState.awaitingCaret === 0 && !replay.pending && bringsRunning === 0) return
    if (caretOutOfWindow()) { scrolledAway++; return }
    const rect = caretRect(), view = host.value?.getBoundingClientRect()
    if (!rect || !view || rect.bottom <= view.top || rect.top >= view.bottom) scrolledAway++
  }

  /**
   * Puts the caret at `place` once its row is drawn (a new row mounts a frame later; with `text`, once it shows the
   * file's text), bringing it into view - unless the view was sent elsewhere since the key (`sent`: viewSent then). VS Code reveals
   * the cursor in the edit's own turn (cursor.ts CursorsController._executeEdit, revealAll), so a jump or a wheel after it stands.
   * Counted from the call on: keys typed meanwhile wait for it.
   */
  function placeCaretWhenDrawn(place: Place, text?: string, fromText?: string, sent = viewSent()): Promise<boolean> {
    caretState.awaitingCaret++
    selectionMade.value = null
    caretState.isUsersSelection = false
    // where the typing left it is not where it is now; in that same paragraph its row may still be drawn without the typing (lostTypingCaret)
    caretState.typedCaret = caretState.typedCaret?.block === place.block ? placeOnly(place) : null
    caretState.lastCaret = placeOnly(place)      // keys flushed while it lands are typed here
    const changes = caretChanges()
    const landing = landingCaret = { place, moves: caretMoves() }
    const waited: WaitingRange = { places: [place.from ?? place, place], isLoose: true }
    waiting.add(waited)      // its paragraph's number moves with what other views do meanwhile
    selectionRests()
    return (async () => {
      try {
        await nextTick()        // the edit drawn first (a row's new HTML would take a caret placed before it)
        for (let tries = 0; tries < 60; tries++) {
          // the pages behind the edit: the caret goes in as their layout ends, in the key's own turn when their blocks are here (VS Code moves
          // the cursor in the edit's own call, cursor.ts CursorsController._executeEdit), so the next key does not wait in line behind a frame
          const renumbered = isDrawingStopped() ? null : options.renumbered?.(place.block)
          if (renumbered) await Promise.race([renumbered, framesReleased()])
          // an IME composes: the caret is the browser's until it ends (`place` is the model's caret, runNow). A row held behind an
          // edit (a word composed, not in the file yet) will not show that edit's `text`: the word's own edit places the caret
          if (caretState.compositionStart || (text !== undefined && isBlockHeld(place.block))) return false
          if (caretState.dragPointer && landing.moves === caretMoves()) readUntoldSelection()      // (dragged on just now: this place is given up for where the mouse is, letSelectionBe)
          if (place.isLost) return false
          if (landingCaret !== landing) return false      // a later one is on its way (a save typed the keys that waited for this one)
          if (caretMoves() !== landing.moves) return false      // the user put it elsewhere meanwhile
          // another view changed its paragraph: `text` is not coming, and the caret is placed anew (keepCaretBehind)
          if (text !== undefined && changes !== caretChanges()) return false
          const element = elementShowing(place)
          const offset = element && drawnOffset(place, element, text, tries)
          // the selection's other end; not known any more (another view's edit): a bare caret
          const from = place.from?.isLost ? undefined : place.from
          const isOneBlock = from?.block === place.block, fromElement = from && (isOneBlock ? element : elementShowing(from))
          const fromOffset = from && fromElement ? drawnOffset(from, fromElement, isOneBlock ? text : fromText, tries) : from?.offset ?? 0
          const isShown = !!element && !isKeptOutOfWindow(element, place.offset)
          // (its caret in a row of a page not drawn yet: that page first; a drawing put back waits for none)
          if (element && offset !== null && fromOffset !== null && from && (isShown || place.isKept)) {
            const start: Place = { block: from.block, offset: fromOffset, places: from.places, ...((from.isCell ?? place.isCell) && { isCell: true }) }, end: Place = { block: place.block, offset, places: place.places }
            if (!selectPlaces(start, end)) {
              const model = caretState.modelCaret
              selectFromUndrawn(start, end)
              caretState.modelCaret = model      // the keys that wait replace this same selection
            }
            // its rows may be drawn again yet: a format taken back changes no text to wait for
            caretPlace.value = null
            selectionMade.value = [start, end]
            caretState.movesAtLanding = caretState.dragMoves
            caretState.isAwayAtFocus = false
            if (viewSent() === sent && !place.isKept) revealCaretLine()
            return true
          }
          // put back in a row the reader scrolled away from: it comes with the next key (onBeforeInput)
          if (element && !isShown && offset !== null && place.isKept) { leaveCaretUndrawn(place); return false }
          // (the row the selection was begun in shows its text later: one more frame, not a bare caret; gone from the window meanwhile, it is selected without it, above)
          if (isShown && offset !== null && fromOffset !== null) {
            const places = placeCaret(element, offset, place.places)
            caretState.movesAtLanding = caretState.dragMoves
            // told at once, not by the selectionchange (a task of its own): a page drawn again before that puts it back here (keepCaret)
            caretPlace.value = caretState.lastCaret = { block: place.block, offset, ...(places && { places }) }
            caretState.isAwayAtFocus = false
            if (viewSent() === sent && !place.isKept) revealCaretLine()
            return true
          }
          const isSentElsewhere = viewSent() !== sent
          // a key typed after the view went elsewhere: it waits for no row that is not there, it brings its own caret back (typeReplayed)
          if (isSentElsewhere && !isShown && replay.pending) { leaveCaretUndrawn(place); return false }
          if (tries === 0 && !isSentElsewhere && !place.isKept) bringIn(place.block, place.offset)
          await nextFrame()
        }
        const element = blockElement(place.block)
        if (viewSent() !== sent && (!element || isKeptOutOfWindow(element, place.offset))) { leaveCaretUndrawn(place); return false }
        console.warn('[FastDocView] the caret was not placed: its row was not drawn within 60 frames', {
          place, expectedText: text, mounted: !!element, shownText: element ? domText(element) : undefined })
        return false
      } finally {
        waiting.delete(waited)
        caretState.awaitingCaret--
        if (landingCaret === landing) landingCaret = null
        forgetKept()
      }
    })()
  }

  /**
   * Where the caret of the last edit is going (placeCaretWhenDrawn), and the user's moves counted then. Until it is there the drawn caret is the one from before
   * the edit, and no place is read from it (VS Code: the cursor is the model's, set in the edit's own call, cursor.ts CursorsController._executeEdit; the view
   * only draws it): a page drawn again meanwhile gave the old place back, and the next Enter split the paragraph before the caret's.
   */
  let landingCaret: { place: Place; moves: number } | null = null
  const landingPlace = () => landingCaret && landingCaret.moves === caretMoves() && !landingCaret.place.isLost ? landingCaret.place : null

  /** The caret's box: at a page's last line, a wrapped line's end is there and not at the next line's start, hidden. */
  const shownCaretBox = (node: Node, offset: number) => options.isShownAt?.(node, offset) === false ? caretBox(node, offset) : drawnCaretBox(node, offset)

  /** The box of the drawn caret in the text, the selection's moving end (VS Code cursor.ts revealAll: the view position, the active end); null: none drawn (or on a row another page shows). */
  function caretRect(): DOMRect | null {
    const selection = hostWindow.getSelection()
    const node = selection?.focusNode
    if (!selection?.rangeCount || !node || !host.value?.contains(node)) return null
    // an empty paragraph's (cell's) caret has no box of its own: its paragraph's
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    const rect = shownCaretBox(node, selection.focusOffset) ?? element?.closest('p, h1, h2, h3, h4, h5, h6')?.getBoundingClientRect()
    return !rect || (rect.width === 0 && rect.height === 0) ? null : rect
  }

  /**
   * The caret's own line brought into view when it is not: its row or page may be shown without it (a page or a table taller than the
   * window, a step to another page). LibreOffice: crsrsh.cxx SwCursorShell::UpdateCursor -> MakeSelVisible makes the cursor's own rectangle visible (MakeVisible(m_aCharRect)).
   */
  function revealCaretLine(): void {
    caretUndrawn = null
    const root = host.value, selection = hostWindow.getSelection(), node = selection?.focusNode
    if (!root || !selection?.rangeCount || !node || !root.contains(node)) return
    // Pages: the line is on a page not drawn now, the caret in what another holds hidden (or does not lay out: no box): that page brought in (caretShown goes on)
    const at = selection.focusOffset
    if (options.isShownAt?.(node, at, true) === false) {
      const place = placeOf(node, at)
      if (place) { caretUndrawn = viewSent(); bringIn(place.block, place.offset) }
      return
    }
    const rect = caretRect()
    if (!rect) return
    lineShownAt = bringsRunning > 0 ? viewSent() : null
    const view = root.getBoundingClientRect()
    if (rect.bottom > view.bottom) root.scrollTop += rect.bottom - view.bottom + 8
    else if (rect.top < view.top) root.scrollTop -= view.top - rect.top + 8
  }

  /** Rows or pages on their way into view (bringIn), and `viewSent` when the caret's line was brought into view meanwhile, or null. */
  let bringsRunning = 0, lineShownAt: number | null = null
  /**
   * revealIndex. The Pages view goes to the page's start and ends there after the page is drawn: a caret's line brought into view meanwhile is
   * looked at again then. (VS Code moves the view once, to the cursor's own line: viewLines.ts _computeScrollTopToRevealRange; ours is not known before its page is drawn.)
   */
  function bringIn(index: number, offset?: number): void {
    const moving = options.revealIndex(index, offset)
    if (!moving) return
    bringsRunning++
    void moving.then(() => {
      bringsRunning--
      if (lineShownAt === null || lineShownAt !== viewSent()) return
      lineShownAt = null
      revealCaretLine()
    })
  }

  /** The caret is to be brought into view once a page shows its line (revealCaretLine): `viewSent` then, or null. */
  let caretUndrawn: number | null = null

  /** placeCaretWhenDrawn, not awaited: a failure logged. */
  function caretSoon(place: Place, sent = viewSent()): void {
    placeCaretWhenDrawn(place, undefined, undefined, sent).catch((error) => console.error('[FastDocView] placing the caret failed', { place, error }))
  }

  return { viewSent, readerMoved, placeCaretWhenDrawn, landingPlace, shownCaretBox, caretRect, revealCaretLine, bringIn, caretUndrawn: () => caretUndrawn, caretSoon }
}
