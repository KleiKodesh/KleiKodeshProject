/**
 * Editing on FastDocViewPage's windowed scroller (editing mode, fastDocViewEditing): the scroller's viewport is the one
 * contenteditable host (rows never are: the caret crosses rows), each block's text root is where its text starts, and
 * drawn-only parts are locked and skipped when the text is read back (notebookDomText). The rows the selection is in
 * stay mounted (useVirtualizedTextSelection pins them), so windowing never takes the caret away.
 *
 * VS Code's model, as the first notebook editor had it: typing inside one paragraph is drawn by the browser
 * and sent as one edit when typing pauses (100 ms, at most every 500 ms) or before any other input; one undo step
 * covers a run of typing. An Enter, a join and a delete over paragraphs are drawn by the page at once (the block cache
 * spliced, fastDocument.drawLocally) and sent as one edit; everything else (paste as plain lines, a selection typed
 * over, Tab, undo / redo, an IME outside one paragraph) is an edit the service makes, drawn from the file after.
 *
 * A selection is its two ends (block + offset): an edit over it is one `replace` from one end to the other, so the
 * rows between need not be mounted or read. Ctrl+A and Ctrl+Shift+Home / End make a virtual selection whose ends may
 * be the document's own (not mounted): typing, deleting, pasting, an IME, copy and cut over it go through the service
 * in one call each. Only the blocks near the window are ever read or drawn (WINDOWED).
 *
 * Each job has a module of its own, named in its head: the parts made below, each given what it takes of the others (fastDocViewEditorFunctions.ts); what they share of the caret and the
 * selection is one object (fastDocViewCaretState.ts). Here: the parts put together, the page's keys and input events, and where the drawn selection stands.
 */
import { computed, onScopeDispose, ref, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import {
  NO_EDIT_HISTORY, type FastDocViewEditAction, type FastDocViewEditHistory, type FastDocViewEditResult,
} from '@/webview-host/notebooksApi'
import { inCopyEvent } from './fastDocViewClipboardWriting'
import { isPutIn } from './fastDocViewReopened'
import { newCaretState, type Edge, type Place, type VirtualSelection } from './fastDocViewCaretState'
import { placesAt, placesBefore, fieldPartsBefore, crossesCellParagraph, domOffset, domPosition, domText, readDrawing, rangeFieldBeside, takeOwnLineOfTyped, moveToLineEnd } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, isOverRows, rowBlock, rowTextRoot, selectClickedField, FAST_DOC_VIEW_RANGE_FIELD_CLASS, isEnterAlone, pressedInputType } from './fastDocViewEditableParts'
import { editTrail } from './editTrail'
import { RefusedAsChanged, RefusedEdit, type FastDocViewBeforeEdit } from './fastDocViewEditing'
import { LONGEST_TYPED_LIST_MARKER, typedListMarker } from './fastDocViewTypedLists'
import { useFastDocViewCellSelection } from './useFastDocViewCellSelection'
import { type EditorOptions, type TypedTextFields, type CapturedSelection, type WaitingRange, elementOfNode, ROW_ELSEWHERE, ALL_PLACES, NAVIGATION_KEYS, MODIFIER_KEYS, type DrawnFormat, type TakeBack, type SentEdit } from './fastDocViewEditorParts'
import { samePlace, placeOnly, sidesOfRange, isEmptiedAt, caretOf } from './fastDocViewPlaces'
import { useFastDocViewPlacesInFile } from './useFastDocViewPlacesInFile'
import { useFastDocViewDeletes } from './useFastDocViewDeletes'
import { useFastDocViewLists } from './useFastDocViewLists'
import { useFastDocViewTableCommands } from './useFastDocViewTableCommands'
import { useFastDocViewNoteCommands } from './useFastDocViewNoteCommands'
import { useFastDocViewCopyAndCut } from './useFastDocViewCopyAndCut'
import { useFastDocViewDragAndDrop } from './useFastDocViewDragAndDrop'
import { useFastDocViewPaste } from './useFastDocViewPaste'
import { useFastDocViewCaretSteps } from './useFastDocViewCaretSteps'
import { useFastDocViewLineMoves } from './useFastDocViewLineMoves'
import { useFastDocViewMovesInTurn } from './useFastDocViewMovesInTurn'
import { useFastDocViewSelectionBack } from './useFastDocViewSelectionBack'
import { useFastDocViewCaretFormat } from './useFastDocViewCaretFormat'
import { useFastDocViewFormatEdits } from './useFastDocViewFormatEdits'
import { useFastDocViewUndo } from './useFastDocViewUndo'
import { useFastDocViewClosingKeys } from './useFastDocViewClosingKeys'
import { useFastDocViewRedrawWatch } from './useFastDocViewRedrawWatch'
import { useFastDocViewTyping } from './useFastDocViewTyping'
import { useFastDocViewEditsInPage } from './useFastDocViewEditsInPage'
import { useFastDocViewComposition } from './useFastDocViewComposition'
import { useFastDocViewComposedWord } from './useFastDocViewComposedWord'
import { useFastDocViewVirtualSelection } from './useFastDocViewVirtualSelection'
import { useFastDocViewFoundSelection } from './useFastDocViewFoundSelection'
import { useFastDocViewCaretOffMarkup } from './useFastDocViewCaretOffMarkup'
import { useFastDocViewDragging } from './useFastDocViewDragging'
import { useFastDocViewSelectionRead } from './useFastDocViewSelectionRead'
import { useFastDocViewUndrawnRows } from './useFastDocViewUndrawnRows'
import { useFastDocViewLeftCarets } from './useFastDocViewLeftCarets'
import { useFastDocViewKeptCaret } from './useFastDocViewKeptCaret'
import { useFastDocViewPlacesThroughEdits } from './useFastDocViewPlacesThroughEdits'
import { useFastDocViewStartBlock } from './useFastDocViewStartBlock'
import { useFastDocViewWordDeletes } from './useFastDocViewWordDeletes'
import { useFastDocViewRefusedKeys } from './useFastDocViewRefusedKeys'
import { useFastDocViewInputReplay } from './useFastDocViewInputReplay'
import { useFastDocViewInputQueue } from './useFastDocViewInputQueue'
import { useFastDocViewCaretLanding } from './useFastDocViewCaretLanding'

export function useFastDocViewEditor(options: EditorOptions) {
  const { session, fastDocument, host } = options
  const hostWindow = useHostWindow()
  const caretState = newCaretState()
  // A frame, or sooner when frames stop (the window hidden, or the editor closing): a caret wait never hangs a flush.
  let framesStopped = false
  let releaseFrameWaits: () => void = () => {}
  let framesReleased = new Promise<void>((resolve) => { releaseFrameWaits = resolve })
  const isDrawingStopped = () => framesStopped || hostWindow.document.visibilityState === 'hidden'
  const nextFrame = () => isDrawingStopped() ? Promise.resolve()
    : Promise.race([new Promise((resolve) => hostWindow.requestAnimationFrame(resolve)), framesReleased])
  /** Every frame wait ends now (they give up: no caret placed in a window that draws nothing). */
  function stopFrameWaits(forGood: boolean): void {
    if (forGood) framesStopped = true
    releaseFrameWaits()
    framesReleased = new Promise<void>((resolve) => { releaseFrameWaits = resolve })
  }
  onScopeDispose(() => stopFrameWaits(true))
  // a flush started while visible never stalls when the window hides afterwards
  useEventListener(hostWindow.document, 'visibilitychange', () => {
    if (hostWindow.document.visibilityState === 'hidden') stopFrameWaits(false)
  })

  const kindAt = (index: number) => fastDocument.blockAt(index)?.kind
  const count = () => fastDocument.blockCount.value

  function blockElement(index: number): HTMLElement | null {
    const chosen = options.blockElement?.(index)
    if (chosen !== undefined) return chosen
    return host.value?.querySelector<HTMLElement>(`[data-index="${index}"] [${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ?? null
  }

  /** The drawing of `place`'s block to put a caret in: of a table cut over pages the copy that shows the place. */
  function elementShowing(place: Place): HTMLElement | null {
    return (kindAt(place.block) === 'table' ? options.copyShowing?.(place.block, place.offset) : null) ?? blockElement(place.block)
  }

  /** The block and text offset of a DOM position in the host, or null outside every block's text. */
  function placeOf(node: Node, offset: number, keepsDrawing = false): Place | null {
    const root = host.value
    if (!root || !root.contains(node)) return null
    let element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    // a position between rows: the row at `offset`
    if (element && !element.closest(BLOCK_ROW) && node.nodeType === Node.ELEMENT_NODE) {
      const child = node.childNodes[Math.min(offset, node.childNodes.length - 1)]
      element = child?.nodeType === Node.ELEMENT_NODE ? child as Element : null
      offset = 0
      node = element ?? node
    }
    const row = element?.closest<HTMLElement>(BLOCK_ROW)
    const text = row && rowTextRoot(row)
    if (!row || !text) return null
    const block = rowBlock(row)
    if (!text.contains(node)) return { block, offset: node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : domText(text).length, fields: node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : Infinity,
      ...placesBefore(text, text, node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : text.childNodes.length) }
    return { block, offset: domOffset(text, node, offset), ...placesBefore(text, node, offset), fields: fieldPartsBefore(text, node, offset), ...(keepsDrawing ? { drawn: readDrawing(text) } : {}) }
  }

  /** The caret stands in no paragraph, at the text's own start: its paragraph is not drawn (caretAway). The next key goes to lastCaret. */
  let isCaretAway = false
  /** Takes the drawn caret out of the text; no place is read from where it stands (selectionPlaces), so lastCaret stays. */
  function caretAway(): void {
    // the focus is in another field (the ribbon, the find bar): a caret set here would take it. Done when it comes back
    caretState.isAwayAtFocus = !!host.value && hostWindow.document.activeElement !== host.value
    if (!host.value || caretState.isAwayAtFocus) return
    isCaretAway = true
    hostWindow.getSelection()?.collapse(host.value, 0)
  }

  /** The caret is at `place`, whose row is not among those shown: none is drawn until a key asks for it (caretSoon). */
  function leaveCaretUndrawn(place: Place): void {
    // the drawn one is still where the edit was made: a key typed there would go into that paragraph
    caretState.lastCaret = placeOnly(place)
    caretPlace.value = null
    caretAway()
  }

  /**
   * The element is in a row kept mounted out of the window for the selection's sake: a box of no size at the content's top (the scroller's
   * pinned-out-of-window). A caret there is not on the screen, and a letter the browser types there scrolls the view to that box.
   * So too a row of a long table that stands on a page not drawn now, in the copy another page has (FastDocView pagedOwnRows.ts): it has no box at all,
   * and the browser's caret steps from there out of the table. `offset`: the place in the block `element` shows, that row's.
   */
  function isKeptOutOfWindow(element: Element, offset?: number): boolean {
    const at = offset !== undefined && element.querySelector(ROW_ELSEWHERE) ? domPosition(element as HTMLElement, offset) : null
    return ((at && elementOfNode(at.node)) ?? element).closest(`.pinned-out-of-window, ${ROW_ELSEWHERE}`) !== null
  }
  /** The selection's moving end is in a row of a long table whose page is not drawn. */
  const isCaretInRowElsewhere = () => !!host.value?.contains(hostWindow.getSelection()?.focusNode ?? null) && !!elementOfNode(hostWindow.getSelection()!.focusNode!)?.closest(ROW_ELSEWHERE)

  /** The place of a drawn caret whose row the view was scrolled away from. */
  function caretOutOfWindow(): Place | null {
    const selection = hostWindow.getSelection()
    const node = selection?.isCollapsed ? selection.anchorNode : null
    const element = node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
    return element && host.value?.contains(element) && isKeptOutOfWindow(element) ? selectionPlaces()?.[0] ?? null : null
  }

  /** The DOM selection's range as selectionPlaces read it last. */
  let seenRange: Range | null = null
  /** The editor put the caret there itself, by the file as it is open now (keepCaretOverReopening). */
  const isWhereLeft = (place: Place) => !!caretState.lastCaret && !caretState.lastCaret.isLost && samePlace(caretState.lastCaret, place)
  /** The selection's two ends. `keepsDrawing`: to be used later, when their rows may be gone (it reads the ends' whole blocks: not at every selectionchange). */
  function selectionPlaces(keepsDrawing = true): [Place, Place] | null {
    const selection = hostWindow.getSelection()
    seenRange = null
    if (!selection || selection.rangeCount === 0) return null
    const range = seenRange = selection.getRangeAt(0)
    // (placeOf reads a place between rows as the row there: the first one drawn)
    if (isCaretAway && range.collapsed && range.startContainer === host.value) return null
    isCaretAway = false
    const start = placeOf(range.startContainer, range.startOffset, keepsDrawing && !range.collapsed)
    if (start) { const opens = opensOfRow(start.block); if (opens !== opensNow() && !isWhereLeft(start)) start.opens = opens }
    if (range.collapsed) return start ? [start, { ...start }] : null      // one place, read once
    const end = placeOf(range.endContainer, range.endOffset, keepsDrawing) ?? (start ? bodyEndBefore(range.endContainer) : null)
    return start && end ? [{ ...start, ...(isSelectedBackward() && { isPoint: true }), ...(cells.isOneCell() && { isCell: true }) }, end] : null
  }

  /**
   * A selection end in the endnotes the Pages view draws after the text (not body paragraphs): the end of the last body
   * paragraph drawn before it, as Word keeps a selection that starts in the text inside the text.
   */
  function bodyEndBefore(node: Node): Place | null {
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    const endnote = element?.closest<HTMLElement>(BLOCK_ROW)
    if (!endnote?.querySelector(':scope > .paged-endnote')) return null
    // the document's last paragraph, drawn or not (the endnotes follow the whole body: withEndnotes)
    const lastBlock = count() - 1
    const lastText = lastBlock >= 0 && kindAt(lastBlock) === 'paragraph' ? textKnownHere(lastBlock) : undefined
    if (lastText !== undefined) return { block: lastBlock, offset: lastText.length, places: ALL_PLACES }
    const roots = [...host.value?.querySelectorAll<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ?? []]
    const last = roots.filter((root) => root.compareDocumentPosition(endnote) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    const row = last?.closest<HTMLElement>(BLOCK_ROW)
    return last && row ? { ...endOfDrawn(rowBlock(row), last), fields: Infinity } : null
  }

  /** The end of block `block`'s text as `root` draws it, behind all that stands there. */
  const endOfDrawn = (block: number, root: Element): Place => {
    const text = domText(root), offset = text.length
    return { block, offset, places: placesAt(root, offset, text) || undefined }
  }

  // ---- What an edit is for, chosen in the file as it was opened then ----

  const opensNow = () => session.opens?.() ?? 0
  /**
   * The rows shown when the whole drawing was last marked to be read again, and session.opens each was drawn at (the count goes up only after it): until
   * its block is read, such a row is the drawing of the file as it was before.
   */
  let shownBefore = new Map<number, { drawn: unknown; opens: number }>()
  function noteShownRows(): void {
    const rows = [...host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []].map(rowBlock)
    shownBefore = new Map(rows.map((block) => [block, { drawn: fastDocument.blockAt(block), opens: opensOfRow(block) }]))
  }
  /** session.opens of the file that block `block` is drawn from. */
  function opensOfRow(block: number): number {
    const before = shownBefore.get(block)
    return before?.drawn !== undefined && !fastDocument.isBlockFresh(block) && fastDocument.blockAt(block) === before.drawn ? before.opens : opensNow()
  }
  const opensOfPlaces = (places: readonly Edge[]) => Math.min(opensNow(), ...places.map((place) => typeof place === 'string' ? opensNow() : opensOfRow(place.block)))
  const isWholeDocument = (selected: VirtualSelection) => typeof selected.start === 'string' && typeof selected.end === 'string'
  /** session.opens for an edit over what is selected (null: the text's own selection): when a virtual selection was made; everything is everything now. */
  function opensOf(selected: VirtualSelection | null): number {
    if (selected) return isWholeDocument(selected) ? opensNow() : selected.opens ?? opensNow()
    const selection = hostWindow.getSelection()
    const rows = [selection?.anchorNode, selection?.focusNode].map((node) => node && host.value?.contains(node) ? elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW) : null)
    return Math.min(opensNow(), ...rows.map((row) => row ? opensOfRow(rowBlock(row)) : opensNow()))
  }
  /** Places in the file as it is open now. */
  const isOfThisFile = (target: CapturedSelection) => target.opens === undefined || target.opens === opensNow()

  /** The key pressed last is a held one's repeat. */
  let isKeyRepeat = false
  const {
    refusals, noteRefused, deselect, noteKeyLost, unlessRefused, placeLost, isPlaceLost, placeFound,
  } = useFastDocViewRefusedKeys({
    host, hostWindow, caretState, isKeyRepeat: () => isKeyRepeat, tellKeysDropped: (...all) => tellKeysDropped(...all), caretMoves: () => caretMoves(), noCaret: () => noCaret(),
  })
  let isPlainEnter = false
  /** The edit takes or changes text that is there: never text of another opening of the file. (What is put in at a caret, the owner checks: fastDocViewReopened.ts placeNow.) */
  const isForText = (action: FastDocViewEditAction) => 'block' in action && !isPutIn(action)

  const {
    documentEnd, placeOfEdge, isNothing, ofSelected, isEmptyRange, nextParagraph, previousParagraph, checkEditable, placeInFile, placeToFormat, placeToLookAt, copyEnds,
    isDrawnAsFetched, elementOfHtml, htmlText, checkRange, textAt, textOfCaretBlock, formatRefusal,
  } = useFastDocViewPlacesInFile({
    session, fastDocument, hostWindow, nextFrame, kindAt, count, blockElement, othersEdits: () => othersEdits(), isBlockHeld,
  })

  /** The ends of what an input acts on: the virtual selection's (`snapshot`, taken when the input came), else the DOM's. */
  async function rangeOf(snapshot: VirtualSelection | null): Promise<[Place, Place] | null> {
    if (snapshot?.fate?.isReplaced) {
      const caret: Place | null = caretState.modelCaret && { ...caretState.modelCaret, from: undefined, inModel: true }
      return caret ? [caret, caret] : placesNow()
    }
    if (snapshot) return [{ ...await placeOfEdge(snapshot.start), ...(snapshot.isBackward && { isPoint: true }) }, await placeOfEdge(snapshot.end)]
    return placesNow()
  }

  /** A marker the page's last key completed, made a list once the browser drew the key (onInput). */
  let typedMarkerAt: Place | null = null

  const {
    redrawnRoots, markedRoots, redrawWatchCost, markRedrawn,
  } = useFastDocViewRedrawWatch({
    host, caretState, compositionDropped: (...all) => compositionDropped(...all),
  })

  /** The inputs being made that may leave the caret or the selection elsewhere (not a format, a copy), by the caret moves counted when they were pressed. */
  const movingInputs = new Set<{ moves: number }>()

  /** There is something to undo / redo, for the ribbon's buttons: as the last edit's result said; null: not known (no edit yet, or another view's since). */
  const canUndo = ref<boolean | null>(null)
  const canRedo = ref<boolean | null>(null)
  const undoUnknown = () => { canUndo.value = canRedo.value = null }
  /**
   * Every edit this editor sends names its view (`madeBy`): the splices it causes - and its own Enter / join drawn here -
   * come back marked as its own (onSpliced `own`), told apart from another view's without a flag held across an await.
   * `opens`: session.opens when its place was chosen: the file opened again since (another program saved it), it takes no text there.
   */
  function editHere(action: FastDocViewEditAction, drawn?: { text?: string; origin?: unknown; takeBack?: TakeBack },
                    { ownTyping = false, isInRow = !drawn && running()?.word?.drawnIn !== undefined, moves = running()?.moves, joinedAt, opens = drawn ? 'block' in action ? opensOfRow(action.block) : opensNow() : workOpens() ?? opensNow(), isChanged = () => false, isToldLost = false, beforeEdit, format }: { isToldLost?: boolean; beforeEdit?: FastDocViewBeforeEdit; format?: DrawnFormat; ownTyping?: boolean; isInRow?: boolean; moves?: number; joinedAt?: Place; opens?: number; isChanged?: () => boolean } = {}): Promise<FastDocViewEditResult> {
    // any edit but the page's own typing changes the typed row's truth other than the drawing did: read it again
    if (!ownTyping) typedRootDirty()
    const sent: SentEdit = { action, isShown: !!drawn || ownTyping, isInRow, word: running()?.word, moves, joinedAt, isLost: false, given: opensNow(), format }
    // (its paragraph's number read from a row that shows the file as it was before: another paragraph's now)
    const isOfRowBefore = 'block' in action && (drawn ? opens : running()?.opens ?? opensNow()) !== opensNow()
    /** The caret moves counted when what it is of was pressed. */
    const pressed = moves ?? movesPressed(), refused = () => { if (pressed <= reopenedAt()) placeLost(pressed); return new RefusedAsChanged() }
    /** A Backspace or a Delete with nothing selected. (Over what was selected the caret stays when it is refused: deselect.) */
    const isAtCaret = action.action === 'join' || action.action === 'deleteBeside' || (action.action === 'text' && action.text === '' && !drawn && !running()?.over)
    sentEdits.add(sent)
    const takeBack = drawn?.takeBack
    let edited: Promise<FastDocViewEditResult>
    try {
      // its turn: moved no more (asked again when the file was opened again: the same edit, for text of the old file none)
      edited = session.edit(action, drawn && { ...drawn, takeBack: takeBack && (() => !sent.isAllChanged && opensNow() === sent.given && (sent.isLost ? takeBackLost : takeBack)(sent.action)) }, fastDocument.origin, () => {
        sentEdits.delete(sent)
        if (isPlaceLost(pressed) && !isToldLost && ('block' in action || action.action === 'undo' || action.action === 'redo')) throw new RefusedAsChanged()
        if (isChanged()) return null
        if (isForText(sent.action) && opensNow() !== opens) { if (isAtCaret) placeLost(pressed); return null }
        // (the file opened again since it was given is that change: what is put in at a caret the owner checks, isForText)
        if (isOfRowBefore || sent.isLost || (sent.isAllChanged && opensNow() === sent.given)) throw refused()
        making = sent
        makingPressed = pressed
        return sent.action
      }, beforeEdit)
    } catch (error) {
      sentEdits.delete(sent)
      throw error
    }
    // a failure is the caller's to tell; text typed on and not sent yet is there to undo
    const isOver = () => { sentEdits.delete(sent); if (making === sent) making = null }
    void edited.then((result) => { isOver(); canUndo.value = result.canUndo || !!caretState.typing; canRedo.value = result.canRedo && !caretState.typing },
      () => { isOver(); undoUnknown() })
    return edited
  }
  const sentEdits = new Set<SentEdit>()
  const {
    undrawnRows, notRenumbered, rowOf, typedInRow, blockShownIn, undrawnIn, inRows, rowsNotDrawnYet, drawnOffset,
  } = useFastDocViewUndrawnRows({
    fastDocument, host, caretState, kindAt, blockElement, isDrawnAsFetched, htmlText, sentEdits, typedChange: (...all) => typedChange(...all),
    textKnownHere: (...all) => textKnownHere(...all), composedEdits: (...all) => composedEdits(...all),
  })
  /** The edit given to the session whose turn it is, till it is answered: the own splice told now is its. */
  let making: SentEdit | null = null
  let makingPressed = -1
  /** What waits for its turn: a queued input's place, a cut, a composed word, an edit whose paragraphs are read first. */
  const waiting = new Set<WaitingRange>()
  const {
    typeReplayed, replay, queuedWritings, letInputGo, queue, pressedAt, inTurn, commandInTurn, isSelectionToCome, isLeftLost, rangeInTurn,
  } = useFastDocViewInputReplay({
    host, hostWindow, caretState, selectionPlaces, opensNow, opensOf, isKeyRepeat: () => isKeyRepeat, refusals, noteKeyLost, unlessRefused, isNothing, rangeOf,
    pendingInputs: () => pendingInputs(), movingInputs, tellInputsWait: (...all) => tellInputsWait(...all), landingPlace: (...all) => landingPlace(...all), waiting, enterAt: (...all) => enterAt(...all),
    listFromMarker: (...all) => listFromMarker(...all), isListItemKey: (...all) => isListItemKey(...all), replace: (...all) => replace(...all),
    replaceLines: (...all) => replaceLines(...all), insertLines: (...all) => insertLines(...all), deleteBackward: (...all) => deleteBackward(...all),
    deleteForward: (...all) => deleteForward(...all), follow: (...all) => follow(...all), structureInPage: (...all) => structureInPage(...all), lostTypingCaret: (...all) => lostTypingCaret(...all),
    placesNow: (...all) => placesNow(...all), modelCaretFor: (...all) => modelCaretFor(...all), modelRangeFor: (...all) => modelRangeFor(...all),
    caretMoves: (...all) => caretMoves(...all), leftPlaces: (...all) => leftPlaces(...all), movesPressed: (...all) => movesPressed(...all),
    selectionRests: (...all) => selectionRests(...all), noteUntoldMove: (...all) => noteUntoldMove(...all), run: (...all) => run(...all), readFromDrawing: (...all) => readFromDrawing(...all), continuingTyping, typedInModel,
    tellKeysDropped: (...all) => tellKeysDropped(...all), editsOver: (...all) => editsOver(...all), running: () => running(), keptSelected: (...all) => keptSelected(...all), caretFormatAt: (...all) => caretFormatAt(...all),
    caretFormatFields: (...all) => caretFormatFields(...all), undoOrRedo: (...all) => undoOrRedo(...all), deleteWordAt: (...all) => deleteWordAt(...all),
    startPending: (...all) => startPending(...all),
  })
  const {
    isListItem, leaveList, isEmptyListItem, enterAt, listFromMarker, isEmptySectionEnd, isListItemKey, tabKey,
  } = useFastDocViewLists({
    session, fastDocument, hostWindow, caretState, nextFrame, kindAt, blockElement, opensNow, opensOf, previousParagraph, formatRefusal, rangeOf, 
    textKnownHere: (...all) => textKnownHere(...all), viewSent: (...all) => viewSent(...all), bringIn: (...all) => bringIn(...all), editHere, waiting, replace: (...all) => replace(...all), replaceLines: (...all) => replaceLines(...all), follow: (...all) => follow(...all),
    commandRangeOf: (...all) => commandRangeOf(...all), modelRangeFor: (...all) => modelRangeFor(...all), caretMoves: () => caretMoves(), leftPlaces: (...all) => leftPlaces(...all), run: (...all) => run(...all), stepCell: (...all) => stepCell(...all), captureSelection: (...all) => captureSelection(...all), inTurn, drawingsOf: (...all) => drawingsOf(...all),
    restoreSelection: (...all) => restoreSelection(...all), formatPlaces: (...all) => formatPlaces(...all), caretFormatAt: (...all) => caretFormatAt(...all),
    caretFormatFields: (...all) => caretFormatFields(...all),
  })
  const {
    replace, replaceLines, insertLines, deleteCharacter, deleteBeside, sidesOf, deleteBackward, deleteForward, deleteBefore, deleteAfter,
  } = useFastDocViewDeletes({
    kindAt, blockElement, isNothing, ofSelected, nextParagraph, previousParagraph, checkEditable, checkRange, textAt, isListItem, leaveList, editHere, waiting, follow: (...all) => follow(...all),
  })

  function onInput(event: Event) {
    composedRootNow()
    selectionRests()
    if (caretState.compositionStart) caretState.compositionStart.composed = (event as InputEvent).data ?? ''
    const marker = typedMarkerAt
    typedMarkerAt = null
    if (marker && pendingInputs() === 0 && !caretState.compositionStart) {
      run(() => listFromMarker(marker), false, { places: [marker, marker] })      // the typing goes first (run)
      return
    }
    if (!caretState.typing) return
    const element = blockElement(caretState.typing.block)
    if (element && !caretState.compositionStart) takeOwnLineOfTyped(element)      // (a composition is lost where its text is moved: the service's answer draws it)
    // The page drew something other than the keys' model text (autocorrect, a grapheme Backspace without target ranges, a
    // caret inside a drawn-only part): the model wins - it is sent, and the block is drawn again from the file after it.
    if (element && (caretState.typing.checkDrawn || import.meta.env.DEV) && domText(element) !== caretState.typing.text) {
      if (import.meta.env.DEV) console.warn('[FastDocView] the drawing differs from the typed text; drawn again from the text', { block: caretState.typing.block, shown: domText(element), text: caretState.typing.text })
      sendTyping()
      return
    }
    const places = selectionPlaces()
    if (caretState.lastTyping && places && places[0].block === caretState.typing.block) caretState.lastTyping.caret = places[0].offset
    sendTypingSoon().catch((error) => console.error('[FastDocView] sending typed text failed', error))
  }

  // The caret's place, kept to put it back when its row is drawn again (a stale block fetched from the file).
  const caretPlace = shallowRef<Place | null>(null)
  /**
   * What the editor selected itself (an undo's selection put back, the cell contents Tab went to), until a key, an edit or the user's own
   * move: selected again when its drawing is replaced (VS Code: the selection is the model's, drawn with the lines).
   */
  const selectionMade = shallowRef<[Place, Place] | null>(null)
  const {
    viewSent, readerMoved, placeCaretWhenDrawn, landingPlace, shownCaretBox, caretRect, revealCaretLine, bringIn, caretUndrawn, caretSoon,
  } = useFastDocViewCaretLanding({
    options, host, hostWindow, caretState, framesReleased: () => framesReleased, isDrawingStopped, nextFrame, blockElement, elementShowing, placeOf, leaveCaretUndrawn,
    isKeptOutOfWindow, caretOutOfWindow, drawnOffset, waiting, replay, caretPlace, selectionMade, forgetKept: (...all) => forgetKept(...all),
    caretChanges: (...all) => caretChanges(...all), caretMoves: (...all) => caretMoves(...all), pendingInputs: (...all) => pendingInputs(...all),
    selectPlaces: (...all) => selectPlaces(...all), readUntoldSelection: (...all) => readUntoldSelection(...all), selectionRests: (...all) => selectionRests(...all),
    placeCaret: (...all) => placeCaret(...all), isBlockHeld, selectFromUndrawn: (...all) => selectFromUndrawn(...all),
  })
  const {
    shapeOf, structureInPage, deleteLookInPage, caretAfterDrawnEdit,
  } = useFastDocViewEditsInPage({
    session, fastDocument, caretState, kindAt, count, blockElement, endOfDrawn, opensNow, opensOf, refusals: () => refusals(), isNothing, ofSelected, nextParagraph,
    previousParagraph, viewSent, pendingInputs: () => pendingInputs(), readsToAsk: () => readsToAsk(), caretSoon, editHere, waiting, selectionMade, placeCaret: (...all) => placeCaret(...all),
    sendTyping: (...all) => sendTyping(...all), takeBackDelete: (...all) => takeBackDelete(...all), takeBackSplit: (...all) => takeBackSplit(...all),
    takeBackJoin: (...all) => takeBackJoin(...all), drawnEditFailed: (...all) => drawnEditFailed(...all), drawnParagraphText: (...all) => drawnParagraphText(...all),
    caretMoves: () => caretMoves(),
  })
  /** The selection is inside one table (the ribbon's table commands). */
  // asked of the block each time: just jumped to or read again, it may come after the caret did (readSelectionEnds)
  const textRange = shallowRef<[Place, Place] | null>(null)
  const isInTable = computed(() => textRange.value !== null && textRange.value[0].block === textRange.value[1].block && kindAt(textRange.value[0].block) === 'table')
  /** The table's cells the selection is over: where its ends may stand, the keys, how they are drawn. */
  const cells = useFastDocViewCellSelection({
    host, putBeyond: putBeyondTables,
    isDragged: () => caretState.dragPointer !== null,
    isUsers: () => (caretState.isUsersSelection || caretState.dragPointer !== null) && !caretState.virtual && caretState.awaitingCaret === 0 && !caretState.compositionStart,
    isParagraphClicked: () => caretState.isParagraphClicked && caretState.dragMoves === caretState.movesAtPress,
  })
  /** The selection reaches over more than one of its cells (Merge Cells). */
  const { isOverCells } = cells
  /**
   * The selection's moving end came into the table of `root` from outside: behind the tables there, or in front of them, so that they are in it whole (swcrsr.cxx SwCursor::IsSelOvr).
   * False: no text there, or not read yet.
   */
  function putBeyondTables(root: HTMLElement, down: boolean): boolean {
    let block = rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!)
    do block += down ? 1 : -1; while (block >= 0 && block < count() && (kindDrawn(block) === 'table' || kindDrawn(block) === 'other'))
    if (block < 0 || block >= count()) return false
    if (kindDrawn(block) === undefined) { void fastDocument.readBlocks(block, 1).catch((error) => console.warn('[FastDocView] reading the text beside a table failed', error)); return false }
    const drawn = blockElement(block), text = drawn ? domText(drawn) : textKnownHere(block)
    if (text === undefined) return false
    const place: Place = down || !drawn ? { block, offset: down ? 0 : text.length } : endOfDrawn(block, drawn)
    if (!caretState.dragPointer) { stepTo(() => place, true); return true }
    const shown = shownRoot(place), { anchorNode, anchorOffset } = hostWindow.getSelection()!
    if (shown) { placeCaretFrom(shown, place, true); return true }
    const from = placeOf(anchorNode!, anchorOffset)
    if (from) selectFromUndrawn(from, place)
    return !!from
  }
  /**
   * What the commands act on. The browser's triple click ends at the start of the paragraph after (the next cell's, seen as a selection of two cells); LibreOffice's
   * ends at the paragraph's own end (sw/source/uibase/wrtsh/select.cxx SwWrtShell::SelPara: SttSelect, then MovePara to its end), so the end goes back there.
   * Only after such a click: any other selection that comes to a paragraph's start takes that paragraph with every command on paragraphs, as in
   * LibreOffice (docfmt.cxx SwDoc::SetTextFormatColl, docnum.cxx SwDoc::NumUpDown, docsort.cxx SwDoc::SortText: to the end's node).
   */
  function commandRange(places: [Place, Place]): [Place, Place] {
    const [start, end] = places
    if (!caretState.isParagraphClicked || samePlace(start, end)) return places
    const element = end.offset > 0 ? blockElement(end.block) : null
    if (element && crossesCellParagraph(domText(element).charAt(end.offset - 1))) return [start, { ...end, offset: end.offset - 1 }]
    const previous = end.offset === 0 ? previousParagraph(end.block) : -1
    const before = previous >= start.block ? blockElement(previous) : null
    return before ? [start, { ...endOfDrawn(previous, before), fields: Infinity }] : places
  }
  const commandRangeOf = (places: [Place, Place] | null) => places && commandRange(places)
  const {
    caretOffTableSide, caretBeforeMark, caretOutOfBodyMarkup, caretOffMarkup, caretOutOfLabel, caretOffSectionBreak,
  } = useFastDocViewCaretOffMarkup({
    host, hostWindow, caretState, kindAt, blockElement, previousParagraph, isEmptySectionEnd, selectionRests: (...all) => selectionRests(...all), placeCaret: (...all) => placeCaret(...all), textKnownHere: (...all) => textKnownHere(...all),
  })

  /** Keys typed as model edits (one service edit each), not drawn by the page: the live test counts them; and why the last one was. */
  const viaModel = { keysViaModel: 0, refusedBecause: 'other' }
  const {
    sentTyping, sentHolds, holdSent, releaseSent, sentInFlight, typedChange, sendTyping, handOverTyping, takeBackTyping, takeBackLost, takeBackDelete, takeBackSplit,
    takeBackJoin, drawnEditFailed, sendTypingSoon, textKnownHere, drawnTextKnown, drawnParagraphText, lostTypingCaret, typedRootDirty, browserTypesIn, isSelectionOverRows,
    typeInPage,
  } = useFastDocViewTyping({
    session, fastDocument, host, hostWindow, caretState, kindAt, blockElement, selectionPlaces, opensOf, noteRefused, noteKeyLost, redrawnRoots,
    pendingInputs: () => pendingInputs(), readsToAsk: () => readsToAsk(), canUndo, canRedo, undoUnknown, editHere, waiting, selectionMade, typedInRow, viaModel,
    caretMoves: () => caretMoves(), run: (...all) => run(...all), compositionDropped: (...all) => compositionDropped(...all), isBlockHeld,
  })
  const {
    keepRenumberedCaret, keepCaretBehind, forgetKept, caretChanges, keepCaretOverReopening, reopenedAt, placeNow, noCaret, asBefore,
  } = useFastDocViewKeptCaret({
    session, host, hostWindow, caretState, count, blockElement, selectionPlaces, textOfCaretBlock, viewSent, startPending: () => startPending(), pendingInputs: () => pendingInputs(),
    replay, making: () => making, sentEdits, waiting, sentInFlight, textKnownHere, modelCaretFor: (...all) => modelCaretFor(...all), modelSelectionFor: (...all) => modelSelectionFor(...all),
    modelRangeFor: (...all) => modelRangeFor(...all), opensNow, caretMoves: (...all) => caretMoves(...all), isInputWaiting: (...all) => isInputWaiting(...all), isSelectedBackward, run: (...all) => run(...all),
    drawingsOf: (...all) => drawingsOf(...all), restoreSelection: (...all) => restoreSelection(...all), isPlaceLost,
  })
  /** Why keys took the model path (typeInPage's last refusal): the live test prints it. */
  const viaModelReasons: Record<string, number> = {}
  const {
    keepUsersSelection, readIn, isReadWith, usersSelection, placesNow, selectedNow, endDrag,
  } = useFastDocViewDragging({
    host, hostWindow, caretState, blockElement, placeOf, selectionPlaces, landingPlace, isInText: (...all) => isInText(...all), running: () => running(), placeNow, noCaret, rowOf, blockShownIn, undrawnIn,
    inputs: () => inputs(), modelCaretFor: (...all) => modelCaretFor(...all), modelSelectionFor: (...all) => modelSelectionFor(...all), caretMoves: () => caretMoves(), wordAtCaret: (...all) => wordAtCaret(...all), userMovedCaret: (...all) => userMovedCaret(...all), isSelectedBackward,
    run: (...all) => run(...all), rangeNow,
  })
  const {
    modelCaretFor, modelSelectionFor, modelRangeFor, virtualToTake, caretMoves, leftAt, leaveAt, leftPlaces, userMovedCaret, movesPressed,
  } = useFastDocViewLeftCarets({
    caretState, pendingInputs: () => pendingInputs(), replay, pressedAt: () => pressedAt(), waiting, readIn, selectedNow, wordAtCaret: (...all) => wordAtCaret(...all),
    selectionIsDrawn: (...all) => selectionIsDrawn(...all), isSelectedBackward,
  })
  const {
    asInput, run, readInTurn, settleLost, readFromDrawing, refusedAt, editsOver, isFollowed, running, inputs, editsDone, workOpens, pendingInputs, pendingReads, readsToAsk,
    follow, tellInputsWait,
  } = useFastDocViewInputQueue({
    session, fastDocument, caretState, kindAt, count, blockElement, opensOf, noteRefused, deselect, isNothing, placeInFile, textAt, textOfCaretBlock, viewSent, movingInputs,
    placeCaretWhenDrawn, waiting, replay, caretPlace, selectionMade, sendTyping, forgetKept, placesNow, caretMoves, leftAt, leaveAt, movesPressed,
    selectionRests: (...all) => selectionRests(...all), isClosing: (...all) => isClosing(...all), whenCaretsLetGo: (...all) => whenCaretsLetGo(...all),
    forgetDropped: (...all) => forgetDropped(...all), settleChanges: (...all) => settleChanges(...all), readBesideLater: (...all) => readBesideLater(...all), asBefore, placeLost, reopenedAt,
  })
  const {
    wordAtCaret, composedEdits, wordEnded, putComposed, putWord, savedWordAfter, settleWord, endedUnknown,
  } = useFastDocViewComposedWord({
    session, fastDocument, caretState, count, selectionPlaces, refusals: () => refusals(), rangeOf, splices: () => splices(), viewSent, pendingInputs: () => pendingInputs(), replay,
    queue, caretSoon, sentEdits, waiting, replace, follow, running: () => running(), sentHolds, holdSent, releaseSent, modelRangeFor, caretMoves: () => caretMoves(), run,
    settleLost, continuingTyping, typedInModel, holdWord: (...all) => holdWord(...all), isBlockHeld, caretFormatAt: (...all) => caretFormatAt(...all),
    caretFormatFields: (...all) => caretFormatFields(...all),
  })
  const {
    virtualShown, selectVirtual, drawVirtual, virtualEnds, hasVirtualFallen, keepVirtual, selectAll, selectDocument, extendToDocumentEdge, anchorLeftAt, selectPlaces,
    drawnSelection,
  } = useFastDocViewVirtualSelection({
    host, hostWindow, caretState, blockElement, elementShowing, placeOf, opensOfPlaces, revealCaretLine, cells, selectionRests: (...all) => selectionRests(...all), placeCaret: (...all) => placeCaret(...all), sendTyping, modelCaretFor,
    modelSelectionFor, caretMoves: () => caretMoves(), leftAt, rangeNow, caretToEdge: (...all) => caretToEdge(...all),
  })
  const {
    isInText, readUntoldSelection, selectionRests, isInputWaiting, placeCaret, noteUntoldMove, keptPlace, keepCaret,
  } = useFastDocViewSelectionRead({
    session, fastDocument, host, hostWindow, caretState, kindAt, count, blockElement, elementShowing, placeOf, seenRange: () => seenRange, selectionPlaces, isNothing,
    previousParagraph, pendingInputs: () => pendingInputs(), replay, landingPlace, caretPlace, selectionMade, textRange, cells, commandRange, caretBeforeMark,
    caretOffTableSide, caretOutOfBodyMarkup, caretOutOfLabel, notRenumbered: () => notRenumbered(), rowOf, lostTypingCaret, caretMoves: () => caretMoves(), usersSelection, virtualShown, virtualEnds,
    hasVirtualFallen, keepVirtual, selectPlaces, drawnSelection, userMovedCaret, isSelectedBackward, rangeNow, selectFromUndrawn: (...all) => selectFromUndrawn(...all),
    dropCaretFormatAwayFrom: (...all) => dropCaretFormatAwayFrom(...all),
  })
  const {
    selectionIsDrawn, landedSelection, isSelectionFound, landOnMatch, drawHeld, holdSelection, moveHeldCells, findSelection,
  } = useFastDocViewFoundSelection({
    host, hostWindow, caretState, elementShowing, caretAway, selectionPlaces, placeOfEdge, caretPlace, selectionMade, selectPlaces, userMovedCaret, isSelectedBackward,
  })

  function isSelectedBackward(): boolean {
    const selection = hostWindow.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    return selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
  }

  /** Typed text at `start` (a caret): the "text" edit's fields that continue the model's typing step when it ends there. */
  function continuingTyping(start: Place, text: string): TypedTextFields {
    const before = caretState.modelTypedTo
    return before && samePlace(before.place, start) && !(before.endsWithSpace && !/^\s/.test(text)) ? { continuesUndoStep: true } : {}
  }
  /** The model typed `text` ending at `end`: the next key there continues the step; the page's typing too, when none runs. */
  function typedInModel(end: Place, text: string) {
    caretState.modelTypedTo = { place: end, endsWithSpace: /\s$/.test(text) }
    if (!caretState.typing) caretState.lastTyping = { block: end.block, kind: 'insert', caret: end.offset, endsWithSpace: /\s$/.test(text) }
  }

  const {
    isClosing, whenCaretsLetGo, flushWaitingKeys, tellKeysDropped, replacingAction,
  } = useFastDocViewClosingKeys({
    session, caretState, kindAt, blockElement, refusals: () => refusals(), ofSelected, replay, queuedWritings, letInputGo, editHere, follow, selectedNow, 
    modelRangeFor, caretMoves: () => caretMoves(), leftPlaces, run, continuingTyping, typedInModel, holdWord: (...all) => holdWord(...all), putWord, cutRange: (...all) => cutRange(...all),
  })

  const {
    droppedWord, forgetDropped, holdWord, composedRootNow, onCompositionStart, goOn, compositionDropped, onCompositionEnd, takeComposed,
  } = useFastDocViewComposition({
    fastDocument, host, hostWindow, caretState, blockElement, elementShowing, caretAway, isKeptOutOfWindow, caretOutOfWindow, selectionPlaces, rangeOf,
    othersEdits: () => othersEdits(), startPending: () => startPending(), pendingInputs: () => pendingInputs(), replay, landingPlace, caretRect, waiting, replace, caretPlace,
    caretAfterDrawnEdit, cells, placeCaret, rowOf, undrawnIn, sendTyping, lostTypingCaret, browserTypesIn, isSelectionOverRows, modelRangeFor, virtualToTake,
    caretMoves: () => caretMoves(), run, readFromDrawing, rangeNow, wordEnded, settleWord, endedUnknown, isBlockHeld, caretFormatAt: (...all) => caretFormatAt(...all),
  })

  function onBeforeInput(event: InputEvent) {
    caretState.userActs++
    if (event.isComposing || event.inputType === 'insertCompositionText') return
    const type = pressedInputType(event.inputType, isPlainEnter)
    if (type.startsWith('format')) { event.preventDefault(); return }      // the browser's own: ours are the shortcuts' and the ribbon's (applyFormatEdit)
    noteUntoldMove()
    usersSelection()
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
    if (type.startsWith('delete')) editTrail('delete key', () => {
      const range = event.getTargetRanges()[0], selection = hostWindow.getSelection()
      const at = selection?.anchorNode
      return { type, nodes: at?.parentNode && [...at.parentNode.childNodes].map((node) => node.nodeName), ...(range ? rangeDrawnIn(range) : {}), caret: selection?.rangeCount ? rangeDrawnIn(selection.getRangeAt(0)).from : null, lastCaret: caretState.lastCaret, startPending: startPending(), awaitingCaret: caretState.awaitingCaret, replay: replay.pending, pendingInputs: pendingInputs() }
    })
    const dropped = replay.typingNow ? null : droppedWord()
    if (dropped) forgetDropped()
    // the word Chromium dropped comes as plain text, whole
    if (dropped && type === 'insertText' && dropped.moves === caretMoves() && caretState.keyLetter !== text) {
      event.preventDefault()
      wordEnded(goOn(dropped.word), text)
      return
    }
    if (type === 'deleteByDrag' || type === 'insertFromDrop') {
      event.preventDefault()
      dragInput(event, type, text)
      return
    }
    // a caret still landing (an Enter's new row mounting) or inputs still replayed: the key waits its turn
    if (!replay.typingNow && (startPending() || caretState.awaitingCaret > 0 || replay.pending)) {
      event.preventDefault()
      editTrail('key queued', () => ({ type, text, startPending: startPending(), awaitingCaret: caretState.awaitingCaret, replay: replay.pending, pendingInputs: pendingInputs() }))
      queue({ type, data: text, refusals: refusals(), isRepeat: isKeyRepeat, opens: opensOf(caretState.virtual), sent: viewSent() })
      return
    }
    // the selection is not in the text (its row was windowed away): the caret's row is brought back, the key typed there
    // (or its row is kept mounted out of the window. VS Code: a typed key reveals the cursor, cursor.ts CursorsController._executeEdit -> revealAll)
    const away = !replay.typingNow && !caretState.virtual && pendingInputs() === 0 ? caretOutOfWindow() : null
    if (away) caretState.lastCaret = away
    // (behind an edit still made it goes where that leaves the caret, as any key: lastCaret is from before it)
    if (!replay.typingNow && !caretState.virtual && pendingInputs() === 0 && (away || !selectionPlaces()) && caretState.lastCaret) {
      event.preventDefault()
      editTrail('caret lost', () => {
        const anchor = hostWindow.getSelection()?.anchorNode
        const element = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
        return { type, lastCaret: caretState.lastCaret, anchor: element ? `${element.tagName}.${element.className}` : null, connected: anchor?.isConnected ?? null, inHost: !!anchor && !!host.value?.contains(anchor), rowDrawn: !!caretState.lastCaret && !!blockElement(caretState.lastCaret.block), copies: caretState.lastCaret ? host.value?.querySelectorAll(`.paged-block[data-block="${caretState.lastCaret.block}"]`).length : null }
      })
      caretAfterDrawnEdit(caretState.lastCaret)      // (the model's caret: an IME may begin before its row is drawn)
      queue({ type, data: text, refusals: refusals(), isRepeat: isKeyRepeat, opens: opensOf(caretState.virtual), sent: viewSent() })
      return
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault()
      undoOrRedo(type === 'historyRedo', 1, viewSent(), type === 'historyUndo' ? takeComposed() : null)
      return
    }
    // a list item's own keys: never the browser's target range (the label alone, or the paragraph before)
    // (a real caret - a note's mark selected at the item's start has no length - in a drawing that shows the page's typing)
    if (pendingInputs() === 0 && !caretState.virtual && hostWindow.getSelection()?.isCollapsed && !lostTypingCaret()) {
      const places = selectionPlaces()
      if (places && samePlace(places[0], places[1]) && isListItemKey(type, places[0])) {
        event.preventDefault()
        const at = places[0]
        run(unlessRefused(() => type === 'insertParagraph' ? enterAt(at) : deleteBackward(at)), false, { places })
        return
      }
    }
    // A word delete at a caret takes VS Code's word (cursorWordOperations.ts deleteWordLeft / deleteWordRight: punctuation
    // is a word of its own), from the model's text - not the browser's word range, which it would draw itself.
    const caretWordDelete = (type === 'deleteWordBackward' || type === 'deleteWordForward') && !caretState.virtual
      && !!hostWindow.getSelection()?.isCollapsed
    const target = pendingInputs() === 0 && !caretState.virtual && !caretWordDelete ? event.getTargetRanges()[0] : undefined
    let targetPlaces = target ? [placeOf(target.startContainer, target.startOffset), placeOf(target.endContainer, target.endOffset)] as const : null
    if (targetPlaces?.[0] && isSelectedBackward()) targetPlaces = [{ ...targetPlaces[0], isPoint: true }, targetPlaces[1]]
    // a Backspace / Delete at a cell paragraph's edge (or beside a table): the model says what it joins, not the browser's range
    if (targetPlaces?.[0] && targetPlaces[1] && type.startsWith('delete') && hostWindow.getSelection()?.isCollapsed
        && goesOverTableEdge(targetPlaces[0], targetPlaces[1])) targetPlaces = null
    // at a page's first line the range may start in what the page before holds hidden past its end: a copy of the same
    // paragraph or of a later one. Its start comes after its end - no text to delete, the model says what is before the caret
    if (targetPlaces?.[0] && targetPlaces[1] && type.startsWith('delete') && hostWindow.getSelection()?.isCollapsed
        && (targetPlaces[0].block > targetPlaces[1].block
          || (targetPlaces[0].block === targetPlaces[1].block && targetPlaces[0].offset > targetPlaces[1].offset))) targetPlaces = null
    // something with a place and no letter where the caret stands, shown or not: the model says what the key takes, that alone; what the browser would take with it stays
    if (targetPlaces?.[0] && targetPlaces[1] && type.startsWith('delete') && hostWindow.getSelection()?.isCollapsed && selectionPlaces()?.[0]?.places !== undefined) targetPlaces = null
    // a word deleted at a page's first letter may begin in the copy the page before shows: the model says what the word is
    if (target && targetPlaces?.[0]?.block === targetPlaces?.[1]?.block && isOverRows(target)) targetPlaces = null
    // a field is one character, whatever it shows (LibreOffice delete.cxx DelLeft); beside a page or column break the browser's range is empty (it draws the break as a block, and joins nothing): the model
    // takes the one character (VS Code cursorDeleteOperations.ts deleteLeft / deleteRight, LibreOffice delete.cxx DelLeft)
    // right after a field that is a range of text, or right before one, the key takes the field (deleteCharacter), not what the browser would
    const forward = type === 'deleteContentForward'
    if ((forward || type === 'deleteContentBackward') && pendingInputs() === 0 && !caretState.virtual && hostWindow.getSelection()?.isCollapsed && !lostTypingCaret()) {
      const root = caretRoot()
      const at = root && root.getElementsByClassName(FAST_DOC_VIEW_RANGE_FIELD_CLASS).length > 0 ? selectionPlaces()?.[0] : null
      if (at && rangeFieldBeside(root!, at.offset, forward)) {
        event.preventDefault()
        run(unlessRefused(() => forward ? deleteForward(at) : deleteBackward(at)), false, { places: [at, at] })
        return
      }
    }
    const isOverBreak = (type === 'deleteContentBackward' || type === 'deleteContentForward') && !!target
      && !!hostWindow.getSelection()?.isCollapsed && isDrawnCharacterAtCaret(type === 'deleteContentForward')
    if (isOverBreak) targetPlaces = null
    // A range with no text in it that takes no drawn-only part either: the caret after a note's mark that is alone in its
    // paragraph (notebook-live 51279194515: from the caret's text node to the end of the run's span, both views), or from the
    // copy a page before holds hidden past its end. Nothing to delete there, so the model says what is before the caret
    // (VS Code cursorDeleteOperations.ts deleteLeft: at a line's start the line break before it), else the key was lost.
    if (target && !target.collapsed && targetPlaces?.[0] && targetPlaces[1] && samePlace(targetPlaces[0], targetPlaces[1]) && type.startsWith('delete')
        && hostWindow.getSelection()?.isCollapsed && !takesDrawnOnlyPart(target)) {
      editTrail('a delete range without text', () => ({ type, at: targetPlaces?.[0], ...rangeDrawnIn(target) }))
      targetPlaces = null
    }
    // a target over drawn-only parts alone that have no place in the text (a floating picture, a list label): nothing of the text to delete - never the char before
    if (target && !target.collapsed && targetPlaces?.[0] && targetPlaces[1] && targetPlaces[0].block === targetPlaces[1].block
        && isNothing(targetPlaces[0], targetPlaces[1]) && type.startsWith('delete')) {
      event.preventDefault()
      editTrail('a delete over drawn-only parts', () => ({ type, at: targetPlaces?.[0], ...rangeDrawnIn(target) }))
      return
    }
    // what is selected, or the caret a letter is typed at, is where it stands (VS Code: the model's cursor, cursor.ts): beside a box or a note's mark the browser has no place of its own and takes the next
    // one it has, in the paragraph before too
    const own = target && type !== 'insertReplacementText' && (hostWindow.getSelection()?.isCollapsed ? target.collapsed && !type.startsWith('delete') : !type.startsWith('delete') || type.startsWith('deleteContent')) ? selectionPlaces() : null
    const isTakenElsewhere = !!own && !!targetPlaces?.[0] && !!targetPlaces[1] && !(samePlace(targetPlaces[0], own[0]) && samePlace(targetPlaces[1], own[1]))
    if (isTakenElsewhere) targetPlaces = own
    const typedAt = targetPlaces ?? (pendingInputs() === 0 ? selectionPlaces() : null)
    // typed at a caret format's place (Bold pressed at the caret, Ctrl+Space): one service edit types it with that format
    // (the browser would type it into the run before); anything else drops the caret format
    const pending = caretState.caretFormat
    // a place not known now (inputs still replayed): the caret format is kept for when it is
    if (typedAt?.[0]) caretState.caretFormat = null
    const atPending = !!pending && !!typedAt?.[0] && !!typedAt[1] && samePlace(typedAt[0], pending.at) && samePlace(typedAt[1], pending.at)
    if (atPending && type === 'insertParagraph') {
      event.preventDefault()
      const at = pending.at
      sendTyping()
      run(() => enterAt(at, pending), true, { places: [at, at] })
      return
    }
    const formatted = atPending && (type === 'insertText' || type === 'insertReplacementText') && !!text && !/[\r\n]/.test(text)
    if (formatted) {
      event.preventDefault()
      const at = pending.at
      sendTyping()
      // typing goes on (VS Code's typing merge): the step joins the typing before it here, the keys after it join it
      const continues = !!caretState.lastTyping && caretState.lastTyping.block === at.block && caretState.lastTyping.kind === 'insert' && caretState.lastTyping.caret === at.offset
        && !(caretState.lastTyping.endsWithSpace && !/^\s/.test(text))
      run(async () => {
        await checkEditable(at)
        // the typing before it went through the model (queued keys): its step goes on too (modelTypedTo)
        const continuesModel = continuingTyping(at, text).continuesUndoStep === true
        await editHere({ action: 'text', block: at.block, offset: at.offset, length: 0, text, ...sidesOfRange(at, at), continuesUndoStep: continues || continuesModel, ...caretFormatFields(pending) })
        const after = { block: at.block, offset: at.offset + text.length }
        typedInModel(after, text)
        return text === ' ' ? listFromMarker(after) : after
      }, true, { places: [at, at] })
      // the keys typed next in the page continue this step (set after run, which ends the page's typing)
      caretState.lastTyping = { block: at.block, kind: 'insert', caret: at.offset + text.length, endsWithSpace: /\s$/.test(text) }
      return
    }
    if (!caretWordDelete && !isTakenElsewhere && typeInPage(type, text, typedAt?.[0] ?? null, typedAt?.[1] ?? null)) {
      // the browser draws it; its drawing is read back (O(paragraph)) only where it may differ from the key's model edit:
      // no target range told where it goes, or a delete (a grapheme Backspace may take more than the range)
      if (caretState.typing) caretState.typing.checkDrawn = !targetPlaces || type.startsWith('delete')
      if (type.startsWith('delete') && typedAt?.[0] && typedAt[1] && deleteLookInPage(typedAt[0], typedAt[1])) {
        event.preventDefault()
        onInput(event)
        return
      }
      if (text === ' ' && type === 'insertText' && caretState.typing && caretState.typedCaret && kindAt(caretState.typedCaret.block) !== 'table' && typedListMarker(caretState.typing.text.slice(0, Math.min(caretState.typedCaret.offset, LONGEST_TYPED_LIST_MARKER + 1))))
        typedMarkerAt = caretState.typedCaret
      return
    }
    viaModel.keysViaModel++
    if (caretWordDelete) viaModel.refusedBecause = 'word delete'
    else if (isTakenElsewhere) viaModel.refusedBecause = 'the browser would type elsewhere'
    viaModelReasons[viaModel.refusedBecause] = (viaModelReasons[viaModel.refusedBecause] ?? 0) + 1
    editTrail('key via the model', () => ({ type, text, at: typedAt?.[0] ?? null, pendingInputs: pendingInputs(), known: typedAt?.[0] ? session.knownText(typedAt[0].block) ?? null : null, shown: typedAt?.[0] && blockElement(typedAt[0].block) ? domText(blockElement(typedAt[0].block)!) : null }))
    event.preventDefault()
    // the caret's paragraph drawn again without the typing still buffered or in flight (a relayout drew the copy): the
    // drawing's caret is stale - the typing goes first, and this key at the caret the typing left (VS Code: the model's
    // cursor, cursor.ts), never at the stale drawing's place
    const lost = pendingInputs() === 0 && !caretState.virtual ? lostTypingCaret() : null
    if (lost) sendTyping()
    const caretAt = lost ? [{ ...lost, inModel: true }, { ...lost, inModel: true }] as [Place, Place] : pendingInputs() === 0 && !caretState.virtual ? selectionPlaces() : null
    if (!lost && structureInPage(type, caretAt?.[0] ?? null, caretAt?.[1] ?? null, undefined, text)) return       // the page draws it
    const selected = virtualToTake()
    caretState.virtual = null
    // VS Code: a key edits the model at the model's cursor (cursor.ts type -> _executeEditOperation), never at a place read
    // from the drawing later. Known now (nothing queued): the place it was typed at. Queued behind other inputs: the
    // caret the input before it left in the model (the drawing may still show an older caret, or none).
    const typedPlaces: readonly [Place | null, Place | null] | null = lost ? caretAt : pendingInputs() === 0 && !caretState.virtual
      ? (targetPlaces?.[0] && targetPlaces[1] ? targetPlaces : caretAt) : null
    const queuedMoves = caretMoves()
    // (a delete beside a caret, an autocorrection: the browser's range, nothing was selected)
    const ofSelection = !(targetPlaces && hostWindow.getSelection()?.isCollapsed)
    // queued, and the model's caret not known in its turn: what is drawn then, or, with a word composed there meanwhile, where it was now
    const asked = !selected && !typedPlaces ? placesNow() : null
    const isBehindOlder = [...waiting].some(({ moves }) => moves !== undefined && moves < queuedMoves)
    /** Where it goes when no input before it tells: with the caret moved on since, only where it was read, by an edit that moved it (onSpliced). */
    const unled = () => refusedAt() !== queuedMoves && (isBehindOlder || caretMoves() !== queuedMoves) ? asked : caretMoves() !== queuedMoves ? null
      : asked && (caretState.composeBox || isBlockHeld(asked[0].block)) ? asked : placesNow() ?? asked
    run(keptSelected(selected, async () => {
      const model = modelRangeFor(queuedMoves)
      const places = selected ? await rangeOf(selected)
        : typedPlaces?.[0] && typedPlaces[1] ? typedPlaces
          : model ?? unled()
      const start = places?.[0], end = places?.[1]
      if (!start || !end) {
        console.warn('[FastDocView] a key was refused: the caret is not in the text', { type, text })
        throw caretState.isCaretGone ? new RefusedAsChanged() : new RefusedEdit()
      }
      if (start.isLost || end.isLost) throw new RefusedAsChanged()      // (looked for in its turn, and not found: settleLost)
      follow(start, end)
      editsOver(start, end)
      const collapsed = isNothing(start, end)
      if (type.startsWith('delete') && isEmptiedAt(start)) return caretOf(start)
      switch (type) {
        case 'insertText':
        case 'insertReplacementText': {
          if (!collapsed || /[\r\n]/.test(text)) {
            caretState.modelTypedTo = null
            return replace(start, end, text, { ofSelection })
          }
          // a caret format set here meanwhile (Ctrl+B right after the keys before): this text takes it, in the same edit
          const pendingFormat = caretFormatAt(start)
          if (pendingFormat) caretState.caretFormat = null
          const after = await replace(start, end, text, { ...continuingTyping(start, text), ...(pendingFormat ? caretFormatFields(pendingFormat) : {}) })
          typedInModel(after, text)
          return text === ' ' ? listFromMarker(after) : after
        }
        case 'insertLineBreak':
          return replace(start, end, '\n', { ofSelection })
        case 'insertParagraph':
          return collapsed ? enterAt(start) : replaceLines(start, end, ['', ''], undefined, { ofSelection })
        case 'insertFromPaste':
          return insertLines(start, end, text)
        case 'deleteContentBackward':
          return collapsed ? deleteBackward(start) : replace(start, end, '', { ofSelection })
        case 'deleteContentForward':
          return collapsed ? deleteForward(start) : replace(start, end, '', { ofSelection })
        case 'deleteWordBackward':
        case 'deleteWordForward':
          return collapsed ? deleteWordAt(start, type === 'deleteWordBackward') : replace(start, end, '', { ofSelection })
        default:
          if (type.startsWith('delete')) return collapsed ? null : replace(start, end, '', { ofSelection })
          return null
      }
    }), true, { places: typedPlaces?.[0] && typedPlaces[1] ? [typedPlaces[0], typedPlaces[1]] : asked, selected, isLoose: !!asked }, opensOf(selected))
  }

  const {
    dragInput, goesOverTableEdge, onDragStart,
  } = useFastDocViewDragAndDrop({
    session, hostWindow, caretState, kindAt, blockElement, placeOf, selectionPlaces, opensOf, unlessRefused, checkRange, isSelectionOverRows, viewSent, waiting, replace,
    insertLines, isOverCells, run, clipboardEnds: (...all) => clipboardEnds(...all), cutOffsets: (...all) => cutOffsets(...all), inTurn,
  })

  const {
    stepCell, insertTable, insertColumnAt, splitCell, applyTableCommand,
  } = useFastDocViewTableCommands({
    options, session, host, hostWindow, caretState, nextFrame, kindAt, blockElement, elementShowing, selectionPlaces, opensNow, checkEditable, placeInFile, isDrawnAsFetched,
    textAt, formatRefusal, rangeOf, pendingInputs: () => pendingInputs(), replay, revealCaretLine, bringIn, editHere, follow, caretPlace, selectionMade, commandRange,
    modelCaretFor, caretMoves: () => caretMoves(), run, inTurn, captureFormatTarget: (...all) => captureFormatTarget(...all), selectPlaces,
  })

  const {
    kindDrawn, shownRoot, isRtlAt, lockedAtCaret, caretRoot, isDrawnCharacterAtCaret, caretStepHere, placeCaretFrom, stepTo, wordMoveHere,
  } = useFastDocViewCaretSteps({
    options, host, hostWindow, caretState, kindAt, blockElement, placeOf, endOfDrawn, nextParagraph, previousParagraph, textKnownHere, revealCaretLine,
    bringIn, placeCaret, landWhenDrawn: (...all) => landWhenDrawn(...all), cellMoveHere: (...all) => cellMoveHere(...all), wordStep: (...all) => wordStep(...all),
  })

  const {
    landWhenDrawn, cellMoveHere, lineMoveHere, pageMoveHere, pageLines,
  } = useFastDocViewLineMoves({
    options, host, hostWindow, caretState, nextFrame, kindAt, count, blockElement, placeOf, endOfDrawn, shownCaretBox, revealCaretLine, bringIn, selectionMade, cells,
    selectionRests, caretMoves: () => caretMoves(), selectionIsDrawn, kindDrawn, shownRoot, isRtlAt, caretRoot, placeCaretFrom, stepTo,
  })

  /** The trail's account of a range's ends: the node, the copy of the block (its place among all drawn) and its page. */
  function rangeDrawnIn(target: AbstractRange) {
    const end = (node: Node, offset: number) => {
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
      const row = element?.closest<HTMLElement>(BLOCK_ROW) ?? null
      const page = element?.closest<HTMLElement>('.paged-page')
      return `${node.nodeName}.${element?.className ?? ''}:${offset} block ${row ? rowBlock(row) : null} copy ${row ? [...host.value?.querySelectorAll(BLOCK_ROW) ?? []].indexOf(row) : null} page ${page?.dataset.pageKey ?? null}${page?.dataset.retiring ? ' retiring' : ''}`
    }
    return { from: end(target.startContainer, target.startOffset), to: end(target.endContainer, target.endOffset) }
  }

  /** Whether a delete's range takes a part drawn, not typed, of the one copy of a block it is in. */
  function takesDrawnOnlyPart(target: StaticRange): boolean {
    const rowOf = (node: Node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(BLOCK_ROW) ?? null
    const row = rowOf(target.startContainer)
    if (!row || rowOf(target.endContainer) !== row) return false
    const range = hostWindow.document.createRange()
    range.setStart(target.startContainer, target.startOffset)
    range.setEnd(target.endContainer, target.endOffset)
    return [...row.querySelectorAll(`[contenteditable="false"], ${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}`)].some((part) => range.intersectsNode(part))
  }

  const {
    insertNote, setNoteProperties, caretToNoteReferenceInRow, caretToNoteReference, editNote, copyBesideText, editBesideText, undoInNote,
  } = useFastDocViewNoteCommands({
    options, fastDocument, hostWindow, caretState, nextFrame, kindAt, blockElement, checkEditable, formatRefusal, pendingInputs: () => pendingInputs(), movesPressed,
    revealCaretLine, bringIn, editHere, follow, caretPlace, selectionMade, placeCaret, placesNow, inputs: () => inputs(), modelCaretFor, leftPlaces, run, readInTurn,
    rangeInTurn: (...all) => rangeInTurn(...all), inTurn,
  })

  function rangeNow(): Range | null {
    const selection = hostWindow.getSelection()
    return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  }

  const {
    copySelection, captureSelection, cutInTurn, keptSelected, cutRange, clipboardEnds, cutOffsets, onCopyOrCut,
  } = useFastDocViewCopyAndCut({
    session, host, hostWindow, caretState, kindAt, blockElement, selectionPlaces, opensNow, isWholeDocument, opensOf, refusals: () => refusals(), unlessRefused, isNothing,
    ofSelected, isEmptyRange, copyEnds, checkRange, rangeOf, splices: () => splices(), sendTyping, takeBackTyping, takeBackDelete, drawnTextKnown,
    isSelectionOverRows, typeInPage, startPending: () => startPending(), replay, queue, movesPressed, editHere, waiting, structureInPage, deleteLookInPage, cells, placeCaret,
    placesNow, caretMoves: () => caretMoves(), leftAt, leftPlaces, run, readInTurn, readFromDrawing, editsOver, isFollowed, 
    rangeInTurn: (...all) => rangeInTurn(...all), isSelectionToCome: (...all) => isSelectionToCome(...all), isLeftLost, replacingAction, windowPresses: () => windowPresses,
    givesFocusBack: (...all) => givesFocusBack(...all), selectTarget: (...all) => selectTarget(...all),
  })

  const {
    moveFromVirtual, caretToEdge, caretMoveOf, wordStep, textWithThingsOf, moveInTurn,
  } = useFastDocViewMovesInTurn({
    options, fastDocument, host, hostWindow, caretState, kindAt, count, blockElement, elementShowing, selectionPlaces, documentEnd, placeOfEdge, elementOfHtml,
    textOfCaretBlock, sendTyping, textKnownHere, queue, placeCaretWhenDrawn, caretSoon, waiting, selectionMade, caretOutOfBodyMarkup, caretOutOfLabel, selectionRests,
    inputs: () => inputs(), modelCaretFor, modelSelectionFor, modelRangeFor, caretMoves: () => caretMoves(), leftAt, leaveAt, leftPlaces, selectionIsDrawn,
    isSelectedBackward, run, isRtlAt, lockedAtCaret, caretStepHere, wordMoveHere, cellMoveHere, lineMoveHere, pageMoveHere, pageLines,
    shownRoot, placeOf, drawnOffset, nextFrame,
  })

  const {
    pasteContent,
  } = useFastDocViewPaste({
    caretState, kindAt, opensOfRow, opensOf, refusals: () => refusals(), noteKeyLost, ofSelected, checkRange, rangeOf, pendingInputs: () => pendingInputs(), movesPressed,
    editHere, waiting, replaceLines, follow, placesNow, modelRangeFor, virtualToTake, leftPlaces, run, editsOver, rangeInTurn, inTurn,
  })

  /** The key puts text in or takes some out where the caret is (an IME's key: 'Process'). */
  function wouldEdit(event: KeyboardEvent): boolean {
    const control = event.ctrlKey || event.metaKey
    if (['Enter', 'Backspace', 'Delete', 'Process', 'Dead'].includes(event.key)) return true
    if (event.key === 'Insert') return event.shiftKey && !control      // (a paste)
    if (event.key === 'Tab') return !control && !event.altKey
    if (event.getModifierState('AltGraph')) return event.key.length === 1
    return control ? !event.altKey && event.code === 'KeyV' : !event.altKey && event.key.length === 1
  }

  function onKeyDown(event: KeyboardEvent) {
    // any key but a modifier ends a drag: it takes what was dragged till then (editorDom.ts GlobalEditorPointerMoveMonitor.startMonitoring)
    if (!MODIFIER_KEYS.has(event.key)) endDrag()
    isKeyRepeat = event.repeat
    isPlainEnter = isEnterAlone(event)
    caretState.keyLetter = event.isComposing || event.keyCode === 229 ? null : event.key
    if (!event.repeat) caretState.isHeldOff = false
    else if (caretState.isHeldOff) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // (not left to the browser: with the focus here and nothing selected Chromium types at the start of the document)
    if (caretState.isCaretGone && wouldEdit(event) && hostWindow.document.activeElement === host.value) {
      event.preventDefault()
      showToast(t('notebooks.changedMeanwhile'), { variant: 'error', duration: 6000 })      // (as every refusal: another message does not hold it up)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) caretOffSectionBreak()
    caretOutOfLabel(!NAVIGATION_KEYS.has(event.key))      // (a key may come before the last move's selectionchange ran)
    caretOffTableSide()      // (so too)
    if (!NAVIGATION_KEYS.has(event.key)) caretOffMarkup()      // (so too)
    // the keys that move the caret or the selection, or edit without a beforeinput (typing counts in onBeforeInput): Ctrl+S,
    // Ctrl+C, Escape or a modifier alone leave a selection waiting to be put back after a format
    if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab'
        || ((event.ctrlKey || event.metaKey) && ['KeyA', 'KeyZ', 'KeyY'].includes(event.code))) caretState.userActs++
    noteUntoldMove()
    const movesBefore = caretMoves()
    // input still pending: the drawing is behind the model - the move waits its turn and starts from the model's caret
    const move = NAVIGATION_KEYS.has(event.key) && (startPending() || pendingInputs() > 0 || replay.pending || caretState.awaitingCaret > 0) ? caretMoveOf(event) : null
    if (move) {
      event.preventDefault()
      event.stopPropagation()
      editTrail('move in turn', () => ({ key: event.key, pendingInputs: pendingInputs(), awaitingCaret: caretState.awaitingCaret, replay: replay.pending }))
      queue({ type: 'action', data: null, action: () => moveInTurn(move, movesBefore) })
      return
    }
    if (NAVIGATION_KEYS.has(event.key)) userMovedCaret()      // the user moves the caret: the drawing's is the caret
    const control = event.ctrlKey || event.metaKey
    // from a row whose page is not drawn: the page brought in with the caret, and the move made there (VS Code: a move goes by the model and then shows the cursor, coreCommands.ts CursorMoveImpl.runCoreEditorCommand: setCursorStates, revealAllCursors)
    const fromElsewhere = !event.altKey && !caretState.virtual && !caretState.compositionStart && isCaretInRowElsewhere() ? caretMoveOf(event) : null
    const selected = fromElsewhere && selectionPlaces(false)
    if (selected) {
      event.preventDefault()
      event.stopPropagation()
      const moves = caretMoves(), [from, caret] = selected[0].isPoint ? [selected[1], selected[0]] : selected
      const place: Place = { ...placeOnly(caret), ...(!samePlace(from, caret) && { from: placeOnly(from) }) }
      caretState.modelCaret = place
      caretState.modelCaretMoves = moves
      caretSoon(place)
      queue({ type: 'action', data: null, action: () => moveInTurn(fromElsewhere, moves) })
      return
    }
    const fromVirtual = caretState.virtual && !event.shiftKey && !event.altKey ? caretMoveOf(event) : null
    if (fromVirtual) {
      event.preventDefault()
      event.stopPropagation()
      moveFromVirtual(caretState.virtual!, fromVirtual)
      return
    }
    if (caretState.virtual && NAVIGATION_KEYS.has(event.key) && !(control && event.shiftKey && (event.key === 'Home' || event.key === 'End'))) caretState.virtual = null
    // by the key's place, not its letter: a Hebrew layout types other letters on these keys
    if (control && !event.altKey && (event.code === 'KeyZ' || event.code === 'KeyY')) {
      event.preventDefault()
      event.stopPropagation()
      const redo = event.code === 'KeyY' || event.shiftKey, sent = viewSent()
      const word = redo ? null : takeComposed()
      const isToldLost = isPlaceLost(caretMoves())
      inTurn(() => undoOrRedo(redo, 1, sent, word, isToldLost))
    } else if (control && !event.altKey && event.code === 'KeyS') {
      event.preventDefault()
      event.stopPropagation()
      inTurn(() => {
        sendTyping()
        // (a letter still on its way to the edits, its paragraph's text asked for first: the save holds it too. VS Code: the model has a letter in its key)
        void session.save(pendingInputs() > 0 ? editsDone() : undefined).catch((error) => console.error('[FastDocView] save failed', error))
      })
    } else if (control && !event.altKey && !event.shiftKey && event.code === 'KeyA') {
      event.preventDefault()
      event.stopPropagation()
      caretState.selectionActs++
      userMovedCaret()
      const moves = caretMoves()
      inTurn(() => { if (caretMoves() === moves) selectAll(); else leaveAt(moves, null).selected = { start: 'documentStart', end: 'documentEnd', shown: null } })      // (the user has moved the caret since)
    } else if (event.key === 'Tab' && !control && !event.altKey) {
      event.preventDefault()
      tabKey(event.shiftKey)
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !control && !event.altKey && !caretState.compositionStart
               && lineMoveHere(event.key === 'ArrowDown', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !control && !event.altKey && !caretState.compositionStart && !caretState.virtual
               && caretStepHere(event.key === 'ArrowRight' ? 'right' : 'left', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'Home' || event.key === 'End') && control) {
      event.preventDefault()
      event.stopPropagation()
      const toEnd = event.key === 'End', moves = caretMoves()
      // in turn after the queued inputs too (the anchor is the caret they leave in the model)
      if (event.shiftKey) {
        if (startPending() || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending) queue({ type: 'action', data: null, action: () => {
          if (caretMoves() === moves) { extendToDocumentEdge(toEnd, movesBefore); return }
          const anchor = anchorLeftAt(movesBefore), left = leaveAt(moves, null)
          if (anchor) left.selected = { start: toEnd ? anchor : 'documentStart', end: toEnd ? 'documentEnd' : anchor, shown: null, isBackward: !toEnd }
        } })
        else extendToDocumentEdge(toEnd, movesBefore)
      }
      else inTurn(() => caretToEdge(toEnd ? 'documentEnd' : 'documentStart', moves))
    } else if (control && !event.altKey && !caretState.virtual && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')
               && wordMoveHere(event.code === 'ArrowRight' ? 'right' : 'left', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'PageUp' || event.key === 'PageDown') && !control && !event.altKey && !caretState.virtual
               && pageMoveHere(event.key === 'PageDown', event.shiftKey, caretMoveOf(event)!.times)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'Home' || event.key === 'End') && event.shiftKey && !control && !event.altKey && !caretState.compositionStart
               && cellMoveHere(event.key === 'End' ? 'textEnd' : 'textStart')) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'End' || event.key === 'Home') && !control && !event.altKey && !caretState.compositionStart && !caretState.virtual && ((event.key === 'End' && caretRoot()?.matches('.paged-block')) || lockedAtCaret())) {
      // the line's end, then that place brought into view (VS Code coreCommands.ts EndCommand: moveToEndOfLine, revealAll): on
      // a page's last line the browser scrolled to the place's other box, the next line's start, which this page hides
      event.preventDefault()
      event.stopPropagation()
      const locked = lockedAtCaret(), selection = hostWindow.getSelection()!, toEnd = event.key === 'End'
      if (locked) moveToLineEnd(selection, locked, toEnd, event.shiftKey)
      else selection.modify(event.shiftKey ? 'extend' : 'move', toEnd ? 'forward' : 'backward', 'lineboundary')
      revealCaretLine()
    } else if (event.key === 'Home' || event.key === 'End' || (control && (event.code === 'ArrowLeft' || event.code === 'ArrowRight'))) {
      // the caret's line start / end and word moves, not the scroller's or the page's jumps
      event.stopPropagation()
    }
  }

  // Listened on the scroller's own element, before its viewport (capture): Home / End stay the caret's.
  const listenOn = () => host.value?.parentElement ?? null
  useEventListener(listenOn, 'keydown', onKeyDown, { capture: true })
  // a left click selects anew; a right click (the context menu) keeps the selection
  useEventListener(hostWindow.document, 'mousedown', () => { windowPresses++; caretState.isHeldOff = isKeyRepeat = false }, { capture: true })
  useEventListener(host, 'mousedown', (event: MouseEvent) => { caretState.userActs++; caretState.clicks = event.detail; if (event.button === 0) { caretState.virtual = null; caretState.isParagraphClicked = event.detail >= 3 } })
  useEventListener(host, 'dblclick', (event: MouseEvent) => { if (selectClickedField(event, hostWindow.getSelection())) caretState.userActs++ })
  useEventListener(listenOn, 'keydown', (event: KeyboardEvent) => { if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab') caretState.isParagraphClicked = false }, { capture: true })
  useEventListener(host, 'beforeinput', onBeforeInput as (event: Event) => void)
  useEventListener(host, 'input', onInput)
  useEventListener(host, 'compositionstart', onCompositionStart)
  useEventListener(host, 'compositionend', onCompositionEnd as (event: Event) => void)
  useEventListener(host, 'dragstart', onDragStart)
  useEventListener(host, 'copy', (event: ClipboardEvent) => onCopyOrCut(event, false))
  useEventListener(host, 'cut', (event: ClipboardEvent) => onCopyOrCut(event, true))

  /**
   * Typing drawn and not sent (an IME still composing too: what it has so far) goes to the owner now: it closes or saves next. Resolves once
   * every edit it makes is queued on the session (an edit still running, a select-all cut's range read first): a close
   * queued after them.
   */
  const noEditsWait = () => !startPending() && caretState.awaitingCaret === 0 && !replay.pending && pendingInputs() === 0
  const inputIdle = () => noEditsWait() && pendingReads() === 0
  function flush(): Promise<void> {
    // a hidden window draws no frames: the caret waits give up (a visible one lands them as usual)
    if (hostWindow.document.visibilityState === 'hidden') stopFrameWaits(false)
    const word = caretState.compositionStart?.composed === undefined ? null : caretState.compositionStart
    const isBehindKeys = replay.pending      // (the keys pressed before it go first)
    if (word && !isBehindKeys) putComposed(word, word.composed!)
    sendTyping()
    const noteSent = options.beforeFlush?.()
    // the edits still running, not their carets (a caret waits for frames, which stop in a hidden or closing window)
    flushWaitingKeys(isBehindKeys ? word : null)
    return Promise.all([editsDone(), noteSent?.then(() => editsDone())]).then(() => undefined)
  }

  function isBlockHeld(index: number): boolean {
    return caretState.typing?.block === index || sentTyping.has(index) || caretState.compositionStart?.drawnIn === index
  }

  /** The block an IME composes in now, in its drawing: the Pages view keeps its page as it is meanwhile. */
  function composedBlock(): number | null {
    return caretState.compositionStart?.drawnIn ?? null
  }

  /** Counts every mouse press in the window, the ribbon's too. */
  let windowPresses = 0

  const {
    drawingsOf, untilDrawn, restoreSelection, putSelectionBack, keepSelected, givesFocusBack, selectTarget, focusBackSoon, selectionBack, selectFromUndrawn, reselect,
  } = useFastDocViewSelectionBack({
    fastDocument, host, hostWindow, caretState, nextFrame, blockElement, selectionPlaces, isOfThisFile, selectVirtual, drawVirtual, selectDocument, viewSent,
    placeCaretWhenDrawn, bringIn, waiting, selectionMade, placeCaret, caretMoves: () => caretMoves(), selectPlaces,
  })

  const {
    caretFormatAt, dropCaretFormatAwayFrom, caretFormatVersion, setCaretFormat, caretFormatHere, caretFormatFields,
  } = useFastDocViewCaretFormat({
    caretState, selectionPlaces, pendingInputs: () => pendingInputs(), replay, movesPressed, waiting, modelRangeFor, caretMoves: () => caretMoves(), asInput, inTurn,
    captureFormatTarget: (...all) => captureFormatTarget(...all),
  })
  const {
    captureFormatTarget, firstTextInSelection, selectionLooks, pendingFormatHere, sentFormats, formatsAhead, isFormatAhead, formatPlaces, applyRunFormat, clearFormatting,
    applyParagraphStyle, createParagraphStyle, updateParagraphStyle, changeOwnStyle, applyParagraphFormat, sortParagraphs,
  } = useFastDocViewFormatEdits({
    session, fastDocument, host, hostWindow, caretState, kindAt, blockElement, opensNow, opensOfPlaces, isWholeDocument, opensOf, isOfThisFile, placeInFile, placeToFormat,
    isDrawnAsFetched, formatRefusal, rangeOf, viewSent, pendingInputs: () => pendingInputs(), replay, editHere, follow, commandRange, placesNow, modelRangeFor,
    caretMoves: () => caretMoves(), leftPlaces, run, rangeInTurn, inTurn, isBlockHeld, drawingsOf, untilDrawn, putSelectionBack,
    keepSelected, focusBackSoon, reselect, caretFormatVersion, setCaretFormat, caretFormatHere, movesPressed,
  })
  const {
    othersEdits, splices,
  } = useFastDocViewPlacesThroughEdits({
    options, fastDocument, caretState, count, selectionPlaces, isWholeDocument, undoUnknown, sentEdits, inRows, rowsNotDrawnYet, making: () => making, waiting, sidesOf,
    caretPlace, selectionMade, running: () => running(), sentTyping, sentHolds, holdSent, sentInFlight, handOverTyping, typedRootDirty, keepRenumberedCaret, keepCaretBehind,
    keepUsersSelection, readIn, isReadWith, caretMoves, composedEdits, savedWordAfter, landedSelection, sentFormats, formatsAhead,
    untoldChange: (...all) => untoldChange(...all),
  })
  const {
    untoldChange, settleChanges, readBesideLater, undoOrRedo,
  } = useFastDocViewUndo({
    options, caretState, kindAt, count, blockElement, selectionPlaces, textOfCaretBlock, rangeOf, othersEdits: () => othersEdits(), textKnownHere, viewSent, movesPressed,
    editHere, waiting, running: () => running(), undrawnIn, modelCaretFor, caretMoves: () => caretMoves(), run, continuingTyping, sentFormats, isPlaceLost, placeFound, modelSelectionFor,
    host, hostWindow, selectedNow, placeLost, reopenedAt: () => reopenedAt(),
  })

  session.attachEditor({ shapeOf, shownRange: () => fastDocument.shownRange?.() ?? options.pagesRange?.() ?? null, beforeRedraw: () => {
    void options.beforeFlush?.()
    sendTyping(true)
  }, opensAgain: keepCaretOverReopening, placeLost: () => placeLost(makingPressed), redrawn: () => {
    // every block drawn from the file again: a flight still out is not in that drawing - unknown until it lands
    // (never dropped: its key would then be typed on the stale drawing)
    sentInFlight.allUnknown()
    typedRootDirty()
    noteShownRows()
    fastDocument.redrawFromFile()
  }, flush, isBusy: () => !inputIdle() })

  const {
    deleteWordAt, wordEdge,
  } = useFastDocViewWordDeletes({
    checkEditable, textAt, replace, deleteBeside, deleteBefore, deleteAfter, textWithThingsOf,
  })

  const {
    startPending,
  } = useFastDocViewStartBlock({
    session, fastDocument, host, hostWindow, caretState, nextFrame, kindAt, count, textOfCaretBlock, placeCaretWhenDrawn, editHere, isListItem, leaveList, isEmptyListItem,
    listFromMarker, deleteCharacter, caretMoves, caretFormatAt, caretFormatFields, wordEdge,
  })

  return {
    /** A block the editor holds (typing drawn and not sent or not applied yet): its drawing is not replaced. */
    isBlockHeld,
    isFormatAhead,
    composedBlock,
    /** The text root the IME composes in now, or null. */
    composedRoot: () => caretState.composedRoot,
    /** The block the page's typing is in and its typed text (buffered or in flight), or null (none, or an IME composing). */
    typedText: (): { block: number; text: string; root: HTMLElement | null } | null => {
      if (!caretState.typedCaret || caretState.compositionStart) return null
      const text = caretState.typing?.block === caretState.typedCaret.block ? caretState.typing.text : sentInFlight.stateOf(caretState.typedCaret.block)
      return typeof text === 'string' && text !== 'unknown' ? { block: caretState.typedCaret.block, text, root: caretState.lastTypedInto } : null
    },
    /**
     * The copy the page's last key was typed into and what its paragraph says now, wherever the caret is since and whether the file has the letters or not (null: not known, or an IME
     * composing): a page drawn from what was read before them has an older text. VS Code draws a line from the model's text whenever it does (viewLine.ts ViewLine.renderLine: viewportData.getViewLineRenderingData).
     */
    typedCopy: (): { block: number; text: string; root: HTMLElement } | null => {
      if (!caretState.lastTypedInto || caretState.compositionStart) return null
      const text = caretState.typing?.block === caretState.lastTypedBlock ? caretState.typing.text : textKnownHere(caretState.lastTypedBlock)
      return text === undefined ? null : { block: caretState.lastTypedBlock, text, root: caretState.lastTypedInto }
    },
    /** Typing still buffered (100-500 ms) sent now, queued before anything asked after it (a find sees every key). */
    sendPendingTyping: () => sendTyping(),
    /** No key waiting (a caret landing, keys queued for replay, an edit running): the test hook's settle flag. */
    inputIdle,
    landOnMatch,
    drawHeld,
    holdSelection,
    moveHeldCells,
    findSelection,
    isSelectionFound: () => isSelectionFound(),
    userMovedCaret,
    /** Counts the user's own moves of the caret or the selection. */
    userMoves: () => caretMoves(),
    /** Inputs queued and not done yet (the live test's proof that a race was raced). */
    pendingInputs: () => pendingInputs(),
    keysViaModel: () => viaModel.keysViaModel,
    keysViaModelReasons: () => ({ ...viaModelReasons }),
    redrawWatchCost: () => ({ ...redrawWatchCost }),
    /** Unit tests: the typing in flight, the drawing check keys use, a failed drawn edit. */
    forTests: { undrawnRows: () => undrawnRows(), sentInFlight, drawnTextKnown, drawnEditFailed, lostTypingCaret, setTypedCaret: (place: Place | null) => { caretState.typedCaret = place }, typedCaret: () => caretState.typedCaret, onCompositionStart, compositionStart: () => caretState.compositionStart, onCompositionEnd, typeInPage, sendTyping, markRedrawn, markedRoots: () => markedRoots(), typedRootDirty },
    flush,
    insertNote,
    insertTable,
    applyTableCommand,
    insertColumnAt,
    splitCell,
    isInTable,
    /** The blocks the selection ends in: kept in the document's cache. */
    selectionEnds: () => textRange.value?.map((place) => place.block) ?? [],
    isOverCells,
    /** A table's rows gone over to draw which cells are selected, so far. */
    cellRowsDrawn: cells.rowsDrawn,
    editNote,
    editBesideText,
    copyBesideText,
    undoInNote,
    setNoteProperties,
    caretToNoteReferenceInRow,
    caretToNoteReference,
    /** The caret put at `place` once its row is drawn (a dialog closed: the caret back where it was). */
    caretTo: (place: Place) => caretSoon(place),
    /** The selection (select all and Ctrl+Shift+Home / End included; else the caret) to put back later with selectionTo. */
    selectionOrCaret: (): CapturedSelection | null => {
      if (caretState.virtual) return { selected: { start: caretState.virtual.start, end: caretState.virtual.end, shown: null, opens: caretState.virtual.opens, isBackward: caretState.virtual.isBackward }, places: null, opens: isWholeDocument(caretState.virtual) ? undefined : opensOf(caretState.virtual) }
      const places = placesNow() ?? (caretPlace.value ?? caretState.lastCaret ? [caretPlace.value ?? caretState.lastCaret!, caretPlace.value ?? caretState.lastCaret!] as [Place, Place] : null)
      return places ? { selected: null, places, opens: opensOfPlaces(places) } : null
    },
    /** A selection from selectionOrCaret put back whole, its rows drawn or not (a collapsed one as the caret). */
    selectionTo: (target: CapturedSelection) => {
      selectionBack(target).catch((error) => console.error('[FastDocView] putting the selection back failed', { target, error }))
    },
    /** The caret (a selection's end), else where it last was: where Next Footnote counts from. */
    caretOrLast: (): Place | null => (caretState.virtual ? null : placesNow(false)?.[1]) ?? caretPlace.value ?? caretState.lastCaret,
    /** Select all (the context menu's too): the whole document, as a virtual selection. */
    selectAll,
    /** The selection's text to the clipboard when the rows are not all drawn (select all, paragraphs): awaited before "into Word". */
    copySelection,
    readerMoved,
    /** The caret's row: pinned while editing (windowing never unmounts it). */
    caretBlock: computed(() => caretPlace.value?.block ?? null),
    captureFormatTarget,
    commandInTurn,
    placeToLookAt,
    caretFormatHere,
    pendingFormatHere,
    caretFormatVersion,
    firstTextInSelection,
    selectionLooks,
    applyRunFormat,
    clearFormatting,
    applyParagraphStyle,
    createParagraphStyle,
    updateParagraphStyle,
    changeOwnStyle,
    applyParagraphFormat,
    sortParagraphs,
    /** The context menu's cut: the selection to the clipboard and removed, as one edit, in its turn after the keys before it. */
    cutSelection: () => {
      inCopyEvent(hostWindow, cutInTurn)
    },
    pasteContent,
    /** Page Up / Page Down in a header or footer, the caret put at its page's text already: pageMoveHere. */
    pageMoveFrom: (down: boolean, left: { top: number; x: number; place: number }) => pageMoveHere(down, false, pageLines(), left),
    /** Undo, as Ctrl+Z (the paste options take a paste back before they make it again another way, VS Code postEditWidget.ts). */
    undo: () => undoOrRedo(false, 1, viewSent(), takeComposed()),
    /** The ribbon's Undo / Redo: as Ctrl+Z / Ctrl+Y, after the keys typed before the press. */
    undoInTurn: (redo: boolean, steps = 1) => { caretState.userActs++; const sent = viewSent(), word = redo ? null : takeComposed(), isToldLost = isPlaceLost(caretMoves()); inTurn(() => undoOrRedo(redo, steps, sent, word, isToldLost)) },
    /** The undo and redo steps, the keys typed before the press among them. */
    editHistory: () => new Promise<FastDocViewEditHistory>((resolve, reject) => inTurn(() => {
      sendTyping()
      inputs().then(() => session.editHistory?.() ?? NO_EDIT_HISTORY).then(resolve, reject)
    })),
    canUndo,
    canRedo,
    /** The context menu's paste: `text` (read from the clipboard) typed over the selection as a paste, in its turn. */
    pasteText: (text: string) => {
      const opens = opensOf(caretState.virtual)
      inTurn(() => typeReplayed({ type: 'insertFromPaste', data: text, opens }), true)
    },
    /** The caret put back where it was when its drawing went away (the Pages view drew its page again). */
    keepCaret: () => keepCaret(keptPlace() ?? caretState.lastCaret),
    /** The Pages view drew the page of the caret's line and moved the caret there: brought into view if that waited for it. */
    caretShown: () => { if (caretUndrawn() === viewSent()) revealCaretLine() },
    readUntoldSelection,
    /** The block and text offset of a DOM position in the editing host (a right-clicked word), or null outside every block's text. */
    placeAt: (node: Node, offset: number) => placeOf(node, offset),
    /**
     * Text `[offset, offset + length)` of paragraph `block` becomes `text` (a spelling suggestion picked): the editor's own
     * edit path, after the typing waiting to be sent - one undo step, saved as any edit.
     */
    replaceText: (block: number, offset: number, length: number, text: string) => {
      const at: [Place, Place] = [{ block, offset }, { block, offset: offset + length }]
      run(() => replace(...at, text), false, { places: at }, opensOfRow(block))
    },
    /**
     * Find / replace (useFastDocViewFindReplace): one replace edit the service makes over its own matches, after the
     * typing sent before it and the edits running (one undo step); resolves with the edit's result. The caret is not
     * moved. Not queued behind keys waiting for their caret (those may be dropped, and this must always settle).
     * `opens`: session.opens when the matches were found; the file opened again since: FastDocViewTextChanged.
     */
    replaceMatches: (action: Extract<FastDocViewEditAction, { action: 'replaceMatches' | 'replaceEach' | 'replacePlain' }>, opens = opensNow()): Promise<FastDocViewEditResult> =>
      new Promise((resolve, reject) => {
        run(async () => {
          try { resolve(await editHere(action)) } catch (error) { reject(error) }
          return null
        }, false, undefined, opens)
      }),
  }
}
