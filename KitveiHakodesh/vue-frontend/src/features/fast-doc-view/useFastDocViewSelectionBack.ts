/** What was selected put back once an edit over it is drawn, and the focus back to the text from a button or a field of the ribbon; the user's own move meanwhile wins. */
import { onScopeDispose, watch, nextTick } from 'vue'
import type { SentFormat } from './sentFormats'
import { BLOCK_ROW } from './fastDocViewEditableParts'
import type { CapturedSelection, WaitingRange } from './fastDocViewEditorParts'
import type { Place, Edge } from './fastDocViewCaretState'
import { samePlace, sameRange, inOrder } from './fastDocViewPlaces'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewSelectionBackFunctions {
  drawingsOf: (blocks: number[]) => (string | null)[]
  restoreSelection: (target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number | null, sent: number) => Promise<void>
  givesFocusBack: (active: Element) => boolean
  selectTarget: (target: CapturedSelection, range: [Place, Place] | null) => void
  untilDrawn: (sent: SentFormat) => (isChanged: boolean) => void
  putSelectionBack: (target: CapturedSelection, range: [Place, Place], actsBefore: number | null) => void
  keepSelected: (range: readonly [Place, Place]) => void
  focusBackSoon: (target: CapturedSelection) => void
  reselect: (target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number | null, sent: number) => void
  selectFromUndrawn: (from: Place, caret: Place) => void
}

export function useFastDocViewSelectionBack({
  fastDocument, host, hostWindow, caretState, nextFrame, blockElement, selectionPlaces, isOfThisFile, selectVirtual, drawVirtual, selectDocument, viewSent,
  placeCaretWhenDrawn, bringIn, waiting, selectionMade, placeCaret, caretMoves, selectPlaces,
}: Pick<EditorFunctions,
  'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'nextFrame' | 'blockElement' | 'selectionPlaces' | 'isOfThisFile' | 'selectVirtual' | 'drawVirtual' |
  'selectDocument' | 'viewSent' | 'placeCaretWhenDrawn' | 'bringIn' | 'waiting' | 'selectionMade' | 'placeCaret' | 'caretMoves' | 'selectPlaces'>) {
  /** The drawing of the rows `blocks` (to see when an edit's redraw has replaced it). */
  function drawingsOf(blocks: number[]): (string | null)[] {
    return blocks.map((block) => blockElement(block)?.innerHTML ?? null)
  }

  /**
   * `sent` is done once its block is drawn from the file again; `answered`: whether the service changed anything. Told by the row's own
   * redraw (a mutation in it, or the row put in anew or gone); the file's text the same as before draws nothing. `html` is compared as
   * the block's string in memory: another one ends at the first difference, no drawing is read.
   */
  const drawingsAwaited = new Set<() => void>()
  onScopeDispose(() => { for (const stop of [...drawingsAwaited]) stop() })
  function untilDrawn(sent: SentFormat): (isChanged: boolean) => void {
    const htmlNow = () => fastDocument.isBlockFresh(sent.seen()) ? fastDocument.blockAt(sent.seen())?.html : undefined
    const before = fastDocument.blockAt(sent.seen())?.html
    let isAnswered = false, isRowDrawn = false
    const look = () => {
      if (!isAnswered) return
      const html = htmlNow()
      if (blockElement(sent.seen()) && (html === undefined || (html !== before && !isRowDrawn))) return
      stop()
      sent.done()
    }
    const drawings = new hostWindow.MutationObserver((records) => {
      const row = blockElement(sent.seen())?.closest(BLOCK_ROW)
      const html = htmlNow()
      if (row && html !== undefined && html !== before
          && records.some(({ target, addedNodes }) => row.contains(target) || [...addedNodes].some((node) => node.contains(row)))) isRowDrawn = true
      look()
    })
    if (host.value) drawings.observe(host.value, { childList: true, characterData: true, subtree: true })
    const stopWatch = watch(() => fastDocument.blockAt(sent.seen()), look, { flush: 'post' })
    const stop = () => {
      drawings.disconnect()
      stopWatch()
      drawingsAwaited.delete(stop)
    }
    drawingsAwaited.add(stop)
    return (isChanged) => {
      isAnswered = true
      if (isChanged) { look(); return }
      stop()
      sent.done()
    }
  }

  /**
   * After a format / style edit: the focus back in the text and the selection back over the same places, once the
   * edit's rows are drawn anew (`before`: their drawing before it; null when nothing was changed, as a refusal).
   * A virtual selection (select all) is drawn again from its ends.
   */
  async function restoreSelection(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number | null, sent: number): Promise<void> {
    if (!isOfThisFile(target)) return      // other text is there now
    // Keys are not held while the redraw is awaited (a format that changes nothing would hold them for nothing): a key
    // or a click since the format was asked for (`actsBefore`: userActs then) is the user's own move, and the selection is
    // then left as they made it - never put back over a key typed while the edit ran.
    await nextTick()
    // (another view's edits move it while the frames are waited for)
    const waited: WaitingRange = { places: range, isLoose: true }
    waiting.add(waited)
    try {
      // a virtual selection (select all, Ctrl+Shift+Home / End): no jump to its ends, only its mounted ends awaited
      const ends = target.selected ? [0, 1].filter((end) => blockElement(range[end]!.block)) : [0, 1]
      for (let tries = 0; before && ends.length && tries < 60 && caretState.userActs === actsBefore && host.value?.isConnected; tries++) {
        const now = drawingsOf(ends.map((end) => range[end]!.block))
        if (now.every((html) => html !== null) && now.some((html, index) => html !== before[ends[index]!])) break
        if (tries === 0 && !target.selected && viewSent() === sent) bringIn(range[0].block, range[0].offset)
        await nextFrame()
      }
    } finally { waiting.delete(waited) }
    if (!range.some(({ isLost }) => isLost)) putSelectionBack(target, range, actsBefore)
  }

  /** The focus and the selection over `range` again, in the rows as they are drawn now: not over a move of the user's own since (`actsBefore`). */
  function putSelectionBack(target: CapturedSelection, range: [Place, Place], actsBefore: number | null): void {
    // the document closed meanwhile: the selection is someone else's
    if (caretState.userActs !== actsBefore || !host.value?.isConnected) return
    // another control took the focus meanwhile (an input): it keeps it
    const active = hostWindow.document.activeElement
    if (active && !host.value?.contains(active) && !givesFocusBack(active)) return
    host.value?.focus({ preventScroll: true })
    selectTarget(target, range)
    keepSelected(range)
    // a triple click's end already taken back (commandRange): not once more by the next command
    if (range !== target.places) caretState.isParagraphClicked = false
  }

  /** What a format was made on is selected still, and is the editor's from here (selectionMade): another view's edits move it, and it is selected again as its row is drawn. */
  function keepSelected(range: readonly [Place, Place]): void {
    const shown = caretState.virtual ? null : selectionPlaces(false)
    if (!shown || samePlace(...range) || !sameRange(shown, range)) return
    const [start, end] = range
    selectionMade.value = start.isPoint ? [{ ...end }, { ...start }] : [{ ...start }, { ...end }]      // (its moving end last, as selectTarget drew it)
  }

  /** The focus goes back to the text from here after a format edit: the format bar and the ribbon (their fields, keyboard use), or nothing focused. */
  function givesFocusBack(active: Element): boolean {
    return active === hostWindow.document.body || !!active.closest('.fast-doc-view-format-bar, .fdv-ribbon')
  }

  /** Selects what a format edit acted on (`range`: its places, null: not known yet), a virtual selection drawn again from its ends. */
  function selectTarget(target: CapturedSelection, range: [Place, Place] | null): void {
    if (range) caretState.lastCaret = range[1]
    if (target.selected) {
      const { start, end } = target.selected
      if (start === 'documentStart' && end === 'documentEnd') {
        selectDocument()
        return
      }
      // Ctrl+Shift+Home / End: drawn again from its anchor to the host's edge, as extendToDocumentEdge draws it
      const anchor = start === 'documentStart' ? end : start
      const toEnd = end === 'documentEnd'
      if (anchor === 'documentStart' || anchor === 'documentEnd' || !blockElement(anchor.block)) return
      selectVirtual(start, end, (selection, root) => {
        placeCaret(blockElement(anchor.block)!, anchor.offset, anchor.places)
        selection.extend(root, toEnd ? root.childNodes.length : 0)
      }, target.selected.opens, target.selected.isBackward)      // chosen when it was: put back over a file opened again, an edit over it is refused still
      return
    }
    if (range && !(range[0].isPoint ? selectPlaces(range[1], range[0]) : selectPlaces(range[0], range[1])))
      console.warn('[FastDocView] the selection was not put back after formatting: its rows are not drawn', range)
  }

  /**
   * A format applied from a ribbon field or a dialog: the focus and the selection go back to the text at once, not when
   * the edit is drawn - a key typed right after goes to the text however slow the edit is, never into the field. Only with
   * the selection's rows drawn: else restoreSelection brings them into view first.
   */
  function focusBackToText(target: CapturedSelection): void {
    const root = host.value
    const active = hostWindow.document.activeElement
    if (!root || !active || root.contains(active) || !givesFocusBack(active)) return
    const ends: Edge[] = target.places ?? (target.selected ? [target.selected.start, target.selected.end] : [])
    if (ends.length === 0 || !ends.every((edge) => typeof edge === 'string' || blockElement(edge.block))) return
    root.focus({ preventScroll: true })
    if (isOfThisFile(target)) selectTarget(target, target.places)
  }
  /** focusBackToText now (a ribbon field), and once the page is drawn again (a dialog that closes with this action). */
  function focusBackSoon(target: CapturedSelection): void {
    focusBackToText(target)
    const acts = caretState.userActs
    void nextTick(() => { if (caretState.userActs === acts) focusBackToText(target) })
  }

  /**
   * A captured selection put back whole (a note dialog closed): select all as select all; a virtual one from its ends;
   * a range with an end row not drawn as a virtual selection over its places (the DOM shows the drawn part), as
   * Ctrl+Shift+Home / End draws one - the keys and the clipboard then act on all of it.
   */
  async function selectionBack(target: CapturedSelection): Promise<void> {
    if (target.selected) {
      const selected = target.selected
      if (selected.start === 'documentStart' && selected.end === 'documentEnd') { selectDocument(); return }
      selectVirtual(selected.start, selected.end, (selection, root) => drawVirtual(selected, selection, root), selected.opens, selected.isBackward)
      return
    }
    const places = target.places
    if (!places) return
    const [from, caret] = places[0].isPoint ? [places[1], places[0]] : places, moves = caretMoves()      // (selected backward: from its end again)
    await placeCaretWhenDrawn(caret)
    if (caretMoves() !== moves) return      // the user put the caret elsewhere meanwhile
    if (samePlace(from, caret) || !isOfThisFile(target) || selectPlaces(from, caret)) return
    selectFromUndrawn(from, caret)
  }
  /** Selects from `from`, whose row is not drawn (scrolled away), to `caret`: the whole range, its drawn part shown from that side to the caret. */
  function selectFromUndrawn(from: Place, caret: Place): void {
    const [start, end] = inOrder(from, caret), isBackward = caret === start
    selectVirtual(start, end, (selection, root) => drawVirtual({ start, end, isBackward }, selection, root), undefined, isBackward)
  }

  /** restoreSelection, not awaited: a failure logged. */
  function reselect(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number | null, sent: number): void {
    restoreSelection(target, range, before, actsBefore, sent)
      .catch((error) => console.error('[FastDocView] putting the selection back after formatting failed', { range, error }))
  }

  return { drawingsOf, untilDrawn, restoreSelection, putSelectionBack, keepSelected, givesFocusBack, selectTarget, focusBackSoon, selectionBack, selectFromUndrawn, reselect }
}
