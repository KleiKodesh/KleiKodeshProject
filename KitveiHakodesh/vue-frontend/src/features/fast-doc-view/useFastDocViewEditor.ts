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
 */
import { computed, nextTick, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import {
  FAST_DOC_VIEW_DOCUMENT_EDGE, isEditRefused, NO_EDIT_HISTORY,
  type FastDocViewSelectionCopy, type FastDocViewSelectionSides, type FastDocViewEditPlaces, type FastDocViewEditAction, type FastDocViewEditHistory, type FastDocViewEditResult, type FastDocViewTableCommand, type FastDocViewNoteEdit, type FastDocViewNoteKind, type FastDocViewNoteKindProperties, type FastDocViewParagraphStyleId, type FastDocViewParagraphFormat, type FastDocViewPastedBlock, type FastDocViewPastedParagraph, type FastDocViewPastedTable, type FastDocViewRunFormat,
} from '@/webview-host/notebooksApi'
import { inCopyEvent, plainLettersHtml, startClipboardWriting, type ClipboardWriting } from './fastDocViewClipboardWriting'
import { documentRefusal, editRefusalReason, failureText, isRefusal } from './fastDocViewRefusals'
import type { ParagraphBefore, ParagraphsNow } from './fastDocViewReopened'
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { pastedTextLines } from './fastDocViewPasteText'
import { afterEmptyDrawnPart, alignDrawing, placesAt, placesBehindAll, deletedBeside, thingsNear, placesBefore, heldForWord, domPositionBeside, placeOverThing, placeOverUndrawn, stepOverThing, stepOverBreak, fieldPartsBefore, CELL_MARK, PARAGRAPH_MARK, cellParagraphIn, crossesCellParagraph, cutDrawnParagraphs, sameCellParagraph, lineAround, positionBeforeEmptyDrawnPart, domOffset, domPosition, domText, joinDrawnParagraphs, placeCaret as putCaret, placeInOther, splitDrawnParagraph, UNLABELLED_ITEM_ATTRIBUTE, meetsLinkEdge, alignDrawn, drawnTextBeside, readDrawing, readsAs, type DrawnText, type MovedInText, drawnCharacterBeside, rangeFieldBeside, FIELD_CHARACTER, takeOwnLineOfTyped, moveToLineEnd, paragraphWithLocked, isOnMarksLine, moveIntoBreaksRun } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, GHOST_TEXT_CLASS, MARK_LINE_CLASS, PAGE_MARK_LINE_CLASS, blockNoteReferences, isOverRows, rowBlock, rowTextRoot, selectClickedField, FAST_DOC_VIEW_RANGE_FIELD_CLASS, isEnterAlone, pressedInputType } from './fastDocViewEditableParts'
import { rootTypedInto } from './fastDocViewTypedRoots'
import { caretAfterTextChange, caretAfterTextChanges, followedPlace, followedRange, followedSelection, movedAction, movedBlock, joinedTextChange, replacedBetween, replacedBy, shownAfter, spliceAfter, textChangeAt, textChangeBack, textChangeBetween, textChangesBetween, type FastDocViewSplice, type FastDocViewTextChange } from './fastDocViewTextChange'
import { EDIT_TRAIL_ON, editTrail } from './editTrail'
import { selectedText } from './fastDocViewSelectedDrawing'
import { drawWithoutLook, drawRunFormat, isWrittenAlike, type DrawnRunFormat } from './fastDocViewFormatDrawing'
import { drawParagraphFormat, isListed, isRightToLeft } from './fastDocViewParagraphDrawing'
import { drawnLooksOf, firstTextInSelectionOf, looksWith } from './fastDocViewSelectionLooks'
import { createSentFormats, withPending, type PendingFormat, type SentFormat } from './sentFormats'
import { deleteWordLeftFrom, deleteWordRightTo, wordLeft, wordRight } from './fastDocViewWordOperations'
import { FastDocViewDrawnEditTakenBack, FastDocViewEditSkipped, FastDocViewPlaceOutsideParagraph, FastDocViewTextChanged, RefusedAsChanged, RefusedAsNotDrawn, RefusedEdit, type FastDocViewBeforeEdit, type FastDocViewEditingSession, type FastDocViewPasteBuilt, type FastDocViewPastedTables, type FastDocViewPasteMade } from './fastDocViewEditing'
import { LONGEST_TYPED_LIST_MARKER, typedListMarker } from './fastDocViewTypedLists'
import { placeMarksDrawn, placeMarksIn } from './fastDocViewPlaceMarks'
import { FastDocViewInputReplay } from './fastDocViewInputReplay'
import { caretBox, drawnCaretBox, hasLineBeside, nearestOnLine, paragraphOf, positionOffLine, shownTextEdge } from './fastDocViewCaretLines'
import { cellRanges, useFastDocViewCellSelection, type CellMove } from './useFastDocViewCellSelection'
import { edgeRowParagraph, isOnBlockEdgeLine, offsetAt, paragraphAt, tableLineStep } from './fastDocViewTableLines'
import { TextWithThings } from './fastDocViewTextWithThings'
import { FastDocViewTypingInFlight, characterStep, drawnTextMatch, moveOverDrawnRows } from './fastDocViewTypingInFlight'
import { FastDocViewStaleFetchError, type useFastDocViewDocument } from './useFastDocViewDocument'

/**
 * `fields`: a drawn place's fieldPartsBefore (a page number counts no text in the drawing, its saved result does in the file).
 * `drawn`: an end of a selection, the drawing its offset was read from: its row may be out of the page by the time the
 * selection is used (VS Code turns a view position into the model's when the cursor is set and edits by that, oneCursor.ts Cursor._setState ->
 * convertViewPositionToModelPosition; here the file's text is the service's, so what the conversion needs is kept instead).
 * `isDocumentEdge`: the document's own start or end: all that stands there goes with a deletion, what the offsets do not count too.
 * `inModel`: the offset counts the file's text as the edits before leave it (the model's caret, the document's end), not a drawing's.
 * `places`: how many of the things standing at `offset` that have no text (a picture, a note's mark) are before it (notebookDomText.ts placesBefore); not told: none.
 * `within`: between the letters one of them shows, nothing is typed there.
 * `shown`: the text its paragraph showed when it was read from the drawing (readFromDrawing), as the others' edits left it since.
 * `isLost`: another view changed what it stood in, and where it is now is not known: nothing is edited there; 'unlessSame': unless its paragraph still says `shown` (settleLost).
 * A caret put back after another view's edit: `isKept` (not scrolled to), `from`: the other end of the selection it is the caret of.
 * `sides`: the letter (or the paragraph's edge) before and after a caret as it was before another view's edit, followed as text (deleteBeside).
 * `told`: it stood in what an undo of this view changed, from which paragraphs alone is told: where, until that is read (settleChanges).
 * `isEmptied`: an end of a selection whose letters an edit before took out: a caret for what is put in, nothing for a delete or a cut to take.
 * `isBefore`: the caret moves counted of what waits and was put behind it, at the same offset since another view took out the letters between: that goes in behind it still.
 */
interface Place { /** Of a caret an input left: the selection stands as it was, nothing is put anywhere. */ isStanding?: true; places?: number; within?: number; /** A selection's start, its caret there: it was moved backwards. */ isPoint?: true; /** A selection's start: it is one cell of a table, selected as a cell. */ isCell?: true; isEmptied?: true; told?: { change: UntoldChange; block: number; offset: number }; sides?: CaretSides; block: number; offset: number; fields?: number; drawn?: DrawnText; isDocumentEdge?: true; inModel?: true; shown?: string; isLost?: true | 'unlessSame'; isKept?: true; from?: Place; isBefore?: ReadonlySet<number> }
interface CaretSides { backward?: [Place, Place]; forward: [Place, Place] }
/** A virtual selection's end: a place, or the document's own start / end (found when needed). */
type Edge = Place | 'documentStart' | 'documentEnd'
type TypingKind = 'insert' | 'delete'
/**
 * Fields of a one-paragraph "text" edit besides its place and text: a caret format, a continued typing step. `ofSelection` (a "replace"
 * too): the range was selected, not taken beside a caret (Backspace, Delete, an autocorrection), so its undo selects it again.
 */
/** `isPasted`: over cells the text goes into every one (LibreOffice fecopy.cxx SwFEShell::Paste), a typed one into the later alone: only a "replace" says so. */
type TypedTextFields = FastDocViewRunFormat & { continuesUndoStep?: boolean; clearFormat?: boolean; ofSelection?: boolean; isPasted?: boolean }
/** A virtual selection: its ends, and the DOM selection drawn for it (the mounted part). */
type VirtualSelection = {
  start: Edge; end: Edge; shown: { start: [Node, number]; end: [Node, number]; inside: Node[] } | null
  /** One object for a selection and its copies (moved with the blocks): a Tab replaced it, so an input that took it before that acts at the caret the Tab left. */
  fate?: { isReplaced: boolean }
  /** session.opens when it was made. */
  opens?: number
  /** Its caret is its start; else its end. (VS Code keeps where it was begun: cursorCommon.ts SingleCursorState.selectionStart.) */
  isBackward?: boolean
}
/** A selection taken at a key press or a click. */
type CapturedSelection = { selected: VirtualSelection | null; places: [Place, Place] | null
  /** session.opens when it was chosen; none: the whole document. */
  opens?: number
  /** One paragraph's, drawn: its letters as drawn. */
  drawn?: string }
/**
 * What waits for its turn: its places are moved, in place, with every edit made before it (onSpliced). `isLoose`: its ends are two
 * carets (a selection kept, a format), not text to be replaced. `keepsDropped`: a word dropped before it may still come again (droppedWord). `moves`: the user's caret moves counted when it was taken. `composed`: what the rows show in place of it already, not given to the session yet (a word; typing handed over, the caret moves counted at its last key `typedAt`).
 */
interface WaitingRange { places: readonly [Place, Place] | null; composed?: string; typedAt?: number; selected?: VirtualSelection | null; isLoose?: boolean; keepsDropped?: true; moves?: number }
/** Paragraphs an undo changed: `splice` gets its `replaced` once it is read; `was`: their texts before it (null: not known); `others`: the other views' edits till then. */
interface UntoldChange { splice: FastDocViewSplice; was: string[] | null; others: number }
/**
 * A selection being cut, waiting from the key press until its delete is made; `isChanged`: another view changed text in it that its two ends do
 * not tell of (isInCut); `acts`, `presses`: userActs and windowPresses at the key.
 */
type CapturedCut = CapturedSelection & { isChanged?: true; acts?: number; presses?: number; moves?: number; writing?: ClipboardWriting }

/** What an empty paragraph may show. */
const EMPTY_PARAGRAPH_PARTS = `.list-marker, .te-label, .${PAGE_MARK_LINE_CLASS}, .${GHOST_TEXT_CLASS}`

const elementOfNode = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
/** `places` of a place behind all that stands there. */
const ALL_PLACES = 0x7fffffff
const NAVIGATION_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])
const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'])

/** An input the editor replays once the caret is where it belongs (keys typed while a new row was still mounting). */
/** A format set at a caret, for the text typed there next; `moves`: caretMoves then. */
interface CaretFormat { at: Place; format: FastDocViewRunFormat; clear: boolean; moves: number }
/**
 * An IME's word. `behind`: the caret moves (caretMoves) when it began: an edit's caret since then is where the word goes; `drawnIn`: the block the
 * browser composes in, not drawn again until the composition ends; `row`: that row, whatever its number; `composed`: the word as the browser has drawn it so far; `isPut`: a save puts
 * it in, or has; `puts`: how many of those still wait. `saved`: as much of it as a save has put in the file. From then on `places`, where that is, is the word's only place: moved with every
 * edit (onSpliced), and what the word becomes replaces it (putWord). `others`: othersEdits when it began.
 */
interface ModelComposition extends WaitingRange { places: [Place, Place] | null; selected: VirtualSelection | null
  format?: CaretFormat; behind: number; others?: number; drawnIn?: number; row?: Element; composed?: string; saved?: string; isPut?: true; puts?: number
  /** Takes away the place it was given in its row (heldForWord). */
  letGo?: () => void }

export interface FastDocViewReplayedInput {
  type: string
  data: string | null
  /** The user's caret moves counted when it was pressed (queue): after another one it still goes where the caret was then (leftAt). */
  moves?: number
  /** A key the editor handles itself (undo, Tab, Ctrl+Home...): run in its turn, after the keys typed before it. */
  action?: () => void
  /** A cut queued with its range taken at the key press (run at close too, as one copy + replace); 'inTurn': of what is selected once the inputs before it are made. */
  cut?: CapturedCut | 'inTurn'
  /** A word composed (`data`) that waits for the keys before it: put in as a whole, over what a save has put in of it (at close too). */
  word?: ModelComposition
  /** Called when the input is taken out of the queue unmade (its keys dropped, or typed another way at close). */
  onTaken?: () => void
  /** What it puts on the clipboard, begun at its key: ended with it when it is not made (letInputGo). */
  writing?: ClipboardWriting
  /** The refusals told when the key was pressed; `isRepeat`: a held key's. */
  refusals?: number
  isRepeat?: boolean
  /** session.opens of what was selected when it was pressed. */
  opens?: number
  /** `viewSent` when the key was pressed: its caret comes into view unless the view was sent elsewhere after that. */
  sent?: number
}

/** A format the page drew at its key: its blocks as drawn. `isOutdated`: another window's edit changed the block's text since, so the file's drawing of it is let through. */
interface DrawnFormat { blocks: { block: number; html: string; isOutdated?: true }[] }
/** A shown paragraph of a format's range, with the letters of it in the range. */
interface ShownParagraph { block: number; html: string; isListed: boolean; from: number; to: number }

export function useFastDocViewEditor(options: {
  session: FastDocViewEditingSession
  fastDocument: Pick<ReturnType<typeof useFastDocViewDocument>,
    'blockAt' | 'isBlockFresh' | 'blockCount' | 'drawLocally' | 'drawFormatLocally' | 'redrawFromFile' | 'takeBackDrawn' | 'drawingAgainFailed' | 'refetchBlocks' | 'refetchRange' | 'shownRange' | 'onSpliced' | 'onWholeChange' | 'readBlocks' | 'origin' | 'summary'>
  /** The view's scrolling element: the editing host (the continuous view's scroller, or the Pages view's). */
  host: Ref<HTMLElement | null>
  /** Block `index`'s text root to work in, when the view draws a block more than once (the Pages view); undefined: the one drawn. */
  blockElement?: (index: number) => HTMLElement | null | undefined
  /** The Pages view: the copy of table `index` whose page shows the text at `offset` (null: no page drawn now); undefined in the continuous view. */
  copyShowing?: (index: number, offset: number) => HTMLElement | null | undefined
  /** The Pages view: settles once the pages that show block `index` carry its number again after an edit (their layout is in); null: they do. */
  renumbered?: (index: number) => Promise<void> | null
  /** Whether the caret put at (node, offset) is seen (the Pages view: false in what a page holds hidden). `endsLine`: at a wrapped line's end is on that line. */
  isShownAt?: (node: Node, offset: number, endsLine?: boolean) => boolean
  /** The Pages view's blocks [first, end) drawn now (useFastDocViewPagedEditing `drawnRange`); null in the continuous view, whose own are `shownRange`. */
  pagesRange?: () => readonly [number, number] | null
  /**
   * Brings a row into view (the caret's after an edit). The Pages view: the page showing the text at `offset`; one the scroller has already
   * stays where it is (it may be just beside the view), the caret's own line is shown once drawn (revealCaretLine).
   */
  revealIndex: (index: number, offset?: number) => Promise<unknown> | void
  /** Lands on a row anywhere in the document (Ctrl+Home / End). */
  scrollToIndex: (index: number, align: 'start' | 'end') => void
  /** How often the view was sent elsewhere (a jump asked for, the wheel): an edit made before that does not bring its caret into view. */
  viewSent?: () => number
  /** A note being typed in: its text not sent yet goes as an edit now (a close or save comes next); resolves once all of it is sent. */
  beforeFlush?: () => Promise<void> | undefined
  /** An undo or redo of which headers are shown, or of a header's text: the text's caret stays (FastDocViewEditResult.keepsCaret). */
  headersUndone?: (result: FastDocViewEditResult) => void
}) {
  const { session, fastDocument, host } = options
  const hostWindow = useHostWindow()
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
  /** A block whose text is typed in: a paragraph, or a table (its cells' paragraphs, notebookDomText). */
  const isTextKind = (kind: string | undefined) => kind === 'paragraph' || kind === 'table'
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
  /** The caret went away while the focus was elsewhere: the drawn one still stands in another paragraph (caretAway). */
  let isAwayAtFocus = false
  /** Takes the drawn caret out of the text; no place is read from where it stands (selectionPlaces), so lastCaret stays. */
  function caretAway(): void {
    // the focus is in another field (the ribbon, the find bar): a caret set here would take it. Done when it comes back
    isAwayAtFocus = !!host.value && hostWindow.document.activeElement !== host.value
    if (!host.value || isAwayAtFocus) return
    isCaretAway = true
    hostWindow.getSelection()?.collapse(host.value, 0)
  }

  /** The caret is at `place`, whose row is not among those shown: none is drawn until a key asks for it (caretSoon). */
  function leaveCaretUndrawn(place: Place): void {
    // the drawn one is still where the edit was made: a key typed there would go into that paragraph
    lastCaret = placeOnly(place)
    caretPlace.value = null
    caretAway()
  }

  /**
   * The element is in a row kept mounted out of the window for the selection's sake: a box of no size at the content's top (the scroller's
   * pinned-out-of-window). A caret there is not on the screen, and a letter the browser types there scrolls the view to that box.
   */
  function isKeptOutOfWindow(element: Element): boolean { return element.closest('.pinned-out-of-window') !== null }

  /** The place of a drawn caret whose row the view was scrolled away from. */
  function caretOutOfWindow(): Place | null {
    const selection = hostWindow.getSelection()
    const node = selection?.isCollapsed ? selection.anchorNode : null
    const element = node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
    return element && host.value?.contains(element) && isKeptOutOfWindow(element) ? selectionPlaces()?.[0] ?? null : null
  }

  /** The DOM selection's range as selectionPlaces read it last. */
  let seenRange: Range | null = null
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
  /** session.opens when the queued work running now was asked for (null: none runs). */
  let workOpens: number | null = null

  // ---- After an edit refused so: the keys waiting then, and a held key's repeats, were for the text as it was ----

  /** How many such refusals were told. */
  let refusals = 0
  /** `refusals` when the caret was put back where a drawn edit not made was (sendDrawn): those skipped behind that one do not move it. */
  let caretBackAt = 0
  /** One was told, and no key or button was pressed anew since. */
  let isHeldOff = false
  /** The key pressed last is a held one's repeat. */
  let isKeyRepeat = false
  let isPlainEnter = false
  /** The letter of the key pressed last, whose text is told right after it (null: a key an IME takes). An IME's text comes with none. */
  let keyLetter: string | null = null
  let keysLost = 0
  function noteRefused(): void { refusals++; isHeldOff = true }
  /**
   * What was selected is of a text that is gone: the caret alone stays, so that the user selects anew (put back, it would be refused again and again;
   * its drawn rows alone would be less than was selected).
   */
  function deselect(): void {
    virtual = null
    const selection = hostWindow.getSelection()
    if (!selection || selection.isCollapsed || !host.value?.contains(selection.anchorNode)) return
    const ends: [Node | null, number][] = [[selection.focusNode, selection.focusOffset], [selection.anchorNode, selection.anchorOffset]]
    const inText = ends.find(([node]) => node && host.value!.contains(node) && elementOfNode(node)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`))
    if (inText) selection.collapse(...inText)
    else selection.collapseToStart()
  }
  const tellKeysLost = useDebounceFn(() => { if (keysLost) tellKeysDropped(keysLost); keysLost = 0 }, 100)
  /** A key pressed before the refusal is not carried out (`count`: that many letters); told, but for a held key's repeats that type nothing. */
  function noteKeyLost(isRepeat: boolean, count = 1): void {
    if (isRepeat || count === 0) return
    keysLost += count
    void tellKeysLost()
  }
  /** A key's work, not done when an edit asked for before it was refused meanwhile. */
  function unlessRefused(work: () => Promise<Place | null>): () => Promise<Place | null> {
    const asked = refusals, isRepeat = isKeyRepeat
    return async () => {
      if (asked === refusals) return work()
      noteKeyLost(isRepeat)
      return null
    }
  }
  /** The edit takes or changes text that is there: never text of another opening of the file. (What is put in at a caret, the owner checks: useNotebookDocument.ts checkPlace.) */
  const isForText = (action: FastDocViewEditAction) => 'block' in action && action.action !== 'split' && action.action !== 'insertTable' && action.action !== 'insertNote' && !(action.action === 'text' && action.length === 0 && (action.placesBefore ?? 0) === (action.endPlacesBefore ?? 0))

  // ---- The virtual selection (Ctrl+A, Ctrl+Shift+Home / End): its ends, and the DOM selection drawn for it ----

  let virtual: VirtualSelection | null = null

  /** The DOM selection is still the one drawn for the virtual selection (else the user selected something else). */
  function virtualShown(): boolean {
    const shown = virtual?.shown
    const selection = hostWindow.getSelection()
    if (!shown || !selection || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    return range.startContainer === shown.start[0] && range.startOffset === shown.start[1]
      && range.endContainer === shown.end[0] && range.endOffset === shown.end[1]
  }

  /** Selects from `start` to `end`; the DOM shows the mounted part (`draw` selects it). */
  function selectVirtual(start: Edge, end: Edge, draw: (selection: Selection, root: HTMLElement) => void, opens = opensOfPlaces([start, end]), isBackward = false): void {
    sendTyping()
    modelCaret = null      // a selection made now (by the user or put back by code) is where the next key goes
    virtual = { start, end, shown: null, fate: { isReplaced: false }, opens, isBackward }
    virtualEnds.value = [start, end].filter((edge): edge is Place => typeof edge !== 'string')
    showVirtual(virtual, draw)
  }
  function showVirtual(made: VirtualSelection, draw: (selection: Selection, root: HTMLElement) => void): void {
    const root = host.value
    const selection = hostWindow.getSelection()
    if (!root || !selection) return
    draw(selection, root)
    if (selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    drawnSelection = drawnNow(range, root)
    made.shown = { start: [range.startContainer, range.startOffset], end: [range.endContainer, range.endOffset], inside: drawnSelection.inside }
    selectionRests()
  }
  /** `range` as it is drawn, and what holds its ends: where the browser puts them once their drawing goes. */
  function drawnNow(range: Range, root: HTMLElement): { range: StaticRange; inside: Node[] } {
    const inside: Node[] = []
    for (const node of [range.startContainer, range.endContainer])
      for (let above = node.parentNode; above && root.contains(above); above = above.parentNode) inside.push(above)
    return { range: new StaticRange(range), inside }
  }
  /** Draws a virtual selection from its ends, as far as their rows are drawn; its caret (`isBackward`: the start) stays the end the browser moves. */
  function drawVirtual({ start, end, isBackward }: Pick<VirtualSelection, 'start' | 'end' | 'isBackward'>, selection: Selection, root: HTMLElement): void {
    const [anchor, caret] = isBackward ? [end, start] : [start, end]
    const drawn = [anchor, caret].find((edge): edge is Place => typeof edge !== 'string' && !!blockElement(edge.block))
    if (!drawn) { selection.selectAllChildren(root); return }
    if (typeof anchor !== 'string' && typeof caret !== 'string' && blockElement(anchor.block) && blockElement(caret.block)) { selectPlaces(anchor, caret); return }
    placeCaret(blockElement(drawn.block)!, drawn.offset, drawn.places)
    const { focusNode, focusOffset } = selection
    const edge = drawn === start ? root.childNodes.length : 0
    if (!focusNode) return
    if (drawn === caret) selection.setBaseAndExtent(root, edge, focusNode, focusOffset)
    else selection.extend(root, edge)
  }
  /** The places a virtual selection ends at: their rows drawn again, it is shown again (keepVirtual). */
  const virtualEnds = shallowRef<Place[]>([])
  /**
   * The DOM's selection is what a row or page taken out, or moved into another one, left of the one shown: the browser puts an end whose node goes in what held it,
   * and there it stays when the node is back. Any other one the user made
   * (by touch, a page drawn again before its selectionchange comes).
   */
  function hasVirtualFallen({ shown }: VirtualSelection): boolean {
    const range = rangeNow()
    if (!shown || !range) return false
    const { start, end, inside } = shown, isGone = !start[0].isConnected || !end[0].isConnected
    // (rows taken out or put in where an end stands on the text as a whole: its count of them moves)
    /** `was`: the end shown, at `node` now. Still there, or left by its row. */
    const isLeft = ([was, at]: [Node, number], node: Node, offset: number) => (node === was && (offset === at || node === host.value))
      // (what holds the rows holds no caret of the user's; inside a row it may)
      || (inside.includes(node) && (isGone || !elementOfNode(node)?.closest(ROOT_SELECTOR)))
    return isLeft(start, range.startContainer, range.startOffset) && isLeft(end, range.endContainer, range.endOffset)
  }
  /**
   * The row or page a virtual selection was drawn in was drawn again or taken out, which takes the DOM's selection with it: shown again, never the user's own
   * selection for that (VS Code: the selection is the model's, the view only draws it: cursor.ts CursorsController.getSelections). Shown without a row of one
   * of its ends (drawVirtual): shown from there once that row is back.
   */
  function keepVirtual(kept: VirtualSelection): void {
    const { shown } = kept
    if (dragPointer || !shown || !hasVirtualFallen(kept)) return
    const isRowBack = [kept.start, kept.end].some((edge) => {
      const element = typeof edge === 'string' ? null : blockElement(edge.block)
      return !!element && !element.contains(shown.start[0]) && !element.contains(shown.end[0])
    })
    if (!virtualShown() || isRowBack) showVirtual(kept, (selection, root) => drawVirtual(kept, selection, root))
  }

  /** Ctrl+A: in a table its cell first, then the table (select.cxx SwWrtShell::SelAll), then the document. */
  function selectAll(): void {
    const inTable = virtual ? null : cells.allStep()
    if (!inTable) { selectDocument(); return }
    const [start, end] = inTable
    isUsersSelection = true
    hostWindow.getSelection()!.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
  }
  function selectDocument(): void {
    selectVirtual('documentStart', 'documentEnd', (selection, root) => selection.selectAllChildren(root))
  }

  /** Ctrl+Shift+Home / End: the selection reaches the document's start / end from where it is anchored now. */
  function extendToDocumentEdge(toEnd: boolean, movesBefore = caretMoves): void {
    const selection = hostWindow.getSelection()
    const { anchorNode, anchorOffset = 0 } = selection ?? {}
    if (!anchorNode) return
    // in a table: to the end (start) of its cell's text (run in LibreOffice: FastDocView NOTES.md, "Selecting table cells")
    const inCell = virtual || anchorLeftAt(movesBefore) ? null : cells.textEdge(toEnd)
    if (inCell) { selection!.extend(inCell.node, inCell.offset); revealCaretLine(); return }
    const anchor = anchorLeftAt(movesBefore) ?? placeOf(anchorNode, anchorOffset, true)
    if (!anchor) return
    // (back to where Select All begins: nothing is selected, the caret there; cursorMoveCommands.ts selectAll)
    if (!toEnd && anchor === 'documentStart') {
      caretToEdge('documentStart', caretMoves)
      return
    }
    selectVirtual(toEnd ? anchor : 'documentStart', toEnd ? 'documentEnd' : anchor, (shown, root) => {
      const edge = toEnd ? root.childNodes.length : 0
      if (typeof anchor === 'string') { shown.selectAllChildren(root); return }
      const element = blockElement(anchor.block)
      if (element?.contains(anchorNode)) { shown.setBaseAndExtent(anchorNode, anchorOffset, root, edge); return }
      if (element) placeCaret(element, anchor.offset, anchor.places)
      else {
        // its row out of the window: all the rows, or, when it is past them, none (from the text next to that edge: no collapsed selection, which is a caret)
        const rows = root.querySelectorAll<HTMLElement>(BLOCK_ROW), last = rows[toEnd ? rows.length - 1 : 0], text = last && rowTextRoot(last)
        if (!text || (toEnd ? anchor.block < rowBlock(last) : anchor.block > rowBlock(last))) { shown.setBaseAndExtent(root, root.childNodes.length - edge, root, edge); return }
        placeCaret(text, toEnd ? domText(text).length : 0, toEnd ? ALL_PLACES : 0)
      }
      shown.extend(root, edge)
    }, undefined, !toEnd)
  }
  /** Where the selection a key pressed at `moves` acts on was begun: VS Code's selectionStart, which stays (cursorCommon.ts SingleCursorState.move); null: the drawing's. */
  function anchorLeftAt(moves: number): Edge | null {
    const selected = leftAt.get(moves)?.selected ?? virtual
    return selected ? (selected.isBackward ? selected.end : selected.start) : modelSelectionFor(moves)?.from ?? modelCaretFor(moves)
  }

  /** The document's last paragraph and its end (the blocks there read when not cached: a couple of blocks, never the document). */
  async function documentEnd(): Promise<Place> {
    // counted before the wait too: the page may let its blocks go meanwhile (unmounted, another notebook)
    const countedBefore = count()
    await session.settled()
    let last = Math.max(0, (count() || countedBefore) - 1)
    while (last > 0) {
      const kind = kindAt(last) ?? (await fastDocument.readBlocks(last, 1))[0]?.kind
      if (kind !== 'other') break
      last--
    }
    return { block: last, offset: (await session.paragraphText(last, true)).length, places: ALL_PLACES, inModel: true }
  }

  async function placeOfEdge(edge: Edge): Promise<Place> {
    if (edge === 'documentStart') return { block: 0, offset: 0, inModel: true, isDocumentEdge: true }
    return edge === 'documentEnd' ? { ...await documentEnd(), isDocumentEdge: true } : edge
  }

  /** Whether nothing is between two places. From one edge of the document to the other only an empty paragraph is: a contents link alone has no length in the file's text. */
  function isNothing(start: Place, end: Place): boolean {
    if (start.block !== end.block || start.offset !== end.offset) return false
    if (!start.isDocumentEdge || !end.isDocumentEdge) return (start.places ?? 0) === (end.places ?? 0) && start.within === end.within
    const element = blockElement(start.block)
    return !!element && domText(element) === '' && !placesAt(element, 0) && ![...element.querySelectorAll(`a[href], ${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}`)].some((one) => !one.closest(EMPTY_PARAGRAPH_PARTS))
  }

  /** A selection moved with the text: one cell selected as a cell is that still. */
  const withCell = ([start, end]: readonly [Place, Place], was: readonly [Place, Place]): [Place, Place] => was.some(({ isCell }) => isCell) ? [{ ...start, isCell: true }, end] : [start, end]
  /** What an edit is told of a selection it takes out or formats: that it was one, and which way round (DocxParagraphEdit.OfSelection, PointIsStart). */
  const ofSelected = (start: Place, end: Place) => isNothing(start, end) ? {} : { ofSelection: true, ...(start.isPoint && { pointIsStart: true }) }
  /** isNothing, a field between the two (no text drawn) told too. */
  const isEmptyRange = (start: Place, end: Place) => samePlace(start, end) && isNothing(start, end)

  /** The ends of what an input acts on: the virtual selection's (`snapshot`, taken when the input came), else the DOM's. */
  async function rangeOf(snapshot: VirtualSelection | null): Promise<[Place, Place] | null> {
    if (snapshot?.fate?.isReplaced) {
      const caret: Place | null = modelCaret && { ...modelCaret, from: undefined, inModel: true }
      return caret ? [caret, caret] : placesNow()
    }
    if (snapshot) return [{ ...await placeOfEdge(snapshot.start), ...(snapshot.isBackward && { isPoint: true }) }, await placeOfEdge(snapshot.end)]
    return placesNow()
  }

  /** The last block a join changes, counted before the page draws it (the page's count then still has it). */
  let joinLast: number | null = null

  /** The edit's shape as the notebook counts it: the page's block count, and the last block it changes. */
  function shapeOf(action: FastDocViewEditAction): { before: number; last: number } {
    const before = count()
    switch (action.action) {
      // a note: its paragraph's page alone (the endnotes after the text are drawn again by notesChanged)
      case 'text': case 'split': case 'insertTable': case 'splitCell': case 'note': case 'deleteBeside': return { before, last: action.block }
      // a table deleted (its last rows or columns too): the block after takes its place
      case 'table': return { before, last: action.command.startsWith('delete') ? Math.min(action.block + 1, before - 1) : action.block }
      case 'replace': case 'format': case 'style': case 'createStyle': case 'paragraph': case 'sortParagraphs': case 'replaceMatches': case 'replaceEach': case 'replacePlain': return { before, last: action.endBlock }
      case 'join': {
        const last = joinLast ?? nextParagraph(action.block)
        joinLast = null
        return { before, last }
      }
      default: return { before, last: -1 }
    }
  }

  function nextParagraph(block: number): number {
    let next = block + 1
    while (next < count() && kindAt(next) === 'other') next++
    return Math.min(next, count() - 1)
  }

  function previousParagraph(block: number): number {
    let previous = block - 1
    while (previous >= 0 && kindAt(previous) === 'other') previous--
    return previous
  }

  /** Other views' edits so far. */
  let othersEdits = 0
  /** Edits so far that moved places (onSpliced). */
  let splices = 0
  /**
   * Waits (a few frames) until the drawing of `place`'s paragraph tells what `read` looks for, given the file's text (`text`, read again
   * only when another view made an edit meanwhile); null: it does not.
   */
  async function whenDrawn<T>(place: Place, text: string, read: (element: HTMLElement, text: string) => T | null, keepsCodes = false): Promise<T | null> {
    let seen = othersEdits
    for (let frame = 0; frame < 60; frame++) {
      if (seen !== othersEdits) {
        seen = othersEdits
        text = await textAt(place, keepsCodes)
      }
      const element = blockElement(place.block), found = element && read(element, text)
      if (found !== null) return found
      await nextFrame()
    }
    return null
  }
  /**
   * `place`'s offset in the file's `text`; null: not known. Its paragraph shows that text, or did when the place was read; or it is the
   * model's caret and the row is held (a word composed, typing): it shows more than the file and is not drawn again before this edit. Read
   * from a row not drawn again yet: moved by what the text was changed by since. Asked again at each look: a word may begin while a row is
   * waited for. `isRangeEnd`: the end of text to be replaced, which text put in right there is no part of (followedRange's rule).
   */
  function offsetInText(place: Place, element: HTMLElement, text: string, isRangeEnd = false): number | null {
    if ((place.inModel && isBlockHeld(place.block)) || (!place.inModel && place.shown === text)) return place.offset
    if (domText(element) !== text) return null
    if (place.inModel || place.shown === undefined) return place.offset
    const changes = textChangesBetween(place.shown, text)
    return caretAfterTextChanges(place.offset, isRangeEnd ? changes.filter((change) => change.offset < place.offset) : changes)
  }
  /** `place` still counts by the drawing it was read from (`drawn`): no other view changed its paragraph since (`shown` is moved then). */
  const isDrawnNow = ({ drawn, shown }: Place) => !drawn || shown === undefined || drawnTextBeside(drawn, shown) === shown
  /** What is selected from `start` to `end`, as the text at its ends shows it (undefined: not read from the drawing). */
  const shownBetween = (start: Place, end: Place) => start.block === end.block ? start.shown?.slice(start.offset, end.offset)
    : [start.shown?.slice(start.offset), end.shown?.slice(0, end.offset)].join('\n')

  /**
   * The length of `place`'s paragraph, when its drawing shows its text as the file holds it (as it was when
   * the place was read, `shown`: an IME may compose there since). A row not mounted (a selection's far end): by the drawing its place was
   * read from (`drawn`). A drawing found to differ is
   * fetched from the file again first (a stale drawing never makes a paragraph uneditable); still differing (a list
   * number, a field), the edit is refused.
   */
  async function checkEditable(place: Place, isRangeEnd = false): Promise<number> {
    if (place.within !== undefined) throw new RefusedEdit()
    const length = await editableLength(place, isRangeEnd)
    if (place.isLost) throw new RefusedAsChanged()
    return length
  }
  async function editableLength(place: Place, isRangeEnd: boolean): Promise<number> {
    const kind = kindAt(place.block)
    if (kind !== undefined && !isTextKind(kind)) throw new RefusedEdit()
    // no place in the paragraph's drawing: it may show what it likes
    if (place.isDocumentEdge) return place.offset
    const text = await textAt(place)
    const element = blockElement(place.block)
    const isIn = (element: HTMLElement, text: string) => {
      const offset = offsetInText(place, element, text, isRangeEnd)
      if (offset === null) return null
      place.offset = offset
      if (!place.inModel && place.shown !== undefined) place.shown = text
      return text
    }
    if (!element) {
      if (place.drawn && place.shown !== text && !(isDrawnNow(place) && readsAs(place.drawn, text))) throw new RefusedEdit()
      return text.length
    }
    if (isIn(element, text) !== null) return text.length
    // read from the drawing, and never drawn from the file before this edit
    if (place.shown !== undefined && !place.inModel && isBlockHeld(place.block)) throw new RefusedAsNotDrawn()
    fastDocument.refetchBlocks([place.block])
    // the edit's offsets come from the drawing: never send them against different text (refused, even while hidden)
    const drawn = await whenDrawn(place, text, isIn)
    if (drawn === null) throw new RefusedEdit()
    return drawn.length
  }

  /**
   * A place read from the drawing as the file's text counts it, for what is done to whole paragraphs (a table command, a paragraph's format or
   * style): text the file does not count (a tracked insertion, a content control) does not stop these, and a place after it is not moved by it.
   * In a plain paragraph the service takes the block alone for these (DocxParagraphSetStyle, DocxParagraphSetFormat), so nothing is asked;
   * only a new style (`takesLook`) has the look of the text at the place (DocxStyleFromText.Definition).
   */
  async function placeInFile(place: Place, takesLook = false): Promise<Place> {
    const kind = kindAt(place.block)
    if (kind !== 'table' && (!takesLook || place.inModel || kind !== undefined && !isTextKind(kind))) return place
    const text = await textAt(place, true)
    const element = blockElement(place.block)
    if (kind !== 'table') {
      const drawn = place.shown ?? (element ? domText(element) : place.drawn ? drawnTextBeside(place.drawn, text) : null)
      return drawn === null || drawn === text ? place : { block: place.block, offset: placeInOther(drawn, text, place.offset) }
    }
    if (!element) {
      if (!place.drawn || place.shown === text) return place
      const drawn = isDrawnNow(place) ? drawnTextBeside(place.drawn, text) : null
      const offset = drawn === null ? null : sameCellParagraph(drawn, text, place.offset)
      if (offset === null) throw new RefusedEdit()
      return { block: place.block, offset, places: place.places }
    }
    const inFile = (element: HTMLElement, text: string) => offsetInText(place, element, text) ?? sameCellParagraph(domText(element), text, place.offset)
    const offset = inFile(element, text) ?? await whenDrawn(place, text, inFile, true)
    if (offset === null) throw new RefusedEdit()
    return { block: place.block, offset, places: place.places }
  }

  /**
   * A place read from the drawing as the file's text counts it, for a run format: a field or a link drawn in the paragraph
   * does not stop the text around it (placeInText). A drawing that tells no place is fetched again first, then refused.
   */
  async function placeToFormat(place: Place): Promise<Place> {
    const element = blockElement(place.block)
    if (!element) {
      // scrolled away: by the drawing the place was read from
      if (place.drawn) {
        const text = await textAt(place, true)
        const isSame = place.shown === text || (isDrawnNow(place) && readsAs(place.drawn, text))
        const offset = isSame ? place.offset : isDrawnNow(place) ? alignDrawn(place.drawn, text).placeAt(place.offset, place.fields) : null
        if (offset === null) throw new RefusedEdit()
        return { block: place.block, offset, places: place.places }
      }
      // not read from a drawing: a paragraph holding a field is refused, but for its start
      if (place.offset > 0 || place.fields) await session.paragraphText(place.block)
      return place
    }
    const text = await textAt(place, true)
    const inFile = (element: HTMLElement, text: string) => offsetInText(place, element, text) ?? alignDrawing(element, text).placeAt(place.offset, place.fields)
    const now = blockElement(place.block)
    let offset = now && inFile(now, text)
    if (offset === null) {
      fastDocument.refetchBlocks([place.block])
      offset = await whenDrawn(place, text, inFile, true)
      if (offset === null) throw new RefusedEdit()
    }
    return { block: place.block, offset, places: place.places }
  }

  /** placeInFile for a look only read (the ribbon): at once, the place as it is when the file's text is not known or differs. */
  async function placeToLookAt(place: Place): Promise<Place> {
    const element = kindAt(place.block) === 'table' ? blockElement(place.block) : null
    if (!element) return place
    try {
      return { block: place.block, offset: sameCellParagraph(domText(element), await session.paragraphText(place.block), place.offset) ?? place.offset }
    } catch { return place }      // a table the service does not edit has no look either (looksOf says so)
  }

  /**
   * The ends of a copy as the file counts them, and the side of a link whose text it does not count (one holding a field's
   * code) they are on; an end inside such a link takes it whole. In a cell drawn with more text otherwise (a tracked insertion)
   * the place is not known: the whole cell paragraph is copied. A block the service does not edit is copied whole by it.
   */
  async function copyEnds(start: Place, end: Place): Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides }> {
    const inFile = async (place: Place, isEnd: boolean): Promise<Place> => {
      if (place.inModel) return place
      const element = blockElement(place.block)
      const read = element ? readDrawing(element) : isDrawnNow(place) ? place.drawn : undefined
      if (!read) return place
      let text: string
      try { text = await session.paragraphText(place.block) } catch (error) {
        if (formatRefusal(error)) return place
        throw error
      }
      // a drawing that reads as the file's text may still hold a field, or a link that is one alone (a page number), beside the end
      const reads = readsAs(read, text)
      if (!reads && place.shown === text) return place      // (moved with another view's edit, not drawn here yet)
      if (reads && (place.places !== undefined || !read.some((pieces) => pieces.some((piece) => piece.part === 'field')))) return place
      const found = alignDrawn(read, text).copyEnd(place.offset, place.fields, isEnd)
      if (found) return { block: place.block, offset: found.offset, places: found.isPastNested === undefined ? undefined : found.isPastNested ? ALL_PLACES : 0 }
      if (reads) return place
      const drawn = kindAt(place.block) === 'table' ? element ? domText(element) : drawnTextBeside(read, text) : null
      const at = drawn === null ? null : cellParagraphIn(drawn, text, place.offset)
      if (drawn === null || !at) return place
      const within = place.offset - lineAround(drawn, place.offset).start
      const offset = at.isSame ? at.offset : isEnd ? (within === 0 ? at.start : at.end) : (within === at.length ? at.end : at.start)
      return { block: place.block, offset }
    }
    const [from, to] = [await inFile(start, false), await inFile(end, true)]
    // everything, in a document whose one paragraph is a link the file does not count: no length, but not nothing
    if (start.isDocumentEdge && end.isDocumentEdge && start.block === end.block && start.offset === end.offset) return { start, end, sides: { endPlacesBefore: ALL_PLACES } }
    // (one an end stands in the middle of is taken whole)
    return { start: from, end: to, sides: sidesOfRange(from.within === undefined ? from : { ...from, places: from.places! - 1 }, to) }
  }

  /** Block `block`'s drawing `drawn` is the file's as it was last fetched (text in it that the file's does not count: a link holding a field's code, a tracked insertion): waiting for another is in vain. */
  function isDrawnAsFetched(block: number, drawn: string): boolean {
    const html = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
    if (html === undefined) return false
    return htmlText(html) === drawn
  }
  function elementOfHtml(html: string): Element {
    const fetched = hostWindow.document.createElement('template')      // inert: no picture in it loads
    fetched.innerHTML = `<div>${html}</div>`
    return fetched.content.firstElementChild!
  }
  /** What a drawing of `html` shows. */
  const htmlText = (html: string): string => domText(elementOfHtml(html))

  /** The counts of a range's ends as an edit or a copy tells them (FastDocViewEditPlaces). */
  function sidesOfRange(start: Place, end: Place): FastDocViewEditPlaces {
    const isAtOne = start.block === end.block && start.offset === end.offset
    const from = start.places ?? (isAtOne && end.places !== undefined ? 0 : undefined)
    return { ...(from !== undefined && { placesBefore: from }), ...(end.places !== undefined && { endPlacesBefore: end.places }) }
  }
  /** The same of a caret. */
  const sideOf = ({ places }: Place): { placesBefore?: number } => places === undefined ? {} : { placesBefore: places }

  /** `typed`: fields of a one-paragraph "text" edit (a caret format, a continued typing step). */
  function replace(start: Place, end: Place, text: string, typed?: TypedTextFields): Promise<Place> {
    return replaceLines(start, end, [text], undefined, typed)
  }

  /**
   * [start, end) becomes `lines`: within one paragraph one "text" edit, else one "replace" from end to end - only the two
   * ends are checked (the blocks between need not be mounted; the service checks them).
   */
  async function replaceLines(start: Place, end: Place, lines: string[], paragraphs?: FastDocViewPastedParagraph[], { ofSelection, isPasted, ...typed }: TypedTextFields = {}): Promise<Place> {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)      // moved with what other views do while its paragraphs are read
    try {
      ;[start, end] = await checkRange(start, end, waited)
      // (an end that is the document's goes in a "replace" only; a caret format in a "text", or an Enter at a caret)
      const takesEdge = !!(start.isDocumentEdge || end.isDocumentEdge) && !isNothing(start, end) && Object.keys(typed).length === 0
      const selection = ofSelection ? ofSelected(start, end) : {}
      const startsInTable = kindAt(start.block) === 'table'
      let made: FastDocViewEditResult | null = null
      if (start.block === end.block && lines.length === 1 && !paragraphs && !takesEdge && !(isPasted && startsInTable && !isNothing(start, end))) {
        if (!isNothing(start, end) || lines[0]!.length > 0)
          made = await editHere({ action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text: lines[0]!, ...sidesOfRange(start, end), ...typed, ...selection })
      } else {
        const range = { block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end) }
        made = await editHere(paragraphs ? { action: 'replace', ...range, lines, paragraphs, ...selection } : { action: 'replace', ...range, lines, ...(lines.length === 2 && lines.every((line) => !line) && typed), ...selection })
      }
      const cellCaret = caretOverCells(made)
      if (cellCaret) return cellCaret
      // new lines in a table's cell are paragraphs of that cell: the same block. (A selection from a table's very start to a
      // later block takes the whole table out: the lines are paragraphs of the document then.)
      // (what stood before the text taken out stands before the caret; a new paragraph has nothing before its text)
      const left = lines.length > 1 ? { places: 0 } : lines[0] ? {} : { places: start.places }
      if (startsInTable && (start.block === end.block || start.offset > 0))
        return { ...left, block: start.block, offset: start.offset + lines.reduce((length, line) => length + line.length, lines.length - 1) }
      return lines.length === 1
        ? { block: start.block, offset: start.offset + lines[0]!.length, ...left }
        : { block: start.block + lines.length - 1, offset: lines.at(-1)!.length, ...left }
    } finally {
      waiting.delete(waited)
    }
  }

  /** Where an edit over cells of a table left the caret: only the service knows which of them took the text (LibreOffice wrtsh1.cxx SwWrtShell::Insert, NormalizePam). */
  const caretOverCells = (made: FastDocViewEditResult | null): Place | null => made?.isOfCells && made.caretBlock >= 0 ? { block: made.caretBlock, offset: made.caretOffset ?? 0, inModel: true } : null

  /** A place in a "replace": the document's own edge is told as such (its offset does not tell what stands there without a length, a contents link). */
  const replacedOffset = (place: Place) => place.isDocumentEdge ? FAST_DOC_VIEW_DOCUMENT_EDGE : place.offset

  /** Both ends of a range to delete or replace, checked against the file (no edit is made); refused as the edit would be. `waited`: the range as it waits, told of an end that is another. */
  async function checkRange(start: Place, end: Place, waited?: WaitingRange): Promise<[Place, Place]> {
    // a selection ending in body-level markup (the final section break) ends at the paragraph before's end
    if (kindAt(end.block) === 'other') {
      const previous = previousParagraph(end.block)
      if (previous < start.block) throw new RefusedEdit()
      end = { block: previous, offset: (await session.paragraphText(previous)).length, places: ALL_PLACES, inModel: true, ...(end.isDocumentEdge ? { isDocumentEdge: true } : {}) }
      if (waited) waited.places = [start, end]
    }
    const selected = shownBetween(start, end)
    if (end !== start) await checkEditable(end, !samePlace(start, end))
    await checkEditable(start)
    if (shownBetween(start, end) !== selected) throw new RefusedAsNotDrawn()      // what was selected is another text in the file
    if (end.isLost) throw new RefusedAsChanged()
    return [start, end]
  }

  /** Pasted text as plain lines over [start, end), the selection: a vertical tab / form feed breaks a line; other control characters but the tab dropped. */
  function insertLines(start: Place, end: Place, text: string): Promise<Place> {
    return replaceLines(start, end, pastedTextLines(text), undefined, { ofSelection: true, isPasted: true })
  }

  // ---- Lists while typing (the keys of a list item; a marker typed as text) ----

  /** Paragraph `block` is a list item (asked from the service: only on a key that may act on the item). */
  async function isListItem(block: number): Promise<boolean> {
    const kind = kindAt(block)
    if (kind !== undefined && kind !== 'paragraph') return false
    return !!(await session.paragraphLooks?.(block))?.listKind
  }

  /** Paragraph `block` leaves its list (its text stays): one edit, one undo step. */
  async function leaveList(block: number): Promise<Place> {
    const [at] = follow({ block, offset: 0 })
    await editHere({ action: 'paragraph', block, offset: 0, endBlock: block, endOffset: 0, list: 'none' })
    return at
  }

  /**
   * Tabs pressed one after another on one selection: the keys still waiting act on the selection the first one had, not on
   * a drawing being redrawn. `range`: its places; `isOver`: it held no list item, so the first Tab replaced it.
   */
  interface LevelTabs { target: CapturedSelection; range: [Place, Place] | null; isOver: boolean }
  /** The last Tab over a selection (`acts`: userActs at its key), until the selection is back. */
  let levelTabs: { tabs: LevelTabs; acts: number } | null = null
  /**
   * Waits until the drawn rows `blocks` show the labels of the file as it is now (several level changes may be on their
   * way: the first redraw is not the last, and a later one would take the selection with it); a key or a click ends it.
   * `before`: their drawings when the keys were pressed; a label that stays as it was (a plain paragraph, a bullet) tells
   * nothing, so the drawing must change too - up to a second, as it may not (an item at its last level).
   * A row not drawn is brought into view first; a virtual selection (select all) waits for its drawn ends only.
   */
  async function levelsDrawn(target: CapturedSelection, range: [Place, Place], before: (string | null)[], acts: number, sent: number): Promise<void> {
    // (the Pages view's clean text may draw a label without its period)
    const label = (element: Element | null) => (element?.querySelector('.list-marker')?.textContent ?? '').replace(/\./g, '')
    const isDrawn = (block: number) => {
      const element = blockElement(block)
      if (!element) return !!target.selected
      const html = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
      if (html === undefined) return false
      const held = hostWindow.document.createElement('template')      // inert: no picture in it loads
      held.innerHTML = html
      return label(element) === label(held.content.firstElementChild)
    }
    const waited: WaitingRange = { places: range, isLoose: true }
    waiting.add(waited)
    try {
      for (let tries = 0; tries < 300 && userActs === acts; tries++) {
        await nextFrame()
        const blocks = range.map(({ block }) => block)
        if (blocks.every(isDrawn) && (tries >= 60 || drawingsOf(blocks).some((html, index) => html !== null && html !== before[index]))) return
        if (tries === 0 && !target.selected && viewSent() === sent && !blockElement(blocks[0]!)) bringIn(blocks[0]!)
      }
    } finally { waiting.delete(waited) }
  }
  /**
   * Tab / Shift+Tab over a selection of several paragraphs, or of one item from its start: every list item in it moves a
   * level, one edit and one undo step, the selection kept; plain paragraphs between stay (LibreOffice docnum.cxx
   * SwDoc::NumUpDown changes the nodes with a list rule alone; what Word does with them: no source found). An item at its
   * first / last level stays there (LibreOffice then changes none). False: no list item in it, nothing was changed.
   */
  async function changeListLevels(target: CapturedSelection, range: [Place, Place], steps: number, acts: number, sent: number): Promise<boolean> {
    const [start, end] = range
    let last = end.block      // a paragraph the selection only comes to as well (docnum.cxx SwDoc::NumUpDown goes to the end's node)
    if (last > start.block && kindAt(last) === 'other') last = Math.max(start.block, previousParagraph(last))
    // a table alone has no item to move (the service refuses it)
    if (last === start.block && (kindAt(last) ?? 'paragraph') !== 'paragraph') return false
    const before = drawingsOf([start.block, end.block])
    // (what an undo and a redo select again: to the end of the last paragraph taken)
    const [first, final] = follow({ ...start }, last === end.block ? { ...end } : { block: last, offset: 0 })
    if (last !== end.block && kindAt(last) !== 'table') final.offset = (await session.paragraphText(last, true)).length
    if (first.isLost || final.isLost) throw new RefusedAsChanged()
    try {
      const result = await editHere({ action: 'paragraph', ...formatPlaces(first, final), indentSteps: steps, listItemsOnly: true })
      if (!result.hasListItem) return false
    } catch (error) {
      const refusal = formatRefusal(error)
      if (!refusal) throw error
      showToast(refusal, { variant: 'error', duration: 6000 })
    }
    void levelsDrawn(target, range, before, acts, sent).then(() => restoreSelection(target, range, null, acts, sent))
      .catch((error) => console.error('[FastDocView] putting the selection back after a list level change failed', { range, error }))
      .finally(() => { if (levelTabs?.acts === acts) levelTabs = null })      // a later Tab keeps it
    return true
  }

  /** The item shows nothing but its label (and the section break it ends): no text, and no part the text does not count (a picture, a note's mark, a field, a link). */
  function showsOnlyItsLabel(root: Element): boolean {
    const copy = root.cloneNode(true) as Element
    for (const label of copy.querySelectorAll('.list-marker, .section-break')) label.remove()
    return !copy.querySelector(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR) && (copy.textContent ?? '').replace(/[\s\u200b]/g, '') === ''
  }
  /** Paragraph `block` is an empty list item (its drawing from the file read when its text is empty: one block). */
  async function isEmptyListItem(block: number): Promise<boolean> {
    if ((await session.paragraphText(block)) !== '' || !(await isListItem(block))) return false
    let html: string | undefined
    for (let tries = 0; html === undefined && tries < 2; tries++) {
      try {
        html = (await fastDocument.readBlocks(block, 1))[0]?.html
      } catch (error) {
        // the copy changed meanwhile (a save replaced it): once more when that is done; failing again, an ordinary Enter - never a lost key
        if (tries > 0) console.warn('[FastDocView] an empty list item could not be read: Enter makes a paragraph', { block, error })
        else await session.settled()
      }
    }
    if (html === undefined) return false
    const drawn = hostWindow.document.createElement('template')      // inert: no picture in it loads
    drawn.innerHTML = `<div>${html}</div>`
    return showsOnlyItsLabel(drawn.content.firstElementChild!)
  }

  /** Enter at a caret: on an empty list item the list ends there (LibreOffice edtwin.cxx KEY_RETURN -> NumOff), else a new paragraph. */
  async function enterAt(at: Place, look = caretFormatAt(at)): Promise<Place> {
    // a caret format set here (Ctrl+B, then Enter) goes in the same edit: the service puts it on the marks (DocxParagraphEnter)
    if (look) caretFormat = null
    if (at.offset === 0 && await whereItIs(at, isEmptyListItem)) return leaveList(at.block)
    if (!look) return replaceLines(at, at, ['', ''])
    // the look goes at a place of the text (DocxParagraphEnter): select all of an empty document names its edges, which are no such place
    const place = { ...at }
    delete place.isDocumentEdge
    return replaceLines(place, place, ['', ''], undefined, caretFormatFields(look))
  }

  /**
   * A Space just typed, the caret at `at`: a list marker before it, in a paragraph that is no list item, becomes the list
   * (fastDocViewTypedLists.ts) - an edit of its own, so one undo gives the typed text back. The caret after it.
   */
  async function listFromMarker(at: Place): Promise<Place> {
    if (at.offset > LONGEST_TYPED_LIST_MARKER || !session.paragraphLooks || kindAt(at.block) === 'table') return at      // no lists in cells
    const list = typedListMarker((await session.paragraphText(at.block)).slice(0, at.offset))
    if (!list || await whereItIs(at, isListItem)) return at
    const [start] = follow({ block: at.block, offset: 0 })
    try {
      await editHere({ action: 'paragraph', block: at.block, offset: 0, endBlock: at.block, endOffset: 0, list, deleteTextStart: at.offset })
    } catch (error) {
      if (!formatRefusal(error)) throw error
      console.warn('[FastDocView] a typed list marker stays text: the list was refused', { at, error })
      return at
    }
    lastTyping = null      // typing after it is a new undo step
    modelTypedTo = null
    return start
  }

  /** The drawn row is an empty paragraph that ends a section: a list item there shows no label (Word: it gets no number), only the file tells it is one
   * (LibreOffice edtwin.cxx KEY_RETURN too asks the paragraph's rule, GetNumRuleAtCurrCursorPos, not its label). */
  const isEmptySectionEnd = (root: Element) => !!root.querySelector('.section-break') && showsOnlyItsLabel(root)

  /** Nothing of the paragraph is before it, a picture or the like either (LibreOffice crsrsh.cxx SwCursorShell::IsSttOfPara: the content index, where such a thing is a character). */
  const isAtStart = ({ offset, places }: Place) => offset === 0 && !places

  /** The drawn caret is in a list item (or a paragraph that may be one: isEmptySectionEnd) and `type` acts on the item: Backspace at its start, Enter when it is empty. */
  function isListItemKey(type: string, at: Place): boolean {
    if (!isAtStart(at) || (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteWordBackward')) return false
    const element = blockElement(at.block)
    if (!element || !(element.querySelector(`.list-marker, [${UNLABELLED_ITEM_ATTRIBUTE}]`) || isEmptySectionEnd(element))) return false
    return type !== 'insertParagraph' || ((typing?.block === at.block ? typing.text : textKnownHere(at.block) ?? domText(element)) === '' && showsOnlyItsLabel(element))
  }
  /** A marker the page's last key completed, made a list once the browser drew the key (onInput). */
  let typedMarkerAt: Place | null = null

  /**
   * Backspace or Delete with nothing selected, within a paragraph: right after a field that is a range of text, or right before one, the field goes and its text stays
   * (LibreOffice delete.cxx SwWrtShell::DelLeft / DelRight: the character there is the field mark's own), else one character. The service tells which, and how long the character is: a key typed ahead has no drawing to ask, nor its paragraph's text.
   */
  async function deleteCharacter(at: Place, backward: boolean, atEdge?: () => Promise<Place>): Promise<Place> {
    const isThing = backward && !!at.places      // (what stands between the caret and the letter goes first)
    const [caret, last] = follow({ ...at }, isThing ? { ...at } : { ...at, offset: backward ? at.offset - 1 : at.offset, places: undefined })
    const { deletedLength = 0, caretPlacesBefore, isAtParagraphEdge } = await editHere({ action: 'deleteBeside', block: at.block, offset: at.offset, backward, ...sideOf(at) })
    if (isAtParagraphEdge && atEdge) return atEdge()
    const left = !backward || !deletedLength ? caret : last
    // (the letter's last unit, the ones before it gone with it; behind what draws nothing: the whole letter)
    if (left === last) last.offset -= isThing ? deletedLength : deletedLength - 1
    if (caretPlacesBefore != null) left.places = caretPlacesBefore
    return left
  }

  /**
   * A Backspace (`side` backward) or a Delete, made beside the letter the caret stood at when the key was pressed (VS Code takes it at the key:
   * cursorDeleteOperations.ts deleteLeft / deleteRight), whatever another view typed right there since. That view took the letter out itself:
   * nothing is left to delete, never the letter that stands there now.
   */
  async function deleteBeside<T>(caret: Place, side: keyof CaretSides, work: (at: Place) => Promise<T>): Promise<T | Place> {
    // (a picture or the like before the caret: no letter)
    const letter = side === 'backward' && caret.places ? undefined : (caret.sides ??= sidesOf(caret))[side]
    if (!letter) return work(caret)
    const isTaken = () => !caret.isLost && letter.some((edge) => edge.isLost)
    if (isTaken()) return caret
    const at = letter[side === 'backward' ? 1 : 0]      // moved with the caret's (onSpliced) while the work reads
    Object.assign(at, { inModel: caret.inModel, shown: at.block === caret.block ? caret.shown : undefined })
    try { return await work(at) } catch (error) {
      if (error instanceof RefusedEdit && isTaken()) return caret
      throw error
    }
  }
  function sidesOf({ block, offset, places }: Place): CaretSides {
    return { backward: offset > 0 ? [{ block, offset: offset - 1 }, { block, offset }] : block > 0 ? [{ block: block - 1, offset: Infinity }, { block, offset }] : undefined,
      forward: [{ block, offset, places }, { block, offset: offset + 1 }] }
  }

  const deleteBackward = (caret: Place): Promise<Place> => deleteBeside(caret, 'backward', deleteBefore)
  const deleteForward = (caret: Place): Promise<Place> => deleteBeside(caret, 'forward', deleteAfter)

  async function deleteBefore(at: Place): Promise<Place> {
    if (at.offset > 0 || at.places) {
      const { shown, offset } = at
      await checkEditable(at)
      const text = await textAt(at)
      if (!at.places && !at.inModel && shown !== undefined && text[at.offset - 1] !== shown[offset - 1]) {      // another view's edit there, not drawn here yet
        const [change, other] = textChangesBetween(shown, text)
        if (other || change!.length > 0 || change!.offset !== offset) return at      // it took the letter out
        at.offset = offset      // it typed right after the letter
      }
      return deleteCharacter(at, true, at.offset === 0 ? () => deleteAtStart(at) : undefined)      // (nothing seen before it: the paragraph's start)
    }
    return deleteAtStart(at)
  }
  /** A Backspace at a paragraph's start. */
  async function deleteAtStart(at: Place): Promise<Place> {
    // at a list item's start the marker goes first (LibreOffice edtwin.cxx KEY_BACKSPACE), the next Backspace joins
    if (await whereItIs(at, isListItem)) return leaveList(at.block)
    const previous = previousParagraph(at.block)
    if (previous < 0 || kindAt(previous) === 'table' || kindAt(at.block) === 'table') return at      // a table is never joined to the text beside it
    const [to] = follow({ block: previous, offset: 0, inModel: at.inModel })
    to.offset = await checkEditable(to)
    await checkEditable(at)
    const { caretPlacesBefore } = await editHere({ action: 'join', block: to.block })
    return { ...to, places: caretPlacesBefore ?? undefined }
  }

  async function deleteAfter(at: Place): Promise<Place> {
    const shown = at.inModel ? undefined : at.shown?.[at.offset]
    const length = await checkEditable(at)
    const text = await textAt(at)
    if (shown !== undefined && text[at.offset] !== shown) return at      // (as in deleteBefore)
    if (at.offset < length) return deleteCharacter(at, false)
    // a picture or the like after the last letter goes first; not drawn here, only the service knows of one
    const element = blockElement(at.block)
    if (!element || placesAt(element, at.offset, text) > (at.places ?? 0)) return deleteCharacter(at, false, () => joinNext(at))
    return joinNext(at)
  }
  async function joinNext(at: Place): Promise<Place> {
    const next = nextParagraph(at.block)
    if (next <= at.block || kindAt(next) === 'other' || kindAt(next) === 'table' || kindAt(at.block) === 'table') return at
    await checkEditable({ block: next, offset: 0, inModel: at.inModel })
    await editHere({ action: 'join', block: at.block })
    return at
  }

  // ---- Typing drawn by the browser ----

  /**
   * The typing not sent: its paragraph, its text as the file has it, and `text`: the paragraph with every key typed so far
   * applied, at the key's beforeinput (VS Code's cursor `type()` edits the model at the key; the view only draws it). What
   * is sent is this text, never read back from the DOM: a Pages relayout may redraw or swap the block's copy mid-typing.
   * `over`: the selection its first key replaced; every key after it is typed on behind that place.
   */
  let typing: { block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; opens: number; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number; pointIsStart?: true }; sides?: FastDocViewEditPlaces } | null = null
  let lastTyping: { block: number; kind: TypingKind; caret: number; endsWithSpace: boolean } | null = null
  /** The caret the last key typed into the page left, in its paragraph's typed text (typing buffered or in flight). */
  let typedCaret: Place | null = null
  /** Blocks with typing sent and not applied in the file yet (by block, how many): their drawing is ahead of the file. */
  const sentTyping = new Map<number, number>()
  /** The holds of typing sent: moved with the blocks when an edit renumbers them. */
  const sentHolds = new Set<{ block: number }>()

  function holdSent(block: number, by: number) {
    const left = (sentTyping.get(block) ?? 0) + by
    if (left > 0) sentTyping.set(block, left)
    else sentTyping.delete(block)
  }

  /** The file holds a block's typing: once nothing holds it, it is fetched from the file (the drawing the file makes). */
  function releaseSent(held: { block: number }) {
    if (!sentHolds.delete(held)) return
    holdSent(held.block, -1)
    if (!isBlockHeld(held.block)) fastDocument.refetchBlocks([held.block])
  }

  /** Typing sent and not in the service yet (FastDocViewTypingInFlight): the paragraph texts it left. */
  const sentInFlight = new FastDocViewTypingInFlight()

  /** What the typing not sent changed. Over a selection: all of it, though a letter typed is the same as one it took out (its undo selects it). */
  function typedChange({ sentText, text, caret, over, sides }: NonNullable<typeof typing>): FastDocViewTextChange & { ofSelection?: true; pointIsStart?: true } {
    if (over) return { ...over, text: text.slice(over.offset, text.length - (sentText.length - over.offset - over.length)), ofSelection: true, ...sides }
    return { ...textChangeBetween(sentText, text, caret), ...sides }
  }

  /** Sends the typed paragraph's text as one edit (the part that changed). `redraw`: the owner draws the blocks from the file next. */
  function sendTyping(redraw = false, turn?: EditTurn): void {
    if (!typing) return
    const { block, sentText, text, continuesUndoStep, opens } = typing
    const change = typedChange(typing)
    typing = null
    // no net change (a character typed over itself): let go as releaseSent lets go - a redraw skipped while it was held comes now
    if (text === sentText) { undoUnknown(); if (!isBlockHeld(block)) fastDocument.refetchBlocks([block]); return }
    if (redraw) lastTyping = null
    // held from now until the file holds it: a fetch meanwhile would draw the text without it
    const held = { block }
    const flight = sentInFlight.send(block, text, sentText)
    const landed = () => sentInFlight.landed(flight)
    holdSent(block, 1)
    sentHolds.add(held)
    if (!redraw) typedInRow(block, sentText, change)
    editTrail('typing sent', () => ({ block, ...change, sentLength: sentText.length, newLength: text.length, redraw, shown: blockElement(block) ? domText(blockElement(block)!) : null }))
    let sent: Promise<FastDocViewEditResult>
    try {
      sent = editHere({ action: 'text', block, ...change, continuesUndoStep: continuesUndoStep && !redraw },
        redraw ? undefined : { text, origin: fastDocument.origin, takeBack: takeBackTyping(sentText.slice(change.offset, change.offset + change.length)) }, { ownTyping: true, isInRow: redraw, opens, beforeEdit: turn?.beforeEdit })
    } catch (error) {
      sent = Promise.reject(error)
    }
    if (turn) void sent.catch(() => {}).then(turn.over)
    sent.then(() => { landed(); releaseSent(held) }, (error) => {
      landed()
      releaseSent(held)
      drawnEditFailed(error, lettersOf(change))
    }).catch((error) => console.error('[FastDocView] after a typed edit was saved, releasing its row failed', { block, error }))
  }

  /**
   * Another view changed the paragraph typed in, and the typing is not sent: it becomes an edit that waits its turn like any other, its
   * place moved with that change. Told only that the paragraph changed: it goes in when the paragraph's text is still what was typed on,
   * else it is refused and told. The row keeps its drawing till then, and the keys typed meanwhile go after it. The edit and the places that
   * wait are returned.
   */
  function handOverTyping(): { waited: WaitingRange; action: FastDocViewEditAction } {
    const { block, sentText, text, opens } = typing!
    const change = typedChange(typing!)
    const at: [Place, Place] = [{ block, offset: change.offset, places: change.placesBefore }, { block, offset: change.offset + change.length, places: change.endPlacesBefore }]
    // (a click since the last key put the caret elsewhere)
    const drawnCaret = selectionPlaces()?.[1], isCaretHere = typedCaret?.block === block && (!drawnCaret || samePlace(drawnCaret, typedCaret))
    const typedAt = isCaretHere ? caretMoves : caretMoves - 1
    const waited: WaitingRange = { places: at, composed: change.text, typedAt }, held = { block }
    typing = null
    typedCaret = null
    const flight = sentInFlight.send(block, text, sentText)
    flight.unknown = true
    holdSent(block, 1)
    sentHolds.add(held)
    waiting.add(waited)
    run(async () => {
      try {
        if (at[0].isLost && await session.paragraphText(at[0].block) !== sentText) throw new RefusedAsChanged()
        const [start, end] = at, { block, offset } = start
        waited.composed = undefined
        if (change.length || change.text) await editHere({ action: 'text', block, offset, length: end.offset - offset, text: change.text, ...sidesOfRange(start, end), ...(change.ofSelection && { ofSelection: true, ...(change.pointIsStart && { pointIsStart: true }) }) }, undefined, { isInRow: true, moves: typedAt })
        return isCaretHere ? { block: at[0].block, offset: at[0].offset + change.text.length } : null
      } finally {
        waiting.delete(waited)
        sentInFlight.landed(flight)
        releaseSent(held)
      }
    }, false, undefined, opens)
    return { waited, action: { action: 'text', block, ...change } }
  }

  /** The drawing from the file that a failed edit asked for, while it runs. */
  let drawingAgain: Promise<void> | null = null
  function drawAgain(): void {
    drawingAgain ??= session.reloadAll().catch((caught) => {
      console.error('[FastDocView] drawing the document again failed', caught)
      fastDocument.drawingAgainFailed(caught, drawAgain)
    }).finally(() => { drawingAgain = null })
  }

  /** What a change of text not made is counted as when the user is told: its letters, a deletion as one. */
  const lettersOf = ({ text }: FastDocViewTextChange) => text.length || 1
  /** Takes back a drawn edit that was not made, in its turn, told where it is by then (FastDocViewDocument.takeBackDrawn); false: not known how. */
  type TakeBack = (action: FastDocViewEditAction) => boolean
  /** Typing over `was`. */
  const takeBackTyping = (was: string): TakeBack => (action) => {
    if (action.action !== 'text') return false
    fastDocument.takeBackDrawn(action.block, action.block, action.block, { textChanges: [textChangeBack(action, was)] })
    return true
  }
  /** Typing whose place in its paragraph is not known any more: what was typed there after it is refused as well, and told; that in other paragraphs is made. */
  const takeBackLost: TakeBack = (action) => {
    if (action.action !== 'text') return false
    fastDocument.takeBackDrawn(action.block, action.block, action.block, {})
    return true
  }
  /** A delete over paragraphs, or a letter typed over them: `from` and `to` what it took of the first and the last. */
  const takeBackDelete = (from: string, to: string): TakeBack => (action) => {
    if (action.action !== 'replace') return false
    const { block, offset, endBlock, lines, placesBefore, endPlacesBefore } = action
    fastDocument.takeBackDrawn(block, endBlock, block, { replaced: { offset, endBlock: block, endOffset: offset + lines[0]!.length, lines: [from, ...Array<string>(endBlock - block - 1).fill(''), to],
      placesBefore, endPlacesBefore: lines[0] ? undefined : placesBefore, things: endPlacesBefore } })
    return true
  }
  const takeBackSplit: TakeBack = (action) => {
    if (action.action !== 'split') return false
    const { block, offset, placesBefore } = action
    fastDocument.takeBackDrawn(block, block, block + 1, { replaced: { offset, endBlock: block + 1, endOffset: 0, lines: [''], placesBefore } })
    return true
  }
  /** A join there: what was typed there since goes where the caret was, the second paragraph's start, or before a Delete (`next`: that paragraph's first letter) the first one's end. */
  const takeBackJoin = ({ offset, places }: Place, next: string, between: number): TakeBack => ({ action, block }: FastDocViewEditAction & { block?: number }) => {
    if (action !== 'join' || block === undefined) return false
    // (with markup between the two, where the second one's text went is not told by one change: what was typed there is refused and told, the rest is made)
    fastDocument.takeBackDrawn(block, block + 1 + between, block + between, between > 0 ? {} : { replaced: { offset, endBlock: block, endOffset: offset + next.length, lines: ['', next], placesBefore: places, endPlacesBefore: next ? undefined : places } })
    return true
  }

  /** A drawn edit failed: the page shows what the file does not hold; drawn from the file again. `count`: what it is counted as, when it was not made because of one before it. */
  function drawnEditFailed(error: unknown, count = 1): void {
    // after a failed one the owner skips the rest until the page is drawn from the file: that runs, or it failed and is tried again
    if (error instanceof FastDocViewEditSkipped) {
      noteKeyLost(false, count)
      return drawAgain()
    }
    if (error instanceof FastDocViewDrawnEditTakenBack) {
      isHeldOff = true
      console[isRefusal(error.cause) ? 'warn' : 'error']('[FastDocView] an edit could not be saved', error.cause)
      showToast(failureText(error.cause, t), { variant: 'error', duration: 6000 })
      return
    }
    noteRefused()      // the keys that wait behind it were typed in what it drew
    console[isRefusal(error) ? 'warn' : 'error']('[FastDocView] an edit could not be saved', error)
    if (typing && typing.text !== typing.sentText) noteKeyLost(false, lettersOf(typedChange(typing)))
    typing = null
    typedRootDirty()
    sentInFlight.allUnknown()        // drawn from the file again: the flights still out land later (and go then)
    lastTyping = null
    showToast(failureText(error, t), { variant: 'error', duration: 6000 })
    drawAgain()
  }
  const sendTypingSoon = useDebounceFn(() => sendTyping(), 100, { maxWait: 500 })

  /** A paragraph's text as this page knows it: the typing in flight for it, else the session's (a flight unknown: not known). */
  function textKnownHere(block: number): string | undefined {
    const flight = sentInFlight.stateOf(block)
    return flight === 'unknown' ? undefined : flight ?? session.knownText(block)
  }

  function drawnTextKnown(block: number): string | null {
    if (typing?.block === block) return typing.sentText
    if (!isTextKind(kindAt(block))) return null
    const element = blockElement(block)
    return drawnTextMatch(sentInFlight.stateOf(block), session.knownText(block), element ? domText(element) : null)
  }

  /** The same for a paragraph alone: what the page splits, joins or cuts in its own drawing (never a table). */
  const drawnParagraphText = (block: number) => kindAt(block) === 'paragraph' ? drawnTextKnown(block) : null

  /**
   * The caret the page's own typing left, when that paragraph's drawing no longer shows the typing (buffered, or sent and
   * not in the service yet): a relayout drew it from the copy meanwhile. Null when the drawing shows it (or none is out).
   */
  function lostTypingCaret(): Place | null {
    // an IME composing: its text is in the drawing only
    if (!typedCaret || compositionStart) return null
    const block = typedCaret.block
    const truth = typing?.block === block ? typing.text : sentInFlight.stateOf(block)
    if (truth === undefined || truth === 'unknown') return null
    const element = blockElement(block)
    if (!element) return null
    // O(1) per key: the drawing is read (O(paragraph)) only when the row is not the one typed into, or nodes in it were
    // replaced since (a redraw, a relayout - never the browser's own typing into a text node)
    if (element === typedRoot && truth === typedTruth && !redrawnRoots.has(element)) return null
    if (domText(element) === truth) {
      typedRoot = element
      typedTruth = truth
      redrawnRoots.delete(element)
      return null
    }
    return { block, offset: Math.min(typedCaret.offset, truth.length) }
  }
  /**
   * The text root the page's typing went into last and the typed text it was known to show (`typedTruth`), and the roots
   * whose nodes were replaced since (a redraw). The fast path holds only while all three agree: the truth changing other
   * than by the page's own typing (an undo, a model edit, another view: `typedRootDirty`) or the row's nodes replaced
   * makes the next check read the drawing again.
   */
  let typedRoot: Element | null = null
  let typedTruth: string | null = null
  /** The text root the page's last key was typed into (kept when a redraw takes it out: the Pages view may put it back), and its block. */
  let lastTypedInto: HTMLElement | null = null
  let lastTypedBlock = -1
  const typedRootDirty = () => { typedRoot = null; typedTruth = null }
  const redrawnRoots = new WeakSet<Element>()
  const ROOT_SELECTOR = `[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`
  /** Roots marked by the last mutation batch (the live test's cost probe). */
  let markedRoots = 0
  /** The redraw observer's cost (the live test prints it): batches, mutation records, roots marked, total and worst ms. */
  const redrawWatchCost = { batches: 0, records: 0, roots: 0, ms: 0, maxMs: 0 }
  /**
   * The text root the IME composes in. Our own code replacing its nodes, moving it or taking it out ends Chromium's composition, with
   * no compositionend: whoever does it tells (rootReplaced -> compositionDropped). Never read from the DOM's mutations: over a selection
   * the browser itself takes the node out that the IME began in, and composes on in another (tried in Chromium, 2026-12-25).
   */
  let composedRoot: Element | null = null
  /**
   * Where an IME composes when the drawn caret is not the text's (composesAway): a box of its own over the text, so that what it draws is in no
   * paragraph. VS Code: the IME always writes into a text area beside the text, textAreaEditContextInput.ts. Null: it composes in the text.
   */
  let composeBox: HTMLElement | null = null
  const redrawWatch = new MutationObserver((mutations) => {
    const t0 = performance.now()
    markRedrawn(mutations)
    const ms = performance.now() - t0
    redrawWatchCost.batches++; redrawWatchCost.records += mutations.length; redrawWatchCost.roots += markedRoots
    redrawWatchCost.ms += ms; if (ms > redrawWatchCost.maxMs) redrawWatchCost.maxMs = ms
  })
  function markRedrawn(mutations: readonly MutationRecord[]) {
    markedRoots = 0
    for (const mutation of mutations) {
      // nodes replaced inside a root: that root (a wrapper above roots changes only by adding / removing rows: below)
      const node = mutation.target
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
      const root = element?.closest(ROOT_SELECTOR)
      if (root) { redrawnRoots.add(root); markedRoots++ }
      // an added row (new, moved or recycled) and every root inside it
      for (const added of mutation.addedNodes) {
        if (added.nodeType !== Node.ELEMENT_NODE) continue
        const addedElement = added as Element
        if (addedElement.matches(ROOT_SELECTOR)) { redrawnRoots.add(addedElement); markedRoots++ }
        for (const inner of addedElement.querySelectorAll(ROOT_SELECTOR)) { redrawnRoots.add(inner); markedRoots++ }
      }
    }
  }
  watch(host, (element) => {
    redrawWatch.disconnect()
    const composedIn = composedRoot ?? composeBox
    if (composedIn && !element?.contains(composedIn)) compositionDropped()      // the other view shown
    if (element) redrawWatch.observe(element, { subtree: true, childList: true })
  }, { immediate: true })
  onScopeDispose(() => { redrawWatch.disconnect(); composedRoot = null })

  /** The browser draws typing in `root`: FastDocViewBlock draws it again from its HTML only once nothing of the typing is held here. */
  function browserTypesIn(root: Element | null): void {
    if (root) rootTypedInto(root, () => {
      const row = root.closest<HTMLElement>(BLOCK_ROW)      // its number now: blocks put in above move it
      return !!row && isBlockHeld(rowBlock(row))
    }, () => { if (root === composedRoot) compositionDropped() })
  }

  /** The selection's ends stand in two rows (isOverRows): the browser's own edit of it would take the page's parts between them. */
  function isSelectionOverRows(): boolean {
    const selection = hostWindow.getSelection()
    return !!selection && !selection.isCollapsed && isOverRows(selection.getRangeAt(0))
  }

  function typeInPage(type: string, text: string, start: Place | null, end: Place | null): boolean {
    refusedBecause = 'other'
    const refuse = (why: string) => { refusedBecause = why; return false }
    if (pendingInputs > 0 || readsToAsk > 0) return refuse('pending')
    if (virtual || !start || !end) return refuse('no place')
    if (start.within !== undefined || end.within !== undefined) return refuse('inside a drawn part')
    if (start.block !== end.block) return refuse('several blocks')
    if (isSelectionOverRows()) return refuse('over a page edge')
    // the drawing lost typing still buffered or in flight (a relayout drew the copy): never typed on - the model path
    // sends the typing first and types this key at the typing's caret
    if (lostTypingCaret()) {
      editTrail('lost typing', () => {
        const block = typedCaret?.block
        const page = lastTypedInto?.closest<HTMLElement>('.paged-page')
        return { block, typedInto: lastTypedInto && domText(lastTypedInto), connected: lastTypedInto?.isConnected ?? null, retiring: page?.dataset.retiring ?? null,
          copies: [...host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${block}"]`) ?? []].map((copy) => domText(copy)) }
      })
      return refuse('lost typing')
    }
    const kind: TypingKind | null =
      type === 'insertText' ? 'insert'
        : type === 'deleteContentBackward' || type === 'deleteContentForward' || type === 'deleteWordBackward' || type === 'deleteWordForward' || type === 'deleteByCut' ? 'delete'
          : null
    if (!kind || /[\r\n]/.test(text)) return refuse('not typing')
    // a caret right after a note's reference mark: the model types before the mark, the browser would type after it -
    // the model's edit (drawn from the file after it), so the page never shows the text on the other side
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const anchorRoot = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    // (an empty paragraph has no text on either side of a drawn part - a new paragraph's placeholder: typed in the page)
    if (kind === 'insert' && anchor && anchorRoot && afterEmptyDrawnPart(anchorRoot, anchor, selection!.anchorOffset)
        && domText(anchorRoot) !== '') return refuse('after a mark')
    // right after a field the text takes the field's look, as any character's before the caret (LibreOffice ndtxt.cxx SwTextNode::Update: an attribute ending there grows over the text); the browser's is that of the text after it
    if (kind === 'insert' && anchor && anchorRoot && drawnCharacterBeside(anchorRoot, anchor, selection!.anchorOffset, false)
        && domText(anchorRoot)[start.offset - 1] === FIELD_CHARACTER) return refuse('after a field')
    // at a link's edge the model types beside the link, the browser into it
    if (kind === 'insert' && anchor && anchorRoot && meetsLinkEdge(anchorRoot, anchor, selection!.anchorOffset, start.offset, end.offset)) return refuse('at a link')
    // after the break that ends the paragraph the text takes that break's run, where the line has another height too (the line goes there below)
    const isOnMarks = kind === 'insert' && !!anchorRoot && isOnMarksLine(anchorRoot, end.offset)
    if (isOnMarks && start.offset !== end.offset) return refuse('a selection to the last line')
    // behind a picture or the like, or over one, the model makes it
    const isBehindThings = kind === 'insert' && start.offset === end.offset ? !!start.places : !!start.places && !(anchorRoot && start.places === placesAt(anchorRoot, start.offset, textKnownHere(start.block) ?? domText(anchorRoot)))
    if (isBehindThings || (start.offset !== end.offset && (end.places || (start.places === 0)))) return refuse('beside a drawn part')
    // a delete with a thing at either end: the file says what goes and what stays, one that draws nothing too
    if (kind === 'delete' && (start.places !== undefined || end.places !== undefined)) return refuse('beside a drawn part')
    const block = start.block
    const sentText = drawnTextKnown(block)
    if (sentText === null) return refuse(typing?.block === block ? 'typing' : !isTextKind(kindAt(block)) ? `not a paragraph (${kindAt(block) ?? 'unknown'})`
      : sentInFlight.stateOf(block) === 'unknown' ? 'flight unknown' : !blockElement(block) ? 'not drawn' : 'drawing differs')
    const shown = typing?.block === block ? typing.text : sentText
    // a cell's paragraph is its own line: nothing typed over its edge, nor emptied, by the browser
    if (crossesCellParagraph(shown.slice(start.offset, end.offset))) return refuse('over cells')
    const line = lineAround(shown, start.offset)
    if (kind === 'delete' && (end.offset === start.offset || line.end - line.start - (end.offset - start.offset) <= 0)) return false
    // the break that ends the paragraph, its line drawn apart: that line would go on making the one before as high as itself
    if (kind === 'delete' && end.offset === shown.length && shown[end.offset - 1] === '\n' && anchorRoot?.getElementsByClassName(MARK_LINE_CLASS).length) return refuse('the last break')
    // the last letter of the line after the paragraph's last break: the empty line left there is the file's to draw (WordLastLineHtml), as an emptied paragraph's is
    if (kind === 'delete' && end.offset === line.end && shown[start.offset - 1] === '\n') return refuse('empties the last line')
    if (isOnMarks && !moveIntoBreaksRun(anchorRoot!)) return refuse('after a link that ends with a break')
    const backward = type === 'deleteContentBackward' || type === 'deleteWordBackward'
    const from = backward ? end.offset : start.offset
    // over a selection: a step of its own (coreCommands.ts BaseMoveToCommand.runCoreEditorCommand: making one pushes a stack element)
    const isOver = start.offset !== end.offset && !hostWindow.getSelection()?.isCollapsed
    const continues = !isOver && !!lastTyping && lastTyping.block === block && lastTyping.kind === kind && lastTyping.caret === from
      && (kind === 'delete' || start.offset === end.offset) && !(kind === 'insert' && lastTyping.endsWithSpace && !/^\s/.test(text))
    if (typing && (typing.block !== block || !continues || (typing.over && kind === 'delete'))) sendTyping()      // (a Backspace on takes letters before `over`)
    if (!typing) {
      const known = drawnTextKnown(block) ?? sentText
      typing = { block, sentText: known, text: known, kind, continuesUndoStep: continues, opens: opensOf(null), ...(kind === 'insert' && { sides: sidesOfRange(start, end) }), ...(isOver && { over: { offset: start.offset, length: end.offset - start.offset, ...(start.isPoint && { pointIsStart: true as const }) } }) }
      canUndo.value = true
      canRedo.value = false
    }
    // the key applied to the typed text now (the browser draws it; the text sent is this one)
    const typed = typing
    typed.text = typed.text.slice(0, start.offset) + (kind === 'insert' ? text : '') + typed.text.slice(end.offset)
    // (a cut is a step closed on both sides: cursorDeleteOperations.ts DeleteOperations.cut)
    lastTyping = type === 'deleteByCut' ? null : { block, kind, caret: start.offset, endsWithSpace: kind === 'insert' && /\s$/.test(text) }
    // where this key leaves the caret in the typed text (the model's caret while the typing is the paragraph's truth)
    typedCaret = kind === 'insert' ? { block, offset: start.offset + text.length } : { block, offset: Math.min(start.offset, end.offset), places: start.places }
    typing.caret = typedCaret.offset
    // the drawing shows this typing once the browser draws the key: the fast path's truth moves with it
    const typedInto = blockElement(block)
    lastTypedInto = typedInto
    lastTypedBlock = block
    browserTypesIn(typedInto)
    if (typedInto === typedRoot && typedTruth !== null) typedTruth = typed.text
    else { typedRoot = typedInto; typedTruth = null }
    modelCaret = null      // typed where the page's caret is: that is the caret now
    selectionMade.value = null
    editTrail('key in page', () => ({ type, text, block, from: start.offset, to: end.offset, sent: typed.sentText, typed: typed.text }))
    return true
  }

  // ---- The caret after an edit: keys typed before it lands wait, then are replayed one by one ----

  let awaitingCaret = 0
  let scrolledAway = 0
  const viewSent = () => (options.viewSent?.() ?? 0) + scrolledAway
  /** A notebook just made: its start caret not placed yet (keys wait in the replay, as for a caret landing). */
  let startPending = !!session.startCaret
  let pendingInputs = 0
  /** Copies waiting or read. They change nothing, so the drawing is the model's all the same and a key that moves goes by it at once; only an edit goes after them. */
  let pendingReads = 0
  /** Those of them not asked of the owner yet, whose places an edit drawn now would move under them. One asked for has its turn there before that edit's (useNotebookDocument.ts enqueue): what is typed is drawn, however long the answer takes. */
  let readsToAsk = 0
  /** Those of them that may leave the caret or the selection elsewhere (not a format, a copy), by the caret moves counted when they were pressed. */
  const movingInputs = new Set<{ moves: number }>()
  /** Told to who holds the document, so what waits here is counted as unsaved from the key press on. */
  const tellInputsWait = () => session.inputsWait?.(pendingInputs > 0 || replay.waiting)

  /**
   * The reader scrolled (the bar, touch, the middle button, keys). While an edit's caret or its page (bringIn) is on its way, a scroll that leaves the
   * caret off the screen stands, as a jump does. One that leaves it on the screen can be the browser's own, showing the letter typed.
   */
  function readerMoved(): void {
    if (pendingInputs === 0 && awaitingCaret === 0 && !replay.pending && bringsRunning === 0) return
    if (caretOutOfWindow()) { scrolledAway++; return }
    const rect = caretRect(), view = host.value?.getBoundingClientRect()
    if (!rect || !view || rect.bottom <= view.top || rect.top >= view.bottom) scrolledAway++
  }

  /** Types one replayed input at the caret (it goes through beforeinput again; a paste as lines). */
  function typeReplayed(input: FastDocViewReplayedInput): void {
    editTrail('replayed', () => ({ type: input.type, data: input.data, action: !!input.action, caretMoves, modelCaretMoves, modelCaret, active: hostWindow.document.activeElement === host.value }))
    if (input.refusals !== undefined && input.refusals !== refusals) {
      letInputGo(input)
      noteKeyLost(!!input.isRepeat && input.type !== 'insertText')
      return
    }
    const outer = pressedAt
    pressedAt = input.moves ?? outer
    try { typeReplayedAt(input) } finally {
      pressedAt = outer
      selectionRests()
    }
  }
  function typeReplayedAt(input: FastDocViewReplayedInput): void {
    if (input.action) { input.action(); return }
    if (input.type === 'historyUndo' || input.type === 'historyRedo') { undoOrRedo(input.type === 'historyRedo', 1, input.sent); return }
    const left = leftPlaces()
    if (left) { typeReplayedIntoModel(input, left); return }
    // select all (or Ctrl+Shift+Home / End) made while keys waited: the key replaces all of it, as onBeforeInput does, not
    // its drawn rows
    if (virtual) {
      const selected = virtual
      virtual = null
      typeReplayedIntoModel(input, null, selected)
      return
    }
    if (input.type === 'insertParagraph' && enterReplayedInPage(input)) return
    // Typed at the drawn caret only when the editing host has the focus and the caret is in its text (the focus in the
    // find box or the note editor: not that box's caret). Otherwise the key goes to the model at the caret's last place (VS Code types into the model, whatever the DOM does); none known: dropped, told.
    // A key that waited for an edit goes where that edit left the model's caret (VS Code: the model's cursor, not the
    // drawing's, which may lag a redraw behind); resolved when its own turn comes, after the inputs queued before it.
    if (modelCaretFor(caretMoves)) {
      typeReplayedIntoModel(input, null)
      return
    }
    const places = hostWindow.document.activeElement === host.value ? placesNow() : null
    if (!places && lastCaret) {
      typeReplayedIntoModel(input, null)
      return
    }
    if (!places) {
      const taken = replay.takeAll()
      for (const left of [input, ...taken]) letInputGo(left)
      const dropped = taken.length + 1
      console.warn(`[FastDocView] ${dropped} typed key(s) dropped: the caret did not land in the text`)
      tellKeysDropped(dropped)
      return
    }
    if (input.type === 'insertFromPaste') {
      const text = input.data ?? ''
      run(unlessRefused(async () => {
        const at = placesNow() ?? places
        editsOver(...at)
        return insertLines(at[0], at[1], text)
      }), false, { places }, input.opens ?? opensOf(null), input.sent)
      return
    }
    // VS Code: a replayed key edits the model at the place read now, before anything draws it. Never execCommand: Chromium
    // fires no beforeinput for it, so the browser drew the key unseen and the place read after it was one past the model
    // (run 49450731951: a key sent at offset 4 of a 3-character paragraph)
    typeReplayedIntoModel(input, places)
  }

  /**
   * An Enter that waited, drawn by the page as one that did not (VS Code: every key takes the one path, cursor.ts CursorsController.type), when the
   * drawn caret is where the model's is: sent and read back from the file first, each of a held Enter's would wait for the one before it. Not the deletes: beside a
   * picture or a note's mark the caret's place alone does not say what they take (onBeforeInput).
   */
  function enterReplayedInPage(input: FastDocViewReplayedInput): boolean {
    const places = hostWindow.document.activeElement === host.value ? selectionPlaces() : null
    if (!places || (input.opens ?? opensOf(null)) !== opensNow() || lostTypingCaret() || isListItemKey(input.type, places[0])) return false
    const model = modelCaretFor(caretMoves)
    if (model && !(samePlace(places[0], model) && samePlace(places[1], model))) return false
    if (!structureInPage(input.type, places[0], places[1], input.sent)) return false
    return true      // (the keys that waited after it go to the new paragraph's start: caretAfterDrawnEdit)
  }

  /** A replayed key typed as a model edit over [start, end) (no page typing): text, Enter, the deletes, word deletes too. */
  function typeReplayedIntoModel(input: FastDocViewReplayedInput, at: [Place, Place] | null, selected: VirtualSelection | null = null): void {
    const data = input.data ?? ''
    const type = input.type
    const queuedMoves = movesPressed()
    run(keptSelected(selected, async () => {
      const [start, end] = at ?? (selected ? await rangeOf(selected) : null) ?? modelRangeFor(queuedMoves) ?? (lastCaret ? [lastCaret, lastCaret] : [null, null])
      if (!start || !end) {
        console.warn('[FastDocView] a queued key was dropped: no caret place is known', type)
        tellKeysDropped(1)
        return null
      }
      follow(start, end)
      editsOver(start, end)
      const collapsed = isNothing(start, end)
      if (type.startsWith('delete') && isEmptiedAt(start)) return caretOf(start)
      if (!collapsed && type.startsWith('delete')) return replace(start, end, '', { ofSelection: true })
      switch (type) {
        case 'insertText': case 'insertReplacementText': {
          if (!collapsed || /[\r\n]/.test(data)) { modelTypedTo = null; return replace(start, end, data, { ofSelection: true }) }
          // VS Code's typing merge: replayed keys typed on one after another are one undo step; a caret format set
          // here meanwhile (Ctrl+B right after them) goes on this text, in the same edit
          const pendingFormat = caretFormatAt(start)
          if (pendingFormat) caretFormat = null
          const after = await replace(start, end, data, { ...continuingTyping(start, data), ...(pendingFormat ? caretFormatFields(pendingFormat) : {}) })
          typedInModel(after, data)
          return data === ' ' ? listFromMarker(after) : after
        }
        case 'insertFromPaste': return insertLines(start, end, data)
        case 'insertLineBreak': return replace(start, end, '\n', { ofSelection: true })
        case 'insertParagraph': return collapsed ? enterAt(start) : replaceLines(start, end, ['', ''], undefined, { ofSelection: true })
        case 'deleteContentBackward': return deleteBackward(start)
        case 'deleteContentForward': return deleteForward(start)
        case 'deleteWordBackward': case 'deleteWordForward': return deleteWordAt(start, type === 'deleteWordBackward')
        default:
          console.warn('[FastDocView] a queued input of an unknown kind was dropped', type)
          return null
      }
    }), type === 'insertText' || type === 'insertReplacementText', { places: at, selected }, selected ? opensOf(selected) : input.opens ?? opensOf(null), input.sent)
  }
  const replay = new FastDocViewInputReplay<FastDocViewReplayedInput>(() => startPending || awaitingCaret > 0 || pendingInputs > 0, () => new Promise((resolve) => hostWindow.requestAnimationFrame(resolve)), typeReplayed, () => tellInputsWait())
  /** The clipboard writes of inputs in the queue: the editor gone, nobody makes them. */
  const queuedWritings = new Set<ClipboardWriting>()
  onScopeDispose(() => { for (const writing of queuedWritings) writing.drop() })
  /** An input that leaves the queue and is not made, the one way out: what it holds ends with it. */
  function letInputGo({ onTaken, cut, writing }: FastDocViewReplayedInput): void {
    onTaken?.()
    if (cut && cut !== 'inTurn') waiting.delete(cut)
    if (!writing) return
    queuedWritings.delete(writing)
    writing.drop()
  }
  /** Puts an input behind the ones that wait, with the count of the user's caret moves it is pressed at. `at`: its places, moved while it waits. */
  function queue(input: FastDocViewReplayedInput, at?: WaitingRange | null): void {
    if (input.writing) {
      const { writing, action } = input
      queuedWritings.add(writing)
      input = { ...input, action: action && (() => { queuedWritings.delete(writing); try { action() } catch (error) { writing.drop(); throw error } }) }
    }
    if (!at) { replay.push({ moves: caretMoves, ...input }); selectionRests(); return }
    const { action, onTaken } = input, taken: WaitingRange = { ...at, moves: caretMoves }
    readFromDrawing(taken)
    waiting.add(taken)
    replay.push({ moves: caretMoves, ...input,
      // (let go after it: what it runs at these places goes on with them as they were moved, readFromDrawing)
      action: action && (() => { try { action() } finally { waiting.delete(taken) } }), onTaken: () => { waiting.delete(taken); onTaken?.() } })
    selectionRests()
  }
  /** The count the replayed input made now was pressed at; null: none is. */
  let pressedAt: number | null = null
  /** The user's caret moves counted when the input made now was pressed: every edit, caret and place it takes is of then. */
  const movesPressed = () => pressedAt ?? caretMoves

  /**
   * Puts the caret at `place` once its row is drawn (a new row mounts a frame later; with `text`, once it shows the
   * file's text), bringing it into view - unless the view was sent elsewhere since the key (`sent`: viewSent then). VS Code reveals
   * the cursor in the edit's own turn (cursor.ts CursorsController._executeEdit, revealAll), so a jump or a wheel after it stands.
   * Counted from the call on: keys typed meanwhile wait for it.
   */
  function placeCaretWhenDrawn(place: Place, text?: string, fromText?: string, sent = viewSent()): Promise<boolean> {
    awaitingCaret++
    selectionMade.value = null
    isUsersSelection = false
    // where the typing left it is not where it is now; in that same paragraph its row may still be drawn without the typing (lostTypingCaret)
    typedCaret = typedCaret?.block === place.block ? placeOnly(place) : null
    lastCaret = placeOnly(place)      // keys flushed while it lands are typed here
    const changes = caretChanges
    const landing = landingCaret = { place, moves: caretMoves }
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
          if (renumbered) await Promise.race([renumbered, framesReleased])
          // an IME composes: the caret is the browser's until it ends (`place` is the model's caret, runNow). A row held behind an
          // edit (a word composed, not in the file yet) will not show that edit's `text`: the word's own edit places the caret
          if (compositionStart || (text !== undefined && isBlockHeld(place.block))) return false
          if (dragPointer && landing.moves === caretMoves) readUntoldSelection()      // (dragged on just now: this place is given up for where the mouse is, letSelectionBe)
          if (place.isLost) return false
          if (landingCaret !== landing) return false      // a later one is on its way (a save typed the keys that waited for this one)
          if (caretMoves !== landing.moves) return false      // the user put it elsewhere meanwhile
          // another view changed its paragraph: `text` is not coming, and the caret is placed anew (keepCaretBehind)
          if (text !== undefined && changes !== caretChanges) return false
          const element = elementShowing(place)
          const offset = element && drawnOffset(place, element, text, tries)
          // the selection's other end; not known any more (another view's edit): a bare caret
          const from = place.from?.isLost ? undefined : place.from
          const isOneBlock = from?.block === place.block, fromElement = from && (isOneBlock ? element : elementShowing(from))
          const fromOffset = from && fromElement ? drawnOffset(from, fromElement, isOneBlock ? text : fromText, tries) : from?.offset ?? 0
          if (element && offset !== null && fromOffset !== null && from) {
            const start: Place = { block: from.block, offset: fromOffset, places: from.places, ...((from.isCell ?? place.isCell) && { isCell: true }) }, end: Place = { block: place.block, offset, places: place.places }
            if (!selectPlaces(start, end)) {
              const model = modelCaret
              selectFromUndrawn(start, end)
              modelCaret = model      // the keys that wait replace this same selection
            }
            // its rows may be drawn again yet: a format taken back changes no text to wait for
            caretPlace.value = null
            selectionMade.value = [start, end]
            movesAtLanding = dragMoves
            isAwayAtFocus = false
            if (viewSent() === sent && !place.isKept) revealCaretLine()
            return true
          }
          const isShown = !!element && !isKeptOutOfWindow(element)
          // put back in a row the reader scrolled away from: it comes with the next key (onBeforeInput)
          if (element && !isShown && offset !== null && place.isKept) { leaveCaretUndrawn(place); return false }
          // (the row the selection was begun in shows its text later: one more frame, not a bare caret; gone from the window meanwhile, it is selected without it, above)
          if (isShown && offset !== null && fromOffset !== null) {
            const places = placeCaret(element, offset, place.places)
            movesAtLanding = dragMoves
            // told at once, not by the selectionchange (a task of its own): a page drawn again before that puts it back here (keepCaret)
            caretPlace.value = lastCaret = { block: place.block, offset, ...(places && { places }) }
            isAwayAtFocus = false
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
        if (viewSent() !== sent && (!element || isKeptOutOfWindow(element))) { leaveCaretUndrawn(place); return false }
        console.warn('[FastDocView] the caret was not placed: its row was not drawn within 60 frames', {
          place, expectedText: text, mounted: !!element, shownText: element ? domText(element) : undefined })
        return false
      } finally {
        waiting.delete(waited)
        awaitingCaret--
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
  const landingPlace = () => landingCaret && landingCaret.moves === caretMoves && !landingCaret.place.isLost ? landingCaret.place : null

  /**
   * Where `place`, counted in the file's `text`, is in the drawing `element`; null: that is not the file's drawing yet. With text the
   * file's does not count, or the other way (a link, a field), the two never read the same: they are lined up once it is.
   */
  function drawnOffset(place: Place, element: HTMLElement, text: string | undefined, tries: number): number | null {
    const drawn = domText(element)
    if (text === undefined || drawn === text) {
      const undrawn = undrawnIn(element)
      return undrawn && lacksMarks(undrawn) ? null : place.offset
    }
    const isTable = kindAt(place.block) === 'table'
    if (!(isTable && tries === 59) && !(tries % 5 === 4 && isDrawnAsFetched(place.block, drawn))) return null
    const aligned = alignDrawing(element, text)
    return aligned.drawnAt(place.offset) ?? (isTable ? sameCellParagraph(text, drawn, place.offset) : null) ?? aligned.nearestBefore(place.offset)
  }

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
    const root = host.value, rect = caretRect()
    if (!root || !rect) return
    // Pages: the line is on a page not drawn now, the caret in what another holds hidden: that page brought in (caretShown goes on)
    const selection = hostWindow.getSelection()!, node = selection.focusNode!, at = selection.focusOffset
    if (options.isShownAt?.(node, at, true) === false) {
      const place = placeOf(node, at)
      if (place) { caretUndrawn = viewSent(); bringIn(place.block, place.offset) }
      return
    }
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
                    { ownTyping = false, isInRow = !drawn && running?.word?.drawnIn !== undefined, moves = running?.moves, joinedAt, opens = drawn ? opensNow() : workOpens ?? opensNow(), isChanged = () => false, beforeEdit, format }: { beforeEdit?: FastDocViewBeforeEdit; format?: DrawnFormat; ownTyping?: boolean; isInRow?: boolean; moves?: number; joinedAt?: Place; opens?: number; isChanged?: () => boolean } = {}): Promise<FastDocViewEditResult> {
    // any edit but the page's own typing changes the typed row's truth other than the drawing did: read it again
    if (!ownTyping) typedRootDirty()
    const sent: SentEdit = { action, isShown: !!drawn || ownTyping, isInRow, word: running?.word, moves, joinedAt, isLost: false, given: opensNow(), format }
    sentEdits.add(sent)
    const takeBack = drawn?.takeBack
    let edited: Promise<FastDocViewEditResult>
    try {
      // its turn: moved no more (asked again when the file was opened again: the same edit, for text of the old file none)
      edited = session.edit(action, drawn && { ...drawn, takeBack: takeBack && (() => !sent.isAllChanged && opensNow() === sent.given && (sent.isLost ? takeBackLost : takeBack)(sent.action)) }, fastDocument.origin, () => {
        sentEdits.delete(sent)
        if (isChanged() || (isForText(sent.action) && opensNow() !== opens)) return null
        // (the file opened again since it was given is that change: what is put in at a caret the owner checks, isForText)
        if (sent.isLost || (sent.isAllChanged && opensNow() === sent.given)) throw new RefusedAsChanged()
        making = sent
        return sent.action
      }, beforeEdit)
    } catch (error) {
      sentEdits.delete(sent)
      throw error
    }
    // a failure is the caller's to tell; text typed on and not sent yet is there to undo
    const isOver = () => { sentEdits.delete(sent); if (making === sent) making = null }
    void edited.then((result) => { isOver(); canUndo.value = result.canUndo || !!typing; canRedo.value = result.canRedo && !typing },
      () => { isOver(); undoUnknown() })
    return edited
  }
  /**
   * The edits given to the session whose turn has not come, in order. One rule for every edit, caret and range of this view
   * (onSpliced), VS Code's: they go through each edit made before them (cursor.ts onModelContentChanged -> cursorCollection.ts
   * readSelectionFromMarkers). `isShown`: the page shows it already, so what comes after it stands in the text it left (`joinedAt`:
   * spliceAfter's). `isInRow`: its row shows its text already though its splice is told (a word: the row it was composed in; typing sent before a redraw). `isLost`: its place is not known any more, or both changed the same letters: refused and told. `isAllChanged`: another
   * view changed the whole content, how is not told; `given`: session.opens when it was given. `moves`: its input's, `word`: the one it puts in, `format`: what the page drew of it.
   */
  interface SentEdit { action: FastDocViewEditAction; isShown: boolean; isInRow: boolean; word?: ModelComposition; moves?: number; joinedAt?: Place; isLost: boolean; isAllChanged?: true; given: number; format?: DrawnFormat }
  const sentEdits = new Set<SentEdit>()
  /** The one of them whose turn it is, till it is answered: the own splice told now is its. */
  let making: SentEdit | null = null
  /** What waits for its turn: a queued input's place, a cut, a composed word, an edit whose paragraphs are read first. */
  const waiting = new Set<WaitingRange>()
  /** The places the input running now follows till it is done. */
  const followedByInput: WaitingRange[] = []
  function follow(start: Place, end = start): readonly [Place, Place] {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)
    followedByInput.push(waited)
    return [start, end]
  }
  /**
   * Enter, a join, or a delete over paragraphs, drawn by the page when the paragraphs it changes are known and shown as
   * their text: the cache spliced at once (only the changed blocks; the rest renumbered), then one edit to the service.
   */
  function structureInPage(type: string, start: Place | null, end: Place | null, sent = viewSent(), text = '', turn?: EditTurn): boolean {
    if (pendingInputs > 0 || readsToAsk > 0 || compositionStart || virtual || !start || !end || opensOf(null) !== opensNow()) return false
    if (start.within !== undefined || end.within !== undefined) return false
    if (!isNothing(start, end)) return replaceRangeInPage(type, start, end, text, turn)
    if (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteContentForward') return false
    sendTyping()
    let first: number, second: number
    if (type === 'insertParagraph') first = second = start.block
    else if (type === 'deleteContentBackward') {
      if (start.offset !== 0 || start.places) return false
      first = previousParagraph(start.block)
      second = start.block
    } else {
      first = start.block
      second = first + 1
      while (kindAt(second) === 'other') second++
    }
    const firstText = first >= 0 ? drawnParagraphText(first) : null
    const secondText = second < count() ? drawnParagraphText(second) : null
    const firstElement = blockElement(first), secondElement = blockElement(second)
    if (firstText === null || secondText === null || !firstElement || !secondElement) return false
    if (type === 'deleteContentForward' && (start.offset !== firstText.length || placesAt(firstElement, start.offset) > (start.places ?? 0))) return false
    lastTyping = null
    let caret: Place
    let joinedAt: Place | undefined
    let action: FastDocViewEditAction
    let takeBack: TakeBack | undefined
    if (type === 'insertParagraph') {
      const halves = splitDrawnParagraph(firstElement, start.offset, start.places)
      if (!halves) return false
      fastDocument.drawLocally(first, first, [{ kind: 'paragraph', html: halves[0] }, { kind: 'paragraph', html: halves[1] }])
      session.drawLocally(first, 1, 2, [[first, firstText.slice(0, start.offset)], [first + 1, firstText.slice(start.offset)]])
      action = { action: 'split', block: first, offset: start.offset, ...sideOf(start) }
      caret = { block: first + 1, offset: 0, places: 0 }      // (before a picture that begins it)
      takeBack = takeBackSplit
    } else {
      const joined = joinDrawnParagraphs(firstElement, secondElement)
      if (joined === null) return false
      // the markup between stays, after the joined paragraph
      const between: { kind: string; html: string }[] = []
      for (let index = first + 1; index < second; index++) {
        const block = fastDocument.blockAt(index)
        if (!block) return false
        between.push({ kind: block.kind, html: block.html })
      }
      // the join's extent counted before the page draws it (its count then has one block less)
      joinLast = second
      fastDocument.drawLocally(first, second, [{ kind: 'paragraph', html: joined }, ...between])
      session.drawLocally(first, second - first + 1, 1 + between.length, [[first, firstText + secondText]])
      action = { action: 'join', block: first }
      caret = endOfDrawn(first, firstElement)
      joinedAt = { ...caret, block: second }
      takeBack = takeBackJoin(caret, type === 'deleteContentForward' ? secondText.slice(0, 1) : '', between.length)
    }
    // keys typed from now wait for the caret in its row (counted at once, before the row mounts)
    caretAfterDrawnEdit(caret, sent)
    sendDrawn(action, takeBack, joinedAt)
    joinLast = null
    return true
  }

  /** What goes with a drawn edit: done in its turn before it (`beforeEdit`), and told once it is made, or is not (`over`), its turn come or not. */
  interface EditTurn { beforeEdit: FastDocViewBeforeEdit; over: () => void }
  function sendDrawn(action: FastDocViewEditAction, takeBack?: TakeBack, joinedAt?: Place, turn?: EditTurn): void {
    // where the caret goes if it is refused: the page shows what was before it then (a split's offset; what was joined, at its seam)
    const place: Place | null = joinedAt ?? ('block' in action ? { block: action.block, offset: 'offset' in action ? action.offset : 0, places: 'placesBefore' in action ? action.placesBefore : undefined } : null)
    const undrawn: WaitingRange = { places: place && [{ ...placeOnly(place), inModel: true }, { ...placeOnly(place), inModel: true }], isLoose: true }
    const moves = caretMoves
    waiting.add(undrawn)
    let sent: Promise<unknown>
    try {
      sent = editHere(action, { origin: fastDocument.origin, takeBack }, { joinedAt, beforeEdit: turn?.beforeEdit })
    } catch (error) {
      sent = Promise.reject(error)
    }
    sent.catch((error) => {
      drawnEditFailed(error)
      if (error instanceof FastDocViewDrawnEditTakenBack) return      // (the caret has moved with the text)
      const at = undrawn.places?.[1]
      if (at && !at.isLost && caretMoves === moves && caretBackAt !== refusals) {
        caretAfterDrawnEdit(at)
        // a word begun behind it goes there too, as behind any edit (runNow)
        if (compositionStart?.behind === moves && !isSavedWord(compositionStart)) Object.assign(compositionStart, { places: [{ ...at }, { ...at }], selected: null })
      }
      caretBackAt = refusals
    }).finally(() => { waiting.delete(undrawn); turn?.over() })
  }

  /** A delete over paragraphs (Backspace, Delete, cut over a selection), or `text` typed over them: its two ends known as shown; the rows between need not be mounted. */
  function replaceRangeInPage(type: string, start: Place, end: Place, text: string, turn?: EditTurn): boolean {
    const typed = type === 'insertText' || type === 'insertReplacementText' ? text : ''
    if (!(type.startsWith('delete') || typed && !/[\r\n]/.test(typed)) || start.block === end.block) return false
    sendTyping()
    const startText = drawnParagraphText(start.block), endText = drawnParagraphText(end.block)
    const firstElement = blockElement(start.block), lastElement = blockElement(end.block)
    if (!firstElement || !lastElement || startText === null || endText === null) return false
    const html = cutDrawnParagraphs(firstElement, start.offset, lastElement, end.offset, typed, end.block === start.block + 1, start.places, end.places)
    if (html === null) return false
    lastTyping = null
    fastDocument.drawLocally(start.block, end.block, [{ kind: 'paragraph', html }])
    session.drawLocally(start.block, end.block - start.block + 1, 1, [[start.block, startText.slice(0, start.offset) + typed + endText.slice(end.offset)]])
    caretAfterDrawnEdit(typed ? { block: start.block, offset: start.offset + typed.length } : start)
    sendDrawn({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, ...sidesOfRange(start, end), lines: [typed], ...ofSelected(start, end) }, takeBackDelete(startText.slice(start.offset), endText.slice(0, end.offset)), undefined, turn)
    return true
  }

  /** A delete inside a paragraph that takes all the text of a look, its typing noted (typeInPage): drawn here, as the service will, the caret in the look beside it (drawWithoutLook). False: the browser draws it. */
  function deleteLookInPage(start: Place, end: Place): boolean {
    const root = blockElement(start.block)
    const paragraph = root?.firstElementChild
    if (!root || !paragraph || root.childNodes.length !== 1 || kindAt(start.block) !== 'paragraph') return false
    const html = drawWithoutLook(root.innerHTML, start.offset, end.offset)
    if (html === null) return false
    root.innerHTML = html
    placeCaret(root, start.offset)
    return true
  }

  /** The caret of an edit the page drew: the model's at once (an IME or a command begun before its row is drawn starts there), drawn soon. */
  function caretAfterDrawnEdit(place: Place, sent = viewSent()): void {
    modelCaret = place
    modelCaretMoves = caretMoves
    selectionMade.value = null
    caretSoon(place, sent)
  }

  function onInput(event: Event) {
    composedRootNow()
    selectionRests()
    if (compositionStart) compositionStart.composed = (event as InputEvent).data ?? ''
    const marker = typedMarkerAt
    typedMarkerAt = null
    if (marker && pendingInputs === 0 && !compositionStart) {
      run(() => listFromMarker(marker), false, { places: [marker, marker] })      // the typing goes first (run)
      return
    }
    if (!typing) return
    const element = blockElement(typing.block)
    if (element && !compositionStart) takeOwnLineOfTyped(element)      // (a composition is lost where its text is moved: the service's answer draws it)
    // The page drew something other than the keys' model text (autocorrect, a grapheme Backspace without target ranges, a
    // caret inside a drawn-only part): the model wins - it is sent, and the block is drawn again from the file after it.
    if (element && (typing.checkDrawn || import.meta.env.DEV) && domText(element) !== typing.text) {
      if (import.meta.env.DEV) console.warn('[FastDocView] the drawing differs from the typed text; drawn again from the text', { block: typing.block, shown: domText(element), text: typing.text })
      sendTyping()
      return
    }
    const places = selectionPlaces()
    if (lastTyping && places && places[0].block === typing.block) lastTyping.caret = places[0].offset
    sendTypingSoon().catch((error) => console.error('[FastDocView] sending typed text failed', error))
  }

  // The caret's place, kept to put it back when its row is drawn again (a stale block fetched from the file).
  const caretPlace = shallowRef<Place | null>(null)
  /** The caret's last place in the text (kept when its row is windowed away; pinned while editing). */
  let lastCaret: Place | null = null
  /**
   * What the editor selected itself (an undo's selection put back, the cell contents Tab went to), until a key, an edit or the user's own
   * move: selected again when its drawing is replaced (VS Code: the selection is the model's, drawn with the lines).
   */
  const selectionMade = shallowRef<[Place, Place] | null>(null)
  /** The selection is inside one table (the ribbon's table commands). */
  // asked of the block each time: just jumped to or read again, it may come after the caret did (readSelectionEnds)
  const textRange = shallowRef<[Place, Place] | null>(null)
  const isInTable = computed(() => textRange.value !== null && textRange.value[0].block === textRange.value[1].block && kindAt(textRange.value[0].block) === 'table')
  /**
   * The blocks the selection ends in, read when the cache does not hold them: the pages draw from their own, so a block on the screen
   * may have left it (the background layout read on through the document) - then nothing here knew what the caret stands in.
   */
  function readSelectionEnds([start, end]: [Place, Place]): void {
    for (const block of new Set([start.block, end.block])) if (block < count() && kindAt(block) === undefined)
      void fastDocument.readBlocks(block, 1).catch((error) => console.warn('[FastDocView] reading the block of the caret failed', error))
  }
  /** The table's cells the selection is over: where its ends may stand, the keys, how they are drawn. */
  const cells = useFastDocViewCellSelection({
    host, putBeyond: putBeyondTables,
    isDragged: () => dragPointer !== null,
    isUsers: () => (isUsersSelection || dragPointer !== null) && !virtual && awaitingCaret === 0 && !compositionStart,
    isParagraphClicked: () => isParagraphClicked && dragMoves === movesAtPress,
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
    if (!dragPointer) { stepTo(() => place, true); return true }
    const shown = shownRoot(place), { anchorNode, anchorOffset } = hostWindow.getSelection()!
    if (shown) { placeCaretFrom(shown, place, true); return true }
    const from = placeOf(anchorNode!, anchorOffset)
    if (from) selectFromUndrawn(from, place)
    return !!from
  }
  /** The selection was made by a triple click (a paragraph; dragged on: several), not changed by a key since. */
  let isParagraphClicked = false
  /**
   * What the commands act on. The browser's triple click ends at the start of the paragraph after (the next cell's, seen as a selection of two cells); LibreOffice's
   * ends at the paragraph's own end (sw/source/uibase/wrtsh/select.cxx SwWrtShell::SelPara: SttSelect, then MovePara to its end), so the end goes back there.
   * Only after such a click: any other selection that comes to a paragraph's start takes that paragraph with every command on paragraphs, as in
   * LibreOffice (docfmt.cxx SwDoc::SetTextFormatColl, docnum.cxx SwDoc::NumUpDown, docsort.cxx SwDoc::SortText: to the end's node).
   */
  function commandRange(places: [Place, Place]): [Place, Place] {
    const [start, end] = places
    if (!isParagraphClicked || samePlace(start, end)) return places
    const element = end.offset > 0 ? blockElement(end.block) : null
    if (element && crossesCellParagraph(domText(element).charAt(end.offset - 1))) return [start, { ...end, offset: end.offset - 1 }]
    const previous = end.offset === 0 ? previousParagraph(end.block) : -1
    const before = previous >= start.block ? blockElement(previous) : null
    return before ? [start, { ...endOfDrawn(previous, before), fields: Infinity }] : places
  }
  const commandRangeOf = (places: [Place, Place] | null) => places && commandRange(places)
  // A caret right after a note's reference mark stands before it (VS Code injected text, cursor stops Left): where the
  // model types. Tried once per place: a browser that puts it back is left alone (typeInPage then types via the model).
  let markStopTried: Node | null = null
  function caretBeforeMark(): boolean {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || compositionStart || !host.value?.contains(anchor)) return false
    if (EDIT_TRAIL_ON && (hostWindow as unknown as { __fdvNoMarkStop?: boolean }).__fdvNoMarkStop) return false
    const root = (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    const moved = root && positionBeforeEmptyDrawnPart(root, anchor, selection.anchorOffset)
    if (!moved || markStopTried === anchor) { if (!moved) markStopTried = null; return false }
    markStopTried = anchor
    selection.collapse(moved.node, moved.offset)
    selectionRests()
    return true
  }
  /**
   * A caret in body-level markup (the final section break: a block of kind 'other', drawn but not text) goes to the end of
   * the paragraph before, where a key can be typed (Word keeps the caret out of the section mark; VS Code's cursor is always
   * on a text position). The place it went to, or null (not in such markup, or the paragraph before's text not known here).
   */
  function caretOutOfBodyMarkup(at: Place): Place | null {
    if (kindAt(at.block) !== 'other') return null
    const previous = previousParagraph(at.block)
    const text = previous >= 0 ? textKnownHere(previous) : undefined
    if (text === undefined) return null
    const place = { block: previous, offset: text.length, places: ALL_PLACES }
    const element = blockElement(previous)
    if (element) placeCaret(element, Math.min(place.offset, domText(element).length), ALL_PLACES)
    return place
  }

  /** The same now, for a key pressed before the `selectionchange` that would do it: an arrow past the last letter stops in the section's mark. */
  function caretOffMarkup(): void {
    const selection = hostWindow.getSelection(), node = selection?.isCollapsed && !compositionStart ? selection.anchorNode : null
    const row = node && host.value?.contains(node) ? elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW) : null
    if (row && kindAt(rowBlock(row)) === 'other') caretOutOfBodyMarkup({ block: rowBlock(row), offset: 0 })
  }

  /**
   * A caret in a list label goes to the item's start: the browser's Home (and a click on the label) puts it inside the
   * label, which is locked - no key reaches the text from there, not even an arrow. True when it was moved.
   * `before`: a caret right before the label too (an arrow stops there): on any key but a navigation key, or an arrow would never get past.
   */
  function caretOutOfLabel(before = false): boolean {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || compositionStart || !host.value?.contains(anchor)) return false
    const next = before ? anchor.childNodes[selection.anchorOffset] : undefined
    const label = next?.nodeType === Node.ELEMENT_NODE && (next as Element).matches('.list-marker') ? next as Element
      : (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest('.list-marker')
    // the label's own paragraph: a table's cells are one block, an offset in it would be the cell before's end
    const paragraph = label?.closest<HTMLElement>(PARAGRAPH_SELECTOR) ?? label?.parentElement
    if (!paragraph) return false
    placeCaret(paragraph, 0)
    return true
  }

  /**
   * A caret beside the section break an empty paragraph ends with (a click on its line: it is drawn after the paragraph)
   * goes into the paragraph: from beside it the browser makes Enter a line break. On Enter only: an arrow may stop there.
   */
  function caretOffSectionBreak(): void {
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    if (!selection?.isCollapsed || !anchor || compositionStart || !host.value?.contains(anchor)) return
    const element = anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement
    const row = element?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    const paragraph = root?.querySelector<HTMLElement>(PARAGRAPH_SELECTOR)
    if (!root || !paragraph || paragraph.contains(anchor)) return
    if (kindAt(rowBlock(row)) === 'paragraph' && isEmptySectionEnd(root)) placeCaret(paragraph, 0)
  }

  // The selection's place is read once for each change and handed to all it concerns (VS Code cursor.ts
  // _emitStateChangedIfNecessary: one state, one event; LibreOffice crsrsh.cxx UpdateCursor: one call of m_aChgLnk).
  useEventListener(hostWindow.document, 'selectionchange', readSelection)
  /** In a row's text (an empty paragraph too), where the browser puts an end the user selects. One whose drawing went is in the text's root itself, or outside the rows. */
  function isInText(node: Node): boolean {
    const row = rowOf(node), root = row && rowTextRoot(row)
    return !!root && node !== root && root.contains(node) && !!host.value?.contains(row)
  }
  /** The DOM selection as it was read last. */
  let toldSelection: StaticRange | null = null
  /**
   * A row or page is about to be drawn again: what the user selected in it and the browser has not told of (selectionchange, a task of its own) is read while its drawing is there;
   * after it the DOM has the row's start in place of it, and a drag goes on from there. VS Code: a press and each move of the mouse are the cursor's in the event itself (mouseHandler.ts
   * MouseDownOperation.start, _onMouseDownThenMove -> viewController.ts dispatchMouse), and drawing a line again changes nothing of them.
   */
  function readUntoldSelection(): void {
    if (!(isUsersSelection || dragPointer) || compositionStart) return      // (a drag goes on also while what it had selected is put back)
    const now = rangeNow(), was = toldSelection, root = host.value
    if (!now || !root) return
    if (was && now.startContainer === was.startContainer && now.startOffset === was.startOffset && now.endContainer === was.endContainer && now.endOffset === was.endOffset) {
      if (keptSelection) keptSelection.dragMoves = dragMoves      // (moved, and nothing else selected by it)
      return
    }
    // (what a row drawn again a moment ago left in place of it is not in the text, isInText. The mouse moved since: its own end alone, dragMoved)
    const isMoved = dragPointer && keptSelection && keptSelection.dragMoves !== dragMoves
    if ((isMoved ? [hostWindow.getSelection()!.focusNode!] : [now.startContainer, now.endContainer]).every(isInText)) readSelection()
  }
  /** The DOM selection as an input that waits, or the editor itself, left it (`range` null: there was none in the text, as in a file just opened); `isFocused`: the text had the focus then. */
  let restingSelection: { range: StaticRange | null; moves: number; isFocused: boolean } | null = null
  /** Called wherever the editor puts the selection, and where the browser moves the caret with what it draws. */
  function selectionRests(): void {
    if (isCaretGone && rangeNow()) isCaretPut = true
    const selected = isInputWaiting() ? rangeNow() : null, range = selected && host.value?.contains(selected.startContainer) ? selected : null
    restingSelection = isInputWaiting() ? { range: range && new StaticRange(range), moves: caretMoves, isFocused: hostWindow.document.activeElement === host.value } : null
  }
  const isInputWaiting = () => pendingInputs > 0 || awaitingCaret > 0 || replay.pending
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
    if (restingSelection?.moves !== caretMoves || !isInputWaiting() || replay.typingNow || dragPointer || compositionStart || virtual) return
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
    const at = typedCaret
    if (!at || isInputWaiting() || dragPointer || compositionStart || virtual || notRenumbered.length > 0 || lostTypingCaret()) return
    const now = rangeNow()
    if (!now || ![now.startContainer, now.endContainer].every(isInText)) return
    const place = placeOf(now.startContainer, now.startOffset)
    if (place && (!now.collapsed || place.block !== at.block || place.offset !== at.offset)) userMovedCaret()
  }
  function readSelection(): void {
    if (isCaretGone && !isCaretPut) {
      const at = selectionPlaces()
      if (at && at[0].block === 0 && at[0].offset === 0 && samePlace(...at)) {
        hostWindow.getSelection()!.removeAllRanges()
        return
      }
    }
    noteUntoldMove()
    noteMoveFromTyping()
    const isFallen = !!virtual && !virtualShown() && hasVirtualFallen(virtual)
    if (isFallen && hostWindow.document.activeElement === host.value) {
      keepVirtual(virtual!)
      return      // (this runs again for what is shown now)
    }
    if (caretOutOfLabel() || caretBeforeMark()) return       // the selection moved: this runs again for the new place
    if (isMovedUntold()) {
      isUsersSelection = true
      selectionMade.value = null
    }
    // dragged on after what it had selected was put back: the user's again, and what an input before it left at this press is over (another may still wait)
    if (dragPointer && !isUsersSelection && !keptSelection && awaitingCaret === 0 && movesAtLanding !== null && dragMoves !== movesAtLanding) {
      isUsersSelection = true
      selectionMade.value = null
      if (modelCaretMoves === caretMoves) modelCaret = null
    }
    if (cells.keepEnds()) { selectionRests(); return }      // (its end put where it may stand: this runs again for it)
    const followed = usersSelection(), places = followed ?? selectionPlaces(false)
    toldSelection = seenRange && new StaticRange(seenRange)
    // a click or an arrow into the section mark: the caret goes to the text before it (this runs again for the new place)
    if (places && hostWindow.getSelection()?.isCollapsed && caretOutOfBodyMarkup(places[0])) return
    dropCaretFormatAwayFrom(places)
    // the selection moved while no input waits and no caret is landing: the user's (Ctrl+A, a find landing, a note jump,
    // a touch) - the next key goes there, not where the last queued edit left the model's caret
    if (pendingInputs === 0 && awaitingCaret === 0 && !replay.pending) modelCaret = null
    if (virtual && virtual !== keptVirtual && !isFallen && !virtualShown()) virtual = null
    if (places) isCaretGone = false
    if (!landingPlace()) {
      caretPlace.value = places && isNothing(...places) ? places[0] : null
      // the user's own, in rows that show the file: kept as the editor's is when they are drawn again, till it is put elsewhere
      if (isUsersSelection && places) selectionMade.value = followed || caretPlace.value || virtual ? null : isSelectedBackward() ? [places[1], places[0]] : places
      if (caretPlace.value) lastCaret = caretPlace.value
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
    const moves = caretMoves
    void know(start.block, isTextKind).then((text) => {
      if (text === undefined || end.offset !== text.length || caretMoves !== moves || !samePlace(start, end)) return
      let next = end.block + 1
      while (kindAt(next) === 'other') next++
      void know(next, isParagraph)
    })
  }
  /** The DOM selection as the editor's own was drawn (selectPlaces, selectVirtual). */
  let drawnSelection: ReturnType<typeof drawnNow> | null = null
  /**
   * The editor's own selection is still drawn, and something else is selected: the user moved it with nothing said before (the handles of a touch screen, a screen reader; a press and a key
   * say so, userMovedCaret). An end whose drawing is gone (its row drawn again, the other view) and that stands in what held it was left there by the browser: no move, it is selected
   * again (keepCaret). Anywhere else the user put it. VS Code takes a selection its text area reports, when no
   * mouse or key made it (a Braille display), as the cursor's own too: textAreaEditContextInput.ts _installSelectionChangeListener (Chrome; not while composing, nor
   * within 100 ms of its own change), textAreaEditContext.ts onSelectionChangeRequest -> viewController.setSelection.
   */
  function isMovedUntold(): boolean {
    const root = host.value, was = drawnSelection
    const made = selectionMade.value
    if (!made || isUsersSelection || !root || !was || compositionStart || pendingInputs > 0 || awaitingCaret > 0 || replay.pending) return false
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
    if (composeBox) return      // (the IME's caret: taken out of the box, Chromium ends the composition and tells nothing; tried in Chrome, 2026-12-25)
    if (isMovedUntold()) { readSelection(); return }      // (its selectionchange, a task of its own, is still to come: a row drawn again before it would take what the user selected)
    if (selectionMade.value && !compositionStart) { keepSelectionMade(...selectionMade.value); return }
    if (dragPointer && keptSelection?.moves === caretMoves) return      // (what is dragged is put back soon; a caret here meanwhile would read as the mouse's, dragMoved)
    if (virtual) { keepVirtual(virtual); return }
    if (!place) return
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const anchorElement = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
    if (anchor && root.contains(anchor) && anchor.isConnected && anchorElement?.closest(BLOCK_ROW)) return
    // the editor's own typing wins: its caret (typedCaret, set as each key is typed) over a place read from the selection
    // before the row was drawn again, which may lag the last key (VS Code: the cursor is the model's, not the DOM's)
    const at = typedCaret && typedCaret.block === place.block && !compositionStart ? typedCaret : place
    const element = blockElement(at.block)
    if (element) placeCaret(element, Math.min(at.offset, domText(element).length), at.places)
  }

  /** The editor's own selection selected again when the drawing does not show it. Its end scrolled away: not till it is drawn. */
  function keepSelectionMade(start: Place, end: Place): void {
    const shown = virtual ? null : selectionPlaces(false)
    // (one put back backward stands from its end)
    const isShown = virtual ? virtualShown() : !!shown && [[start, end], [end, start]].some(([from, to]) => samePlace(shown[0], from!) && samePlace(shown[1], to!))
    if (isShown || dragPointer || !elementShowing(end)) return
    const isUsers = isUsersSelection
    if (selectPlaces(start, end)) { isUsersSelection = isUsers; return }
    // keys on their way take the model's selection, which a selection made now would drop (selectVirtual)
    if (pendingInputs === 0 && awaitingCaret === 0 && start.block !== end.block) selectFromUndrawn(start, end)
  }

  // The document drawn anew shorter (an "all" change): the caret's places stay inside it.
  watch(count, (blocks) => {
    const clamp = (place: Place | null) => !place || place.block < blocks ? place
      : blocks > 0 ? { block: blocks - 1, offset: 0 } : null
    caretPlace.value = clamp(caretPlace.value)
    lastCaret = clamp(lastCaret)
    modelCaret = clamp(modelCaret)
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
      for (const waited of [...waiting, ...(compositionStart ? [compositionStart] : [])]) if (isSavedWord(waited)) {
        for (const place of waited.places) place.isLost ??= 'unlessSame'
      }
      for (const range of waiting) if (running && range.moves !== undefined && range.moves > running.moves) notToldIn(range)
      return
    }
    // another view's, and what it did is not told: nothing that waits goes in at its old place unless its paragraph says what it said
    othersEdits++
    for (const sent of sentEdits) if ('block' in sent.action) sent.isAllChanged = true
    if (typing) handOverTyping()
    for (const range of [...waiting, ...(compositionStart ? [compositionStart] : [])]) notToldIn(range)
    modelCaret = null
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
    const made = own ? running : null
    // (told by `textChangeIn`: one the page draws itself is not the edit being made. In which row, `word.row` says: the paragraph may be in another by now, by the Enters before)
    for (const { blocks } of formatsAhead) for (const one of blocks) {
      if (!own && textChangeAt(full, one.block) !== 'none') one.isOutdated = true      // (joined, split or typed in: the format itself waits for this drawing, placeToFormat)
      one.block = movedBlock(full, one.block)
    }
    if (own && textChangeIn && making?.format) formatsAhead.delete(making.format)      // (in the file now: its reply brings those blocks, right after this)
    const isDrawnThere = own && !!textChangeIn && !!making?.isInRow
    const isLater = (moves: number | undefined) => !!made && moves !== undefined && moves > made.moves && !(isDrawnThere && oldLast === newLast && isReadWith(making?.word?.row, moves))
    const change = made && inFile?.isTextUnknown ? untoldChange(made, full) : null
    // what the user selected after this view's edit was pressed, and any selection under another view's: moved with the text, and selected again as its row is drawn (keepSelectionMade), so
    // that a command finds it and its looks then; a frame later, when that is read, is late. (VS Code: the cursors move in the edit's own call, cursor.ts CursorsController.onModelContentChanged ->
    // oneCursor.ts readSelectionFromMarkers.) The selection an own edit was made on is gone with it
    const selected = selectionMade.value, isMoved = !!selected && selected.some(({ block }) => textChangeAt(full, block) !== 'none' || movedBlock(full, block) !== block)
    const movesSelection = isMoved && (!own || isUsersSelection || isLater(caretMoves))
    // (typed in the page and told now: the rows showed it when this was selected)
    const isSelectedBehindTyping = movesSelection && own && !made && !!textChangeIn && [selectionPlaces(false)].some((shown) => shown && sameRange(shown, inOrder(...selected!)))
    splicing = full
    rowsNotDrawnYet(full, own ? (row) => isDrawnThere && (making?.word?.row ?? row) === row ? null : full : inRows(told, full), own && !textChangeIn)
    splicing = null
    if (isLater(caretMoves)) keepUsersSelection(full)
    /** Typing not sent till now, and the edit as it comes to the file's text without it. */
    let handed: { waited: WaitingRange; splice: FastDocViewSplice } | null = null
    /** Another view's edit as it comes to a place put at `moves`: read in rows that show each word composed before it, in the file or not (VS Code composes in the model: nativeEditContext.ts _onType). */
    let behindWords = (_moves: number | undefined): FastDocViewSplice => splice
    editTrail('spliced', () => ({ first: _first, oldLast, newLast, typingBlock: typing?.block ?? null }))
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
      if (typing && textChangeAt(splice, typing.block) !== 'none') {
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
      keepCaretBehind(behindWords(caretMoves))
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
    const kept = (place: Place): Place | null => followed(place, caretMoves) ?? (oldLast === newLast ? place : null)
    const caret = caretPlace.value && kept(caretPlace.value)
    const last = lastCaret && kept(lastCaret)
    const selectedNext = movesSelection && (!own || isLater(caretMoves) || isSelectedBehindTyping) ? followedSelection(!own ? behindWords(caretMoves) : isSelectedBehindTyping ? splice : full, ...inOrder(...selected!)) : null
    const formatAt = caretFormat && followed(caretFormat.at, caretFormat.moves)
    const ranges: WaitingRange[] = [...new Set([...waiting, ...(compositionStart ? [compositionStart] : [])]), { places: landedSelection, selected: virtual, isLoose: true, moves: caretMoves }]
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
    if (modelCaret) moveSides(modelCaret, isLater(modelCaretMoves) ? full : splice, isLater(modelCaretMoves))
    const model = modelCaret && followed(modelCaret, modelCaretMoves), typed = typedCaret && followed(typedCaret, own ? undefined : caretMoves)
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
    lastCaret = last
    modelCaret = model
    typedCaret = typed
    if (caretFormat) caretFormat = formatAt && { ...caretFormat, at: formatAt }
    for (const waited of ranges) if (isWord(waited) && waited.drawnIn !== undefined) waited.drawnIn = moved(waited.drawnIn)      // (one that ended and waits too)
    if (typing) typing.block = moved(typing.block)
    if (lastTypedInto) lastTypedBlock = moved(lastTypedBlock)
    if (lastTyping) lastTyping = textChangeAt(splice, lastTyping.block) === 'none' ? { ...lastTyping, block: moved(lastTyping.block) } : null
    if (modelTypedTo) modelTypedTo = textChangeAt(splice, modelTypedTo.place.block) === 'none' ? { ...modelTypedTo, place: { ...modelTypedTo.place, block: moved(modelTypedTo.place.block) } } : null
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
  /** The input whose edits are made now: the count it was pressed at; `word`: the word it puts in; `changes`: what its undo changed. */
  let running: { moves: number; word?: ModelComposition; isUndo?: boolean; caret?: { block: number; offset: number }; over?: readonly [Place, Place]; changes: UntoldChange[]; texts: Map<number, string> } | null = null

  // ---- What an undo changed at more than one place (isTextUnknown): told as paragraphs alone, so read from their texts before and after ----
  function untoldChange(made: NonNullable<typeof running>, splice: FastDocViewSplice): UntoldChange {
    let was: string[] | null = splice.oldLast < splice.first ? null : []
    for (let block = splice.first; was && block <= splice.oldLast; block++) {
      const element = blockElement(block)
      const text = made.changes.length > 0 ? undefined : made.texts.get(block) ?? textKnownHere(block)
        ?? (element && !undrawnIn(element) && kindAt(block) === 'paragraph' ? domText(element) : undefined)
      if (text === undefined) was = null
      else was.push(text)
    }
    const change: UntoldChange = { splice, was, others: othersEdits }
    made.changes.push(change)
    return change
  }
  /** Before an undo pressed before the user's last caret move: the texts around what was pressed after it, to tell what it changed there. */
  async function readBesideLater(made: NonNullable<typeof running>): Promise<void> {
    const places = [...waiting].filter(({ moves }) => moves !== undefined && moves > made.moves).flatMap(({ places }) => places ?? [])
    if (caretMoves > made.moves) places.push(...selectionPlaces() ?? [])
    const blocks = new Set(places.flatMap(({ block }) => [block - 1, block, block + 1]).filter((block) => block >= 0 && block < count() && kindAt(block) === 'paragraph'))
    for (const block of blocks) {
      const text = await textOfCaretBlock(block)
      if (text !== undefined) made.texts.set(block, text)
    }
  }
  /** The places inside what the undo changed put where that left them, and a click to come in a row not drawn since (undrawnRows) (once; not known: lost, the keys that go there are refused and told). */
  async function settleChanges({ changes, caret }: NonNullable<typeof running>): Promise<void> {
    if (changes.length !== 1) return
    const change = changes[0]!, { splice, was, others } = change
    const isMeant = (place: Place) => place.told?.change === change
    if (!was || others !== othersEdits) return
    try {
      const read = await replacedBetween(splice.first, was, splice.newLast, async (block) => {
        const text = await textOfCaretBlock(block)
        if (text === undefined) throw new RefusedEdit()
        return text
      }, caret)
      if (others !== othersEdits) return
      Object.assign(splice, read)
    } catch (error) {      // the undo is made: what it changed there stays not known
      console.warn('[FastDocView] what an undo changed was not read', { first: splice.first, error })
      return
    }
    for (const { places } of waiting) {
      if (!places?.every(isMeant)) continue
      const range = followedSelection(splice, places[0].told!, places[1].told!)
      const shown = places.map(({ told, shown }, end) => shown === undefined ? undefined : shownAfter(splice, told!, shown, range?.[end]))
      if (range) places.forEach((place, end) => Object.assign(place, range[end], { isLost: undefined, told: undefined, sides: undefined, shown: shown[end] }))
    }
  }

  // ---- The user's caret or selection while keys pressed before it are made ----
  /** The user made the selection (a click, a key of the browser's), in the rows as they are drawn; false: the program put it, by the file's text. */
  let isUsersSelection = false
  /** The pointer that is down in the text, with the buttons it was pressed with: a selection may be being dragged. */
  let dragPointer: { id: number; buttons: number } | null = null
  /** Its moves, counted: one since what it selected was read last (keptSelection.dragMoves) may have selected on; nothing else says so, a row drawn again puts a caret back too (FastDocViewBlock). */
  let dragMoves = 0
  /** How many there were at the press, and the clicks it was the last of (2: a word, 3: a paragraph). */
  let movesAtPress = 0, clicks = 1
  /** Its moves when the editor's own selection or caret landed while it was down; null: none did. */
  let movesAtLanding: number | null = null
  /** What was selected when it was pressed: a click inside that gives it up only after pointerup (Chromium), so till then it says nothing new. */
  let selectedAtPress: [Place, Place] | null = null
  /** The user's caret or selection to put back, while an input for it waits; `drawn`: as it was read; `caret`: landing. */
  let keptSelection: { places: [Place, Place]; drawn: [Place, Place]; range: StaticRange; moves: number; isBackward: boolean; caret: Place | null; isBegunElsewhere: boolean; dragMoves: number } | null = null
  const sameRange = (a: readonly [Place, Place], b: readonly [Place, Place]) => samePlace(a[0], b[0]) && samePlace(a[1], b[1])
  /** The word the drawn caret stands behind, composed or ended and waiting: the file does not have it yet, and it leaves the caret itself. */
  const wordAtCaret = () => compositionStart ?? [...waiting].find((waited): waited is ModelComposition => isWord(waited) && waited.behind === caretMoves)
  /** An own edit changes or moves the paragraph the user's selection is in: it is put back where the edit moves it, once its rows are drawn (its places move in `waiting`). */
  function keepUsersSelection(splice: FastDocViewSplice): void {
    if (keptSelection?.moves === caretMoves || wordAtCaret() || virtual || hostWindow.document.activeElement !== host.value) return
    const drawn = selectionPlaces()      // (the rows are still as before the edit)
    if (!drawn || drawn.every(({ block }) => textChangeAt(splice, block) === 'none' && movedBlock(splice, block) === block)) return
    putBackSoon(drawn, drawn)
  }
  /** `isBackward` given: the drag's own (dragMoved); the drawn selection does not begin where it was begun. */
  function putBackSoon(places: readonly [Place, Place], drawn: readonly [Place, Place], isBackward?: boolean): void {
    const moves = caretMoves, own = places.map((place) => ({ ...place })) as [Place, Place]
    const kept = keptSelection = { places: own, drawn: [{ ...drawn[0] }, { ...drawn[1] }], range: new StaticRange(rangeNow()!), moves, isBackward: isBackward ?? isSelectedBackward(), caret: null as Place | null, isBegunElsewhere: isBackward !== undefined, dragMoves }
    const shown = own.map((place) => place.shown)
    run(async () => {
      const model = modelCaretFor(moves)      // an input before it left it there
      if (model) return { ...model, from: modelSelectionFor(moves)?.from, isKept: true }
      if (keptSelection !== kept || caretMoves !== moves) return null
      const inFile = await Promise.all(own.map(placeNow))
      if (keptSelection !== kept) return null      // (dragged on while they were read)
      if (inFile.includes(null)) { noCaret(); return null }
      const [from, caret] = kept.isBackward ? [inFile[1]!, inFile[0]!] : [inFile[0]!, inFile[1]!]
      return kept.caret = { ...caret, isKept: true, ...(!samePlace(from, caret) && { from }) }
    }, true, { places: own, isLoose: true })
    if (places !== drawn) own.forEach((place, end) => { place.shown = shown[end] })      // (followed from a row not drawn yet: what that shows is not where they are)
    void inputs.then(() => { if (keptSelection === kept) keptSelection = null })
  }
  /** Not put back any more: the user has selected otherwise. */
  function letSelectionBe(): void {
    if (keptSelection?.caret) {
      keptSelection.caret.isLost = true
      if (modelCaretMoves === keptSelection.moves) modelCaret = null
    }
    keptSelection = null
  }
  /** Where a kept place is now, its change found from the texts when it was not told (another view's undo); null: not known. */
  async function placeNow(place: Place): Promise<Place | null> {
    const text = await whereItIs(place, textOfCaretBlock)
    if (place.isLost && (text === undefined || place.shown === undefined || place.told && place.told.change.splice.oldLast !== place.told.change.splice.newLast)) return null
    const offset = place.isLost ? caretAfterTextChanges(place.offset, textChangesBetween(place.shown!, text!)) : place.offset
    // found from the texts: the letters it stood between are not known, those beside it now are its own
    return { ...placeOnly(place), isEmptied: place.isEmptied, sides: place.isLost ? undefined : place.sides, offset: Math.min(offset, text?.length ?? offset) }
  }
  function noCaret(): void {
    isCaretGone = true
    isCaretPut = false
    if (selectionPlaces()) hostWindow.getSelection()?.removeAllRanges()
  }

  /**
   * Paragraphs an own edit changed, till their rows are drawn from the file: a click in one is read in the text its row still shows (`shown`,
   * of paragraph `was` before `splices`; `block`: its number now; `marks`: how many things with a place and no letter it draws, put in or taken out they change no letter). `root`: that row; one drawn again under another number still shows it.
   */
  interface UndrawnRow { root: Element; shown: string; marks: number; was: number; block: number; splices: FastDocViewSplice[]; typed?: FastDocViewTextChange; reading: unknown }
  let undrawnRows: UndrawnRow[] = []
  /** The edit being told: the rows and what waits have the numbers from before it, what is known of the blocks the new ones. */
  let splicing: FastDocViewSplice | null = null
  /** The splices whose numbers the rows do not have yet (Vue draws them in the next tick). */
  let notRenumbered: FastDocViewSplice[] = []
  /** (told by its namespace: the rows of a window of their own are of another HTMLElement) */
  const isHtmlElement = (element: Element): element is HTMLElement => element.namespaceURI === 'http://www.w3.org/1999/xhtml'
  function rowOf(node: Node): HTMLElement | null {
    const row = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest(BLOCK_ROW)
    return row && isHtmlElement(row) ? row : null
  }
  /** One object for a reading of `block` from the file, whatever number it has since (its notes' list); a new one when it is read again. */
  const readingOf = (block: number) => fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)?.notes
  /** Not let go (it is read anew when it is shown again), and not read again since, or read and its row not drawn from that yet (the Pages view draws later). */
  function undrawnNow({ block, reading, root, shown, marks }: UndrawnRow): boolean {
    const now = fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)
    if (!now || now.notes === reading) return !!now
    if (htmlText(now.html) === shown && placeMarksIn(now.html) === marks) return false
    // (the rows have their old numbers till the next tick; another row may be the one that shows it, `was` drawn again under its new number)
    const row = root.isConnected ? root : notRenumbered.length === 0 ? blockElement(block) : null
    return row ? domText(row) === shown && placeMarksDrawn(row) === marks : notRenumbered.length > 0
  }
  /** The browser typed in a row: drawn again with what was read before (another number: an Enter above), it is without that till it is read again. */
  function typedInRow(block: number, shown: string, change: FastDocViewTextChange): void {
    undrawnRows = undrawnRows.filter(undrawnNow)
    const root = blockElement(block)
    if (root && !undrawnRows.some((one) => one.block === block)) undrawnRows.push({ root, shown, marks: placeMarksDrawn(root), was: block, block, splices: [], reading: readingOf(block) })
    for (const one of undrawnRows) {
      if (one.block !== block) continue
      // typed on where it was typed: one change (`shown`: the text between the two)
      const typed = one.typed && joinedTextChange(one.typed, change, shown)
      if (typed) one.splices.pop()
      const told = one.typed = typed ?? change
      one.splices.push({ first: block, oldLast: block, newLast: block, textIn: () => [told] })
    }
  }
  const blockShownIn = (row: HTMLElement) => notRenumbered.reduce((at, before) => movedBlock(before, at), rowBlock(row))
  /** A picture or a note's mark was put in or taken out, or may have been, which a row that shows the paragraph's letters may not show yet. */
  function lacksMarks({ was, splices }: UndrawnRow): boolean {
    let block = was
    return splices.some((splice) => {
      const change = textChangeAt(splice, block)
      block = movedBlock(splice, block)
      if (change === null) return !!splice.isTextUnknown
      return change !== 'none' && change.some(({ things, text, length, placesBefore, endPlacesBefore }) => !!things || (!text && !length && endPlacesBefore !== undefined && (placesBefore ?? 0) !== endPlacesBefore))
    })
  }
  /** What the row `node` is in does not show yet; undefined: it shows its paragraph. */
  function undrawnIn(node: Node): UndrawnRow | undefined {
    const row = rowOf(node), root = row && rowTextRoot(row)
    if (!root || undrawnRows.length === 0) return undefined
    const block = blockShownIn(row), ofBlock = undrawnRows.filter((one) => one.block === block)
    if (ofBlock.length === 0) return undefined      // (before its text is read: a table's is long)
    const text = domText(root), marks = placeMarksDrawn(root)
    const known = ofBlock.filter((one) => one.shown === text && one.marks === marks && undrawnNow(one))
    // (read again, and this row drawn from that: over. Not asked once more by each question of the same key, which reads a table's HTML each time)
    if (!splicing && notRenumbered.length === 0) {
      const isReadAgain = ({ reading }: UndrawnRow) => { const now = readingOf(block); return now !== undefined && now !== reading }
      const over = new Set(ofBlock.filter((one) => isReadAgain(one) && (one.shown === text && one.marks === marks ? !known.includes(one) : one.root === root)))
      if (over.size > 0) undrawnRows = undrawnRows.filter((one) => !over.has(one))
    }
    const undrawn = known.find((one) => one.root === root) ?? known[0]
    // (the paragraph says that again: a letter typed and taken out, or typed after it was)
    if (!undrawn || (!lacksMarks(undrawn) && (typing?.block === block ? typing.text : textKnownHere(block)) === text)) return undefined
    undrawn.root = root
    return undrawn
  }
  /** What the rows show in place of what waits, no edit given for it yet; `moves`: the caret moves counted when it began. */
  function composedEdits(): { action: FastDocViewEditAction; moves: number; row?: Element }[] {
    const given = new Set([...sentEdits].map(({ word }) => word))
    return [...new Set<WaitingRange>([...waiting, ...(compositionStart ? [compositionStart] : [])])].flatMap((waited) => {
      const { places, composed } = waited
      if (composed === undefined || (isWord(waited) && (waited.drawnIn === undefined || given.has(waited))) || !places || places.some(({ isLost }) => isLost) || places[0].block !== places[1].block) return []
      return [{ action: { action: 'text', block: places[0].block, offset: places[0].offset, length: places[1].offset - places[0].offset, text: composed, ...sidesOfRange(...places) }, ...(isWord(waited) ? { moves: waited.behind, row: waited.row } : { moves: waited.typedAt! }) }]
    })
  }
  /** Another view's edit as it comes to each row: they show edits of this view that the file does not have yet, a word the row it was composed in. */
  function inRows(told: FastDocViewSplice, full: FastDocViewSplice): (row: Element | null) => FastDocViewSplice {
    const shown = [...sentEdits].flatMap(({ action, isShown, isInRow, joinedAt, word }): { action: FastDocViewEditAction; joinedAt?: Place; row?: Element }[] => isShown || isInRow ? [{ action, joinedAt, row: word?.row }] : [])
    if (typing) shown.push({ action: { action: 'text', block: typing.block, ...typedChange(typing) } })
    shown.push(...composedEdits())
    const rows = new Set(shown.map(({ row }) => row)), known = new Map<Element | null, FastDocViewSplice>()
    return (row) => {
      const key = row && rows.has(row) ? row : null, before = known.get(key)
      if (before) return before
      const splice = shown.reduce((splice, one) => one.row && one.row !== key ? splice : spliceAfter(splice, one.action, one.joinedAt), told)
      const comes = splice.first === full.first && splice.oldLast === full.oldLast && splice.newLast === full.newLast ? splice : full
      known.set(key, comes)
      return comes
    }
  }
  /** `comes`: the edit as it comes to a row; null: that shows it already. `isDrawn`: the page drew the edit itself (drawLocally), its rows alone go by their new numbers. */
  function rowsNotDrawnYet(splice: FastDocViewSplice, comes: (row: Element | null) => FastDocViewSplice | null, isDrawn: boolean): void {
    undrawnRows = undrawnRows.filter((one) => undrawnNow(one) && !(isDrawn && one.block >= splice.first && one.block <= splice.oldLast))
    const changed = (block: number) => block >= splice.first && block <= splice.oldLast && textChangeAt(splice, block) !== 'none'
    if (!isDrawn) for (const row of host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []) {
      const block = blockShownIn(row), root = rowTextRoot(row)
      if (root && changed(block) && comes(row) && !undrawnIn(root)) undrawnRows.push({ root, shown: domText(root), marks: placeMarksDrawn(root), was: block, block, splices: [], reading: readingOf(block) })
    }
    for (const row of undrawnRows) {
      const come = comes(rowOf(row.root))
      if (!come) continue
      row.splices.push(come)
      row.typed = undefined
      row.block = movedBlock(splice, row.block)
    }
    if (splice.newLast === splice.oldLast) return
    notRenumbered.push(splice)
    void nextTick(() => { notRenumbered = [] })
  }
  /**
   * The mouse is down and what it had selected is being put back (from its landing on the selection is the editor's, placeCaretWhenDrawn), but the rows it was read in are still there and
   * something else is selected: the drag goes on. VS Code: each move of the mouse is the cursor's state at once (mouseHandler.ts _onMouseDownThenMove -> viewController.ts
   * dispatchMouse, _moveToSelect).
   */
  function isDraggedOn(): boolean {
    if (!dragPointer || keptSelection?.moves !== caretMoves) return false
    const { range, drawn, places, isBegunElsewhere } = keptSelection, root = host.value
    if (isBegunElsewhere || !root?.contains(range.startContainer) || !root.contains(range.endContainer)) return false
    const now = selectionPlaces(false)
    return !!now && !sameRange(now, drawn) && !sameRange(now, places)
  }
  /**
   * The mouse is down and the row the drag was begun in was drawn again: the browser drags on from that row's start, till the selection is put back. Where the mouse is now is the drag's
   * moving end, its beginning the kept one's (VS Code: cursorMoveCommands.ts CursorMoveCommands.moveTo in selection mode keeps selectionStart, after a double or triple click the
   * whole word or line: `word`, `line`). Null: the mouse has not moved on.
   */
  function dragMoved(): [Place, Place] | null {
    const selection = hostWindow.getSelection(), node = selection?.focusNode, root = host.value
    if (!dragPointer || !keptSelection || keptSelection.moves !== caretMoves || keptSelection.dragMoves === dragMoves || !root || !node || !isInText(node)) return null
    const { range, drawn: before, places, isBackward, isBegunElsewhere } = keptSelection
    if (!isBegunElsewhere && root.contains(range.startContainer) && root.contains(range.endContainer)) return null
    const drawnAt = placeOf(node, selection.focusOffset), row = rowOf(node)!
    if (!drawnAt || undrawnIn(node)) return null
    // (the rows may have their old numbers yet; its text is known, to find it again when an edit that waits changes it)
    const to: Place = { ...drawnAt, block: blockShownIn(row), shown: domText(rowTextRoot(row)!) }
    // (where a place that waits for an undo's change is, is not known yet: where it was)
    const isAfter = (end: number) => { const { block, offset } = places[end]!.isLost ? before[end]! : places[end]!; return to.block < block || (to.block === block && to.offset < offset) }
    const last = places[isBackward ? 0 : 1]
    let from = places[isBackward ? 1 : 0]
    if (samePlace(to, last)) return null
    // a word or a paragraph clicked, and the first move from it: all of it stays, whichever way
    if (clicks > 1 && keptSelection.dragMoves === movesAtPress) from = places[isAfter(0) ? 1 : 0]
    const at = places.indexOf(from), isBefore = isAfter(at)
    const ends = (from: Place): [Place, Place] => isBefore ? [to, { ...from }] : [{ ...from }, to]
    const moved = ends(from)
    letSelectionBe()
    putBackSoon(moved, ends(before[at]!), isBefore)
    return moved
  }
  /** The row the user's caret was read in, by the count of their caret moves: a word that waits is drawn in the row it was composed in alone, though another shows its paragraph too. */
  const readIn = new Map<number, Element>()
  /** What was put at `moves` was read in the row that shows a word (`row`: where it was composed; none: every row shows it). */
  const isReadWith = (row: Element | undefined, moves: number | undefined): boolean => {
    const read = moves === undefined ? undefined : readIn.get(moves)
    return !row || !read || read === row
  }
  /** The user's selection in the file's places, an end in a row not drawn yet through the edits it does not show: put there once drawn. Null: nothing to follow. */
  function usersSelection(): [Place, Place] | null {
    if (compositionStart || virtual) return null
    const isDragged = isDraggedOn()
    const draggedOn = isDragged ? null : dragMoved()
    if (isDragged || draggedOn) isUsersSelection = true
    if (draggedOn) return draggedOn
    const range = isUsersSelection ? rangeNow() : null, row = range && rowOf(range.startContainer)
    if (!range) return null
    if (keptSelection?.moves === caretMoves) {
      if (!selectionPlaces(false)) return null
      if (!isDragged) return keptSelection.places      // (as it was, or its row drawn again took it, till it is put back)
      letSelectionBe()
    }
    if (row) readIn.set(caretMoves, row)
    // (the ends' places after this: reading one goes over a table's text, and at most keys every row shows every edit)
    const atStart = undrawnIn(range.startContainer), rows = [atStart, range.collapsed ? atStart : undrawnIn(range.endContainer)] as const
    if (!rows[0] && !rows[1]) return null
    const drawn = selectionPlaces()
    if (!drawn) return null
    /** `ends`, both in `row`, through the edits it does not show. */
    const through = (row: UndrawnRow | undefined, ends: [Place, Place]): [Place, Place] => {
      if (!row) return [{ ...ends[0] }, { ...ends[1] }]
      let at = ends.map(({ offset, places, within }): Place => ({ block: row.was, offset, places, within })) as [Place, Place]
      for (const splice of row.splices) {
        const next = at[0].isLost ? null : followedSelection(splice, ...at), change = running?.changes.find((one) => one.splice === splice)
        at = at.map((place, end) => next ? { ...place, ...next[end]! }
          : { ...place, block: movedBlock(splice, place.block), isLost: true, shown: row.shown, ...(change && !place.isLost && { told: { change, block: place.block, offset: place.offset } }) }) as [Place, Place]
      }
      return at
    }
    const moved: [Place, Place] = rows[0] === rows[1] ? through(rows[0], drawn) : [through(rows[0], [drawn[0], drawn[0]])[0], through(rows[1], [drawn[1], drawn[1]])[1]]
    putBackSoon(moved, drawn)
    return moved
  }

  /** What an input made now acts on: the user's selection, in the file's places where the rows do not show the edits before it yet. */
  function placesNow(keepsDrawing = true): [Place, Place] | null {
    const followed = usersSelection(), drawn = selectionPlaces(keepsDrawing)
    // (at the same offsets, and the rows show the letters there: read from the rows like any other)
    const isShown = (place: Place) => { const element = place.isLost ? null : blockElement(place.block); return !!element && place.shown === domText(element) }
    if (!followed || !drawn || (sameRange(followed, drawn) && followed.every(isShown))) return drawn
    return followed.map((place) => ({ ...place, inModel: true })) as [Place, Place]
  }

  /** The same, null while the caret an edit left is still landing: the drawing shows the one before (a caret put since is the user's). */
  const selectedNow = () => landingPlace() ? null : placesNow()

  /**
   * Another view added or took away paragraphs above the caret's: it is in the row of another paragraph once the rows show their new
   * numbers, so it is put back at its own (VS Code: a cursor's line number moves with the lines above, oneCursor.ts readSelectionFromMarkers).
   */
  function keepRenumberedCaret(splice: FastDocViewSplice): void {
    if (compositionStart || virtual || startPending || pendingInputs > 0 || awaitingCaret > 0 || replay.pending || hostWindow.document.activeElement !== host.value) return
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
    if (pendingInputs === 0 && awaitingCaret === 0 && !replay.pending) keptRange = null
  }
  /** The caret was in paragraphs another view added or took away, where is not told: there is none until the user puts it. */
  let isCaretGone = false
  /** The user or the editor has put one since. Chromium puts one too, at the start of the document, at any key (also one it is not to act on), told before the key or after it: that one is not the user's. */
  let isCaretPut = false
  /** The virtual selection whose end's row another view's edit has drawn again, until it is shown again. */
  let keptVirtual: VirtualSelection | null = null
  /**
   * Another view changes the paragraph the caret (or a selection's end) is in: its row is drawn again, and the caret goes in where the
   * edit moved it (VS Code: the cursor's state is the model's, drawn after the edit). An input like any other: the keys typed before the
   * row is drawn wait for it.
   */
  function keepCaretBehind(splice: FastDocViewSplice): void {
    if (compositionStart) return      // the caret is the IME's; the word's place moves
    if (virtual) {
      const kept = virtual, edge = [kept.start, kept.end].find((one): one is Place => typeof one !== 'string')
      if (!edge || textChangeAt(splice, edge.block) === 'none' || hostWindow.document.activeElement !== host.value) return
      keptVirtual = kept
      restoreSelection({ selected: kept, places: null }, [edge, edge], drawingsOf([edge.block, edge.block]), userActs, viewSent())
        .catch((error) => console.error('[FastDocView] a selection was not put back after another view\'s edit', error))
        .finally(() => { if (keptVirtual === kept) keptVirtual = null })
      return
    }
    const moves = caretMoves, isBehind = startPending || pendingInputs > 0 || awaitingCaret > 0 || replay.pending
    if (keptRange && (!isBehind || keptRange.moves !== moves)) keptRange = null
    let drawn = keptRange?.places ?? null, isBackward = keptRange?.isBackward ?? false
    if (!drawn) {
      const caret = isBehind ? lastCaret : typedCaret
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
        if (caretMoves !== moves) return null      // the user has put one since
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
  function paragraphBefore(block: number): ParagraphBefore | null {
    const drawn = (at: number) => { const element = blockElement(at); return element ? domText(element) : undefined }
    const typed = typing?.block === block ? typing.text : textKnownHere(block) ?? drawn(block)
    if (typed === undefined) return null
    const inFile = sentInFlight.textWithout(block) ?? (typing?.block === block ? typing.sentText : typed)
    return { block, typed, inFile, before: block > 0 ? drawn(block - 1) : null, after: block + 1 < count() ? drawn(block + 1) : null, count: count() }
  }
  /** The file is opened again: the caret, or what is selected, stays in its paragraph, where that is now; not found there, there is none till the user puts it. Returned: the paragraphs asked for. */
  function keepCaretOverReopening(opened: Promise<ParagraphsNow>): ParagraphBefore[] {
    if (compositionStart || virtual || !selectionPlaces()) return []
    const moves = caretMoves, places = isInputWaiting() ? modelRangeFor(moves) ?? (lastCaret && [lastCaret, lastCaret] as const) : typedCaret ? [typedCaret, typedCaret] as const : selectionPlaces()
    if (!places || places.some(({ isLost }) => isLost)) return []
    const isBackward = !samePlace(...places) && isSelectedBackward(), were = places.map(({ block }) => paragraphBefore(block)), ends = places.map(placeOnly)
    run(async () => {
      const found = await opened
      if (caretMoves !== moves) return null
      const now: Place[] = []
      for (const [end, was] of were.entries()) {
        const block = was && found.get(was.block)?.block
        const text = typeof block === 'number' ? await textOfCaretBlock(block) : undefined      // (with the letters that were on their way, if they went in)
        if (!was || typeof block !== 'number' || text === undefined) break
        now.push({ ...ends[end]!, block, offset: Math.min(caretAfterTextChanges(ends[end]!.offset, textChangesBetween(was.typed, text)), text.length), inModel: true })
      }
      if (now.length < 2) {
        for (const { places } of waiting) for (const place of places ?? []) place.isLost = true      // (what was pressed meanwhile: there, too)
        typedCaret = lastCaret = null
        noCaret()
        return null
      }
      const [start, end] = now as [Place, Place]
      return samePlace(start, end) ? { ...end, isKept: true } : isBackward ? { ...start, from: end, isKept: true } : { ...end, from: start, isKept: true }
    }, true, { places: null, keepsDropped: true })
    return were.filter((was) => was !== null)
  }
  const isEmptiedAt = (place: Place) => !!place.isEmptied && !place.isLost
  /** An emptied selection's place, for the next key: a caret like any other. */
  const caretOf = (place: Place): Place => ({ ...placeOnly(place), inModel: true })
  /** `place` alone (which text it counts, and that the selection it starts is a cell), not how it was come by. */
  const placeOnly = ({ block, offset, places, within, fields, inModel, isCell }: Place): Place =>
    ({ block, offset, fields, ...(places !== undefined && { places }), ...(within !== undefined && { within }), ...(inModel && { inModel }), ...(isCell && { isCell }) })

  let inputs: Promise<void> = Promise.resolve()
  /** Settles when the last queued input's edit work is done - never waits for its caret (animation frames stop in a hidden window). */
  let editsDone: Promise<void> = Promise.resolve()

  /** Keys typed as model edits (one service edit each), not drawn by the page: the live test counts them. */
  let keysViaModel = 0
  /** Why keys took the model path (typeInPage's last refusal): the live test prints it. */
  const viaModelReasons: Record<string, number> = {}
  let refusedBecause = 'other'
  /** Where the last queued input left the model's caret (null: unknown); the next queued key is typed there. */
  let modelCaret: Place | null = null
  /**
   * The user's caret moves (caretMoves) counted when the input that set modelCaret was queued: a key queued with the same
   * count follows it (typed before any move since); a key queued after a move goes where the user put the caret.
   */
  let modelCaretMoves = 0
  /** The model caret for an input queued when `moves` caret moves were counted: modelCaret, or once that is a later move's, where it was left (leftAt); null: not known. */
  const modelCaretFor = (moves: number): Place | null => modelCaret && modelCaretMoves === moves ? { ...modelCaret, from: undefined, inModel: true } : toldAt(moves)?.caret ?? null
  /** The model's selection an input queued then acts on, from where it was begun to its caret; null: a caret, or not known. */
  const modelSelectionFor = (moves: number): { from: Place; caret: Place } | null => {
    const caret = modelCaretFor(moves), left = toldAt(moves)
    const from = modelCaret && modelCaretMoves === moves ? modelCaret.from : left && !samePlace(left.from, left.caret) ? left.from : null
    return caret && from ? { from: { ...from, inModel: true }, caret } : null
  }
  /** What a key queued then replaces: the selection put back (modelCaret's `from`; its place lost: the key is refused), else the model's caret, twice. */
  function modelRangeFor(moves: number): [Place, Place] | null {
    const caret = modelCaretFor(moves), selection = modelSelectionFor(moves)
    if (!selection) return caret && [caret, caret]
    const [start, end] = inOrder(selection.from, selection.caret)
    return [start === selection.caret ? { ...start, isPoint: true } : start, end]
  }
  /** (selected backward: its caret is its start) */
  const inOrder = (from: Place, caret: Place): [Place, Place] => isBefore(caret, from) ? [caret, from] : [from, caret]
  const isBefore = (a: Place, b: Place) => !a.isLost && !b.isLost && (a.block < b.block || (a.block === b.block && (a.offset < b.offset || (a.offset === b.offset && (a.places ?? 0) < (b.places ?? 0)))))
  /** The virtual selection an input takes now; null when it is one an undo put back and an input before this one takes it (the model's caret is known). */
  const virtualToTake = () => pendingInputs > 0 && modelCaretFor(caretMoves) ? null : virtual
  /**
   * Counts the user's own caret moves (a click, a touch, a navigation key, a selection made): an edit queued before one
   * leaves the caret where the user put it (VS Code sets the cursor from the mouse explicitly), not where the edit ends.
   */
  let caretMoves = 0
  /** The user's clicks, touches and Ctrl+A in the text. */
  let selectionActs = 0
  /**
   * Where the caret (or the selection) was when the user moved it on while keys waited (replay) or were being made, by the count they were pressed with: they
   * go there one after another, and the caret stays where the user put it (VS Code: a key edits at the cursor of its moment, cursor.ts
   * type -> _executeEditOperation, and the click moves the cursor after it).
   */
  const leftAt = new Map<number, LeftRange>()
  type LeftRange = WaitingRange & { places: [Place, Place]; isBackward: boolean }
  /** `places` null: not known, the keys that go there are refused and told. `isBackward`: the caret is the start. */
  function leaveAt(moves: number, places: readonly [Place, Place] | null, isBackward = false): LeftRange {
    forgetLeft(moves)
    const lost: Place = { block: 0, offset: 0, isLost: true }
    const [start, end] = places ?? [lost, lost]
    const left = { places: [{ ...start, inModel: true }, { ...end, from: undefined, inModel: true }] as [Place, Place], isLoose: true, moves, isBackward }
    leftAt.set(moves, left)
    waiting.add(left)      // moved with the edits made before those keys
    return left
  }
  /** leftAt's selection, from where it was begun to its caret, once its places are known. */
  function toldAt(moves: number): { from: Place; caret: Place } | null {
    const left = leftAt.get(moves)
    if (!left || isLostRange(left)) return null
    const [start, end] = left.places
    return left.isBackward ? { from: { ...end }, caret: { ...start } } : { from: { ...start }, caret: { ...end } }
  }
  function forgetLeft(moves: number): void {
    const left = leftAt.get(moves)
    if (left) waiting.delete(left)
    leftAt.delete(moves)
  }
  /** Where the input made now goes when the user has moved the caret since it was pressed; null: they have not. */
  function leftPlaces(moves = movesPressed()): [Place, Place] | null {
    if (moves === caretMoves) return null
    const { places } = leftAt.get(moves) ?? leaveAt(moves, null)
    return [{ ...places[0] }, { ...places[1] }]
  }
  /** `was`: where the caret or the selection was before it, when the drawing shows the new place already. */
  function userMovedCaret(was: [Place, Place] | null = null): void {
    isCaretPut = true
    const model = modelRangeFor(caretMoves), selection = modelSelectionFor(caretMoves), isBackward = !!selection && isBefore(selection.caret, selection.from)
    if (replay.pending) {
      const kept = !model && keptSelection?.moves === caretMoves ? keptSelection : null, word = model || kept ? null : wordAtCaret()?.places      // (the keys before a word go before it)
      leaveAt(caretMoves, model ?? kept?.places ?? word ?? was ?? selectedNow() ?? (lastCaret && [lastCaret, lastCaret]), model ? isBackward : kept?.isBackward ?? (!word && isSelectedBackward()))
    }
    else if (pendingInputs > 0 || awaitingCaret > 0) leaveAt(caretMoves, model, isBackward)      // (the inputs being made tell it: runNow; a caret that lands when its row is drawn: a key that selects from there)
    else {
      for (const moves of [...leftAt.keys()]) forgetLeft(moves)
      readIn.clear()
    }
    if (!replay.pending && pendingInputs === 0 && caretFormat?.moves !== caretMoves) caretFormat = null
    caretMoves++
    isAwayAtFocus = false
    isUsersSelection = true
    // keys still queued from before the move keep their model caret (modelCaretFor: by the count they were queued with)
    const caret = pendingInputs > 0 ? modelCaret : null
    selectionIsDrawn()
    modelCaret = caret
  }
  /** The selection is the drawing's now: the user's, or one a key that waited its turn made (no move after the keys behind it). */
  function selectionIsDrawn(): void {
    typedCaret = null
    selectionMade.value = null
    modelCaret = null
    if (landedSelection) drawInactiveSelection(null)
    landedSelection = null
    isSelectionFound = false
  }

  /**
   * Find landed on a match (a user command): the selection is the match at once, as VS Code's find sets the editor's
   * selection (findModel.ts _setCurrentFindMatch: setSelection, then revealRangeInCenterIfOutsideViewport). The find box
   * keeps the focus (VS Code: the selection is drawn inactive meanwhile; closeFindWidget then calls editor.focus(),
   * findController.ts closeFindWidget). Here the page has one DOM selection and it follows the focus, so while the focus
   * is outside the text the match is drawn as an inactive selection (a CSS highlight) and the DOM selection is set when
   * the text gets the focus back; with the focus in the text it is set at once. Keys queued meanwhile go to the match.
   */
  let landedSelection: [Place, Place] | null = null
  /** The held selection's caret is at its start. */
  let isHeldBackward = false
  function isSelectedBackward(): boolean {
    const selection = hostWindow.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false
    const range = selection.getRangeAt(0)
    return selection.focusNode === range.startContainer && selection.focusOffset === range.startOffset
  }
  /** The selection is where a find put it: VS Code's cursor moved by the program, not by the user (CursorChangeReason.Explicit). */
  let isSelectionFound = false
  const INACTIVE_SELECTION = 'fast-doc-view-inactive-selection'
  function drawInactiveSelection(places: [Place, Place] | null): void {
    const registry = (hostWindow as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS?.highlights
    const HighlightClass = (hostWindow as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight
    if (!registry || !HighlightClass) { if (places) console.warn('[FastDocView] no CSS highlights: the find match is not drawn as a selection'); return }
    registry.delete(INACTIVE_SELECTION)
    if (!places) return
    const startElement = blockElement(places[0].block), endElement = blockElement(places[1].block)
    // cells: each by itself, not the text between them too
    const ofCells = startElement && startElement === endElement ? cellRanges(startElement, [places[0].offset, places[1].offset], !!places[0].isCell) : []
    if (ofCells.length) { registry.set(INACTIVE_SELECTION, new HighlightClass(...ofCells)); return }
    const start = startElement && domPosition(startElement, places[0].offset)
    const end = endElement && domPosition(endElement, places[1].offset)
    if (!start || !end) { console.warn('[FastDocView] the find match\'s rows are not drawn: no inactive selection', places); return }
    const range = hostWindow.document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    registry.set(INACTIVE_SELECTION, new HighlightClass(range))
  }
  function landOnMatch(places: [Place, Place]): void {
    userMovedCaret()
    isSelectionFound = true
    isHeldBackward = false
    lastCaret = places[1]
    if (hostWindow.document.activeElement === host.value) {
      if (selectPlaces(places[0], places[1])) return
      console.warn('[FastDocView] the find match was not selected: its row is not drawn', places)
    }
    landedSelection = places
    drawInactiveSelection(places)
  }
  /**
   * The find bar takes the focus: the DOM selection goes with it, so the text's selection is kept and drawn inactive until the
   * text gets the focus back. Returns it (null: none in the text, or all of it is selected).
   */
  function holdSelection(): [Place, Place] | null {
    if (landedSelection || virtual) return landedSelection
    const places = selectionPlaces()
    if (!places) return null
    landedSelection = places
    isHeldBackward = isSelectedBackward()
    lastCaret = places[1]
    drawInactiveSelection(places)
    return places
  }
  /** The cells held since `from` was read (findSelection) are at these places now, as the find that searches in them knows: a row or a column another view put in or took out says it for no single place. */
  function moveHeldCells(from: Pick<Place, 'block' | 'offset'>, start: Pick<Place, 'block' | 'offset'>, end: Pick<Place, 'block' | 'offset'>): void {
    if (!landedSelection || landedSelection[0] !== from) return
    const known = { isLost: undefined, told: undefined, sides: undefined, shown: undefined, drawn: undefined }
    Object.assign(landedSelection[0], known, { block: start.block, offset: start.offset })
    Object.assign(landedSelection[1], known, { block: end.block, offset: end.offset })
    drawInactiveSelection(landedSelection)
  }
  /** The selection for find / replace, active or held, `active`: its caret's end; the caret's last place when there is none. */
  async function findSelection(): Promise<{ start: Place; end: Place; active?: Place } | null> {
    if (virtual) return { start: await placeOfEdge(virtual.start), end: await placeOfEdge(virtual.end) }
    const places = landedSelection ?? selectionPlaces()
    if (places) return { start: places[0], end: places[1], active: (landedSelection ? isHeldBackward : isSelectedBackward()) ? places[0] : places[1] }
    const caret = caretPlace.value ?? lastCaret
    return caret ? { start: caret, end: caret } : null
  }
  useEventListener(host, 'focus', () => {
    const places = landedSelection
    if (!places) {
      if (isAwayAtFocus) caretAway()
      return
    }
    isAwayAtFocus = false
    landedSelection = null
    drawInactiveSelection(null)
    if (!selectPlaces(places[0], places[1])) console.warn('[FastDocView] the find match was not selected: its row is not drawn', places)
  })

  /**
   * `keepsTyping`: the work is typing that may continue the model's typing step (modelTypedTo); any other work ends it.
   * `at`: the places it was asked at, moved till it is done; not known any more when its turn comes: refused and told.
   * `opens`: session.opens when what it acts on was chosen (editHere). `sent`: viewSent at the key (a key that waited: at its press).
   * `moves`: the caret moves counted when its key was pressed. `made`: more of the input (running); `isStanding`: what is selected stays selected (a format, a copy).
   */
  function run(work: () => Promise<Place | null>, keepsTyping = false, at: WaitingRange = { places: null }, opens = opensOf(null), sent = viewSent(), moves = movesPressed(), made: { isUndo?: boolean; isStanding?: boolean; over?: () => void } = {}): void {
    if (!at.keepsDropped) forgetDropped()
    if (!('behind' in at)) readFromDrawing(at)      // (a composition's were read when it began)
    at.moves = moves
    waiting.add(at)
    sendTyping()
    lastTyping = null
    pendingInputs++
    const moving = { moves }
    if (!made.isStanding) movingInputs.add(moving)
    selectionRests()
    tellInputsWait()
    let workEnded!: () => void
    editsDone = new Promise<void>((resolve) => { workEnded = () => { workOpens = null; resolve() } })
    const inTurn = async () => {
      if (!keepsTyping) modelTypedTo = null
      const now: NonNullable<typeof running> = running = { moves, isUndo: made.isUndo, changes: [], texts: new Map() }
      refusedOver = null
      try { return await workNow(now) } catch (error) {
        refusedOver = now.over ?? null
        throw error
      } finally { running = null }
    }
    const workNow = async (now: NonNullable<typeof running>) => {
      // (loose, and its paragraph cannot be read: the place stays lost, and the work, which has more to end than its edit, tells what it could not do)
      await settleLost(at).catch((error) => {
        if (!at.isLoose) throw error
        console.error('[FastDocView] the paragraph of a place could not be read', error)
      })
      if (!at.isLoose && !at.selected?.fate?.isReplaced && isLostRange(at)) throw new RefusedAsChanged()
      if (now.isUndo && ([...waiting].some((one) => one.moves !== undefined && one.moves > moves) || caretMoves > moves)) await readBesideLater(now)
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
      if (typeof place !== 'string' && place.isLost === 'unlessSame' && place.shown !== undefined && place.block < count()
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
  /**
   * Where the model's last typed text ended (a formatted key, a key typed while edits were in flight): a key typed there
   * next continues its undo step (VS Code's typing merge); null after any other edit.
   */
  let modelTypedTo: { place: Place; endsWithSpace: boolean } | null = null
  /** Typed text at `start` (a caret): the "text" edit's fields that continue the model's typing step when it ends there. */
  function continuingTyping(start: Place, text: string): TypedTextFields {
    const before = modelTypedTo
    return before && samePlace(before.place, start) && !(before.endsWithSpace && !/^\s/.test(text)) ? { continuesUndoStep: true } : {}
  }
  /** The model typed `text` ending at `end`: the next key there continues the step; the page's typing too, when none runs. */
  function typedInModel(end: Place, text: string) {
    modelTypedTo = { place: end, endsWithSpace: /\s$/.test(text) }
    if (!typing) lastTyping = { block: end.block, kind: 'insert', caret: end.offset, endsWithSpace: /\s$/.test(text) }
  }

  /** Keys taken at a save or a close (flushWaitingKeys) whose turn has not come: no input before them waits for its caret, which takes frames. */
  let closingInputs = 0
  let letCaretsGo = () => {}
  let caretsLetGo = new Promise<void>((resolve) => { letCaretsGo = resolve })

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
        if (moves >= modelCaretMoves && (caret || !isStanding)) {
          // (a selection too: what an undo selects again, and the user's own put back once its rows are drawn. Till it is drawn again nothing else says where it is)
          modelCaret = !caret || caret.isLost ? null
            : { ...placeOnly(caret), isEmptied: caret.isEmptied, sides: caret.isKept && caret.sides, from: caret.from && { ...placeOnly(caret.from), isLost: caret.from.isLost } }
          modelCaretMoves = moves
        }
        // (the keys that wait from before that move go on from here)
        if (caret && leftAt.has(moves)) {
          const { isEmptied } = caret
          const [start, end] = inOrder(caret.from ?? caret, caret).map((place) => ({ ...placeOnly(place), isLost: place.isLost, isEmptied }))
          leaveAt(moves, [start!, end!], !!caret.from && isBefore(caret, caret.from))
        }
        if (caretMoves !== moves || caret?.isStanding) caret = null
        else if (caret) {
          lastCaret = placeOnly(caret)      // keys flushed after this edit are typed where it left the caret
          // a row drawn again now keeps this caret (keepCaret), not where the typing before this edit left it
          typedCaret = null
          if (caretPlace.value) caretPlace.value = lastCaret
          virtual = null
          // an IME started behind this edit: its text goes where the edit left the caret, as a key typed then does. (VS Code's
          // composed text is typed into the model at its cursor at each update: nativeEditContext.ts _onType -> ViewController.type,
          // or compositionType when characters beside the cursor are replaced.)
          if (compositionStart?.behind === moves && !isSavedWord(compositionStart)) {
            const at: Place = { ...caret, inModel: true }
            Object.assign(compositionStart, { places: caret.from ? inOrder({ ...caret.from, inModel: true }, at) : [at, at], selected: null })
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
        if (caretMoves !== moves) return
        const placed = placeCaretWhenDrawn(caret, text, fromText, sent)
        placed.catch((error) => console.error('[FastDocView] placing the caret failed', { caret, error }))
        await (closingInputs > 0 ? null : Promise.race([placed, caretsLetGo]))
      } finally {
        waiting.delete(landing)
      }
    } catch (error) {
      const kept = await caretAfterKept()
      modelCaret = kept && moves >= modelCaretMoves ? kept : null
      if (modelCaret) modelCaretMoves = moves
      if (kept && leftAt.has(moves)) leaveAt(moves, [kept, kept])
      refusedAt = moves
      if (error instanceof FastDocViewTextChanged) {
        noteRefused()
        if (caretMoves === moves) deselect()      // else the user chose another place since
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

  /** What `read` tells of the paragraph `place` is in: read again when another view's Enter or join gave that paragraph another number meanwhile. */
  async function whereItIs<T>(place: Place, read: (block: number) => Promise<T>): Promise<T> {
    for (;;) {
      const block = place.block
      try {
        const told = await read(block)
        if (place.block === block) return told
      } catch (error) {
        if (place.block === block) throw error
      }
    }
  }
  const textAt = (place: Place, keepsCodes = false) => whereItIs(place, (block) => session.paragraphText(block, keepsCodes))

  /** The text block `block` is to show for a caret placed in it; undefined: not a text block (a table the service does not edit too). */
  async function textOfCaretBlock(block: number): Promise<string | undefined> {
    const kind = kindAt(block)
    if (kind !== undefined && !isTextKind(kind)) return undefined
    const isTable = kind !== 'paragraph'
    try {
      // (the text a key typed next needs, so that it is known then)
      try { return await session.paragraphText(block) } catch (error) {
        if (!formatRefusal(error)) throw error
        return await session.paragraphText(block, true)      // a field in it: no key is typed there, a caret stands there
      }
    } catch (error) {
      if (!isTable) throw error
      console.warn('[FastDocView] a table\'s text is not read: the caret goes to its start', { block, error })
      return undefined
    }
  }

  /**
   * Undo pressed while a word is composed: the word goes from the page, and the browser's composition with it. VS Code has what the IME drew in its
   * model (nativeEditContext.ts _onType -> compositionType), so its undo takes it back. Chromium ends a composition whose node is replaced, and tells
   * nothing; a commit then comes as plain insertText, going on as a new composition, each with the whole word (tried in Chrome, 2026-12-25).
   */
  function takeComposed(): ModelComposition | null {
    const word = compositionStart, root = composedRoot
    if (word?.composed === undefined) return null
    leaveComposeBox()
    compositionStart = composedRoot = null
    if (root) {
      root.replaceChildren(...[...root.childNodes].map((node) => node.cloneNode(true)))
      caretAway()      // (the undo's caret is on its way: a word begun before it composes in its box)
    }
    if (word.drawnIn !== undefined && !isBlockHeld(word.drawnIn)) fastDocument.refetchBlocks([word.drawnIn])
    waiting.add(word)
    return word
  }
  /** The word is an undo step of its own: not on the step of the typing right before it (VS Code: cursorTypeEditOperations.ts shouldPushStackElementBetween), and nothing came after. */
  function isOwnStep(word: ModelComposition): boolean {
    const at = modelCaretFor(word.behind) ?? word.places?.[0]
    return !word.isPut && word.others === othersEdits && !(at && continuingTyping(at, word.composed!).continuesUndoStep)
  }

  /** `sent`: viewSent at the key (one that waited: at its press). `word`: composed when undo was pressed (takeComposed). */
  function undoOrRedo(redo: boolean, steps = 1, sent = viewSent(), word: ModelComposition | null = null): void {
    sentFormats.forget()
    if (movesPressed() === caretMoves) virtual = null
    run(async () => {
      if (word) {
        waiting.delete(word)
        const isOwn = isOwnStep(word)
        modelTypedTo = null
        if (isOwn && --steps === 0) {
          const range = isLostRange(word) ? null : word.selected ? await rangeOf(word.selected) : word.places
          const at = modelCaretFor(word.behind)
          return at ?? (range && (samePlace(...range) ? { ...range[1] } : { ...range[1], from: range[0] }))
        }
      }
      const result = await editHere({ action: redo ? 'redo' : 'undo', steps })
      // where the undo step itself keeps it, a selection whose text it took out or that it formatted selected again (VS Code editStack.ts SingleModelEditStackElement.undo:
      // beforeCursorState; LibreOffice undobj.cxx SwUndRng::SetPaM)
      if (result.keepsCaret) { options.headersUndone?.(result); return null }
      const { caretBlock, caretOffset, caretPlacesBefore, selectionStartBlock, selectionStartOffset, selectionStartPlacesBefore } = result
      if (caretBlock < 0) return null
      if (running) running.caret = { block: caretBlock, offset: caretOffset ?? 0 }
      const from: Place | undefined = selectionStartBlock == null ? undefined : { block: selectionStartBlock, offset: selectionStartOffset ?? 0, places: selectionStartPlacesBefore ?? undefined, inModel: true }
      return { block: caretBlock, offset: caretOffset ?? 0, places: caretPlacesBefore ?? undefined, inModel: true, from }
    }, !!word, { places: null }, undefined, sent, movesPressed(), { isUndo: true })
  }

  function onBeforeInput(event: InputEvent) {
    userActs++
    if (event.isComposing || event.inputType === 'insertCompositionText') return
    const type = pressedInputType(event.inputType, isPlainEnter)
    if (type.startsWith('format')) { event.preventDefault(); return }      // the browser's own: ours are the shortcuts' and the ribbon's (applyFormatEdit)
    noteUntoldMove()
    usersSelection()
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
    if (type.startsWith('delete')) editTrail('delete key', () => {
      const range = event.getTargetRanges()[0], selection = hostWindow.getSelection()
      const at = selection?.anchorNode
      return { type, nodes: at?.parentNode && [...at.parentNode.childNodes].map((node) => node.nodeName), ...(range ? rangeDrawnIn(range) : {}), caret: selection?.rangeCount ? rangeDrawnIn(selection.getRangeAt(0)).from : null, lastCaret, startPending, awaitingCaret, replay: replay.pending, pendingInputs }
    })
    const dropped = replay.typingNow ? null : droppedWord
    if (dropped) forgetDropped()
    // the word Chromium dropped comes as plain text, whole
    if (dropped && type === 'insertText' && dropped.moves === caretMoves && keyLetter !== text) {
      event.preventDefault()
      wordEnded(goOn(dropped.word), text)
      return
    }
    if (type === 'deleteByDrag' || type === 'insertFromDrop') {
      event.preventDefault()
      const range = event.getTargetRanges()[0], from = range && placeOf(range.startContainer, range.startOffset), to = range && placeOf(range.endContainer, range.endOffset)
      const places: [Place, Place] | null = from && to ? [from, to] : null, moved = dragged
      dragged = type === 'deleteByDrag' ? places : null
      if (dragged) hostWindow.setTimeout(() => { if (dragged === places) dragged = null })
      if (type === 'insertFromDrop' && places) dropText(text, places, moved)
      return
    }
    // a caret still landing (an Enter's new row mounting) or inputs still replayed: the key waits its turn
    if (!replay.typingNow && (startPending || awaitingCaret > 0 || replay.pending)) {
      event.preventDefault()
      editTrail('key queued', () => ({ type, text, startPending, awaitingCaret, replay: replay.pending, pendingInputs }))
      queue({ type, data: text, refusals, isRepeat: isKeyRepeat, opens: opensOf(virtual), sent: viewSent() })
      return
    }
    // the selection is not in the text (its row was windowed away): the caret's row is brought back, the key typed there
    // (or its row is kept mounted out of the window. VS Code: a typed key reveals the cursor, cursor.ts CursorsController._executeEdit -> revealAll)
    const away = !replay.typingNow && !virtual && pendingInputs === 0 ? caretOutOfWindow() : null
    if (away) lastCaret = away
    // (behind an edit still made it goes where that leaves the caret, as any key: lastCaret is from before it)
    if (!replay.typingNow && !virtual && pendingInputs === 0 && (away || !selectionPlaces()) && lastCaret) {
      event.preventDefault()
      editTrail('caret lost', () => {
        const anchor = hostWindow.getSelection()?.anchorNode
        const element = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
        return { type, lastCaret, anchor: element ? `${element.tagName}.${element.className}` : null, connected: anchor?.isConnected ?? null, inHost: !!anchor && !!host.value?.contains(anchor), rowDrawn: !!lastCaret && !!blockElement(lastCaret.block), copies: lastCaret ? host.value?.querySelectorAll(`.paged-block[data-block="${lastCaret.block}"]`).length : null }
      })
      caretAfterDrawnEdit(lastCaret)      // (the model's caret: an IME may begin before its row is drawn)
      queue({ type, data: text, refusals, isRepeat: isKeyRepeat, opens: opensOf(virtual), sent: viewSent() })
      return
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault()
      undoOrRedo(type === 'historyRedo', 1, viewSent(), type === 'historyUndo' ? takeComposed() : null)
      return
    }
    // a list item's own keys: never the browser's target range (the label alone, or the paragraph before)
    // (a real caret - a note's mark selected at the item's start has no length - in a drawing that shows the page's typing)
    if (pendingInputs === 0 && !virtual && hostWindow.getSelection()?.isCollapsed && !lostTypingCaret()) {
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
    const caretWordDelete = (type === 'deleteWordBackward' || type === 'deleteWordForward') && !virtual
      && !!hostWindow.getSelection()?.isCollapsed
    const target = pendingInputs === 0 && !virtual && !caretWordDelete ? event.getTargetRanges()[0] : undefined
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
    if ((forward || type === 'deleteContentBackward') && pendingInputs === 0 && !virtual && hostWindow.getSelection()?.isCollapsed && !lostTypingCaret()) {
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
    const typedAt = targetPlaces ?? (pendingInputs === 0 ? selectionPlaces() : null)
    // typed at a caret format's place (Bold pressed at the caret, Ctrl+Space): one service edit types it with that format
    // (the browser would type it into the run before); anything else drops the caret format
    const pending = caretFormat
    // a place not known now (inputs still replayed): the caret format is kept for when it is
    if (typedAt?.[0]) caretFormat = null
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
      const continues = !!lastTyping && lastTyping.block === at.block && lastTyping.kind === 'insert' && lastTyping.caret === at.offset
        && !(lastTyping.endsWithSpace && !/^\s/.test(text))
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
      lastTyping = { block: at.block, kind: 'insert', caret: at.offset + text.length, endsWithSpace: /\s$/.test(text) }
      return
    }
    if (!caretWordDelete && !isTakenElsewhere && typeInPage(type, text, typedAt?.[0] ?? null, typedAt?.[1] ?? null)) {
      // the browser draws it; its drawing is read back (O(paragraph)) only where it may differ from the key's model edit:
      // no target range told where it goes, or a delete (a grapheme Backspace may take more than the range)
      if (typing) typing.checkDrawn = !targetPlaces || type.startsWith('delete')
      if (type.startsWith('delete') && typedAt?.[0] && typedAt[1] && deleteLookInPage(typedAt[0], typedAt[1])) {
        event.preventDefault()
        onInput(event)
        return
      }
      if (text === ' ' && type === 'insertText' && typing && typedCaret && kindAt(typedCaret.block) !== 'table' && typedListMarker(typing.text.slice(0, Math.min(typedCaret.offset, LONGEST_TYPED_LIST_MARKER + 1))))
        typedMarkerAt = typedCaret
      return
    }
    keysViaModel++
    if (caretWordDelete) refusedBecause = 'word delete'
    else if (isTakenElsewhere) refusedBecause = 'the browser would type elsewhere'
    viaModelReasons[refusedBecause] = (viaModelReasons[refusedBecause] ?? 0) + 1
    editTrail('key via the model', () => ({ type, text, at: typedAt?.[0] ?? null, pendingInputs, known: typedAt?.[0] ? session.knownText(typedAt[0].block) ?? null : null, shown: typedAt?.[0] && blockElement(typedAt[0].block) ? domText(blockElement(typedAt[0].block)!) : null }))
    event.preventDefault()
    // the caret's paragraph drawn again without the typing still buffered or in flight (a relayout drew the copy): the
    // drawing's caret is stale - the typing goes first, and this key at the caret the typing left (VS Code: the model's
    // cursor, cursor.ts), never at the stale drawing's place
    const lost = pendingInputs === 0 && !virtual ? lostTypingCaret() : null
    if (lost) sendTyping()
    const caretAt = lost ? [{ ...lost, inModel: true }, { ...lost, inModel: true }] as [Place, Place] : pendingInputs === 0 && !virtual ? selectionPlaces() : null
    if (!lost && structureInPage(type, caretAt?.[0] ?? null, caretAt?.[1] ?? null, undefined, text)) return       // the page draws it
    const selected = virtualToTake()
    virtual = null
    // VS Code: a key edits the model at the model's cursor (cursor.ts type -> _executeEditOperation), never at a place read
    // from the drawing later. Known now (nothing queued): the place it was typed at. Queued behind other inputs: the
    // caret the input before it left in the model (the drawing may still show an older caret, or none).
    const typedPlaces: readonly [Place | null, Place | null] | null = lost ? caretAt : pendingInputs === 0 && !virtual
      ? (targetPlaces?.[0] && targetPlaces[1] ? targetPlaces : caretAt) : null
    const queuedMoves = caretMoves
    // (a delete beside a caret, an autocorrection: the browser's range, nothing was selected)
    const ofSelection = !(targetPlaces && hostWindow.getSelection()?.isCollapsed)
    // queued, and the model's caret not known in its turn: what is drawn then, or, with a word composed there meanwhile, where it was now
    const asked = !selected && !typedPlaces ? placesNow() : null
    const isBehindOlder = [...waiting].some(({ moves }) => moves !== undefined && moves < queuedMoves)
    /** Where it goes when no input before it tells: with the caret moved on since, only where it was read, by an edit that moved it (onSpliced). */
    const unled = () => refusedAt !== queuedMoves && (isBehindOlder || caretMoves !== queuedMoves) ? asked : caretMoves !== queuedMoves ? null
      : asked && (composeBox || isBlockHeld(asked[0].block)) ? asked : placesNow() ?? asked
    run(keptSelected(selected, async () => {
      const model = modelRangeFor(queuedMoves)
      const places = selected ? await rangeOf(selected)
        : typedPlaces?.[0] && typedPlaces[1] ? typedPlaces
          : model ?? unled()
      const start = places?.[0], end = places?.[1]
      if (!start || !end) {
        console.warn('[FastDocView] a key was refused: the caret is not in the text', { type, text })
        throw isCaretGone ? new RefusedAsChanged() : new RefusedEdit()
      }
      follow(start, end)
      editsOver(start, end)
      const collapsed = isNothing(start, end)
      if (type.startsWith('delete') && isEmptiedAt(start)) return caretOf(start)
      switch (type) {
        case 'insertText':
        case 'insertReplacementText': {
          if (!collapsed || /[\r\n]/.test(text)) {
            modelTypedTo = null
            return replace(start, end, text, { ofSelection })
          }
          // a caret format set here meanwhile (Ctrl+B right after the keys before): this text takes it, in the same edit
          const pendingFormat = caretFormatAt(start)
          if (pendingFormat) caretFormat = null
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

  /** Whether [start, end) leaves a table, enters one, or goes over the edge of a cell's paragraph. */
  function goesOverTableEdge(start: Place, end: Place): boolean {
    if (start.block !== end.block) return kindAt(start.block) === 'table' || kindAt(end.block) === 'table'
    if (kindAt(start.block) !== 'table') return false
    const element = blockElement(start.block)
    return !!element && crossesCellParagraph(domText(element).slice(start.offset, end.offset))
  }

  // ---- Tables ----

  /** The cells of the (innermost) table `offset` of `root` is in, drawn order, and the cell's place among them. */
  function cellsAround(root: HTMLElement, offset: number): { cells: HTMLElement[]; index: number } | null {
    const node = domPosition(root, offset)?.node ?? [...root.querySelectorAll('td, th')].at(-1)
    const element = node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
    const cell = element?.closest<HTMLElement>('td, th')
    const table = cell?.closest('table')
    if (!cell || !table) return null
    // the block's own rows (a page's repeated header rows are a table of their own), without the columns a row skips
    const cells = [...table.rows].flatMap((row) => [...row.cells] as HTMLElement[]).filter((one) => !one.classList.contains('grid-gap'))
    return { cells, index: cells.indexOf(cell) }
  }

  /**
   * Tab / Shift+Tab in a table (Word; LibreOffice edtwin.cxx:2798-2806 GoNextCell, trvltbl.cxx:39-113): the next / previous cell's
   * contents selected; Tab in the last cell adds a row like it below, the caret in its first cell. From several cells selected:
   * from their last (Tab) / first (Shift+Tab) one, and no row added (trvltbl.cxx GoNextCell: not with a selection).
   */
  async function stepCell([start, end]: readonly [Place, Place], back: boolean, fromModel: boolean): Promise<Place | null> {
    // (`at`: where the table is, whatever another view adds above it meanwhile)
    const [at] = follow({ block: start.block, offset: 0 })
    const text = await textAt(at)
    // the drawing first shows the file's text - or is the file's, with text more that the file's does not count (a link holding a field's code)
    let root = blockElement(at.block)
    for (let frame = 0; frame < 60 && !(root && domText(root) === text); frame++) {
      if (root && frame % 5 === 4 && isDrawnAsFetched(at.block, domText(root))) break
      await nextFrame()
      root = blockElement(at.block)
    }
    if (!root) return null
    const { block } = at
    const drawn = domText(root)
    const inDrawing = (place: Place): Place | null => {
      const offset = fromModel ? sameCellParagraph(text, drawn, place.offset) : place.offset
      return offset === null ? null : { block, offset }
    }
    const [from0, to0] = [inDrawing(start), inDrawing(end)]
    if (!from0 || !to0 || sameCellParagraph(drawn, text, to0.offset) === null) throw new RefusedEdit()
    start = from0
    end = to0
    const from = cellsAround(root, back ? start.offset : end.offset)
    if (!from || from.index < 0) return null
    const to = from.cells[from.index + (back ? -1 : 1)]
    if (!to) {
      if (back || drawn.slice(start.offset, end.offset).includes(CELL_MARK)) return null
      return editTable(start, end, 'insertRowBelow')
    }
    const starts = domOffset(root, to, 0), ends = domOffset(root, to, to.childNodes.length)
    const [first, last] = follow({ block, offset: starts }, { block, offset: ends, places: placesBehindAll(to, ends - starts) })      // (a picture last in the cell too)
    // Pages: the cell is on a page not drawn now (the table goes on there): brought in, by where the pages start
    for (let frame = 0; frame < 40 && options.copyShowing?.(last.block, last.offset) === null && host.value; frame++) {
      if (frame === 0) bringIn(first.block, first.offset)
      await nextFrame()
    }
    if (first.isLost || last.isLost || !selectPlaces(first, last)) return null
    lastCaret = last
    // the caret is here now, not where the typing left it: a page drawn again meanwhile gives this selection back
    typedCaret = null
    caretPlace.value = null
    selectionMade.value = [first, last]
    revealCaretLine()
    return null
  }

  /** The kind of a block that is drawn, also when its reading is not kept any more. */
  function kindDrawn(block: number): string | undefined {
    const kind = kindAt(block)
    if (kind !== undefined) return kind
    const drawn = blockElement(block)
    return drawn ? drawn.querySelector('td') ? 'table' : drawn.querySelector(PARAGRAPH_SELECTOR) ? 'paragraph' : 'other' : undefined
  }
  /** The drawing of `place` to put the caret in: the one that shows it (`from`: the copy the caret is in, when it does). */
  function shownRoot({ block, offset, places }: Place, from: HTMLElement | null = null): HTMLElement | null {
    const own = from && rowBlock(from.closest<HTMLElement>(BLOCK_ROW)!) === block ? from : null
    const at = own && domPositionBeside(own, offset, places ?? 0)
    if (at && (options.isShownAt?.(at.node, at.offset) ?? true)) return own
    const copy = options.copyShowing?.(block, offset)
    return copy === undefined ? blockElement(block) : copy
  }

  /**
   * A move over a page's edge or into a table: `land` puts the caret, or gives null while its line is not drawn. Then
   * 'waiting': `reveal` brings it (called before each frame), the caret lands once it is; keys wait for it and go after it,
   * the user's own move meanwhile wins (as caretToEdge).
   */
  let landing: Promise<void> | null = null
  function landWhenDrawn(land: () => Place | null, reveal: (frame: number) => void, extend: boolean): 'moved' | 'waiting' {
    if (land()) return 'moved'
    const moves = caretMoves
    awaitingCaret++
    selectionRests()
    landing = (async () => {
      try {
        let place: Place | null = null
        for (let frame = 0; frame < 40 && host.value && caretMoves === moves && !place; frame++) {
          reveal(frame)
          await nextFrame()
          if (caretMoves === moves) place = land()
        }
        if (caretMoves !== moves) return
        if (!place) console.warn('[FastDocView] the caret was not moved: the line it goes to was not drawn')
        else if (extend) selectionIsDrawn()      // a selection made: the drawing's
        else { modelCaret = place; modelCaretMoves = moves; lastCaret = place }
      } catch (error) {
        console.error('[FastDocView] moving the caret failed', error)
      } finally { awaitingCaret-- }
    })()
    return 'waiting'
  }

  /** The place across that Up / Down keeps over short lines and cells (VS Code cursor.ts leftoverVisibleColumns), while the caret stays where they left it. */
  let lineGoal: { x: number; node: Node | null; offset: number } | null = null
  /** The same while the browser moves the caret by lines itself (where it lands is not known before): of the move just before this one only. */
  let browserLineGoal: { x: number; moves: number } | null = null
  /** Shift and a key where the selection's moving end goes from cell to cell. False: it does not, the text's move. `x`: the place across it keeps. */
  function cellMoveHere(move: CellMove, x?: number): 'moved' | false {
    const root = virtual ? null : caretRoot(), selection = hostWindow.getSelection()
    if (!root) return false
    const node = selection!.focusNode!, offset = selection!.focusOffset
    const isGoalHere = lineGoal && lineGoal.node === node && lineGoal.offset === offset
    const across = move !== 'up' && move !== 'down' ? null : x ?? (isGoalHere ? lineGoal!.x : shownCaretBox(node, offset)?.left ?? null)
    const to = cells.step(move, (move === 'right') !== isRtlAt(root, node), across)
    if (to === null) return false
    if (to === 'stays') return 'moved'
    if (options.isShownAt?.(to.node, to.offset) ?? true) {
      selection!.extend(to.node, to.offset)
      cells.keepEnds()      // (in the key, as crsrsh.cxx SwCursorShell::UpdateCursor: the next one may come before its selectionchange)
      revealCaretLine()
    } else {      // (the row is on another page)
      const place = placeOf(to.node, to.offset)
      stepTo(() => place, true)
    }
    if (across !== null) lineGoal = { x: across, node: selection!.focusNode, offset: selection!.focusOffset }
    return 'moved'
  }

  /**
   * Up / Down where the browser goes wrong: in a table's cell and into a table from the paragraph beside it
   * (fastDocViewTableLines.ts), and from a page's first or last line, whose next line another page shows. False: the
   * browser's own move does it. 'waiting': see landWhenDrawn. Without Shift a selection is left from its start (Up) or its
   * end (Down), as VS Code cursorMoveOperations.ts moveUp / moveDown. On the document's last (first) line to that line's end
   * (start), the place across kept unless the caret was there already (cursorMoveOperations.ts vertical, allowMoveOnEdgeLine).
   */
  function lineMoveHere(down: boolean, extend: boolean): 'moved' | 'waiting' | false {
    const selection = hostWindow.getSelection()
    if (!selection?.rangeCount) return false
    if (extend && cells.isOver()) return cellMoveHere(down ? 'down' : 'up')
    const range = selection.getRangeAt(0)
    const [node, offset] = extend || selection.isCollapsed ? [selection.focusNode!, selection.focusOffset]
      : down ? [range.endContainer, range.endOffset] : [range.startContainer, range.startOffset]
    const at = placeOf(node, offset)
    const row = elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    if (!at || !root?.contains(node)) return false
    const isPaged = root.matches('.paged-block')
    const isTable = kindDrawn(at.block) === 'table'
    // the text beside (bookmarks and the like between are blocks of their own)
    const next = (block: number) => { do block += down ? 1 : -1; while (block >= 0 && block < count() && kindAt(block) === 'other'); return block }
    let beside = next(at.block)
    if (!isTable && !isPaged && kindAt(beside) !== 'table') return false
    // a selection from outside a table goes over it, and the tables after it, to its place across in the text there (swcrsr.cxx SwCursor::IsSelOvr, then UpDown's own place across; run)
    const isOverTable = extend && !isTable && kindDrawn(beside) === 'table'
    if (isOverTable) while (beside >= 0 && beside < count() && kindDrawn(beside) === 'table') beside = next(beside)
    const box = shownCaretBox(node, offset)
    if (!box) return false
    const isGoalHere = lineGoal && lineGoal.node === node && lineGoal.offset === offset
    const x = isGoalHere ? lineGoal!.x : browserLineGoal?.moves === caretMoves ? browserLineGoal.x : box.left
    browserLineGoal = null
    // the browser's own move, the place across kept: the browser knows only the one it began with itself
    const browserMove = (): 'moved' | false => {
      if (!isPaged || isTable) return false
      if (Math.abs(x - box.left) < 1) { browserLineGoal = { x, moves: caretMoves + 1 }; return false }
      selection.modify(extend ? 'extend' : 'move', down ? 'forward' : 'backward', 'line')
      const landed = caretRoot()
      if (landed && options.isShownAt?.(selection.focusNode!, selection.focusOffset) !== false) {
        const nearest = nearestOnLine(selection.focusNode!, selection.focusOffset, x)
        if (extend) selection.extend(nearest.node, nearest.offset)
        else selection.collapse(nearest.node, nearest.offset)
      }
      lineGoal = { x, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return 'moved'
    }
    // (most lines of a long paragraph: no need to look at them)
    const page = isPaged && !isTable ? root.closest('.paged-page-body')?.getBoundingClientRect() : null
    if (page && hasLineBeside(node, box, page, down)) return browserMove()
    // pages side by side: the place across is taken from each page's own edge
    const edgeOf = (element: Element) => (element.closest('.paged-page-body') ?? host.value!).getBoundingClientRect().left
    const across = x - edgeOf(root)
    // where it goes: a paragraph of the block by its start, a line of the paragraph by a place on it, or (null) the text beside
    let target: { start: number } | { on: number } | null = null
    const step = isTable ? tableLineStep(root, node, offset, down, x, extend) : { to: isOnBlockEdgeLine(root, node, offset, down) ? 'out' as const : 'native' as const }
    if (step.to === 'cells') return cellMoveHere(down ? 'down' : 'up', x)
    if (step.to === 'paragraph') target = { start: step.start }
    else if (step.to === 'native') {
      const line = isPaged ? positionOffLine(node, offset, box, down) : null
      if (!line || (options.isShownAt?.(line.node, line.offset) ?? true)) return browserMove()
      target = { on: domOffset(root, line.node, line.offset) }
    } else if (!isTable && !isOverTable && kindDrawn(beside) === 'paragraph') {
      // the text beside on this page: the browser's move
      const here = root.parentElement?.closest('.paged-page-body')?.querySelector<HTMLElement>(`.paged-block[data-block="${beside}"]`)
      if (!isPaged) return false
      // (the line of a paragraph's mark after a break, or of a picture alone, holds no text: the browser goes over it)
      if (here && domText(here).length > 0 && !here.querySelector(`.${PAGE_MARK_LINE_CLASS}`)
          && options.copyShowing?.(beside, down ? 0 : domText(here).length) === here) return browserMove()
    }
    if (!target && (beside < 0 || beside >= count())) {
      if (isTable) return 'moved'      // nothing there: the caret stays in its cell
      const edge = down ? endOfDrawn(at.block, root) : { block: at.block, offset: 0 }, wasThere = samePlace(at, edge)
      placeCaretFrom(root, edge, extend)
      lineGoal = wasThere ? null : { x, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return 'moved'
    }
    const land = (): Place | null => {
      let drawn: HTMLElement | null, put: number, places: number | undefined
      const kind = target ? null : kindDrawn(beside)
      if (kind === 'other') beside = next(beside)
      if (!target && kind !== 'table') {
        const text = blockElement(beside)
        if (!text || kindDrawn(beside) === 'other') return null
        ;({ offset: put, places } = down || text.classList.contains('paged-break-only') ? { offset: 0, places: 0 } : endOfDrawn(beside, text))
        drawn = shownRoot({ block: beside, offset: put })
      } else if (target && 'on' in target) drawn = shownRoot({ block: at.block, offset: put = target.on })
      else {
        let start = target?.start
        if (start === undefined) {
          const table = blockElement(beside)?.querySelector<HTMLTableElement>('table:not(.paged-repeated-header)')
          const cell = table && edgeRowParagraph(table, edgeOf(table) + across, !down)
          if (!cell) return null
          start = domOffset(table.closest<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)!, cell, 0)
        }
        drawn = shownRoot({ block: target ? at.block : beside, offset: put = start })      // (the row may be on another page's copy)
        const paragraph = drawn && paragraphAt(drawn, start)
        if (!drawn || !paragraph) return null
        put = offsetAt(drawn, paragraph, edgeOf(drawn) + across, !down)
      }
      if (!drawn) return null
      const on = kind === 'table' || (target && 'start' in target) ? null : domPosition(drawn, put)
      if (on) { const nearest = nearestOnLine(on.node, on.offset, edgeOf(drawn) + across); put = domOffset(drawn, nearest.node, nearest.offset); places = placesBefore(drawn, nearest.node, nearest.offset).places }
      placeCaretFrom(drawn, { block: rowBlock(drawn.closest<HTMLElement>(BLOCK_ROW)!), offset: put, places }, extend)
      selectionMade.value = null
      lineGoal = { x: edgeOf(drawn) + across, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretLine()
      return { block: target ? at.block : beside, offset: put }
    }
    return landWhenDrawn(land, (frame) => {
      if (!target) { if (frame === 0) bringIn(beside) }
      else host.value!.scrollTop += (down ? 1 : -1) * host.value!.clientHeight / 2
    }, extend)
  }

  /**
   * Page Up / Page Down in the Pages view: line by line as Up / Down is made, up to one window's height, and the pages scroll
   * by what the caret went (LibreOffice viewport.cxx SwView::PageDownCursor, by GetPageScrollDownOffset: the visible height);
   * `lines` at the most (VS Code coreCommands.ts CursorMoveBasedCommand: pageSize wrapped lines). `left`: out of a header or footer, the caret stood there
   * (`top` and `x` on the screen, `place` in the pages) and the window's height counts from there.
   */
  function pageMoveHere(down: boolean, extend: boolean, lines: number, left?: { top: number; x: number; place: number }): boolean {
    const root = host.value
    if (!root || !caretRoot()?.matches('.paged-block')) return false
    const caretTop = () => {
      const selection = hostWindow.getSelection()
      return selection?.focusNode ? shownCaretBox(selection.focusNode, selection.focusOffset)?.top ?? null : null
    }
    const screen = left?.top ?? caretTop(), from = left?.place ?? (screen === null ? null : root.scrollTop + screen)
    if (left) { const { focusNode: node, focusOffset: offset } = hostWindow.getSelection()!; lineGoal = { x: left.x, node, offset } }
    const moves = caretMoves
    /**
     * As far as the page plainly shows text, in one step: the place under the point that many lines away (LibreOffice
     * move.cxx SwWrtShell::PushCursor: GetContentPos of the caret's point moved by the offset). Returns the lines left.
     */
    const goShown = (left: number): number => {
      const selection = hostWindow.getSelection()!, drawn = caretRoot(), node = selection.focusNode
      const body = drawn?.closest('.paged-page-body'), page = body?.getBoundingClientRect()
      const edge = page && drawn ? shownTextEdge(drawn, page, down) : null
      const box = node && shownCaretBox(node, selection.focusOffset)
      if (!node || !body || !page || !box || edge === null || from === null || (!extend && !selection.isCollapsed)) return left
      const far = from - root.scrollTop + (down ? 1 : -1) * root.clientHeight * 0.9
      const room = down ? Math.min(edge, far) - box.bottom : box.top - Math.max(edge, far)
      const lines = Math.min(left, Math.floor(room / box.height) - 1)
      if (lines < 2) return left
      const x = lineGoal && lineGoal.node === node && lineGoal.offset === selection.focusOffset ? lineGoal.x : box.left
      const y = box.top + box.height / 2 + (down ? 1 : -1) * lines * box.height
      // the point into the window, to be found there (the pages are scrolled to the caret at the end)
      const view = root.getBoundingClientRect(), top = root.scrollTop
      root.scrollTop += y - (view.top + view.height / 2)
      const hit = hostWindow.document.caretPositionFromPoint(x, y - (root.scrollTop - top))
      if (!hit || !body.contains(hit.offsetNode) || !placeOf(hit.offsetNode, hit.offset) || !(options.isShownAt?.(hit.offsetNode, hit.offset) ?? true)) return left
      if (extend) selection.extend(hit.offsetNode, hit.offset)
      else selection.collapse(hit.offsetNode, hit.offset)
      lineGoal = { x, node: hit.offsetNode, offset: hit.offset }
      return left - lines
    }
    const go = (left: number): void => {
      let last: Element | null = null
      for (; left > 0; left--) {
        const page = caretRoot()?.closest('.paged-page-body') ?? null
        if (page !== last) { last = page; left = goShown(left); if (left <= 0) break }
        const at = caretTop()
        if (at !== null && from !== null && Math.abs(root.scrollTop + at - from) >= root.clientHeight * 0.9) break
        const { focusNode, focusOffset } = hostWindow.getSelection()!
        const moved = lineMoveHere(down, extend)
        // the document's first or last line, at its edge: no line is left
        if (moved === 'moved' && hostWindow.getSelection()!.focusNode === focusNode && hostWindow.getSelection()!.focusOffset === focusOffset) break
        if (moved === false) hostWindow.getSelection()?.modify(extend ? 'extend' : 'move', down ? 'forward' : 'backward', 'line')
        else if (moved === 'waiting') {
          awaitingCaret++
          void landing!.then(() => { awaitingCaret--; if (caretMoves === moves) go(left - 1) })
          return
        }
      }
      const at = caretTop()
      if (at !== null && screen !== null) root.scrollTop += at - screen
      revealCaretLine()
    }
    go(lines)
    return true
  }

  /** The lines of a window's height. */
  function pageLines(): number {
    const root = host.value?.querySelector<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    const line = root ? parseFloat(hostWindow.getComputedStyle(root).lineHeight) || 20 : 20
    return Math.max(1, Math.floor((host.value?.clientHeight ?? 600) / line) - 1)
  }

  async function editTable(start: Place, end: Place, command: FastDocViewTableCommand | { rows: number; columns: number }, fromModel = false): Promise<Place | null> {
    const [from] = follow(fromModel ? start : await placeInFile(start)), [to] = follow(fromModel ? end : await placeInFile(end))
    if (from.isLost || to.isLost) throw new RefusedAsChanged()
    const range = { block: from.block, offset: from.offset, endOffset: to.offset }
    const result = await editHere(typeof command === 'string' ? { action: 'table', ...range, command } : { action: 'splitCell', ...range, ...command })
    return result.caretBlock < 0 ? null : { block: result.caretBlock, offset: result.caretOffset ?? 0 }
  }

  /** `edit` at the selection as it is now, in its turn after the keys typed before it; refusals told as a format's. */
  function runTableEdit(edit: (start: Place, end: Place, fromModel: boolean) => Promise<Place | null>, refusedKey: 'refusedTable' | 'refusedInsertTable' = 'refusedTable'): void {
    const target = captureFormatTarget()
    if (!target) { showToast(t('fastDocView.formatBar.noSelection')); return }
    const moves = caretMoves, acts = selectionActs
    const isBehind = !target.selected && (pendingInputs > 0 || awaitingCaret > 0 || replay.pending)
    // (captureFormatTarget took the model's caret, an offset in the file's text, when it knew one)
    const capturedModel = isBehind && modelCaretFor(moves) !== null && samePlace(target.places![0], target.places![1])
    const captured = target.places && commandRange(target.places)
    inTurn(() => run(async () => {
      try {
        let places = captured ?? await rangeOf(target.selected)
        if (!places) return null
        let fromModel = capturedModel
        // keys were queued before the command: the caret or selection is what they left, not what was drawn at the click
        // (a selection or click made since is for what comes after the command)
        if (isBehind) {
          const isUntouched = selectionActs === acts
          const typedTo = modelCaretFor(moves) ?? (isUntouched ? modelCaretFor(caretMoves) : null)
          const drawn = typedTo && kindAt(typedTo.block) === 'table' ? blockElement(typedTo.block) : null
          // a table drawn with text the file's does not count (a link): no key is typed there, the drawing's caret is the caret
          const isLonger = !!typedTo && !!drawn && domText(drawn) !== await session.paragraphText(typedTo.block) && isDrawnAsFetched(typedTo.block, domText(drawn))
          const shown = isUntouched ? selectionPlaces() : null
          if (typedTo && !isLonger) { places = [typedTo, typedTo]; fromModel = true }
          else if (shown) { places = commandRange(shown); fromModel = false }
        }
        follow(places[0])
        follow(places[1])
        return await edit(places[0], places[1], fromModel)
      } catch (error) {
        const refusal = formatRefusal(error, refusedKey)
        if (!refusal) throw error
        showToast(refusal, { variant: 'error', duration: 6000 })
        return null
      }
    }, false, { places: captured, selected: target.selected, isLoose: isBehind }, target.opens ?? opensNow()), false, undefined, { places: captured, selected: target.selected, isLoose: isBehind })
    host.value?.focus({ preventScroll: true })
  }

  /** Insert > Table: `rows` x `columns` empty cells at the caret (a selection's end, which stays), the caret in the first. */
  function insertTable(rows: number, columns: number): void {
    runTableEdit(async (_start, at) => {
      await checkEditable(at)
      const result = await editHere({ action: 'insertTable', block: at.block, offset: at.offset, ...sideOf(at), rows, columns })
      return result.caretBlock < 0 ? null : { block: result.caretBlock, offset: result.caretOffset ?? 0 }
    }, 'refusedInsertTable')
  }

  /** Word's Insert Left / Right: the side as seen - a right-to-left table's columns run from the right. */
  function insertColumnAt(side: 'left' | 'right'): void {
    const anchor = hostWindow.getSelection()?.anchorNode ?? null
    const table = (anchor?.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor?.parentElement)?.closest('table')
      ?? (lastCaret && cellsAround(elementShowing(lastCaret) ?? hostWindow.document.body, lastCaret.offset)?.cells[0]?.closest('table'))
    const isRightToLeft = !!table && hostWindow.getComputedStyle(table).direction === 'rtl'
    applyTableCommand((side === 'left') === isRightToLeft ? 'insertColumnsAfter' : 'insertColumnsBefore')
  }

  /** Split Cells: the caret's cell into rows x columns. */
  const splitCell = (rows: number, columns: number) => applyTableCommand({ rows, columns })

  /** A command on the table the selection is in (not in one: nothing). */
  function applyTableCommand(command: FastDocViewTableCommand | { rows: number; columns: number }): void {
    runTableEdit(async (start, end, fromModel) => start.block === end.block && kindAt(start.block) === 'table' ? editTable(start, end, command, fromModel) : null)
  }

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

  /**
   * Insert footnote / endnote (doc.insertFootnote Ctrl+Alt+F, doc.insertEndnote Ctrl+Alt+D, as Word's): a reference at the
   * caret - a selection's end - and an empty note; `inserted` gets the new note (its paragraph and place among the
   * paragraph's references) for its editor.
   */
  function insertNote(inserted: (block: number, ordinal: number) => void, kind: FastDocViewNoteKind = 'footnote'): void {
    inTurn(() => {
      const left = leftPlaces()
      const places = left ?? rangeInTurn() ?? (virtual ? null : placesNow())
      const asked = places?.[1] ?? caretPlace.value ?? lastCaret
      if (!asked) return
      let at: Place = { ...asked }
      let made = -1
      const moves = movesPressed(), isBehind = !left && pendingInputs > 0
      run(async () => {
        // behind an edit (an undo): where that edit left the caret, not where the drawing had it at the press
        ;[at] = follow((isBehind ? modelCaretFor(moves) : null) ?? at)
        // the Pages view may show a block the continuous view's cache no longer has: asked then, not refused
        const kindHere = kindAt(at.block) ?? (await fastDocument.readBlocks(at.block, 1))[0]?.kind
        if (kindHere !== 'paragraph') throw new RefusedEdit()
        await checkEditable(at)
        const result = await editHere({ action: 'insertNote', block: at.block, offset: at.offset, ...sideOf(at), noteKind: kind })
        made = result.noteOrdinal ?? -1
        return { ...at, places: (at.places ?? 0) + 1 }      // behind the mark (wrtsh1.cxx SwWrtShell::InsertFootnote: put in as a character; only the way into the note steps back over it)
      }, false, { places: [at, at], isLoose: true })
      // once the caret is back in the text drawn again: placed later, it would take the focus from the note
      void inputs.then(() => { if (made >= 0) inserted(at.block, made) })
    })
  }

  /** Word's "Footnote and Endnote" dialog applied: the notes of `kind` in every section get `value` - one undo step, in its turn. */
  function setNoteProperties(kind: FastDocViewNoteKind, value: FastDocViewNoteKindProperties): void {
    run(async () => {
      await editHere({ action: 'noteProperties', noteKind: kind, notePosition: value.position, noteFormat: value.format, noteStart: value.start, noteRestart: value.restart })
      return null
    })
  }

  /**
   * Word's Next / Previous Footnote (Endnote) inside the caret's row: the caret put just before the first reference mark
   * of `kind` after the caret (forward) or the last one before it - compared as DOM positions, so a mark the caret stands
   * right after counts as before it (the mark has no text length). False when the row has none there.
   */
  function caretToNoteReferenceInRow(from: Place, kind: FastDocViewNoteKind, forward: boolean): boolean {
    const element = blockElement(from.block)
    const row = element?.closest(BLOCK_ROW)
    if (!element || !row) return false
    let selection = hostWindow.getSelection()
    // the DOM caret went elsewhere (a menu was pressed): put back where the editor knows it was
    if (!selection || selection.rangeCount === 0 || !element.contains(selection.focusNode)) {
      placeCaret(element, Math.min(from.offset, domText(element).length), from.places)
      selection = hostWindow.getSelection()
      if (!selection || selection.rangeCount === 0 || !element.contains(selection.focusNode)) return false
    }
    const caret = hostWindow.document.createRange()
    caret.setStart(selection.focusNode!, selection.focusOffset)
    const references = blockNoteReferences(row, kind)
    const before = (reference: HTMLElement) => caret.comparePoint(reference.parentNode!, Array.prototype.indexOf.call(reference.parentNode!.childNodes, reference) as number)
    const target = forward ? references.find((reference) => before(reference) > 0) : [...references].reverse().find((reference) => before(reference) < 0)
    if (!target) return false
    caretBeforeReference(target)
    return true
  }

  /** The caret just before a reference mark (the place Word's Next Footnote lands on). */
  function caretBeforeReference(reference: HTMLElement): void {
    const parent = reference.parentNode!
    selectionMade.value = null
    hostWindow.getSelection()?.collapse(parent, Array.prototype.indexOf.call(parent.childNodes, reference) as number)
  }

  /**
   * Word's Next / Previous Footnote (Endnote) into block `block`: its first (forward) or last reference mark of `kind`, the
   * row brought into view and waited for (a row mounts a frame later). False when it has none or was not drawn in 60 frames.
   */
  async function caretToNoteReference(block: number, kind: FastDocViewNoteKind, forward: boolean): Promise<boolean> {
    bringIn(block)
    for (let tries = 0; tries < 60; tries++) {
      const row = blockElement(block)?.closest(BLOCK_ROW)
      if (row) {
        const references = blockNoteReferences(row, kind)
        const target = forward ? references[0] : references[references.length - 1]
        if (!target) return false
        caretBeforeReference(target)
        revealCaretLine()
        return true
      }
      await nextFrame()
    }
    return false
  }

  /**
   * Edits inside a note (useFastDocViewNoteField), one undo step, in their turn; the body's caret is left alone. `note`: read
   * when the turn comes (an edit before it may have moved the paragraph). False: not made, the reason shown.
   */
  const editNote = (note: () => { block: number; ordinal: number; noteId: number; noteKind: FastDocViewNoteKind }, noteEdits: FastDocViewNoteEdit[]) => editBesideText(() => ({ action: 'note', ...note(), noteEdits }))
  /** A selection in a note, a header or a footer for the clipboard, read after the edits given before it. */
  const copyBesideText = (read: () => Promise<FastDocViewSelectionCopy>): Promise<FastDocViewSelectionCopy> =>
    new Promise((resolve, reject) => { readInTurn(async (asked) => { try { const answer = read(); asked(); resolve(await answer) } catch (error) { reject(error) } }) })
  /** The same of any edit beside the body's text: a header or footer typed in, put on or taken out. */
  function editBesideText(action: () => FastDocViewEditAction): Promise<boolean> {
    return new Promise((resolve) => {
      run(async () => {
        const made = action()
        try {
          const result = await editHere(made)
          if (result.unformattedRuns > 0) showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          resolve(true)
        } catch (error) {
          resolve(false)
          // (what is typed or deleted is told as in the body, not as a format)
          const isFormat = 'noteEdits' in made && made.noteEdits?.some(({ action }) => action === 'format' || action === 'paragraph')
          const refusal = isFormat ? formatRefusal(error) : isRefusal(error) ? failureText(error, t) : null
          if (!refusal) throw error
          showToast(refusal, { variant: 'error', duration: 6000 })
        }
        return null
      })
    })
  }
  /** Undo / redo pressed while a note is typed in: the document's own steps, the body's caret left alone. Resolves with what they did, null: not made. */
  function undoInNote(redo: boolean, steps = 1): Promise<FastDocViewEditResult | null> {
    return new Promise((resolve) => {
      run(async () => {
        try {
          const result = await editHere({ action: redo ? 'redo' : 'undo', steps })
          resolve(result)
          if (result.keepsCaret) options.headersUndone?.(result)
        } catch (error) { resolve(null); throw error }
        return null
      })
    })
  }

  // An IME composes in the DOM. The typing before it is sent when it begins, and the word is one edit when it ends, over the range it
  // began on (checked against the text shown before it): whatever else is done meanwhile - an undo, a save, another view's edit - comes in
  // order between them. The DOM it changed is drawn from the file again.
  // Where it is drawn: in the caret's row, or, while the drawn caret is not the text's, in a box of its own (composeBox).
  let compositionStart: ModelComposition | null = null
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
    const node = compositionStart ? rangeNow()?.startContainer : null
    const root = (node && elementOfNode(node)?.closest(ROOT_SELECTOR)) ?? null
    if (root === composedRoot) return
    composedRoot = root
    browserTypesIn(root)
  }
  /** The caret's paragraph has no drawn caret: its row is not shown, or an edit's caret is on its way to another one. (Behind an edit in its own paragraph it composes there: the row is held till the word is in.) */
  function composesAway(): boolean {
    const selection = hostWindow.getSelection()
    if (!host.value || virtual || !selection || (selection.rangeCount > 0 && !selection.isCollapsed)) return false
    const landing = landingPlace(), away = caretOutOfWindow(), drawn = selectionPlaces()
    if (landing && drawn?.[0].block !== landing.block) return true
    if (away && !landing) lastCaret = away
    return !!away || (!drawn && (!!lastCaret || awaitingCaret > 0 || pendingInputs > 0 || replay.pending))
  }
  /** Chromium reads the selection after compositionstart (input_method_controller.cc SetComposition: DispatchCompositionStartEvent, then InsertTextDuringCompositionWithEvents), so the IME writes where it is put here. */
  function composeInBox(): void {
    const root = host.value!, view = root.getBoundingClientRect(), caret = caretRect()
    const isCaretShown = !!caret && caret.bottom > view.top && caret.top < view.bottom
    composeBox?.remove()
    composeBox = hostWindow.document.createElement('div')
    composeBox.style.cssText = `position:fixed;z-index:1;top:${isCaretShown ? caret.top : view.top}px;left:${isCaretShown ? caret.left : view.left + view.width / 2}px;`
      + 'min-width:1px;min-height:1.5em;white-space:pre;background:Field;color:FieldText'
    root.append(composeBox)
    caretPlace.value = null
    hostWindow.getSelection()!.collapse(composeBox, 0)
  }
  function rangeNow(): Range | null {
    const selection = hostWindow.getSelection()
    return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  }

  function onCompositionStart() {
    const isAway = composesAway()
    const dropped = droppedWord
    const isAgain = dropped?.moves === caretMoves
    forgetDropped()
    compositionStart = isAgain ? goOn(dropped!.word) : startComposition()
    compositionStart.others ??= othersEdits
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
      if (!compositionStart.selected && lastCaret && !selectionPlaces()) {
        const element = elementShowing(lastCaret)
        if (!element || isKeptOutOfWindow(element)) { composeInBox(); return }
        placeCaret(element, lastCaret.offset, lastCaret.places)
      }
    }
    const at = selectionPlaces(), root = at && samePlace(at[0], at[1]) ? blockElement(at[0].block) : null
    if (root && isOnMarksLine(root, at![0].offset)) moveIntoBreaksRun(root)
    const caret = rangeNow(), within = caret && elementOfNode(caret.startContainer)?.closest(ROOT_SELECTOR)
    if (within) compositionStart.letGo = heldForWord(within, caret) ?? undefined
    composedRootNow()
    const drawnIn = selectionPlaces()?.[0].block
    if (drawnIn === undefined) return
    compositionStart.drawnIn = drawnIn
    compositionStart.row = rowOf(rangeNow()!.startContainer) ?? undefined
    if (!composedRoot) browserTypesIn(blockElement(drawnIn))
  }
  /** A word that was dropped (droppedWord) is composed on. */
  function goOn(word: ModelComposition): ModelComposition {
    userActs++
    sendTyping()
    word.composed = word.drawnIn = word.row = undefined
    word.behind = caretMoves
    return word
  }
  function startComposition(): ModelComposition {
    userActs++
    // the caret's row lost the page's typing (a relayout drew the copy): not that stale row's offsets
    const typedTo = virtual ? null : lostTypingCaret()
    const drawn = virtual ? null : selectionPlaces()
    // Behind an edit, or before the caret an edit left is drawn (an Enter's new row): the drawing's caret is not the model's. The
    // text goes to the model's, as a key typed now does; not known yet, runNow tells it.
    if (!virtualToTake() && (startPending || pendingInputs > 0 || awaitingCaret > 0 || replay.pending)) {
      // the user put the caret elsewhere since: where it is drawn, against the text shown there
      const landed = landingPlace(), model = modelRangeFor(caretMoves) ?? (landed ? [landed, landed] : null)
      const places: [Place, Place] | null = model ? [{ ...model[0] }, { ...model[1] }] : drawn
      if (!model) readFromDrawing({ places })
      // The keys that wait go where the caret is now, not where it is drawn at their turn, behind the word, which the file does not have
      // (VS Code: nativeEditContext.ts _onType, each is in the model before it); the word after them (putWord). Unless an input pressed at this
      // same caret is still made, or puts it back: that one tells where it is; or its row does not show the file's text.
      const range = rangeNow(), isToBeTold = [...waiting].some(({ moves }) => moves === caretMoves)
      const isAsDrawn = !!range && !isToBeTold && !undrawnIn(range.startContainer) && !undrawnIn(range.endContainer)
      if (!model && places && isAsDrawn && !places.some(({ block }) => isBlockHeld(block))) {
        modelCaret = { ...placeOnly(places[1]), ...(!samePlace(...places) && { from: placeOnly(places[0]) }) }
        modelCaretMoves = caretMoves
      }
      return { places, selected: null, behind: caretMoves }
    }
    // The word goes on the typing's undo step when it goes on that typing
    const before = lastTyping
    if (before?.kind === 'insert' && drawn && samePlace(drawn[0], drawn[1]) && before.block === drawn[0].block && before.caret === drawn[0].offset)
      modelTypedTo = { place: placeOnly(drawn[0]), endsWithSpace: before.endsWithSpace }
    sendTyping()
    modelCaret = null      // the drawing's caret is the caret now
    if (typedTo) return { places: [{ ...typedTo, inModel: true }, { ...typedTo, inModel: true }], selected: null, behind: caretMoves }
    const places: [Place, Place] | null = virtual ? null : drawn ?? (lastCaret ? [{ ...lastCaret }, { ...lastCaret }] : null)
    readFromDrawing({ places, selected: virtual })
    // a caret format at the caret (Bold pressed): the word gets it
    const format = drawn && samePlace(drawn[0], drawn[1]) ? caretFormatAt(drawn[0]) ?? undefined : undefined
    const started: ModelComposition = { places, selected: virtual, format, behind: caretMoves }
    virtual = null
    return started
  }
  /** The word composed in a box is the text's from here: the box goes, and the caret with it (none is drawn till the word's own is). False: there was none. */
  function leaveComposeBox(): boolean {
    const box = composeBox
    if (!box) return false
    const node = hostWindow.getSelection()?.anchorNode, isIn = !node || box.contains(node)
    composeBox = null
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
    const started = compositionStart
    leaveComposeBox()
    compositionStart = null
    composedRoot = null
    if (!started) return
    if (started.drawnIn !== undefined && !isBlockHeld(started.drawnIn)) fastDocument.refetchBlocks([started.drawnIn])
    // a save has put a part of it in, or is about to: that stays, the caret after it (droppedWord)
    if (started.isPut && caretMoves === started.behind) {
      waiting.add(started)
      run(async () => {
        await settleWord(started)
        return isSavedWord(started) && !isLostRange(started) ? { ...started.places[1] } : null
      }, true, { places: null, keepsDropped: true })
      droppedWord = { word: started, moves: caretMoves }
      keyLetter = null
      return
    }
    // the user put the caret elsewhere, or an edit still running leaves its caret (runNow)
    if (caretMoves !== started.behind || pendingInputs > 0 || isLostRange(started)) return
    const { places, selected } = started
    // the text it was composed over went with its first letter
    if (started.composed !== undefined && (selected || (places && !samePlace(places[0], places[1])))) {
      run(async () => {
        const range = selected ? await rangeOf(selected) : places
        return range && replace(range[0], range[1], '', { ofSelection: true })
      }, false, started)
    } else if (places) caretAfterDrawnEdit({ ...places[0], inModel: true })
  }
  const isLostRange = ({ places, selected }: WaitingRange) =>
    [...places ?? [], ...(selected ? [selected.start, selected.end] : [])].some((edge) => typeof edge !== 'string' && edge.isLost)
  function onCompositionEnd(event: CompositionEvent) {
    const started = compositionStart
    started?.letGo?.()
    // begun in a row whose paragraph was not drawn yet: the word is in no paragraph, and no drawing of one takes it away
    const drawnAt = composedRoot ? null : rangeNow()?.startContainer
    if (drawnAt?.nodeType === Node.TEXT_NODE && host.value?.contains(drawnAt) && !elementOfNode(drawnAt)?.closest(ROOT_SELECTOR)) (drawnAt as Text).remove()
    compositionStart = null
    composedRoot = null
    const wasAway = leaveComposeBox()
    const text = event.data ?? ''
    if (!started) { endedUnknown(text); return }
    wordEnded(started, text, wasAway)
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
    if (wasAway && place && !isLostRange(started) && caretMoves === started.behind && pendingInputs === 0 && awaitingCaret === 0 && !replay.pending) caretSoon(placeOnly(place))
    // keys queued before it go first (their caret is its place)
    if (awaitingCaret > 0 || replay.pending) queue({ type: 'insertText', data: text, action: putIn, word: started, onTaken: letGo, refusals, sent: viewSent(), moves: started.behind })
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
    if (format) caretFormat = null
    const now = running
    if (now) now.word = word
    const after = await put(start, end, { ...continuingTyping(isSaved ? end : start, text), ...(format ? caretFormatFields(format) : {}), ofSelection: !isSaved })      // (what a save put in is the word's own)
      .finally(() => { if (now) now.word = undefined })
    typedInModel(after, text)
    if (!isEnded) await wordSaved(word, text, after)
    return after
  }
  const isWord = (waited: WaitingRange): waited is ModelComposition => 'behind' in waited
  /** A save has put a part of the word in the file: `places` is where. */
  const isSavedWord = (waited: WaitingRange): waited is ModelComposition & { places: [Place, Place]; saved: string } => isWord(waited) && waited.saved !== undefined && !!waited.places
  /** `text`, what there is of the word, is in the file up to `after`; with what its paragraph says then, to find it by (settleWord). */
  async function wordSaved(word: ModelComposition, text: string, after: Place): Promise<void> {
    const places: [Place, Place] = [{ block: after.block, offset: after.offset - text.length, inModel: true }, { ...placeOnly(after), inModel: true }]
    Object.assign(word, { saved: text, places, selected: null })
    const asked = splices
    const said = await session.paragraphText(after.block)
    if (asked === splices) for (const place of places) place.shown = said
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
      const asked = splices, [start, end] = word.places, { block, shown } = start
      const text = block < count() ? await session.paragraphText(block) : ''
      if (asked !== splices) continue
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
    const moves = caretMoves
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

  /**
   * The selection to the clipboard. Resolves true once the clipboard holds it, false when that failed, and null when nothing of
   * the text is selected.
   */
  function copySelection(): Promise<boolean | null> {
    const captured = captureSelection()
    return captured ? inCopyEvent(hostWindow, (data) => copyCaptured(captured, startClipboardWriting(hostWindow, data, drawnOf(captured)))) : Promise.resolve(null)
  }

  /** What an input made in its turn acts on, where the one before it left it (its rows may still be drawn again); null: it is not in its turn, or the drawing tells. */
  const rangeInTurn = () => replay.typingNow ? modelRangeFor(caretMoves) : null
  /** The selection as it is now (a virtual one, or the text's): null when nothing is selected. */
  function captureSelection(isCut = false): CapturedSelection | null {
    const left = leftPlaces()      // (one that waited while the user moved on)
    const selected = left ? leftAt.get(movesPressed())?.selected ?? null : virtual
    const inTurn = left ?? rangeInTurn(), places = selected ? null : inTurn ?? placesNow()
    if (!selected && (!places || (isNothing(...places) && !(isCut && isEmptiedAt(places[0]))))) return null
    const drawn = !inTurn && places && places[0].block === places[1].block && !isSelectionOverRows() && !cells.isOver() ? selectedText(hostWindow.getSelection()!.getRangeAt(0)) : undefined
    return { selected, places: places ? [places[0], places[1]] : null, drawn, opens: selected && isWholeDocument(selected) ? undefined : opensOf(selected) }
  }

  /** The text of a captured selection as it is drawn: what a paste elsewhere finds until the service has answered (VS Code writes in the event: nativeEditContext.ts, ensureClipboardGetsEditorData). Of a virtual one nothing, its rows need not be drawn. */
  const drawnOf = ({ selected, drawn }: CapturedSelection): string => selected ? '' : drawn ?? hostWindow.getSelection()?.toString() ?? ''

  /** Copies a captured selection from the service. Queued on the edits at once (synchronously): an edit asked for after it is made after it. */
  function copyCaptured({ selected, places, drawn }: CapturedSelection, writing: ClipboardWriting): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let written = false
      readInTurn(async (asked) => {
        try {
          const range = selected ? await rangeOf(selected) : places
          if (!range) return
          if (range.some((end) => end.isLost)) throw new RefusedAsChanged()
          if (isEmptyRange(...range)) return      // replaced meanwhile (a Tab): nothing to copy, the clipboard stays
          try {
            await (await selectionForClipboard(writing, ...range, asked))()
          } catch (error) {
            // (a part of a paragraph the editor does not model: its letters as they are drawn)
            if (drawn === undefined || !isRefusal(error)) throw error
            await writing.give(drawn, plainLettersHtml(drawn))
          }
          written = true
        } finally { resolve(written) }
      }, { places, selected, isLoose: true }, writing.drop)      // (a copy takes what another view typed inside it too)
    })
  }

  /** Cuts a captured selection, queued as copyCaptured is. Resolves once the clipboard holds it, or it is not made: the selection is then as it was, if the user did nothing since. */
  function cutCaptured(cut: CapturedCut): Promise<void> {
    cut.writing ??= startClipboardWriting(hostWindow)
    try {
      if (cutInPage(cut)) return Promise.resolve()
    } catch (error) {
      cut.writing.drop()
      throw error
    }
    noteCut(cut)
    return new Promise<void>((resolve) => {
      run(async () => {
        let isMade = false, isOldText = false
        try {
          const caret = await cutRange(cut, checkRange, resolve)
          isMade = true
          return caret
        } catch (error) {
          isOldText = error instanceof FastDocViewTextChanged
          const kept = cut.places ?? (cut.selected && await rangeOf(cut.selected).catch(() => null))
          if (kept) editsOver(...kept)
          throw error
        } finally {
          resolve()
          if (!isMade && !isOldText && cut.selected) selectAgain(cut.selected, cut.acts!, cut.presses!)
        }
      }, false, undefined, undefined, undefined, undefined, { over: cut.writing?.drop })
    })
  }

  /**
   * A cut drawn in the frame of its key: over paragraphs as a delete over them is (replaceRangeInPage), in one as typing is; false: not one the page draws. In the document nothing goes before the
   * clipboard holds it (VS Code's order: clipboard.ts registerExecCommandImpl): the one edit reads the text and writes it in its turn, then deletes, and keys typed meanwhile
   * are made after it. Refused by the clipboard or the service: drawn from the file again and told, as every edit the page drew (drawnEditFailed).
   */
  function cutInPage(cut: CapturedCut): boolean {
    const { places, selected, acts } = cut
    // (an end beside a field, or at the document's edge: what is copied there takes reading the file first, copyEnds)
    const isPlainEnd = (place: Place) => {
      const element = blockElement(place.block), text = place.isDocumentEdge || place.isLost ? null : drawnTextKnown(place.block)
      const read = element && text !== null ? readDrawing(element) : null
      return !!read && readsAs(read, typing?.block === place.block ? typing.text : text!) && !read.some((pieces) => pieces.some((piece) => piece.part === 'field'))
    }
    if (selected || !places || acts !== undefined || !places.every(isPlainEnd)) return false
    const [start, end] = places, isInOne = start.block === end.block, opens = opensNow()
    if (isInOne ? cells.isOver() || !isSelectedNow(places) : kindAt(start.block) !== 'paragraph' || kindAt(end.block) !== 'paragraph') return false
    sendTyping()
    const was = drawnTextKnown(start.block)!
    const takeBack = isInOne ? takeBackTyping(was.slice(start.offset, end.offset)) : takeBackDelete(was.slice(start.offset), drawnTextKnown(end.block)!.slice(0, end.offset))
    // (begun at the key, as every copy; not drawn here, the cut in its turn goes on with it)
    const writing = cut.writing!
    const beforeEdit: FastDocViewBeforeEdit = async (action, read) => {
      if (action.action !== 'replace' && action.action !== 'text') throw new RefusedEdit()
      const { block, offset } = action, [endBlock, endOffset] = action.action === 'text' ? [block, offset + action.length] : [action.endBlock, action.endOffset]
      try {
        const { text, html } = await read(block, offset, endBlock, endOffset, { cutOffset: offset, cutEndOffset: endOffset })
        await writing.give(text, html)
      } catch (error) {
        if (opensNow() !== opens) throw error      // (another file: where the text was is not known)
        // Not copied, so not cut: the text back before what was typed since, all of which is made (text is never lost by it). Neither editor has a source for this:
        // LibreOffice deletes all the same (swdtflvr.cxx SwTransferable::Cut; transfer.cxx CopyToClipboard drops the error), VS Code is not told (textAreaEditContextInput.ts onCut).
        takeBack(action)
        throw new FastDocViewDrawnEditTakenBack(error)
      }
    }
    const turn: EditTurn = { beforeEdit, over: writing.drop }
    if (!(isInOne ? cutLineInPage(start, end, turn) : structureInPage('deleteByCut', start, end, undefined, '', turn))) return false
    userActs++
    return true
  }
  /** The DOM selects [start, end) now. */
  const isSelectedNow = ([start, end]: [Place, Place]) => { const now = selectionPlaces(false); return !!now && samePlace(now[0], start) && samePlace(now[1], end) }
  /** A cut inside one paragraph, drawn as a delete of the typing is and sent at once, a step of its own (cursorDeleteOperations.ts DeleteOperations.cut). */
  function cutLineInPage(start: Place, end: Place, turn: EditTurn): boolean {
    const range = hostWindow.getSelection()!.getRangeAt(0), root = blockElement(start.block)
    if (!root || !typeInPage('deleteByCut', '', start, end)) return false
    if (!deleteLookInPage(start, end)) {
      range.deleteContents()
      placeCaret(root, start.offset)
    }
    sendTyping(false, turn)
    return true
  }

  /** A cut asked for now (once: a queued one runs later): followed from here on. */
  function noteCut(cut: CapturedCut): void {
    if (movesPressed() === caretMoves) virtual = null
    if (cut.acts !== undefined) return
    cut.acts = ++userActs
    cut.moves = movesPressed()
    cut.presses = windowPresses
    cut.opens ??= opensOf(cut.selected)
    readFromDrawing(cut)
    waiting.add(cut)
  }

  /** A cut asked for now, made after the keys still waiting: of what is selected now, or, one of them may still move that, of what is in its turn. */
  function cutInTurn(data: DataTransfer | null): void {
    const make = (cut: CapturedCut) => { cutCaptured(cut).catch((error) => console.error('[FastDocView] a cut failed', error)) }
    if (isSelectionToCome()) {
      const writing = startClipboardWriting(hostWindow)
      queue({ type: 'action', data: null, cut: 'inTurn', writing, refusals, action: () => {
        const cut = isLeftLost() ? null : captureSelection(true)
        if (cut) make({ ...cut, writing })
        else writing.drop()
      } })
      return
    }
    const captured = captureSelection(true)
    if (!captured) return
    const cut: CapturedCut = { ...captured, writing: startClipboardWriting(hostWindow, data, drawnOf(captured)) }
    if (!startPending && awaitingCaret === 0 && !replay.pending) return make(cut)
    noteCut(cut)
    queue({ type: 'action', data: null, cut, writing: cut.writing, action: () => make(cut), refusals })
  }

  /** The work of a key over a virtual selection: refused, it is selected again. */
  function keptSelected(selected: VirtualSelection | null, keyWork: () => Promise<Place | null>): () => Promise<Place | null> {
    const acts = userActs, presses = windowPresses
    const work = unlessRefused(keyWork)
    return !selected ? work : async () => {
      try { return await work() } catch (error) {
        if (!(error instanceof FastDocViewTextChanged)) selectAgain(selected, acts, presses)
        throw error
      }
    }
  }

  /** An edit over a virtual selection was not made: selected again, unless something pressed after it waits (caretAfterKept) (the drawn rows alone would be the next key's), unless the user acted since (`acts`) or pressed the mouse anywhere in the window (`presses`: a ribbon field has the focus). */
  function selectAgain(selected: VirtualSelection, acts: number, presses: number): void {
    if (isFollowed()) return
    void nextTick(() => {
      const active = hostWindow.document.activeElement
      if (userActs !== acts || windowPresses !== presses || (active && !host.value?.contains(active) && !givesFocusBack(active))) return
      host.value?.focus({ preventScroll: true })
      selectTarget({ selected, places: null }, null)
    })
  }

  /**
   * One cut: the range checked and its text read (`check`, `read`: refused where the delete would be, nothing is edited), the clipboard
   * written, then the text deleted - VS Code's order (clipboard.ts registerExecCommandImpl). Another window may edit during each wait: the range
   * moves with it (`waiting`), what was checked before a move is checked again, and the delete is made where the range is when its turn
   * comes; a range whose own text changed is not deleted (told). The caret after it, or null: no range.
   */
  async function cutRange(cut: CapturedCut, check: (start: Place, end: Place) => Promise<[Place, Place]>, written: () => void = () => {}): Promise<Place | null> {
    const writing = cut.writing!
    let caret: WaitingRange | null = null
    try {
      if (cut.selected) {
        const range = await rangeOf(cut.selected)
        if (!range) return null
        if (cut.selected.fate?.isReplaced) return range[0]      // replaced meanwhile (a Tab): nothing to cut, the clipboard stays
        // an end that is a place has moved with the blocks while the document's end was read
        const { start, end } = cut.selected
        cut.places = [{ ...(typeof start === 'string' ? range[0] : start) }, { ...(typeof end === 'string' ? range[1] : end) }]
      }
      if (!cut.places) return null
      if (isEmptiedAt(cut.places[0])) { showToast(t('notebooks.nothingLeftToCut')); return caretOf(cut.places[0]) }
      if (isEmptyRange(...cut.places)) return cut.places[0]
      // the file opened again since the key (a read here may be what did it): the numbers are other text's
      const isChanged = () => !!cut.isChanged || isLostRange({ places: cut.places }) || cut.opens !== opensNow()
      let write: (() => Promise<void>) | null = null
      while (!write) {
        const asked = splices
        try {
          const checked = await check(...cut.places)
          const ready = await selectionForClipboard(writing, ...checked, undefined, true)
          if (isChanged()) throw new FastDocViewTextChanged()
          if (asked === splices) [cut.places, write] = [checked, ready]
        } catch (error) {
          if (isChanged()) throw new FastDocViewTextChanged()
          if (asked === splices) throw error      // else asked at a place that had moved
        }
      }
      await write()
      written()
      const [start, end] = cut.places!
      // (in a table the service says whether it is all of it: then the table goes)
      const action: FastDocViewEditAction = start.block === end.block && kindAt(start.block) === 'table'
        ? { action: 'replace', block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), lines: [''], ...sidesOfRange(start, end), ...ofSelected(start, end), isCut: true, ...(start.isCell && { isCell: true }) }
        : replacingAction(start, end, '', { ofSelection: true })
      if (isChanged()) throw new FastDocViewTextChanged()
      caret = { places: [{ ...start }, { ...start }], isLoose: true }
      waiting.add(caret)
      try {
        // (moved till its turn as every edit given is, editHere)
        const cellCaret = caretOverCells(await editHere(action, undefined, { opens: cut.opens, isChanged }))
        if (cellCaret) return cellCaret
      } catch (error) { throw isChanged() ? new FastDocViewTextChanged() : error }
      const [{ block, offset, places }] = caret.places!
      return { block, offset, places }
    } finally {
      writing.drop()
      waiting.delete(cut)
      if (caret) waiting.delete(caret)
    }
  }

  /**
   * [start, end) read from the service, and given to the clipboard when the result is called: its plain text and, as VS Code's copy writes text/html beside
   * text/plain (clipboardUtils.ts ClipboardEventUtils.setTextData), its HTML - Word-like paragraphs, headings, lists and run
   * formatting, built by the service in windows of blocks. Read after the edits queued before, in one call: a cut waits for it.
   * `cut`: refused where deleting the range would be.
   */
  async function selectionForClipboard(writing: ClipboardWriting, from: Place, to: Place, asked?: () => void, cut = false): Promise<() => Promise<void>> {
    const { start, end, sides } = await clipboardEnds(from, to)
    const answer = session.selectionCopy(start.block, start.offset, end.block, end.offset, cut ? { ...sides, ...cutOffsets(from, to) } : sides)
    asked?.()
    const { text, html } = await answer
    return () => writing.give(text, html)
  }

  /**
   * What a drag moves, between the browser's `deleteByDrag` and the `insertFromDrop` right after it, in the same task (Chromium drag_controller.cc DragController::ConcludeEditDrag makes both) and not a moment longer: dropped on another
   * editor (the find box, a note's field), nothing follows here and it stays, whatever is dropped here later. (LibreOffice: only the drop that copied it deletes, swdtflvr.cxx SwTransferable::PrivateDrop; VS Code holds it for one drag, dnd.ts _onEditorMouseDrop.)
   */
  let dragged: [Place, Place] | null = null
  /**
   * Text dropped at `at`, which the drop says, not the caret (VS Code dnd.ts _onEditorMouseDrop, dragAndDropCommand.ts), and then `moved`, where it was dragged from, taken out: what cannot be taken out is
   * not put in, as a cut is refused, and a drop that is refused leaves it where it was (LibreOffice swdtflvr.cxx SwTransferable::PrivateDrop copies first too, and deletes only if that was done).
   */
  function dropText(text: string, at: [Place, Place], moved: [Place, Place] | null): void {
    const opens = opensOf(null), sent = viewSent()
    let end: Place | null = null
    const insert = unlessRefused(async () => {
      if (moved) {
        const taken = await checkRange(...moved), { start, end, sides } = await clipboardEnds(...taken)
        await session.selectionCopy(start.block, start.offset, end.block, end.offset, { ...sides, ...cutOffsets(...taken) })
      }
      return (end = await insertLines(at[0], at[1], text))
    })
    const remove = moved && (async () => {
      if (!end) return null
      const caret: WaitingRange = { places: [{ ...end, inModel: true }, { ...end, inModel: true }], isLoose: true }
      waiting.add(caret)
      try { await replace(moved[0], moved[1], '', { ofSelection: true }) } finally { waiting.delete(caret) }
      return caret.places?.[1] ?? null
    })
    inTurn(() => run(insert, false, { places: at }, opens, sent), false, undefined, { places: at })
    if (moved && remove) inTurn(() => run(remove, false, { places: moved }, opens, sent), false, undefined, { places: moved })
  }

  /**
   * Selected text dragged: inside one row the browser's own move. Over two rows it would take what stands between them out of the document
   * and put it in as text (a page's footer, the lines a page holds hidden), what is not drawn it does not have, and it moves text only: a
   * picture, a note's mark or a field among it would be gone. Something else dragged while text is selected (a picture beside it): Chromium
   * deletes the selected text at the drop. Cells would go as the text between two places, a cell's paragraphs without what is
   * between them, a field or a link as its text alone. None of these drags begins.
   * (LibreOffice moves cells as cells: swdtflvr.cxx SwTransferable::PrivateDrop; not made here.)
   */
  function onDragStart(event: DragEvent): void {
    const selection = hostWindow.getSelection()
    if (virtual) { event.preventDefault(); return }
    if (!selection?.rangeCount || selection.isCollapsed) return
    const range = selection.getRangeAt(0)
    // (a tab is text there)
    const isInOne = () => !!elementOfNode(range.commonAncestorContainer)?.closest(`.${FAST_DOC_VIEW_RANGE_FIELD_CLASS}, a[href]`)
    const hasDrawn = () => isInOne() || [...range.cloneContents().querySelectorAll(`${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}, .${FAST_DOC_VIEW_RANGE_FIELD_CLASS}, a[href]`)].some((part) => !part.matches('.tab'))
    const places = selectionPlaces()
    if (!range.intersectsNode(event.target as Node) || isSelectionOverRows() || isOverCells.value || !places || goesOverTableEdge(...places) || hasDrawn()) event.preventDefault()
  }

  /** What is asked for the clipboard: the ends in the file (copyEnds), and whether they are one cell. */
  async function clipboardEnds(from: Place, to: Place): ReturnType<typeof copyEnds> {
    const ends = await copyEnds(from, to)
    return from.isCell ? { ...ends, sides: { ...ends.sides, isCell: true } } : ends
  }
  const cutOffsets = (start: Place, end: Place) => ({ cutOffset: replacedOffset(start), cutEndOffset: replacedOffset(end) })

  function onCopyOrCut(event: ClipboardEvent, cut: boolean) {
    // behind what waits: of what is selected now, or in its turn where what waits may still move that
    if (isSelectionToCome() || (cut && !replay.typingNow && (awaitingCaret > 0 || replay.pending))) {
      event.preventDefault()
      event.stopPropagation()
      if (cut) { cutInTurn(event.clipboardData); return }
      const writing = startClipboardWriting(hostWindow)
      queue({ type: 'action', data: null, writing, action: () => {
        const captured = isLeftLost() ? null : captureSelection()
        if (captured) copyCaptured(captured, writing).catch((error) => console.error('[FastDocView] copying the selection failed', error))
        else writing.drop()
      } })
      return
    }
    // every copy of the text is the service's (text and HTML, as VS Code's copy handles the event itself): the drawing knows one of a run's two
    // sets of letters. What is no text of the document stays the browser's
    const captured = captureSelection(cut)
    if (!captured && !virtual && !isSelectionOverRows()) return
    event.preventDefault()
    event.stopPropagation()
    if (!captured) return
    const writing = startClipboardWriting(hostWindow, event.clipboardData, drawnOf(captured))
    ;(cut ? cutCaptured({ ...captured, writing }) : copyCaptured(captured, writing)).catch((error) => console.error('[FastDocView] copying the selection failed', error))
  }

  /**
   * A move from a selection whose ends may not be drawn (VS Code cursorMoveOperations.ts): Left / Right end at its start or its end (moveLeft, moveRight), by the direction of the paragraph its
   * caret is in (cursorMoveCommands.ts _moveLeft, _moveRight: getTextDirection of the cursor's line); Up goes from its start and Down from its end (moveUp, moveDown), the others from the caret. Not the
   * browser's move: it goes by what is drawn, on a page also by the paragraphs hidden there.
   */
  function moveFromVirtual({ start, end, isBackward }: VirtualSelection, move: NonNullable<ReturnType<typeof caretMoveOf>>): void {
    const { direction, granularity } = move, isStep = granularity === 'character', moves = caretMoves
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
    awaitingCaret++      // keys typed from the key on wait for the caret at the edge
    selectionRests()
    // `moves`: counted at the key: a move since is the user's caret, not overridden
    try {
      sendTyping()
      if (caretMoves === moves) virtual = null
      // the keys queued before this one first (VS Code: Ctrl+End reads the model, which already holds every key typed):
      // the document's end is read after them, else a key still queued lands after the caret (an Enter split it off)
      await inputs.catch(() => {})
      const readEdge = async (): Promise<[Edge, Place]> => {
        const edge = typeof edgeNow === 'function' ? await edgeNow() : edgeNow
        return [edge, edge === 'documentStart' ? { block: 0, offset: 0 } : edge === 'documentEnd' ? await documentEnd() : { ...placeOnly(edge), isLost: edge.isLost }]
      }
      const [edge, place] = await readEdge().catch((error: unknown) => {
        if (!(error instanceof FastDocViewStaleFetchError)) throw error
        return readEdge()      // an edit landed meanwhile: once more
      })
      if (caretMoves !== moves) {      // the user put the caret elsewhere since: the keys typed before that go here
        leaveAt(moves, [place, place])
        return
      }
      // the model's caret moves there (VS Code: Ctrl+End sets the cursor in the model): keys typed from here go after it
      modelCaret = place
      modelCaretMoves = moves
      if (typeof edge === 'string') options.scrollToIndex(place.block, edge === 'documentEnd' ? 'end' : 'start')
      await placeCaretWhenDrawn(place)
    } finally {
      awaitingCaret--
    }
  }

  /**
   * A paste the clipboard handler built (useFastDocViewClipboard; VS Code clipboardUtils.ts createClipboardPasteEvent ->
   * setHandled, the editor then makes the edit itself): `lines` over the selection (the virtual one too) or at `at`, one
   * edit / one undo step, in its turn after the keys before it. `paragraphs`: a rich paste's runs and styles; `tables`: the same with
   * the tables in it, which is what is pasted (the lines and paragraphs are for a note), or the cells it begins with, where a table is. `read`: what is pasted, asked for in its turn, for a copy still being made (copyUnderWay). `at`: over these places of the text
   * as the edits asked for before it leave it (another option: the undo). Null when nothing was pasted.
   */
  function pasteContent(read: string[] | (() => Promise<FastDocViewPasteBuilt | null>), pastedParagraphs?: FastDocViewPastedParagraph[], at?: [Place, Place], pastedTables?: FastDocViewPastedTables): Promise<FastDocViewPasteMade | null> {
    userActs++
    const asked = refusals, opens = at ? opensOfRow(at[0].block) : opensOf(virtual)
    // a key before it was refused meanwhile: what was selected is not
    const isLost = () => {
      if (asked === refusals) return false
      noteKeyLost(false)
      return true
    }
    return new Promise((resolve) => inTurn(() => {
      if (isLost()) { resolve(null); return }
      const queuedMoves = movesPressed()
      const left = at ? null : leftPlaces()
      const selected = at || left ? null : virtualToTake()
      if (!at && !left) virtual = null
      const places: [Place, Place] | null = at ? null : left ?? (selected ? null : rangeInTurn() ?? placesNow())
      const isBehind = !left && pendingInputs > 0
      run(async () => {
        if (isLost()) { resolve(null); return null }
        // behind an edit (an undo): where that edit left the caret, not what the drawing had selected at the press
        const model = isBehind && !at && !selected ? modelRangeFor(queuedMoves) : null
        let range: [Place, Place] | null = model ?? (selected ? await rangeOf(selected) : at ? [{ ...at[0] }, { ...at[1] }] : places)
        range ??= modelRangeFor(queuedMoves) ?? (lastCaret && [lastCaret, lastCaret])
        if (!range) {
          console.warn('[FastDocView] a paste was dropped: the caret is not in the text')
          resolve(null)
          return null
        }
        try {
          if (typeof read === 'function') follow(...range)
          const built = typeof read === 'function' ? await read() : { lines: read, paragraphs: pastedParagraphs, tables: pastedTables }
          if (!built) { resolve(null); return samePlace(...range) ? range[1] : { ...range[1], from: range[0] } }      // (nothing was put in: what was selected is)
          const { lines, paragraphs, tables } = built
          const over: [Place, Place] = [{ ...range[0] }, { ...range[1] }]
          editsOver(...range)
          if (tables) {
            const cells = range[0].block === range[1].block && kindAt(range[0].block) === 'table' ? tables.cells : undefined
            const { caret, cellsLeftOut } = await pasteTables(range[0], range[1], cells ? { action: 'pasteTable', table: cells() } : { action: 'pasteBlocks', blocks: tables.blocks() })
            resolve(cells ? { over, isOfCells: true, cellsLeftOut } : { over })
            return caret
          }
          const end = await replaceLines(range[0], range[1], lines, paragraphs, { ofSelection: true, isPasted: true })
          resolve({ over })
          return end
        } catch (error) {
          resolve(null)
          throw error
        }
      }, false, { places, selected, isLoose: isBehind }, selected ? opensOf(selected) : opens)
    }))
  }
  /**
   * Tables pasted over [start, end), or cells in the table it is in (LibreOffice fecopy.cxx SwFEShell::Paste): only the service knows where the caret is then, and of cells which are filled,
   * how many had no place, and what is selected again.
   */
  async function pasteTables(start: Place, end: Place, pasted: { action: 'pasteTable'; table: FastDocViewPastedTable } | { action: 'pasteBlocks'; blocks: FastDocViewPastedBlock[] }): Promise<{ caret: Place | null; cellsLeftOut: number }> {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)
    try {
      ;[start, end] = await checkRange(start, end, waited)
      const made = await editHere({ ...pasted, block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end), ...ofSelected(start, end) })
      const caret: Place | null = pasted.action === 'pasteTable' ? caretOverCells(made) : made.caretBlock >= 0 ? { block: made.caretBlock, offset: made.caretOffset ?? 0, inModel: true } : null
      const from = caret && made.selectionStartBlock != null ? { from: { block: made.selectionStartBlock, offset: made.selectionStartOffset ?? 0, inModel: true as const } } : {}
      return { caret: caret && { ...caret, ...from }, cellsLeftOut: made.cellsLeftOut ?? 0 }
    } finally {
      waiting.delete(waited)
    }
  }

  /**
   * Runs a key's action now, or in its turn after the keys still waiting (an undo never overtakes typing queued before it).
   * `isForSelection`: it takes what is selected - not carried out when an edit asked for before it is refused meanwhile. `onTaken`: as FastDocViewReplayedInput's. `at`: its places, moved till then.
   */
  function inTurn(action: () => void, isForSelection = false, onTaken?: () => void, at?: WaitingRange): void {
    // (what a command made in its turn asks for is made in that turn: the keys behind it wait for it)
    if (!replay.typingNow && (awaitingCaret > 0 || replay.pending)) queue({ type: 'action', data: null, action, onTaken, ...(isForSelection ? { refusals, isRepeat: isKeyRepeat } : {}) }, at)
    else action()
  }

  /** What a command acts on is not told by the drawing yet: a move, a landing or an edit that leaves the caret elsewhere is before it. (Not one from before the user put the caret or the selection where it is.) */
  const isSelectionToCome = () => {
    noteUntoldMove()
    const isSince = ({ moves }: { moves?: number }) => moves === caretMoves
    return !replay.typingNow && (startPending || !!landingPlace() || replay.some(isSince) || [...movingInputs].some(isSince))
  }
  /** The user has moved on since it was pressed, and where it was pressed is not known (a line's move with Shift behind an edit, before a click): not made, and told. */
  function isLeftLost(): boolean {
    if (leftPlaces()?.some(({ isLost }) => isLost === true) !== true) return false
    noteKeyLost(false)
    return true
  }
  /**
   * A command on what is selected, in its turn after the inputs that may move the selection: it reads the selection, and how it looks, then. Nothing of the kind waits: now, in the key
   * (formats do not: a second one goes over the same letters). VS Code runs a command on the model's cursor, moved by the command before it (cursor.ts _executeEditOperation: getSelections, then _interpretCommandResult: setSelections, in the key).
   * An edit before it was refused, the text having changed meanwhile: not made, and told. No app read has the case (VS Code runs the command in its key, LibreOffice at once): our own choice, as
   * for a cut and for letters typed there - what is selected then is not what was meant.
   */
  function commandInTurn(command: () => void): void {
    if (isSelectionToCome()) queue({ type: 'action', data: null, action: () => { if (!isLeftLost()) command() }, refusals, isRepeat: isKeyRepeat })
    else command()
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

  /** The direction of `node`'s own paragraph (its dir: the text root around it has the section's), as the browser moves the caret in it. */
  function isRtlAt(root: Element, node: Node): boolean {
    const paragraph = elementOfNode(node)?.closest(PARAGRAPH_SELECTOR)
    return hostWindow.getComputedStyle(paragraph && root.contains(paragraph) ? paragraph : root).direction === 'rtl'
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
  function moveInTurn(move: NonNullable<ReturnType<typeof caretMoveOf>>, movesBefore: number): void {
    const left = leftPlaces(movesBefore)
    if (left) {      // the user has moved the caret since: only the keys after this move go by it
      const isBackward = leftAt.get(movesBefore)!.isBackward, caret = left[isBackward ? 0 : 1], from = left[isBackward ? 1 : 0]
      run(async () => {
        const { block } = caret
        for (const beside of [block - 1, block, block + 1])
          if (beside >= 0 && beside < count() && isTextKind(kindAt(beside)) && textKnownHere(beside) === undefined) await textOfCaretBlock(beside)
        if (move.alter === 'extend') {      // (the selection's start stays: cursorCommon.ts SingleCursorState.move)
          const to = caret.isLost || from.isLost ? null : modelMove({ ...move, alter: 'move' }, [caret, caret], caret)
          // (over a table's cells, or out of its table, the keys select cells: not told by the text alone)
          const isPlain = !!to && [from, caret, to].every(({ block }) => kindAt(block) !== 'table' || block === from.block)
            && (kindAt(from.block) !== 'table' || !crossesCellParagraph((textKnownHere(from.block) ?? CELL_MARK).slice(Math.min(from.offset, to.offset), Math.max(from.offset, to.offset))))
          leaveAt(movesBefore, isPlain ? inOrder(from, to!) : null, isPlain && isBefore(to!, from))
          return null
        }
        const place = caret.isLost ? null : modelMove(move, left, caret)
        leaveAt(movesBefore, place && [place, place])
        return null
      }, true, { places: left, isLoose: true })
      return
    }
    const from = modelCaretFor(movesBefore), range = modelRangeFor(movesBefore)
    const setModel = (place: Place) => {
      modelCaret = place
      modelCaretMoves = movesBefore
      virtual = null
      selectionMade.value = null
      // a word begun behind the move, before it was made: it goes here
      const at = compositionStart?.behind === movesBefore && !isSavedWord(compositionStart) ? modelRangeFor(movesBefore) : null
      if (at) Object.assign(compositionStart!, { places: [{ ...at[0] }, { ...at[1] }], selected: null })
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
    const atModel = move.alter === 'extend' && isSelection ? !virtual && isShownAsMade && (isShown(range) || isShown(selectionMade.value)) : !!from && isShown([from, from])
    const anchor = move.alter === 'extend' && isSelection && !atModel ? placeOnly(modelSelectionFor(movesBefore)!.from) : null
    // up from a selection: from its start (cursorMoveOperations.ts moveUp)
    const origin = move.alter === 'move' && isSelection && move.granularity === 'line' && move.direction === 'backward' ? range[0] : from
    const domMove = () => {
      const selection = hostWindow.getSelection()
      const extend = move.alter === 'extend' && !anchor, down = move.direction === 'forward', locked = lockedAtCaret()
      const line = move.granularity === 'line' && (move.times === 1 ? lineMoveHere(down, extend) : pageMoveHere(down, extend, move.times) && (awaitingCaret > 0 ? 'waiting' : 'moved'))
      if (line === 'waiting') { virtual = null; return }      // the model's caret is set where it lands
      const isStep = (move.direction === 'left' || move.direction === 'right')
        && (move.granularity === 'character' ? caretStepHere(move.direction, extend) : move.granularity === 'word' && wordMoveHere(move.direction, extend))
        || (extend && move.granularity === 'lineboundary' && !!cellMoveHere(move.direction === 'forward' ? 'textEnd' : 'textStart'))
      if (!line && !isStep)
        if (move.granularity === 'lineboundary' && locked) moveToLineEnd(selection!, locked, down, extend)
        else for (let i = 0; i < move.times; i++) selection?.modify(anchor ? 'move' : move.alter, move.direction, move.granularity)
      caretOutOfLabel()
      let places = selectionPlaces()
      if (!places) { selectionIsDrawn(); virtual = null; return }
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
      else { selectionIsDrawn(); virtual = null }   // a selection made: the DOM's, as a user's own selection
      editTrail('move in turn, drawn rows', () => ({ from, to: places }))
    }
    moveOverDrawnRows({
      from: origin, atModel, domMove, setModel, caretSoon,
      placeAt: (place) => placeCaretWhenDrawn(place),
      isMoved: () => caretMoves !== movesBefore,
      gaveUp: () => console.warn('[FastDocView] a queued move was not made: the caret\'s row was not drawn', { from, move }),
    }).catch((error: unknown) => console.error('[FastDocView] a queued move failed', { from, error }))
  }

  /** The key puts text in or takes some out where the caret is (an IME's key: 'Process'). */
  function wouldEdit(event: KeyboardEvent): boolean {
    const control = event.ctrlKey || event.metaKey
    if (['Enter', 'Backspace', 'Delete', 'Process', 'Dead'].includes(event.key)) return true
    if (event.key === 'Insert') return event.shiftKey && !control      // (a paste)
    if (event.key === 'Tab') return !control && !event.altKey
    if (event.getModifierState('AltGraph')) return event.key.length === 1
    return control ? !event.altKey && event.code === 'KeyV' : !event.altKey && event.key.length === 1
  }

  /** A Tab that waited while the user moved the caret on: made where it was pressed; over paragraphs or in a table (their selection would move the user's caret) refused and told. */
  function tabAt(places: [Place, Place], back: boolean): void {
    run(async () => {
      const [start, end] = places
      if (start.block !== end.block || kindAt(start.block) === 'table') throw new RefusedEdit()
      if (samePlace(start, end) && isAtStart(start) && await whereItIs(start, isListItem)) {
        await editHere({ action: 'paragraph', block: start.block, offset: 0, endBlock: start.block, endOffset: 0, indentSteps: back ? -1 : 1 })
        return start
      }
      return replace(start, end, '\t', { ofSelection: true })
    }, false, { places })
  }

  function onKeyDown(event: KeyboardEvent) {
    // any key but a modifier ends a drag: it takes what was dragged till then (editorDom.ts GlobalEditorPointerMoveMonitor.startMonitoring)
    if (!MODIFIER_KEYS.has(event.key)) endDrag()
    isKeyRepeat = event.repeat
    isPlainEnter = isEnterAlone(event)
    keyLetter = event.isComposing || event.keyCode === 229 ? null : event.key
    if (!event.repeat) isHeldOff = false
    else if (isHeldOff) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // (not left to the browser: with the focus here and nothing selected Chromium types at the start of the document)
    if (isCaretGone && wouldEdit(event) && hostWindow.document.activeElement === host.value) {
      event.preventDefault()
      showToast(t('notebooks.changedMeanwhile'), { variant: 'error', duration: 6000 })      // (as every refusal: another message does not hold it up)
      return
    }
    if (event.key === 'Enter' && !event.shiftKey) caretOffSectionBreak()
    caretOutOfLabel(!NAVIGATION_KEYS.has(event.key))      // (a key may come before the last move's selectionchange ran)
    if (!NAVIGATION_KEYS.has(event.key)) caretOffMarkup()      // (so too)
    // the keys that move the caret or the selection, or edit without a beforeinput (typing counts in onBeforeInput): Ctrl+S,
    // Ctrl+C, Escape or a modifier alone leave a selection waiting to be put back after a format
    if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab'
        || ((event.ctrlKey || event.metaKey) && ['KeyA', 'KeyZ', 'KeyY'].includes(event.code))) userActs++
    noteUntoldMove()
    const movesBefore = caretMoves
    // input still pending: the drawing is behind the model - the move waits its turn and starts from the model's caret
    const move = NAVIGATION_KEYS.has(event.key) && (startPending || pendingInputs > 0 || replay.pending || awaitingCaret > 0) ? caretMoveOf(event) : null
    if (move) {
      event.preventDefault()
      event.stopPropagation()
      editTrail('move in turn', () => ({ key: event.key, pendingInputs, awaitingCaret, replay: replay.pending }))
      queue({ type: 'action', data: null, action: () => moveInTurn(move, movesBefore) })
      return
    }
    if (NAVIGATION_KEYS.has(event.key)) userMovedCaret()      // the user moves the caret: the drawing's is the caret
    const control = event.ctrlKey || event.metaKey
    const fromVirtual = virtual && !event.shiftKey && !event.altKey ? caretMoveOf(event) : null
    if (fromVirtual) {
      event.preventDefault()
      event.stopPropagation()
      moveFromVirtual(virtual!, fromVirtual)
      return
    }
    if (virtual && NAVIGATION_KEYS.has(event.key) && !(control && event.shiftKey && (event.key === 'Home' || event.key === 'End'))) virtual = null
    // by the key's place, not its letter: a Hebrew layout types other letters on these keys
    if (control && !event.altKey && (event.code === 'KeyZ' || event.code === 'KeyY')) {
      event.preventDefault()
      event.stopPropagation()
      const redo = event.code === 'KeyY' || event.shiftKey, sent = viewSent()
      const word = redo ? null : takeComposed()
      inTurn(() => undoOrRedo(redo, 1, sent, word))
    } else if (control && !event.altKey && event.code === 'KeyS') {
      event.preventDefault()
      event.stopPropagation()
      inTurn(() => {
        sendTyping()
        // (a letter still on its way to the edits, its paragraph's text asked for first: the save holds it too. VS Code: the model has a letter in its key)
        void session.save(pendingInputs > 0 ? editsDone : undefined).catch((error) => console.error('[FastDocView] save failed', error))
      })
    } else if (control && !event.altKey && !event.shiftKey && event.code === 'KeyA') {
      event.preventDefault()
      event.stopPropagation()
      selectionActs++
      userMovedCaret()
      const moves = caretMoves
      inTurn(() => { if (caretMoves === moves) selectAll(); else leaveAt(moves, null).selected = { start: 'documentStart', end: 'documentEnd', shown: null } })      // (the user has moved the caret since)
    } else if (event.key === 'Tab' && !control && !event.altKey) {
      event.preventDefault()
      const back = event.shiftKey
      const acts = userActs, sent = viewSent()      // this key's own counts, also when its turn comes later
      inTurn(() => {
        const left = leftPlaces()
        if (left) { tabAt(left, back); return }
        const again = levelTabs?.acts === acts - 1 ? levelTabs.tabs : null
        const target = again?.target ?? captureSelection()
        const tabs: LevelTabs | null = again ?? (target && { target, range: null, isOver: false })
        levelTabs = tabs && { tabs, acts }
        const queuedMoves = caretMoves
        run(async () => {
          const selected = tabs && !tabs.isOver ? tabs.target.selected : null
          const model = selected || tabs?.range ? null : modelRangeFor(queuedMoves)
          if (model?.[0].isLost) throw new RefusedAsChanged()
          const places = model ?? tabs?.range ?? (selected ? await rangeOf(selected) : commandRangeOf(await rangeOf(null)))
          if (!places) return null
          const reachesItems = places[0].block !== places[1].block || (isAtStart(places[0]) && places[1].offset > 0 && kindAt(places[0].block) !== 'table')
          if (tabs && !tabs.isOver && reachesItems) {
            tabs.range = [places[0], places[1]]
            if (await changeListLevels(tabs.target, tabs.range, back ? -1 : 1, acts, sent)) return null
          }
          // the selection is replaced (while its items change level a virtual one stays: a key typed meanwhile replaces all of it)
          if (tabs) {
            tabs.isOver = true
            tabs.range = null
            if (levelTabs?.acts === acts) levelTabs = null
          }
          if (selected) {
            if (selected.fate) selected.fate.isReplaced = true
            if (virtual?.fate === selected.fate) virtual = null
          }
          if (places[0].block === places[1].block && kindAt(places[0].block) === 'table') return stepCell(places, back, !!model)
          // at a list item's start: the item's level (LibreOffice edtwin.cxx KEY_TAB -> NumDown / NumUp), not a tab
          if (samePlace(places[0], places[1]) && isAtStart(places[0]) && await whereItIs(places[0], isListItem)) {
            await editHere({ action: 'paragraph', block: places[0].block, offset: 0, endBlock: places[0].block, endOffset: 0, indentSteps: back ? -1 : 1 })
            return places[0]
          }
          return replace(places[0], places[1], '\t', { ofSelection: true })
        }, false, { places: tabs?.range ?? tabs?.target.places ?? null, selected: tabs?.target.selected, isLoose: true }, tabs && !tabs.isOver ? tabs.target.opens ?? opensNow() : opensOf(null))
      }, true)
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !control && !event.altKey && !compositionStart
               && lineMoveHere(event.key === 'ArrowDown', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !control && !event.altKey && !compositionStart && !virtual
               && caretStepHere(event.key === 'ArrowRight' ? 'right' : 'left', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'Home' || event.key === 'End') && control) {
      event.preventDefault()
      event.stopPropagation()
      const toEnd = event.key === 'End', moves = caretMoves
      // in turn after the queued inputs too (the anchor is the caret they leave in the model)
      if (event.shiftKey) {
        if (startPending || pendingInputs > 0 || awaitingCaret > 0 || replay.pending) queue({ type: 'action', data: null, action: () => {
          if (caretMoves === moves) { extendToDocumentEdge(toEnd, movesBefore); return }
          const anchor = anchorLeftAt(movesBefore), left = leaveAt(moves, null)
          if (anchor) left.selected = { start: toEnd ? anchor : 'documentStart', end: toEnd ? 'documentEnd' : anchor, shown: null, isBackward: !toEnd }
        } })
        else extendToDocumentEdge(toEnd, movesBefore)
      }
      else inTurn(() => caretToEdge(toEnd ? 'documentEnd' : 'documentStart', moves))
    } else if (control && !event.altKey && !virtual && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')
               && wordMoveHere(event.code === 'ArrowRight' ? 'right' : 'left', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'PageUp' || event.key === 'PageDown') && !control && !event.altKey && !virtual
               && pageMoveHere(event.key === 'PageDown', event.shiftKey, caretMoveOf(event)!.times)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'Home' || event.key === 'End') && event.shiftKey && !control && !event.altKey && !compositionStart
               && cellMoveHere(event.key === 'End' ? 'textEnd' : 'textStart')) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'End' || event.key === 'Home') && !control && !event.altKey && !compositionStart && !virtual && ((event.key === 'End' && caretRoot()?.matches('.paged-block')) || lockedAtCaret())) {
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

  /** The drawn caret's paragraph when a box or the like stands in it, where the browser's Home and End go wrong (moveToLineEnd). */
  function lockedAtCaret(): Element | null {
    const root = caretRoot()
    return root && paragraphWithLocked(root, hostWindow.getSelection()!.focusNode!)
  }
  /** The text root of the block the drawn caret (a selection's moving end) is in. */
  function caretRoot(): HTMLElement | null {
    const node = hostWindow.getSelection()?.focusNode
    const row = node && host.value?.contains(node) ? elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW) : null
    const root = row && rowTextRoot(row)
    return root?.contains(node!) ? root : null
  }
  /** Whether a page or column break, or a field, is right beside the drawn caret (no walk over the block's text). */
  function isDrawnCharacterAtCaret(forward: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    return !!root && drawnCharacterBeside(root, selection!.focusNode!, selection!.focusOffset, forward)
  }

  /** A character step the browser gets wrong, made as the model's (VS Code cursorMoveOperations.ts). False: the browser's move. */
  const caretStepHere = (direction: 'left' | 'right', extend: boolean) => (extend && (!!cellMoveHere(direction) || stepToTable(direction))) || edgeStepHere(direction, extend) || drawnCharacterStepHere(direction, extend)

  /** A selection from outside a table stepping into it: the browser stops beside the table first, at a place that is none of the text. (Then over it: putBeyondTables.) */
  function stepToTable(direction: 'left' | 'right'): boolean {
    const selection = hostWindow.getSelection(), root = caretRoot()
    if (!root || !selection?.focusNode || root.querySelector('td')) return false
    const forward = (direction === 'right') !== isRtlAt(root, selection.focusNode), block = rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!)
    const beside = forward ? nextParagraph(block) : previousParagraph(block)
    if (beside < 0 || kindDrawn(beside) !== 'table' || domOffset(root, selection.focusNode, selection.focusOffset) !== (forward ? domText(root).length : 0)) return false
    return stepBeside(block, forward, true)
  }

  /** Puts the caret at `offset` of `root`; `extend`: the selection's moving end alone. */
  function placeCaretFrom(root: HTMLElement, { offset, places }: Place, extend: boolean): void {
    const selection = hostWindow.getSelection()!
    const [anchorNode, anchorOffset] = [selection.anchorNode, selection.anchorOffset]
    placeCaret(root, offset, places)
    if (extend && anchorNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, selection.focusNode!, selection.focusOffset)
  }

  /** A break alone in its paragraph: the place after it has no line on a page, a step goes over it. */
  const isBreakAlone = (block: Element) => block.classList.contains('paged-break-only')
  /**
   * Left / Right in the Pages view where the text goes on in another block or on another page: a page holds the blocks after
   * its end too, hidden, and the browser's caret goes from the page's first line into those, the end of a later paragraph.
   */
  function edgeStepHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    const node = selection?.focusNode
    if (!selection || !node || !root?.matches('.paged-block') || (!extend && !selection.isCollapsed)) return false
    const forward = (direction === 'right') !== isRtlAt(root, node)
    if (node.nodeType === Node.TEXT_NODE && (forward ? selection.focusOffset < (node as Text).data.length : selection.focusOffset > 0)) return false
    const block = rowBlock(root)
    if (kindDrawn(block) === 'other') return false
    const offset = domOffset(root, node, selection.focusOffset), text = domText(root)
    // (over a picture or the like at the paragraph's end or start first)
    if (placeOverThing(root, node, selection.focusOffset, forward)) return false
    if (forward ? offset < text.length && !isBreakAlone(root) : offset > 0) {
      // over a cell's edge to a row another page shows
      const to = { block, offset: offset + (forward ? 1 : -1) }
      if (!crossesCellParagraph(text.charAt(Math.min(offset, to.offset))) || shownRoot(to, root) === root) return false
      return stepTo(() => to, extend)
    }
    return stepBeside(block, forward, extend)
  }
  /** The caret into the text before or after `block`: its end or start. False: there is none. */
  function stepBeside(block: number, forward: boolean, extend: boolean): boolean {
    let beside = forward ? nextParagraph(block) : previousParagraph(block)
    if (beside === block || beside < 0) return false
    return stepTo(() => {
      if (kindDrawn(beside) === 'other') beside = forward ? nextParagraph(beside) : previousParagraph(beside)
      const drawn = beside < 0 ? null : blockElement(beside)
      return drawn && (forward || isBreakAlone(drawn) ? { block: beside, offset: 0 } : endOfDrawn(beside, drawn))
    }, extend)
  }
  /** The caret (`extend`: the selection's moving end) to `place`, now or once its line is drawn. */
  function stepTo(place: () => Place | null, extend: boolean): true {
    const from = caretRoot()
    const land = () => {
      const wanted = place()
      // (after a break alone in its paragraph no page has a line)
      const to = wanted && blockElement(wanted.block)?.classList.contains('paged-break-only') ? { block: wanted.block, offset: 0 } : wanted
      const root = to && shownRoot(to, from?.isConnected ? from : null)
      if (!to || !root) return null
      placeCaretFrom(root, to, extend)
      // always: the caret may have been scrolled away since the last key (VS Code reveals after every move: wordOperations.ts
      // MoveWordCommand.runEditorCommand revealPosition, coreCommands.ts CursorMoveImpl revealAllCursors)
      revealCaretLine()
      return to
    }
    landWhenDrawn(land, (frame) => { const to = place(); if (frame === 0 && to) bringIn(to.block, to.offset) }, extend)
    return true
  }

  /**
   * Left / Right over a page or column break, a field, a picture or the like: one character of the text (LibreOffice's CH_TXTATR; VS Code cursorMoveOperations.ts leftPosition /
   * rightPosition), where the browser's caret first stops at a second place with the same offset. False: the browser's move.
   */
  function drawnCharacterStepHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    if (!selection?.focusNode || !root || (!extend && !selection.isCollapsed)) return false
    const forward = (direction === 'right') !== isRtlAt(root, selection.focusNode)
    const block = rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!), over = placeOverThing(root, selection.focusNode, selection.focusOffset, forward)
    if (over) return stepTo(() => ({ block, ...over }), extend)
    const beyond = placeOverUndrawn(root, selection.focusNode, selection.focusOffset, forward)
    if (beyond) selection.setBaseAndExtent(extend ? selection.anchorNode! : beyond.node, extend ? selection.anchorOffset : beyond.offset, beyond.node, beyond.offset)
    if (!isDrawnCharacterAtCaret(forward)) return false
    const offset = stepOverBreak(root, domOffset(root, selection.focusNode, selection.focusOffset), forward)
    // (only hidden breaks to the paragraph's edge: on into the text beside)
    if (offset === null) return stepBeside(block, forward, extend) || stepTo(() => forward ? endOfDrawn(block, root) : { block, offset: 0 }, extend)
    return stepTo(() => ({ block, offset }), extend)
  }

  /**
   * A word move now (nothing queued) from the drawn caret or the selection's moving end (VS Code wordOperations.ts
   * MoveWordCommand: from the position, also with something selected; `extend` moves the position alone). Its own word ends on every platform (the browser's Ctrl+Right goes over the space on
   * Windows: Chromium's editing_behavior.h ShouldSkipSpaceWhenMovingRight). False when the browser's move is kept.
   */
  function wordMoveHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    const at = root && placeOf(selection!.focusNode!, selection!.focusOffset)
    if (!at) return false
    // the drawn caret's text is the model's here (typing drawn and buffered included)
    // (a paragraph not read yet: as it is drawn)
    const drawnText = (block: number) => { const drawn = kindDrawn(block) === 'paragraph' ? blockElement(block) : null; return drawn ? domText(drawn) : undefined }
    const textOf = (block: number) => typing?.block === block ? typing.text : textKnownHere(block) ?? drawnText(block)
    const forward = (direction === 'right') !== isRtlAt(root, selection!.focusNode!)
    if (extend && cellMoveHere(forward ? 'wordRight' : 'wordLeft')) return true
    const from = forward && root.classList.contains('paged-break-only') ? { block: at.block, offset: domText(root).length } : at
    const place = wordStep(from, forward, textOf)
    // the text beside not known here: never the browser's move over a page's edge (edgeStepHere)
    if (!place) return edgeStepHere(direction, extend)
    if (!blockElement(place.block) && !options.copyShowing) return false
    editTrail('word move', () => ({ from, to: place }))
    if (!extend) isUsersSelection = false      // (put by the text)
    return stepTo(() => place, extend)      // at once (VS Code: setCursorStates, then reveal)
  }

  // Listened on the scroller's own element, before its viewport (capture): Home / End stay the caret's.
  const listenOn = () => host.value?.parentElement ?? null
  useEventListener(listenOn, 'keydown', onKeyDown, { capture: true })
  // a left click selects anew; a right click (the context menu) keeps the selection
  useEventListener(hostWindow.document, 'mousedown', () => { windowPresses++; isHeldOff = isKeyRepeat = false }, { capture: true })
  useEventListener(host, 'mousedown', (event: MouseEvent) => { userActs++; clicks = event.detail; if (event.button === 0) { virtual = null; isParagraphClicked = event.detail >= 3 } })
  useEventListener(host, 'dblclick', (event: MouseEvent) => { if (selectClickedField(event, hostWindow.getSelection())) userActs++ })
  useEventListener(listenOn, 'keydown', (event: KeyboardEvent) => { if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab') isParagraphClicked = false }, { capture: true })
  // VS Code sets the cursor from the mouse explicitly: a click or touch puts the caret where it lands, queued keys follow it
  useEventListener(host, 'pointerdown', ({ pointerId: id, isPrimary, buttons }: PointerEvent) => {
    selectionActs++
    userMovedCaret()
    if (dragPointer && dragPointer.id !== id && !isPrimary) return      // (a second finger)
    dragPointer = { id, buttons }
    movesAtPress = dragMoves
    toldSelection = null      // (a press where the caret stands already is told by nothing else: readUntoldSelection)
    movesAtLanding = null
    selectedAtPress = selectionPlaces(false)
  })
  // A drag ends as VS Code's (globalPointerMoveMonitor.ts startMonitoring): its pointer is up, or moves with other buttons (it went up where nothing told of it). And at a key, onKeyDown.
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], (event: PointerEvent) => { if (event.pointerId === dragPointer?.id) endDrag() }, { capture: true })
  useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
    if (event.pointerId !== dragPointer?.id) return
    if (event.buttons !== dragPointer.buttons) endDrag()
    else if (event.pointerType !== 'touch' && event.buttons & 1) dragMoves++      // (a finger scrolls, another button selects nothing)
  }, { capture: true, passive: true })
  function endDrag(): void {
    if (!dragPointer) return
    // where it ended: its selectionchange comes after this
    const drawn = selectionPlaces(false)
    if (drawn && !(selectedAtPress && sameRange(drawn, selectedAtPress))) usersSelection()
    dragPointer = null
  }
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
  const noEditsWait = () => !startPending && awaitingCaret === 0 && !replay.pending && pendingInputs === 0
  const inputIdle = () => noEditsWait() && pendingReads === 0
  function flush(): Promise<void> {
    // a hidden window draws no frames: the caret waits give up (a visible one lands them as usual)
    if (hostWindow.document.visibilityState === 'hidden') stopFrameWaits(false)
    const word = compositionStart?.composed === undefined ? null : compositionStart
    const isBehindKeys = replay.pending      // (the keys pressed before it go first)
    if (word && !isBehindKeys) putComposed(word, word.composed!)
    sendTyping()
    const noteSent = options.beforeFlush?.()
    // the edits still running, not their carets (a caret waits for frames, which stop in a hidden or closing window)
    flushWaitingKeys(isBehindKeys ? word : null)
    return Promise.all([editsDone, noteSent?.then(() => editsDone)]).then(() => undefined)
  }

  /**
   * Keys still waiting for their caret when the page closes: typed at the caret's last place as edits (text, Enter,
   * Backspace within the text typed here); anything else is dropped with a warning. `composing`: the word composed behind them, as far as it is.
   */
  function flushWaitingKeys(composing: ModelComposition | null): void {
    const keys = replay.takeAll()
    if (composing) {
      composing.isPut = true
      keys.push({ type: 'insertText', data: composing.composed!, word: composing, onTaken: holdWord(composing), moves: composing.behind })
    }
    if (keys.length === 0) return
    // (a cut is made at the close as well: closingCut)
    for (const input of keys) if (input.cut) queuedWritings.delete(input.writing!); else if (!input.word) letInputGo(input)
    // the keys pressed with one count of the user's caret moves go where the caret was then: one input like any other for each count, after
    // those given before it, before those given after it; the places of the later ones move with what the earlier ones do (onSpliced)
    const batches: { moves: number; keys: FastDocViewReplayedInput[] }[] = []
    for (const key of keys) {
      const moves = key.moves ?? caretMoves, last = batches.at(-1)
      if (last?.moves === moves) last.keys.push(key)
      else batches.push({ moves, keys: [key] })
    }
    closingInputs += batches.length
    letCaretsGo()
    caretsLetGo = new Promise((resolve) => { letCaretsGo = resolve })
    let lost = 0
    batches.forEach(({ moves, keys }, index) => {
      const isLast = index === batches.length - 1
      const asked: [Place, Place] | null = leftPlaces(moves) ?? selectedNow() ?? (lastCaret && [{ ...lastCaret }, { ...lastCaret }])
      run(async () => {
        closingInputs--
        const isLost = (input: FastDocViewReplayedInput) => input.refusals !== undefined && input.refusals !== refusals
        for (const input of keys) if (isLost(input)) {
          if (input.cut || input.word) letInputGo(input)
        }
        const places = modelRangeFor(moves) ?? asked
        const typed = await typeClosingKeys(keys.filter((input) => !isLost(input)), places, keys.filter((input) => isLost(input) && !(input.isRepeat && input.type !== 'insertText')).length)
        lost += typed.lost
        if (isLast && lost) tellKeysDropped(lost)      // one total
        const at = typed.caret
        if (!composing || !isLast) return at && { ...at, inModel: true }
        if (at && caretMoves === moves) lastCaret = { ...placeOnly(at), inModel: true }
        return null      // the caret is the IME's
      }, true, { places: asked, isLoose: true, keepsDropped: true }, undefined, undefined, moves, { over: () => { for (const { writing } of keys) writing?.drop() } })
    })
  }

  /** Where the keys left at close go: the caret's last place in the file's text. Null: its paragraph shows a field the drawing counts otherwise, where typing is refused (checkEditable). */
  function closingCaret(at = lastCaret): Place | null {
    const element = at && !at.inModel ? blockElement(at.block) : null
    if (!at || !element) return at
    const drawn = readDrawing(element)
    if (!drawn.some((pieces) => pieces.some((piece) => piece.part === 'field'))) return at
    const known = session.knownText(at.block)
    return known !== undefined && readsAs(drawn, known) ? at : null
  }

  /** Keys (and cuts) that were not carried out: told, not only logged. */
  function tellKeysDropped(count: number): void {
    showToast(t('notebooks.keysDropped', { count }), { variant: 'error', duration: 6000 })
  }

  /**
   * Types keys left at close, in order, from `places`, a selection there replaced by the first (null: not known, they are dropped). A cut reads its range (documentEnd: a couple
   * of blocks) and writes the clipboard first: the keys after it are typed once that is done, so none overtakes it. A composed word the same.
   * Resolves once their edits are made, as every input does (told before that, the caret would go through them again: onSpliced); the edits a
   * close queues after it wait for these in the owner's queue anyway. Where they all left the caret (null: none was made), and how many were not made.
   */
  async function typeClosingKeys(keys: FastDocViewReplayedInput[], places: readonly [Place, Place] | null, dropped: number): Promise<{ caret: Place | null; lost: number }> {
    const sent: Promise<unknown>[] = []
    const ends = places && !places[0].isLost && !places[1].isLost ? places.map((place) => closingCaret(place)) : [null, null]
    let at = ends[0] ? ends[1]! : null, hasTyped = false
    let over = ends[0] && at && !samePlace(ends[0], at) ? ends[0] : null, isEmptied = !!places && isEmptiedAt(places[0])
    // the caret is told from where the first of them went in, which another view's edits move till they are made
    let base = (over ?? at) && { was: placeOnly((over ?? at)!), now: follow({ ...(over ?? at)! })[0] }
    const isMade = async () => {
      await Promise.all(sent)
      if (!at || !base) return
      const { was, now } = base
      at = { ...at, block: at.block + now.block - was.block, offset: at.block === was.block ? at.offset + now.offset - was.offset : at.offset, ...(now.isLost && { isLost: now.isLost }) }
    }
    const goesOnFrom = (place: Place | null) => { at = place; base = place && { was: placeOnly(place), now: follow({ ...place })[0] } }
    for (const input of keys) {
      const from = over, isNothingLeft = isEmptied
      over = null
      isEmptied = false
      if (input.cut && input.cut !== 'inTurn') {
        // not made (refused, its text changed, the clipboard or the service failed): the text is still there, and no key is typed before it
        goesOnFrom(await closingCut(input.cut))
        hasTyped = !!at
        if (!at) dropped++
        continue
      }
      if (input.word) {
        await isMade()
        const [before] = at ? follow({ ...at }) : [null]
        try {
          const after = await putWord(input.word, input.data ?? '', !!input.action, hasTyped ? before : null, closingReplace(input))
          goesOnFrom(after ?? before)
          hasTyped ||= !!after
        } catch (error) {
          console.warn('[FastDocView] a word composed while closing was not put in', { length: input.data?.length, error })
          goesOnFrom(before)
          dropped++
        } finally { input.onTaken?.() }
        continue
      }
      if (!at) { dropped++; continue }
      if (input.cut) {
        if (!from) continue      // nothing is selected in its turn
        await isMade()
        goesOnFrom(await closingCut({ selected: null, places: [{ ...from }, at], writing: input.writing }))
        hasTyped ||= !!at
        if (!at) dropped++
        continue
      }
      const place: Place = at
      if (isNothingLeft && input.type.startsWith('delete')) continue      // what was selected is gone already
      if (from) {
        const lines = input.type === 'insertText' || input.type === 'insertReplacementText' ? input.data ? [input.data] : null
          : input.type === 'insertParagraph' ? ['', ''] : input.type.startsWith('delete') ? [''] : null
        if (!lines) { dropped++; continue }
        hasTyped = true
        const made = sendClosing({ action: 'replace', block: from.block, offset: from.offset, endBlock: place.block, endOffset: place.offset, ...sidesOfRange(from, place), lines, ...ofSelected(from, place) }, input.type)
        sent.push(made)
        if (from.block === place.block && kindAt(from.block) === 'table') {      // over cells the service says where the caret is
          const after = await made, cellCaret = caretOverCells(after)
          if (!after || cellCaret) { goesOnFrom(cellCaret); continue }
        }
        at = lines.length === 1 ? { block: from.block, offset: from.offset + lines[0]!.length, places: lines[0] ? undefined : from.places }
          : kindAt(from.block) === 'table' ? { block: from.block, offset: from.offset + 1, places: 0 } : { block: from.block + 1, offset: 0, places: 0 }
        continue
      }
      hasTyped = true
      if ((input.type === 'insertText' || input.type === 'insertReplacementText') && input.data) {
        sent.push(sendClosing({ action: 'text', block: place.block, offset: place.offset, length: 0, text: input.data, ...sidesOfRange(place, place), ...continuingTyping(place, input.data) }, input.type))
        at = { block: place.block, offset: place.offset + input.data.length }
        typedInModel(at, input.data)
      } else if (input.type === 'insertParagraph') {
        if (kindAt(place.block) === 'table') {
          sent.push(sendClosing({ action: 'replace', block: place.block, offset: place.offset, endBlock: place.block, endOffset: place.offset, ...sidesOfRange(place, place), lines: ['', ''] }, input.type))
          at = { block: place.block, offset: place.offset + 1, places: 0 }
          continue
        }
        sent.push(sendClosing({ action: 'split', block: place.block, offset: place.offset, ...sideOf(place) }, input.type))
        at = { block: place.block + 1, offset: 0, places: 0 }
      } else if (input.type === 'deleteContentBackward' && (place.offset > 0 || place.places)) {
        // within the paragraph; a join at its start is dropped. Where the caret is after it only the service knows (a field, a character of one unit or two); refused: no key is typed after it
        const made = sendClosing({ action: 'deleteBeside', block: place.block, offset: place.offset, backward: true, ...sideOf(place) }, input.type)
        sent.push(made)
        const after = await made
        at = after && { block: place.block, offset: place.offset - (after.deletedLength ?? 0), places: after.caretPlacesBefore ?? undefined }
        // the keys after it are sent now, so at its place as it is now
        await isMade()
        goesOnFrom(at?.isLost ? null : at)
      } else dropped++
    }
    if (dropped) {
      console.warn(`[FastDocView] ${dropped} key(s) typed while closing were dropped`)
    }
    await isMade()
    // with those the service refused
    return { caret: hasTyped ? at : null, lost: dropped + (await Promise.all(sent)).filter((one) => !one).length }
  }

  /** putWord's edit at a close: no frames are awaited, as for the cut below. */
  const closingReplace = ({ type, data }: FastDocViewReplayedInput) => async (from: Place, to: Place, fields: TypedTextFields): Promise<Place> => {
    const start = closingCaret(from), end = closingCaret(to), text = data ?? ''
    if (!start || !end) throw new RefusedEdit()
    const [at] = follow({ ...start })
    const made = text || !samePlace(start, end) ? await sendClosing(replacingAction(start, end, text, fields), type) : null
    if (!made && (text || !samePlace(start, end))) throw new RefusedEdit()
    const cellCaret = caretOverCells(made)
    if (cellCaret) return cellCaret
    return { block: at.block, offset: at.offset + text.length }
  }

  /** The edit that puts one line in the place of [start, end). */
  function replacingAction(start: Place, end: Place, text: string, { ofSelection, ...typed }: TypedTextFields = {}): FastDocViewEditAction {
    const selection = ofSelection ? ofSelected(start, end) : {}
    return start.block === end.block && !start.isDocumentEdge && !end.isDocumentEdge
      ? { action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text, ...sidesOfRange(start, end), ...typed, ...selection }
      : { action: 'replace', block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end), lines: [text], ...selection }
  }

  /**
   * A cut left at close (cutRange). The caret's place after it; null: not made. No frames are awaited (a closing
   * window draws none): an end is checked by the drawing it was read from.
   */
  async function closingCut(cut: CapturedCut): Promise<Place | null> {
    try {
      return await cutRange(cut, async (start, end) => {
        for (const place of [start, end]) {
          if (place.isDocumentEdge || !place.drawn) continue
          const known = session.knownText(place.block)
          if (!(known === undefined ? place.drawn.every((pieces) => pieces.every((piece) => !piece.part)) : readsAs(place.drawn, known))) throw new RefusedEdit()
        }
        return [start, end]
      })
    } catch (error) {
      console.warn('[FastDocView] a cut typed while closing was not made', { places: cut.places, error })
      return null
    }
  }

  /** One edit of a key typed while closing: a throw or a rejection logged, the flush always goes on. Null: it was not made. */
  function sendClosing(action: FastDocViewEditAction, inputType: string): Promise<Awaited<ReturnType<typeof session.edit>> | null> {
    const failed = (error: unknown) => {
      console.error('[FastDocView] a key typed while closing was not saved', { inputType, action, error })
      return null
    }
    try {
      return editHere(action).catch(failed)
    } catch (error) {
      return Promise.resolve(failed(error))
    }
  }

  function isBlockHeld(index: number): boolean {
    return typing?.block === index || sentTyping.has(index) || compositionStart?.drawnIn === index
  }

  /** The block an IME composes in now, in its drawing: the Pages view keeps its page as it is meanwhile. */
  function composedBlock(): number | null {
    return compositionStart?.drawnIn ?? null
  }

  // ---- The formatting bar: run formatting / paragraph style over the selection (one edit each, drawn from the file after) ----

  /** What the formatting bar acts on, taken before its control takes the focus: the selection, else the caret. */
  function captureFormatTarget(keepsDrawing = true): CapturedSelection | null {
    const left = leftPlaces()
    if (left) return { selected: null, places: left, opens: opensOfPlaces(left) }      // (a command that waited while the user moved on)
    if (virtual) return { selected: virtual, places: null, opens: isWholeDocument(virtual) ? undefined : opensOf(virtual) }
    let places = rangeInTurn() ?? placesNow(keepsDrawing) ?? (lastCaret ? [{ ...lastCaret }, { ...lastCaret }] as [Place, Place] : null)
    // a caret while keys still wait in the model (Ctrl+B right after typing): the caret is where they end (the model's
    // caret, VS Code), not where the drawing has it now
    const queuedCaret = pendingInputs > 0 || awaitingCaret > 0 || replay.pending ? modelRangeFor(caretMoves) : null
    if (queuedCaret && places && samePlace(places[0], places[1])) places = queuedCaret
    return places ? { selected: null, places, opens: opensOfPlaces(places) } : null
  }

  /**
   * The element holding the first character inside the selection (document order, whichever way it was made; a run
   * boundary at its start skipped), or the caret's element when it is collapsed.
   */
  function firstTextInSelection(): Element | null {
    return firstTextInSelectionOf(hostWindow, host.value)
  }

  /** How the selection's first character looks now (the bar toggles bold / italic / underline from it). */
  function selectionLooks(): { bold: boolean; italic: boolean; underline: boolean } {
    return looksWith(drawnLooksOf(hostWindow, host.value), pendingFormatHere())
  }
  /** What the drawing does not show at the selection: the formats sent and not drawn yet, a caret format at the caret (the text typed next will look so). */
  function pendingFormatHere(): PendingFormat | null {
    const range = formatRange(captureFormatTarget(false))
    return withPending(range && sentFormats.at(...range), caretFormatHere())
  }
  const sentFormats = createSentFormats((block) => { const element = blockElement(block); return element && domText(element) }, () => { caretFormatVersion.value++ })
  /** A target's two ends, the document's start and end as places before and after all others. */
  function formatRange(target: CapturedSelection | null): [Place, Place] | null {
    if (!target?.selected) return target?.places ?? null
    const placeOf = (edge: Edge): Place => edge === 'documentStart' ? { block: 0, offset: 0 } : edge === 'documentEnd' ? { block: Infinity, offset: 0 } : edge
    return [placeOf(target.selected.start), placeOf(target.selected.end)]
  }
  /** A run format on its way over `target`; null: over nothing. */
  function formatSent(target: CapturedSelection | null, format: FastDocViewRunFormat, clear = false): SentFormat | null {
    const range = formatRange(target)
    if (!range) return null
    const isDrawn = (block: number) => block >= range[0].block && block <= range[1].block && !!blockElement(block)
    // a virtual selection's ends may be off the screen: one of its rows on it
    const seen = isDrawn(range[0].block) ? range[0].block : isDrawn(range[1].block) ? range[1].block
      : [...host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []].map(rowBlock).find(isDrawn)
    return sentFormats.add(...range, format, clear, seen)
  }

  /** The service refused a format / style / table edit: its reason shown; other errors go on to the usual message. */
  function formatRefusal(error: unknown, message: 'refused' | 'refusedTable' | 'refusedInsertTable' = 'refused'): string | null {
    if (!isEditRefused(error)) return null
    const reason = editRefusalReason(error)
    return documentRefusal(error, t) ?? t(`fastDocView.formatBar.${message}`, { reason: t(`fastDocView.formatBar.refusedReason.${reason}`) })
  }

  /** Counts the user's edits, caret moves and clicks in the text: a selection put back after formatting never overrides one. */
  let userActs = 0
  /** Counts every mouse press in the window, the ribbon's too. */
  let windowPresses = 0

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

  /** Selects [start, end) in the drawn rows; false when a row is not drawn. */
  function selectPlaces(start: Place, end: Place): boolean {
    const endElement = elementShowing(end)
    const startElement = start.block === end.block ? endElement : elementShowing(start)
    const selection = hostWindow.getSelection()
    if (!startElement || !endElement || !selection) return false
    isUsersSelection = false
    placeCaret(endElement, end.offset, end.places)
    if (selection.rangeCount === 0) return false
    const endRange = selection.getRangeAt(0)
    const [endNode, endOffset] = [endRange.startContainer, endRange.startOffset]
    placeCaret(startElement, start.offset, start.places)
    selection.extend(endNode, endOffset)
    cells.putBack(!samePlace(start, end) && !!(start.isCell ?? end.isCell))      // (put back backwards, the selection's start is `end`)
    drawnSelection = drawnNow(selection.getRangeAt(0), host.value!)
    selectionRests()
    return true
  }

  /**
   * After a format / style edit: the focus back in the text and the selection back over the same places, once the
   * edit's rows are drawn anew (`before`: their drawing before it; null when nothing was changed, as a refusal).
   * A virtual selection (select all) is drawn again from its ends.
   */
  async function restoreSelection(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number, sent: number): Promise<void> {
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
      for (let tries = 0; before && ends.length && tries < 60 && userActs === actsBefore && host.value?.isConnected; tries++) {
        const now = drawingsOf(ends.map((end) => range[end]!.block))
        if (now.every((html) => html !== null) && now.some((html, index) => html !== before[ends[index]!])) break
        if (tries === 0 && !target.selected && viewSent() === sent) bringIn(range[0].block, range[0].offset)
        await nextFrame()
      }
    } finally { waiting.delete(waited) }
    if (!range.some(({ isLost }) => isLost)) putSelectionBack(target, range, actsBefore)
  }

  /** The focus and the selection over `range` again, in the rows as they are drawn now: not over a move of the user's own since (`actsBefore`). */
  function putSelectionBack(target: CapturedSelection, range: [Place, Place], actsBefore: number): void {
    // the document closed meanwhile: the selection is someone else's
    if (userActs !== actsBefore || !host.value?.isConnected) return
    // another control took the focus meanwhile (an input): it keeps it
    const active = hostWindow.document.activeElement
    if (active && !host.value?.contains(active) && !givesFocusBack(active)) return
    host.value?.focus({ preventScroll: true })
    selectTarget(target, range)
    keepSelected(range)
    // a triple click's end already taken back (commandRange): not once more by the next command
    if (range !== target.places) isParagraphClicked = false
  }

  /** What a format was made on is selected still, and is the editor's from here (selectionMade): another view's edits move it, and it is selected again as its row is drawn. */
  function keepSelected(range: readonly [Place, Place]): void {
    const shown = virtual ? null : selectionPlaces(false)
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
    if (range) lastCaret = range[1]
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
    const acts = userActs
    void nextTick(() => { if (userActs === acts) focusBackToText(target) })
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
    const [from, caret] = places[0].isPoint ? [places[1], places[0]] : places, moves = caretMoves      // (selected backward: from its end again)
    await placeCaretWhenDrawn(caret)
    if (caretMoves !== moves) return      // the user put the caret elsewhere meanwhile
    if (samePlace(from, caret) || !isOfThisFile(target) || selectPlaces(from, caret)) return
    selectFromUndrawn(from, caret)
  }
  /** Selects from `from`, whose row is not drawn (scrolled away), to `caret`: the whole range, its drawn part shown from that side to the caret. */
  function selectFromUndrawn(from: Place, caret: Place): void {
    const [start, end] = inOrder(from, caret), isBackward = caret === start
    selectVirtual(start, end, (selection, root) => drawVirtual({ start, end, isBackward }, selection, root), undefined, isBackward)
  }

  /** restoreSelection, not awaited: a failure logged. */
  function reselect(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number, sent: number): void {
    restoreSelection(target, range, before, actsBefore, sent)
      .catch((error) => console.error('[FastDocView] putting the selection back after formatting failed', { range, error }))
  }

  /**
   * A format's range as the file counts it. Its ends come from the drawing: a run format's are checked against the file, as a
   * replace's (a block that is no text is the service's to skip); a paragraph format's need only their cell paragraph. An end
   * in a table whose drawing differs (text in a cell that the file does not count: a link holding a field's code) leaves that table out of a range over several blocks. `isPartial`: part
   * of the range is left as it is (such a table, a link whose text the file does not count). `isLastWhole`: the range went on past `end`'s paragraph, which
   * is then taken whole, an empty one too.
   */
  async function formatEnds(start: Place, end: Place, isRunFormat: boolean, isEndInFile: boolean, takesLook: boolean): Promise<{ start: Place; end: Place; isPartial: boolean; isLastWhole?: boolean }> {
    const severalBlocks = start.block !== end.block
    const checked = async (place: Place): Promise<Place | null> => {
      const kind = kindAt(place.block)
      if (!isRunFormat) return follow(await placeInFile(place, takesLook))[0]
      if (kind === undefined || isTextKind(kind)) {
        try { return follow(await placeToFormat(place))[0] } catch (error) {
          if (!(error instanceof RefusedEdit) || kind !== 'table' || !severalBlocks) throw error
          return null
        }
      }
      return place
    }
    // the document's end was asked from the file, not read from the drawing
    const last = isEndInFile ? end : severalBlocks ? await checked(end) : null
    const first = await checked(start)
    // a link none of whose text the file counts (one holding a field's code, as a table of contents' entry): a run format leaves it
    const leavesLink = async (from: number) => {
      const element = isRunFormat && isTextKind(kindAt(end.block)) ? blockElement(end.block) : null
      const drawn = element ? element.querySelector('a') ? readDrawing(element) : undefined : isRunFormat ? end.drawn : undefined
      return !!drawn?.some((pieces) => pieces.some((piece) => piece.part === 'link'))
        && alignDrawn(drawn, await session.paragraphText(end.block, true)).hasLinkIn(from, isEndInFile ? Infinity : end.offset)
    }
    if (!severalBlocks) {
      const to = last ?? (await checked(end))!
      if (isRunFormat && !samePlace(start, end) && to.offset <= first!.offset) throw new RefusedEdit()      // a link alone
      return { start: first!, end: to, isPartial: await leavesLink(start.offset) }
    }
    const [from] = follow(first ?? { block: start.block + 1, offset: 0 })
    let to = last
    if (!to) {
      const before = end.block - 1
      if (before < from.block) throw new RefusedEdit()
      ;[to] = follow({ block: before, offset: 0 })
      if (isTextKind(kindAt(before))) to.offset = (await session.paragraphText(before, true)).length
    }
    if (from.block > to.block) throw new RefusedEdit()
    return { start: from, end: to, isPartial: !first || !last || await leavesLink(0), isLastWhole: !last }
  }

  /**
   * A format over `target`, drawn in the page at the key (`draw`: each paragraph's new HTML, null = not known here): shown in the next frame, as VS Code's (textModel.ts _doApplyEdits changes the model at the key, view.ts
   * _scheduleRender draws it in the next frame); the service's reply comes a frame later at best. All the paragraphs of the range that are shown, or none (null):
   * only with nothing on its way before it, both ends shown, and every paragraph's drawing the file's and known to `draw`.
   */
  function drawFormatHere(target: CapturedSelection | null, draw: (paragraphs: ShownParagraph[]) => string[] | null): DrawnFormat | null {
    const shown = fastDocument.shownRange?.()
    if (!shown || !target?.places || target.selected || compositionStart || pendingInputs > 0 || awaitingCaret > 0 || replay.pending || !isOfThisFile(target)) return null
    const range = commandRange(target.places), [start, end] = range
    if (start.isLost || end.isLost || start.block < shown[0] || end.block >= shown[1]) return null
    const paragraphs: ShownParagraph[] = []
    for (let block = start.block; block <= end.block; block++) {
      const kind = kindAt(block)
      if (kind === 'other') continue      // no text: the service passes over it
      const element = kind === 'paragraph' && !isBlockHeld(block) ? blockElement(block) : null
      const text = element && domText(element), held = fastDocument.blockAt(block)
      if (text === null || !held || !isDrawnAsFetched(block, text)) return null
      paragraphs.push({ block, html: held.html, isListed: isListed(held), from: block === start.block ? start.offset : 0, to: block === end.block ? end.offset : text.length })
    }
    const formatted = draw(paragraphs)
    const drawn = formatted?.map((html, i): [number, string] => [paragraphs[i]!.block, html]).filter(([, html], i) => !isWrittenAlike(html, paragraphs[i]!.html))
    if (!drawn?.length) return null
    fastDocument.drawFormatLocally(drawn)
    // the rows are written in this turn's flush, before the frame: what was selected in them goes with their old nodes
    const acts = userActs
    void nextTick(() => putSelectionBack(target, range, acts))
    const format: DrawnFormat = { blocks: drawn.map(([block, html]) => ({ block, html })) }
    formatsAhead.add(format)
    return format
  }
  /**
   * The formats drawn here whose edit is not in the file yet, their blocks moved with every edit (onSpliced): what is read of the file meanwhile is older than what is shown, and is not
   * put in its place (isFormatAhead), but for a paragraph another window's edit has changed the text of since: what it shows is no longer the paragraph. VS Code: the model itself has the edit from the key on (textModel.ts _doApplyEdits), nothing older is ever drawn.
   */
  const formatsAhead = new Set<DrawnFormat>()
  function isFormatAhead(index: number): boolean {
    for (const { blocks } of formatsAhead) if (blocks.some(({ block, isOutdated }) => block === index && !isOutdated)) return true
    return false
  }
  /** Its drawing is still what the rows show, or a later format's over it: none is written again. */
  const isFormatStanding = ({ blocks }: DrawnFormat): boolean =>
    blocks.every(({ block, html }) => isFormatAhead(block) || (fastDocument.isBlockFresh(block) && fastDocument.blockAt(block)?.html === html))

  /** A character format in each paragraph of a range; one the range only ends in, with no letter of it, stays. An empty one's mark shows in its height: a size over it is the service's to draw. */
  function drawRunFormats(paragraphs: ShownParagraph[], format: DrawnRunFormat): string[] | null {
    const drawn: string[] = []
    for (const [i, { html, isListed, from, to }] of paragraphs.entries()) {
      const goesOn = i < paragraphs.length - 1
      const isMarkSized = goesOn && from === to && (format.fontSizeHalfPoints !== undefined || format.growSteps !== undefined || format.clearFormat)
      const one = from === to && !(goesOn && isListed) && !isMarkSized ? html : drawRunFormat(html, from, to, format, { comesFrom: i > 0, goesOn })
      if (one === null) return null
      drawn.push(one)
    }
    return drawn
  }

  /** The paragraph `block` as the file draws it, for what stands beside a range; null: no paragraph there, undefined: not known. */
  function paragraphBeside(block: number): string | null | undefined {
    if (block < 0 || block >= fastDocument.blockCount.value) return null
    const kind = kindAt(block)
    if (kind !== undefined && kind !== 'paragraph') return null
    return kind && fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
  }

  /**
   * The model's caret after a format or a style's edit, made or not: what it was asked for (`ends`, where it is now) is selected still, and is what the keys behind it act on
   * (cursor.ts _executeEditOperation -> _interpretCommandResult). The drawing does not say so while its rows are drawn again.
   */
  function standingOf(target: CapturedSelection, ends: readonly [Place, Place] | null): Place | null {
    if (!ends || target.selected || ends.some(({ isLost }) => isLost)) return null
    const [start, end] = ends.map((place) => ({ ...placeOnly(place), inModel: true })) as [Place, Place]
    return samePlace(start, end) ? { ...end, isStanding: true } : ends[0].isPoint ? { ...start, from: end, isStanding: true } : { ...end, from: start, isStanding: true }
  }

  /**
   * One format / style edit over `target`, in its turn after the keys still waiting (as typing); the focus and the
   * selection go back where they were (refused or not). `decide`: awaited in that turn, before the action is made.
   */
  function applyFormatEdit(target: CapturedSelection | null, makeAction: (start: Place, end: Place) => FastDocViewEditAction | null,
                           sent: SentFormat | null = null, drawnHere: DrawnFormat | null = null): void {
    if (!target) {
      showToast(t('fastDocView.formatBar.noSelection'))
      sent?.done()
      return
    }
    focusBackSoon(target)
    const acts = userActs, viewAtKey = viewSent()
    const places = target.places && commandRange(target.places)
    const opens = target.opens ?? opensNow()
    inTurn(() => {
      // a virtual selection stays one while the edit runs: a key typed meanwhile replaces all of it, not its drawn rows
      run(async () => {
        let range: [Place, Place] | null = places
        let before: (string | null)[] | null = null
        let answered: ((isChanged: boolean) => void) | null = null
        let isChanged = false
        try {
          if (target.selected) range = await rangeOf(target.selected)
          if (!range) return null
          const wanted = makeAction(range[0], range[1])
          if (!wanted) return null
          const [start, end] = range
          follow(start)      // (two carets: a letter another view puts between them is formatted too)
          follow(end)
          const ends = await formatEnds(start, end, wanted.action === 'format', target.selected?.end === 'documentEnd', wanted.action === 'createStyle')
          if (ends.start.isLost || ends.end.isLost) throw new RefusedAsChanged()
          const from = start.isPoint ? { ...ends.start, isPoint: true as const } : ends.start      // (selected backward: its caret stays there)
          const made = makeAction(from, ends.end)
          if (!made) return null
          const action = ends.isLastWhole && 'toDocumentEnd' in made ? { ...made, toDocumentEnd: true } : made
          const drawnBefore = drawingsOf([range[0].block, range[1].block])
          answered = sent && untilDrawn(sent)
          try {
            const result = await editHere(action, undefined, { format: drawnHere ?? undefined })
            before = drawnBefore
            isChanged = result.caretBlock >= 0
            if (result.unformattedRuns > 0 || result.skippedTables > 0 || ends.isPartial)
              showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          } catch (error) {
            const refusal = formatRefusal(error)
            if (!refusal) throw error
            showToast(refusal, { variant: 'error', duration: 6000 })
          }
          return standingOf(target, [from, ends.end])
        } finally {
          // every exit (refused, failed, nothing to do): the selection goes back. Not awaited: the edit's work ends
          // here (a flush never waits for frames)
          if (drawnHere) formatsAhead.delete(drawnHere)
          if (drawnHere && !isChanged && range) {
            // refused, failed or nothing changed in the file: what was drawn at the key is not so
            before = drawingsOf([range[0].block, range[1].block])
            fastDocument.refetchBlocks(drawnHere.blocks.map(({ block }) => block))
          }
          // the file's drawing is the one that stands: no row is written again, and the selection was put back when it was drawn
          // (kept from here on, not once it is put back: a page drawn again in between has nothing else to select)
          if (range && userActs === acts) keepSelected(range)
          if (range && !(drawnHere && isFormatStanding(drawnHere))) reselect(target, range, before, acts, viewAtKey)
          if (answered) answered(isChanged)
          else sent?.done()
        }
      }, false, { places, selected: target.selected, isLoose: true }, opens, undefined, undefined, { isStanding: true })
    }, false, sent?.done, { places, selected: target.selected, isLoose: true })
  }

  /** Where a format or a style goes; of a selection, not of a caret's paragraph: an undo and a redo of it select it again (unattr.cxx SwUndoAttr::UndoImpl / RedoImpl). */
  const formatPlaces = (start: Place, end: Place) =>
    ({ block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, ...sidesOfRange(start, end), ...(!samePlace(start, end) && { ofSelection: true, ...(start.isPoint && { pointIsStart: true }) }) })

  /** Run formatting over the selection (a caret alone: nothing to format, told so). */
  function applyRunFormat(target: CapturedSelection | null, format: FastDocViewRunFormat): void {
    const sent = formatSent(target, format)
    // a caret: the text typed next gets it (Word); nothing is edited now
    if (setCaretFormat(target, format, false, sent?.done)) {
      focusBackSoon(target!)
      return
    }
    applyFormatEdit(target, (start, end) => {
      if (samePlace(start, end)) return null
      return { action: 'format', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', ...format }
    }, sent, drawFormatHere(target, (paragraphs) => drawRunFormats(paragraphs, format)))
  }

  /**
   * Word's caret formatting: a run format (Bold, a size, a colour... any run property) or "Clear character formatting"
   * (Ctrl+Space) applied with nothing selected is kept for the text typed next at this place, which gets it in the same
   * edit; shown pressed on the ribbon (selectionLooks). Dropped once the caret moves elsewhere or the text is typed (the
   * text after it joins that run and takes its formatting).
   */
  let caretFormat: CaretFormat | null = null
  /** The two sides of a page number (no text in the drawing) are two places, when both are known. */
  const samePlace = (a: Place, b: Place) => a.block === b.block && a.offset === b.offset && a.within === b.within
    && ((a.places ?? 0) === (b.places ?? 0) || a.places === ALL_PLACES || b.places === ALL_PLACES) && (a.fields === undefined || b.fields === undefined || a.fields === b.fields)
  /** The caret format for a caret at `at` (null: none, or it was set at another place). */
  const caretFormatAt = (at: Place | null | undefined) => (at && caretFormat && samePlace(caretFormat.at, at) ? caretFormat : null)
  /** The selection is at `places` now (null: not in the text). */
  function dropCaretFormatAwayFrom(places: [Place, Place] | null): void {
    if (!caretFormat) return
    // keys still queued before it (no user move since): their redraws move the drawn caret on to the format's place
    // (or keys pressed after it and before the user's move)
    if (pendingInputs > 0 || replay.pending && caretFormat.moves !== caretMoves) return
    if (places && (!samePlace(places[0], caretFormat.at) || !samePlace(places[1], caretFormat.at))) caretFormat = null
  }
  /** Bumped when a caret format is set after the keys queued before it: the ribbon reads its looks again. */
  const caretFormatVersion = ref(0)
  /** A run format set at a collapsed caret: kept for the next typed text (true), or the target is not a caret (false). */
  function setCaretFormat(target: CapturedSelection | null, format: FastDocViewRunFormat, clear: boolean, isSet: () => void = () => {}): boolean {
    const caret = !target?.selected && target?.places ? target.places : null
    if (!caret || !samePlace(caret[0], caret[1])) return false
    // keys still queued (Ctrl+B right after typing): set where they leave the caret, in turn after them (VS Code runs a
    // command on the model's cursor once the edits before it are in)
    if (pendingInputs > 0 || awaitingCaret > 0 || replay.pending) {
      const moves = movesPressed(), at: WaitingRange = { places: [{ ...caret[0] }, { ...caret[1] }], isLoose: true }
      inTurn(() => {
        at.moves = moves
        waiting.add(at)
        // counted as a queued input once chained (not before: the replay waits while inputs are pending): the keys typed
        // meanwhile queue behind it and take it (the model-path run below)
        pendingInputs++
        tellInputsWait()
        inputs = inputs.then(() => {
          try {
            // (the user moved the caret since: for the keys pressed after it and before that)
            const now = caretMoves === moves ? captureFormatTarget()?.places : modelRangeFor(moves) ?? at.places
            if (!now || !samePlace(now[0], now[1]) || now[1].isLost) return
            placeCaretFormat({ ...now[1] }, format, clear, moves)
            caretFormatVersion.value++
          } catch (error) {
            console.error('[FastDocView] setting the caret format after the queued keys failed', error)
          }
        }).finally(() => { pendingInputs--; tellInputsWait(); waiting.delete(at); isSet() })
      }, false, isSet, at)
      return true
    }
    placeCaretFormat(caret[0], format, clear)
    isSet()
    return true
  }
  function placeCaretFormat(at: Place, format: FastDocViewRunFormat, clear: boolean, moves = caretMoves): void {
    const caret = [at, at] as const
    const before = clear ? null : caretFormatAt(caret[0])
    caretFormat = { at: caret[0], format: { ...before?.format, ...format }, clear: before?.clear ?? clear, moves }
  }
  /** The caret format at the caret now (a collapsed selection at its place), for the ribbon to show. */
  function caretFormatHere(): { format: FastDocViewRunFormat; clear: boolean } | null {
    const places = caretFormat ? selectionPlaces(false) : null
    return places && samePlace(places[0], places[1]) ? caretFormatAt(places[0]) : null
  }
  /** The edit fields of a caret format (a text edit typed at its place). */
  const caretFormatFields = (pending: CaretFormat) => ({ ...pending.format, ...(pending.clear ? { clearFormat: true } : {}) })

  /**
   * Word's "Clear character formatting" (Ctrl+Space; `resetParagraphs`: Home > Font "Clear All Formatting", which resets the
   * paragraphs to Normal too). A selection: one "format" edit, one undo step. A caret: the paragraph reset (all) and what
   * is typed next at it comes plain.
   */
  function clearFormatting(target: CapturedSelection | null, resetParagraphs: boolean): void {
    // set now (or in turn after the keys still queued), before the edit: a key typed right after Ctrl+Space comes plain
    const sent = formatSent(target, {}, true)
    setCaretFormat(target, {}, true)
    applyFormatEdit(target, (start, end) => {
      const collapsed = start.block === end.block && start.offset === end.offset
      if (collapsed && !resetParagraphs) return null
      return { action: 'format', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', clearFormat: true, resetParagraphs }
    }, sent, resetParagraphs ? null : drawFormatHere(target, (paragraphs) => drawRunFormats(paragraphs, { clearFormat: true })))
  }

  /** A paragraph style on every paragraph the selection touches (the caret's paragraph alone too). */
  function applyParagraphStyle(target: CapturedSelection | null, styleId: FastDocViewParagraphStyleId | string | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'style', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleId }))
  }

  /** Word's Create a Style: a new paragraph style with the look of the selection's first text, on every paragraph it touches. */
  function createParagraphStyle(target: CapturedSelection | null, styleName: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'createStyle', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleName, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /** Word's Update to Match Selection: the style gets the look of the selection's first text, and goes on every paragraph it touches. */
  function updateParagraphStyle(target: CapturedSelection | null, styleId: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'updateStyle', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleId, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /**
   * The user's own style renamed, or deleted (no name), in its turn after the keys still waiting. No place in the text is meant; the
   * selection, when there is one, goes back after it (as applyFormatEdit's).
   */
  function changeOwnStyle(target: CapturedSelection | null, styleId: string, styleName: string | null): void {
    if (target) focusBackSoon(target)
    const acts = userActs, sent = viewSent()
    const opens = target?.opens ?? opensNow()
    inTurn(() => {
      run(async () => {
        let range: [Place, Place] | null = target?.places ?? null
        let before: (string | null)[] | null = null
        try {
          if (target?.selected) range = await rangeOf(target.selected)
          const block = range?.[0].block ?? 0
          const drawnBefore = range ? drawingsOf([range[0].block, range[1].block]) : null
          try {
            await editHere(styleName === null ? { action: 'deleteStyle', block, styleId } : { action: 'renameStyle', block, styleId, styleName })
            if (styleName === null) before = drawnBefore      // a new name draws nothing otherwise
          } catch (error) {
            if (!isEditRefused(error)) throw error
            const isName = editRefusalReason(error) === 'StyleName'
            showToast(documentRefusal(error, t) ?? t(`fastDocView.stylesGroup.${isName ? 'renameRefused' : 'notChanged'}`), { variant: 'error', duration: 6000 })
          }
          return target && standingOf(target, range)
        } finally {
          if (range && userActs === acts) keepSelected(range)      // (as applyFormatEdit)
          if (target && range) reselect(target, range, before, acts, sent)
        }
      }, false, { places: target?.places ?? null, selected: target?.selected, isLoose: true }, opens, undefined, undefined, { isStanding: true })
    })
  }

  /**
   * Home > Paragraph: paragraph properties on the paragraphs the selection touches (a caret: its paragraph, as Word). `drawnAs`: what a format read in its
   * turn will be, by the direction the first paragraph is drawn in.
   */
  function applyParagraphFormat(target: CapturedSelection | null, format: FastDocViewParagraphFormat,
                                drawnAs?: (isRightToLeft: boolean) => FastDocViewParagraphFormat): void {
    applyFormatEdit(target,
      (start, end) => ({ action: 'paragraph', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', ...format }), null,
      drawFormatHere(target, (paragraphs) => {
        const first = paragraphs[0]
        const known = !first ? null : drawnAs ? drawnAs(isRightToLeft(first.html)) : format
        return known ? drawParagraphFormat(paragraphs, known, [first!.block - 1, first!.block + 1, paragraphs.at(-1)!.block + 1].map(paragraphBeside)) : null
      }))
  }

  /** More > Sort: the selected paragraphs in order of their text. */
  function sortParagraphs(target: CapturedSelection | null, descending: boolean): void {
    applyFormatEdit(target, (start, end) => {
      // to the paragraph the selection ends in, one it only comes to as well (LibreOffice docsort.cxx SwDoc::SortText)
      return end.block > start.block ? { action: 'sortParagraphs', block: start.block, endBlock: end.block, descending } : null
    })
  }

  session.attachEditor({ shapeOf, shownRange: () => fastDocument.shownRange?.() ?? options.pagesRange?.() ?? null, beforeRedraw: () => {
    void options.beforeFlush?.()
    sendTyping(true)
  }, opensAgain: keepCaretOverReopening, redrawn: () => {
    // every block drawn from the file again: a flight still out is not in that drawing - unknown until it lands
    // (never dropped: its key would then be typed on the stale drawing)
    sentInFlight.allUnknown()
    typedRootDirty()
    noteShownRows()
    fastDocument.redrawFromFile()
  }, flush, isBusy: () => !inputIdle() })

  // The first typing of a notebook just made: the caret goes where it ended, then the keys typed meanwhile.
  /** One input typed as edits at `at` (the model's place), the place after it returned; an input of another kind is told. */
  /** The previous / next word edge from `offset` in `text` (spaces skipped first): Ctrl+Backspace / Ctrl+Delete in the model. */
  /** A word delete at a caret, as VS Code's (at a paragraph's edge: the join a Backspace / Delete makes there). */
  const deleteWordAt = (caret: Place, backward: boolean): Promise<Place | null> => deleteBeside(caret, backward ? 'backward' : 'forward', (at) => deleteWordFrom(at, backward))
  async function deleteWordFrom(at: Place, backward: boolean): Promise<Place | null> {
    if (!backward || at.offset > 0) await checkEditable(at)
    const whole = textWithThingsOf(at.block, await textAt(at), at.offset), from = whole.indexOf(at)
    const line = lineAround(whole.text, from)
    let edge = line.start + wordEdge(whole.text.slice(line.start, line.end), from - line.start, backward)
    // one whose text is not edited is not taken: the spaces between it and the caret go
    if (whole.thingAt(backward ? edge : edge - 1)?.isKept && edge !== from) edge += backward ? 1 : -1
    if (edge === from) return backward ? deleteBefore(at) : deleteAfter(at)
    const to: Place = { block: at.block, ...whole.placeAt(edge) }
    return backward ? replace(to, at, '') : replace(at, to, '')
  }

  /** Where a word delete from `offset` ends: VS Code's deleteWordLeft / deleteWordRight (fastDocViewWordOperations.ts). */
  function wordEdge(text: string, offset: number, backward: boolean): number {
    return backward ? deleteWordLeftFrom(text, offset) : deleteWordRightTo(text, offset)
  }

  /**
   * One input typed as edits at `at` (the model's place), as the regular path types it; the place after it returned.
   * Deletes at a paragraph edge join with the paragraph beside only when it is a paragraph (never into a table or markup).
   */
  async function typeIntoModel(input: { type: string; data: string | null }, at: Place): Promise<Place> {
    const type = input.type
    if (type === 'deleteContentBackward' || type === 'deleteWordBackward') {
      if (at.offset > 0 || at.places) {
        const known = await session.paragraphText(at.block)
        if (type === 'deleteContentBackward' || at.places) return deleteCharacter(at, true)
        const from = wordEdge(known, at.offset, true)
        await editHere({ action: 'text', block: at.block, offset: from, length: at.offset - from, text: '' })
        return { block: at.block, offset: from }
      }
      if (await whereItIs(at, isListItem)) return leaveList(at.block)
      if (at.block === 0) return at
      if (kindAt(at.block - 1) !== 'paragraph') {
        console.warn('[FastDocView] a Backspace typed while the notebook was made was not typed: the block before is not a paragraph', at)
        return at
      }
      const previous = (await session.paragraphText(at.block - 1)).length
      await editHere({ action: 'join', block: at.block - 1 })
      return { block: at.block - 1, offset: previous }
    }
    if (type === 'deleteContentForward' || type === 'deleteWordForward') {
      const known = await session.paragraphText(at.block)
      if (at.offset < known.length) {
        if (type === 'deleteContentForward') return deleteCharacter(at, false)
        const to = wordEdge(known, at.offset, false)
        await editHere({ action: 'text', block: at.block, offset: at.offset, length: to - at.offset, text: '' })
        return at
      }
      if (kindAt(at.block + 1) !== 'paragraph') {
        if (at.block + 1 < count()) console.warn('[FastDocView] a Delete typed while the notebook was made was not typed: the block after is not a paragraph', at)
        return at
      }
      await editHere({ action: 'join', block: at.block })
      return at
    }
    if (!type.startsWith('insert')) {
      console.warn('[FastDocView] a key typed while the notebook was made is not typed (its kind is not text)', type)
      return at
    }
    const text = type === 'insertParagraph' || type === 'insertLineBreak' ? '\n' : input.data ?? ''
    if (type === 'insertParagraph') {
      if (at.offset === 0 && await whereItIs(at, isEmptyListItem)) return leaveList(at.block)
    }
    let place = at
    const lines = text.split(/\r\n?|\n/)
    // a caret format at this place (the draft's Bold carried over): every line typed with it; after an Enter it moves to
    // the new paragraph's start (Word keeps the look across Enter)
    const pending = caretFormatAt(at)
    for (let index = 0; index < lines.length; index++) {
      if (index > 0) {
        await editHere({ action: 'split', block: place.block, offset: place.offset, ...sideOf(place) })
        place = { block: place.block + 1, offset: 0 }
        if (pending && !lines.slice(index).some(Boolean)) caretFormat = { ...pending, at: place }
      }
      const line = lines[index]!
      if (!line) continue
      if (pending) caretFormat = null
      await editHere({ action: 'text', block: place.block, offset: place.offset, length: 0, text: line, ...sidesOfRange(place, place), ...(pending ? caretFormatFields(pending) : {}) })
      place = { block: place.block, offset: place.offset + line.length }
    }
    if (text === ' ') return listFromMarker(place)
    return place
  }

  /** The longest wait for a new notebook's start block to be drawn: past it the keys are typed anyway, never held for good. */
  const START_BLOCK_WAIT_MS = 15_000

  /**
   * The hand-over of a notebook just made: the editing host focused, the keys typed meanwhile typed into the model in
   * order from the start caret (VS Code: input is a model edit; the view only draws it - never replayed through the DOM,
   * whose drawing may still be the draft's), then the caret placed. Whatever fails, startPending ends (in `finally`), so
   * the keys queued meanwhile are typed after; a key that fails is logged and the next ones still go.
   */
  async function handOver(start: Place, blockShown: boolean): Promise<void> {
    let caretPlaced = false
    try {
      await nextTick()
      for (let tries = 0; blockShown && tries < 600; tries++) {
        const root = host.value
        if (root) {
          if (hostWindow.document.activeElement !== root) root.focus()
          if (hostWindow.document.activeElement === root) break
        }
        await nextFrame()
      }
      if (hostWindow.document.activeElement !== host.value) console.warn('[FastDocView] the editor of a notebook just made did not get the focus')
      // the draft's pressed looks (Bold pressed, nothing typed with it yet): the caret format at the start caret
      if (session.startFormat) caretFormat = { at: start, format: session.startFormat, clear: false, moves: caretMoves }
      const typed = session.takeTypedMeanwhile?.() ?? []
      let at: Place = start
      for (const input of typed) {
        try { at = await typeIntoModel(input, at) }
        catch (error) { console.error('[FastDocView] a key typed while the notebook was made could not be typed', { input, at, error }) }
      }
      if (!blockShown) return
      const text = await textOfCaretBlock(at.block)
      // only now, with the caret's wait begun in the same turn: a queued key let go between the two had no caret and went to the text's start
      startPending = false
      caretPlaced = await placeCaretWhenDrawn(at, text)
    } finally {
      startPending = false
      try { session.handedOver?.(caretPlaced) } catch (error) { console.error('[FastDocView] the end of a hand-over could not be told', error) }
    }
  }

  if (session.startCaret) {
    const start = session.startCaret
    let taken = false
    let stop: (() => void) | null = null
    const take = (blockShown: boolean) => {
      if (taken) return
      taken = true
      clearTimeout(timer)
      queueMicrotask(() => stop?.())
      handOver(start, blockShown).catch((error) => console.error('[FastDocView] the hand-over of a notebook just made failed', error))
    }
    // the start block never drawn (a read failed, the block is not there): the keys are typed into the model anyway
    const timer = setTimeout(() => {
      if (taken) return
      console.warn('[FastDocView] the start block of a notebook just made was not drawn; its keys are typed without it', start)
      take(false)
    }, START_BLOCK_WAIT_MS)
    onScopeDispose(() => {
      clearTimeout(timer)
      if (!taken) { taken = true; startPending = false }
    })
    try {
      stop = watch(() => fastDocument.blockAt(start.block), (block) => { if (block) take(true) }, { immediate: true })
    } catch (error) {
      console.error('[FastDocView] watching for the start block of a notebook just made failed', error)
      take(false)
    }
  }

  return {
    /** A block the editor holds (typing drawn and not sent or not applied yet): its drawing is not replaced. */
    isBlockHeld,
    isFormatAhead,
    composedBlock,
    /** The text root the IME composes in now, or null. */
    composedRoot: () => composedRoot,
    /** The block the page's typing is in and its typed text (buffered or in flight), or null (none, or an IME composing). */
    typedText: (): { block: number; text: string; root: HTMLElement | null } | null => {
      if (!typedCaret || compositionStart) return null
      const text = typing?.block === typedCaret.block ? typing.text : sentInFlight.stateOf(typedCaret.block)
      return typeof text === 'string' && text !== 'unknown' ? { block: typedCaret.block, text, root: lastTypedInto } : null
    },
    /**
     * The copy the page's last key was typed into and what its paragraph says now, wherever the caret is since and whether the file has the letters or not (null: not known, or an IME
     * composing): a page drawn from what was read before them has an older text. VS Code draws a line from the model's text whenever it does (viewLine.ts ViewLine.renderLine: viewportData.getViewLineRenderingData).
     */
    typedCopy: (): { block: number; text: string; root: HTMLElement } | null => {
      if (!lastTypedInto || compositionStart) return null
      const text = typing?.block === lastTypedBlock ? typing.text : textKnownHere(lastTypedBlock)
      return text === undefined ? null : { block: lastTypedBlock, text, root: lastTypedInto }
    },
    /** Typing still buffered (100-500 ms) sent now, queued before anything asked after it (a find sees every key). */
    sendPendingTyping: () => sendTyping(),
    /** No key waiting (a caret landing, keys queued for replay, an edit running): the test hook's settle flag. */
    inputIdle,
    landOnMatch,
    holdSelection,
    moveHeldCells,
    findSelection,
    isSelectionFound: () => isSelectionFound,
    userMovedCaret,
    /** Counts the user's own moves of the caret or the selection. */
    userMoves: () => caretMoves,
    /** Inputs queued and not done yet (the live test's proof that a race was raced). */
    pendingInputs: () => pendingInputs,
    keysViaModel: () => keysViaModel,
    keysViaModelReasons: () => ({ ...viaModelReasons }),
    redrawWatchCost: () => ({ ...redrawWatchCost }),
    /** Unit tests: the typing in flight, the drawing check keys use, a failed drawn edit. */
    forTests: { undrawnRows: () => undrawnRows, sentInFlight, drawnTextKnown, drawnEditFailed, lostTypingCaret, setTypedCaret: (place: Place | null) => { typedCaret = place }, typedCaret: () => typedCaret, onCompositionStart, compositionStart: () => compositionStart, onCompositionEnd, typeInPage, sendTyping, markRedrawn, markedRoots: () => markedRoots, typedRootDirty },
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
      if (virtual) return { selected: { start: virtual.start, end: virtual.end, shown: null, opens: virtual.opens, isBackward: virtual.isBackward }, places: null, opens: isWholeDocument(virtual) ? undefined : opensOf(virtual) }
      const places = placesNow() ?? (caretPlace.value ?? lastCaret ? [caretPlace.value ?? lastCaret!, caretPlace.value ?? lastCaret!] as [Place, Place] : null)
      return places ? { selected: null, places, opens: opensOfPlaces(places) } : null
    },
    /** A selection from selectionOrCaret put back whole, its rows drawn or not (a collapsed one as the caret). */
    selectionTo: (target: CapturedSelection) => {
      selectionBack(target).catch((error) => console.error('[FastDocView] putting the selection back failed', { target, error }))
    },
    /** The caret (a selection's end), else where it last was: where Next Footnote counts from. */
    caretOrLast: (): Place | null => (virtual ? null : placesNow(false)?.[1]) ?? caretPlace.value ?? lastCaret,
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
    undoInTurn: (redo: boolean, steps = 1) => { userActs++; const sent = viewSent(), word = redo ? null : takeComposed(); inTurn(() => undoOrRedo(redo, steps, sent, word)) },
    /** The undo and redo steps, the keys typed before the press among them. */
    editHistory: () => new Promise<FastDocViewEditHistory>((resolve, reject) => inTurn(() => {
      sendTyping()
      inputs.then(() => session.editHistory?.() ?? NO_EDIT_HISTORY).then(resolve, reject)
    })),
    canUndo,
    canRedo,
    /** The context menu's paste: `text` (read from the clipboard) typed over the selection as a paste, in its turn. */
    pasteText: (text: string) => {
      const opens = opensOf(virtual)
      inTurn(() => typeReplayed({ type: 'insertFromPaste', data: text, opens }), true)
    },
    /** The caret put back where it was when its drawing went away (the Pages view drew its page again). */
    keepCaret: () => keepCaret(keptPlace() ?? lastCaret),
    /** The Pages view drew the page of the caret's line and moved the caret there: brought into view if that waited for it. */
    caretShown: () => { if (caretUndrawn === viewSent()) revealCaretLine() },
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
