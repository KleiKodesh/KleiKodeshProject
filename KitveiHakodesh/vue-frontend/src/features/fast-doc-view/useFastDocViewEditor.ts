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
  FAST_DOC_VIEW_EDIT_REFUSED, NO_EDIT_HISTORY,
  type FastDocViewEditAction, type FastDocViewEditHistory, type FastDocViewEditResult, type FastDocViewTableCommand, type FastDocViewNoteEdit, type FastDocViewNoteKind, type FastDocViewNoteKindProperties, type FastDocViewParagraphStyleId, type FastDocViewParagraphFormat, type FastDocViewPastedParagraph, type FastDocViewRunFormat,
} from '@/webview-host/notebooksApi'
import { PARAGRAPH_SELECTOR } from './fastDocViewTabs'
import { afterEmptyDrawnPart, alignDrawing, fieldPartsBefore, CELL_MARK, PARAGRAPH_MARK, cellParagraphIn, crossesCellParagraph, cutDrawnParagraphs, sameCellParagraph, lineAround, positionBeforeEmptyDrawnPart, domOffset, domPosition, domText, joinDrawnParagraphs, placeCaret, splitDrawnParagraph, UNLABELLED_ITEM_ATTRIBUTE } from '@/features/notebooks/notebookDomText'
import { BLOCK_ROW, FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, blockNoteReferences, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import { rootTypedInto } from './fastDocViewTypedRoots'
import { caretAfterTextChange, followedPlace, followedRange, followedSelection, movedAction, movedBlock, joinedTextChange, replacedBetween, replacedBy, shownAfter, spliceAfter, textChangeAt, textChangeBetween, type FastDocViewSplice, type FastDocViewTextChange } from './fastDocViewTextChange'
import { EDIT_TRAIL_ON, editTrail } from './editTrail'
import { drawnLooksOf, firstTextInSelectionOf, looksWith } from './fastDocViewSelectionLooks'
import { createSentFormats, withPending, type PendingFormat, type SentFormat } from './sentFormats'
import { typedServiceError } from '@/webview-host/serviceClient'
import { deleteWordLeftFrom, deleteWordRightTo, wordLeft, wordRight } from './fastDocViewWordOperations'
import { FastDocViewEditSkipped, FastDocViewPlaceOutsideParagraph, type FastDocViewEditingSession } from './fastDocViewEditing'
import { LONGEST_TYPED_LIST_MARKER, typedListMarker } from './fastDocViewTypedLists'
import { FastDocViewInputReplay } from './fastDocViewInputReplay'
import { caretBox, edgeRowParagraph, isOnBlockEdgeLine, offsetAt, paragraphAt, tableLineStep } from './fastDocViewTableLines'
import { FastDocViewTypingInFlight, characterStep, drawnTextMatch, moveOverDrawnRows } from './fastDocViewTypingInFlight'
import { FastDocViewStaleFetchError, type useFastDocViewDocument } from './useFastDocViewDocument'

/** `fields`: a drawn place's fieldPartsBefore (a page number counts no text in the drawing, its saved result does in the file). */
/** `inModel`: the model's caret (an offset in the file's text as the edits before leave it), not a place read from the drawing. */
/** `shown`: the text its paragraph showed when it was read from the drawing (readFromDrawing), as the others' edits left it since. */
/** `isLost`: another view changed what it stood in, and where it is now is not known: nothing is edited there; 'unlessSame': unless its paragraph still says `shown` (settleLost). */
/** A caret put back after another view's edit: `isKept` (not scrolled to), `from`: the other end of the selection it is the caret of. */
/** `sides`: the letter (or the paragraph's edge) before and after a caret as it was before another view's edit, followed as text (deleteBeside). */
/** `told`: it stood in what an undo of this view changed, from which paragraphs alone is told: where, until that is read (settleChanges). */
/** `isEmptied`: an end of a selection whose letters an edit before took out: a caret for what is put in, nothing for a delete or a cut to take. */
interface Place { isEmptied?: true; told?: { change: UntoldChange; block: number; offset: number }; sides?: CaretSides; block: number; offset: number; fields?: number; inModel?: true; shown?: string; isLost?: true | 'unlessSame'; isKept?: true; from?: Place }
interface CaretSides { backward?: [Place, Place]; forward: [Place, Place] }
/** A virtual selection's end: a place, or the document's own start / end (found when needed). */
type Edge = Place | 'documentStart' | 'documentEnd'
type TypingKind = 'insert' | 'delete'
/**
 * Fields of a one-paragraph "text" edit besides its place and text: a caret format, a continued typing step. `ofSelection` (a "replace"
 * too): the range was selected, not taken beside a caret (Backspace, Delete, an autocorrection), so its undo selects it again.
 */
type TypedTextFields = FastDocViewRunFormat & { continuesUndoStep?: boolean; clearFormat?: boolean; ofSelection?: boolean }
/** A virtual selection: its ends, and the DOM selection drawn for it (the mounted part). */
type VirtualSelection = {
  start: Edge; end: Edge; shown: { start: [Node, number]; end: [Node, number] } | null
  /** One object for a selection and its copies (moved with the blocks): a Tab replaced it, so an input that took it before that acts at the caret the Tab left. */
  fate?: { isReplaced: boolean }
}
/** A selection taken at a key press or a click. */
type CapturedSelection = { selected: VirtualSelection | null; places: [Place, Place] | null }
/**
 * What waits for its turn: its places are moved, in place, with every edit made before it (onSpliced). `isLoose`: its ends are two
 * carets (a selection kept, a format), not text to be replaced. `moves`: the user's caret moves counted when it was taken.
 */
interface WaitingRange { places: readonly [Place, Place] | null; selected?: VirtualSelection | null; isLoose?: boolean; moves?: number }
/** Paragraphs an undo changed: `splice` gets its `replaced` once it is read; `was`: their texts before it (null: not known); `others`: the other views' edits till then. */
interface UntoldChange { splice: FastDocViewSplice; was: string[] | null; others: number }

class RefusedEdit extends Error {}

const elementOfNode = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
/** Line breaks in pasted text: CR LF, CR, vertical tab, form feed, line / paragraph separators. */
const PASTED_LINE_BREAK = new RegExp('\\r\\n?|[\\v\\f' + String.fromCharCode(0x2028, 0x2029) + ']', 'g')
/** Control characters a .docx cannot hold in text (the tab and line breaks are handled before). */
const PASTED_CONTROL = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(8) + String.fromCharCode(14) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']', 'g')
const NAVIGATION_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

/** An input the editor replays once the caret is where it belongs (keys typed while a new row was still mounting). */
export interface FastDocViewReplayedInput {
  type: string
  data: string | null
  /** The user's caret moves counted when it was pressed (queue): after another one it still goes where the caret was then (leftAt). */
  moves?: number
  /** A key the editor handles itself (undo, Tab, Ctrl+Home...): run in its turn, after the keys typed before it. */
  action?: () => void
  /** A cut queued with its range taken at the key press (run at close too, as one copy + replace). */
  cut?: CapturedSelection
  /** Called when the input is taken out of the queue unmade (its keys dropped, or typed another way at close). */
  onTaken?: () => void
}

/** The refusal reasons the page names (DocxEditRefusal); any other is 'Other'. ChangedOutside: a big file changed on disk during edits. */
const EDIT_REFUSAL_REASONS = ['Field', 'TrackedChange', 'Style', 'StyleName', 'ChangedOutside', 'NotRectangle', 'TooManyColumns'] as const
export function editRefusalReason(told: unknown): (typeof EDIT_REFUSAL_REASONS)[number] | 'Other' {
  return (EDIT_REFUSAL_REASONS as readonly unknown[]).includes(told) ? told as (typeof EDIT_REFUSAL_REASONS)[number] : 'Other'
}

export function useFastDocViewEditor(options: {
  session: FastDocViewEditingSession
  fastDocument: Pick<ReturnType<typeof useFastDocViewDocument>,
    'blockAt' | 'isBlockFresh' | 'blockCount' | 'drawLocally' | 'redrawFromFile' | 'drawingAgainFailed' | 'refetchBlocks' | 'refetchRange' | 'onSpliced' | 'onWholeChange' | 'readBlocks' | 'origin' | 'summary'>
  /** The view's scrolling element: the editing host (the continuous view's scroller, or the Pages view's). */
  host: Ref<HTMLElement | null>
  /** Block `index`'s text root to work in, when the view draws a block more than once (the Pages view); undefined: the one drawn. */
  blockElement?: (index: number) => HTMLElement | null | undefined
  /** The Pages view: the copy of table `index` whose page shows the text at `offset` (null: no page drawn now); undefined in the continuous view. */
  copyShowing?: (index: number, offset: number) => HTMLElement | null | undefined
  /** Brings a row into view (the caret's after an edit). */
  revealIndex: (index: number) => void
  /** Lands on a row anywhere in the document (Ctrl+Home / End). */
  scrollToIndex: (index: number, align: 'start' | 'end') => void
  /** A note being typed in: its text not sent yet goes as an edit now (a close or save comes next); resolves once all of it is sent. */
  beforeFlush?: () => Promise<void> | undefined
}) {
  const { session, fastDocument, host } = options
  const hostWindow = useHostWindow()
  // A frame, or sooner when frames stop (the window hidden, or the editor closing): a caret wait never hangs a flush.
  let framesStopped = false
  let releaseFrameWaits: () => void = () => {}
  let framesReleased = new Promise<void>((resolve) => { releaseFrameWaits = resolve })
  const nextFrame = () => framesStopped || hostWindow.document.visibilityState === 'hidden' ? Promise.resolve()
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
  function placeOf(node: Node, offset: number): Place | null {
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
    if (!text.contains(node)) return { block, offset: node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : domText(text).length, fields: node.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING ? 0 : Infinity }
    return { block, offset: domOffset(text, node, offset), fields: fieldPartsBefore(text, node, offset) }
  }

  function selectionPlaces(): [Place, Place] | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0) return null
    const range = selection.getRangeAt(0)
    const start = placeOf(range.startContainer, range.startOffset)
    if (range.collapsed) return start ? [start, { ...start }] : null      // one place, read once
    const end = placeOf(range.endContainer, range.endOffset) ?? (start ? bodyEndBefore(range.endContainer) : null)
    return start && end ? [start, end] : null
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
    if (lastText !== undefined) return { block: lastBlock, offset: lastText.length }
    const roots = [...host.value?.querySelectorAll<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ?? []]
    const last = roots.filter((root) => root.compareDocumentPosition(endnote) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    const row = last?.closest<HTMLElement>(BLOCK_ROW)
    return last && row ? { block: rowBlock(row), offset: domText(last).length, fields: Infinity } : null
  }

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
  function selectVirtual(start: Edge, end: Edge, draw: (selection: Selection, root: HTMLElement) => void): void {
    sendTyping()
    modelCaret = null      // a selection made now (by the user or put back by code) is where the next key goes
    const root = host.value
    const selection = hostWindow.getSelection()
    virtual = { start, end, shown: null, fate: { isReplaced: false } }
    if (!root || !selection) return
    draw(selection, root)
    if (selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    virtual.shown = { start: [range.startContainer, range.startOffset], end: [range.endContainer, range.endOffset] }
  }

  function selectAll(): void {
    selectVirtual('documentStart', 'documentEnd', (selection, root) => selection.selectAllChildren(root))
  }

  /** Ctrl+Shift+Home / End: the selection reaches the document's start / end from where it is anchored now. */
  function extendToDocumentEdge(toEnd: boolean, movesBefore = caretMoves): void {
    const selection = hostWindow.getSelection()
    const anchorNode = selection?.anchorNode
    if (!selection || !anchorNode) return
    const anchorOffset = selection.anchorOffset
    // the selection's anchor stays; a virtual selection's own anchor is the end that does not move; the model's caret
    // when the queued inputs set one (cursor.ts: the cursor state is the model's; run in turn after them, inTurn)
    const anchor: Edge | null = virtual ? (toEnd ? virtual.start : virtual.end) : modelCaretFor(movesBefore) ?? placeOf(anchorNode, anchorOffset)
    if (!anchor) return
    selectVirtual(toEnd ? anchor : 'documentStart', toEnd ? 'documentEnd' : anchor, (shown, root) =>
      shown.setBaseAndExtent(anchorNode, anchorOffset, root, toEnd ? root.childNodes.length : 0))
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
    return { block: last, offset: (await session.paragraphText(last, true)).length }
  }

  async function placeOfEdge(edge: Edge): Promise<Place> {
    return edge === 'documentStart' ? { block: 0, offset: 0, inModel: true } : edge === 'documentEnd' ? { ...await documentEnd(), inModel: true } : edge
  }

  /** The ends of what an input acts on: the virtual selection's (`snapshot`, taken when the input came), else the DOM's. */
  async function rangeOf(snapshot: VirtualSelection | null): Promise<[Place, Place] | null> {
    if (snapshot?.fate?.isReplaced) {
      const caret: Place | null = modelCaret && { ...modelCaret, from: undefined, inModel: true }
      return caret ? [caret, caret] : placesNow()
    }
    if (snapshot) return [await placeOfEdge(snapshot.start), await placeOfEdge(snapshot.end)]
    return placesNow()
  }

  /** The last block a join changes, counted before the page draws it (the page's count then still has it). */
  let joinLast: number | null = null

  /** The edit's shape as the notebook counts it: the page's block count, and the last block it changes. */
  function shapeOf(action: FastDocViewEditAction): { before: number; last: number } {
    const before = count()
    switch (action.action) {
      // a note: its paragraph's page alone (the endnotes after the text are drawn again by notesChanged)
      case 'text': case 'split': case 'insertTable': case 'splitCell': case 'note': return { before, last: action.block }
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
    const change = textChangeBetween(place.shown, text)
    return isRangeEnd && change.offset >= place.offset ? place.offset : caretAfterTextChange(place.offset, change)
  }
  /** What is selected from `start` to `end`, as the text at its ends shows it (undefined: not read from the drawing). */
  const shownBetween = (start: Place, end: Place) => start.block === end.block ? start.shown?.slice(start.offset, end.offset)
    : [start.shown?.slice(start.offset), end.shown?.slice(0, end.offset)].join('\n')

  /**
   * The length of `place`'s paragraph, when its drawing shows its text as the file holds it (as it was when
   * the place was read, `shown`: an IME may compose there since). A row not mounted (a selection's far end) is the service's to check.
   * A drawing found to differ is fetched from the file again first (a stale drawing never makes a paragraph uneditable); still differing (a list
   * number, a field), the edit is refused.
   */
  async function checkEditable(place: Place, isRangeEnd = false): Promise<number> {
    const length = await editableLength(place, isRangeEnd)
    if (place.isLost) throw new RefusedEdit()
    return length
  }
  async function editableLength(place: Place, isRangeEnd: boolean): Promise<number> {
    const kind = kindAt(place.block)
    if (kind !== undefined && !isTextKind(kind)) throw new RefusedEdit()
    const text = await textAt(place)
    const element = blockElement(place.block)
    const isIn = (element: HTMLElement, text: string) => {
      const offset = offsetInText(place, element, text, isRangeEnd)
      if (offset === null) return null
      place.offset = offset
      if (!place.inModel && place.shown !== undefined) place.shown = text
      return text
    }
    if (!element || isIn(element, text) !== null) return text.length
    // read from the drawing, and never drawn from the file before this edit
    if (place.shown !== undefined && !place.inModel && isBlockHeld(place.block)) throw new RefusedEdit()
    fastDocument.refetchBlocks([place.block])
    // the edit's offsets come from the drawing: never send them against different text (refused, even while hidden)
    const drawn = await whenDrawn(place, text, isIn)
    if (drawn === null) throw new RefusedEdit()
    return drawn.length
  }

  /**
   * A place read from a table's drawing as the file's text counts it, for what needs only its cell paragraph (a table command,
   * a paragraph's format, the ends of a copy): a cell that shows a link does not stop these.
   */
  async function placeInFile(place: Place): Promise<Place> {
    if (kindAt(place.block) !== 'table') return place
    const text = await textAt(place, true)
    const element = blockElement(place.block)
    if (!element) return place
    const inFile = (element: HTMLElement, text: string) => offsetInText(place, element, text) ?? sameCellParagraph(domText(element), text, place.offset)
    const offset = inFile(element, text) ?? await whenDrawn(place, text, inFile, true)
    if (offset === null) throw new RefusedEdit()
    return { block: place.block, offset }
  }

  /**
   * A place read from the drawing as the file's text counts it, for a run format: a field or a link drawn in the paragraph
   * does not stop the text around it (placeInText). A drawing that tells no place is fetched again first, then refused.
   */
  async function placeToFormat(place: Place): Promise<Place> {
    const element = blockElement(place.block)
    if (!element) {
      // scrolled away: how it was drawn is not known, so a paragraph holding a field is refused, but for its start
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
    return { block: place.block, offset }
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
   * The ends of a copy as the file counts them. In a cell whose drawing shows more than the file's text (a link) the place in
   * it is not known: the whole cell paragraph is copied. A table the service does not edit is copied whole by it.
   */
  async function copyEnds(start: Place, end: Place): Promise<[Place, Place]> {
    const inFile = async (place: Place, isEnd: boolean): Promise<Place> => {
      const element = kindAt(place.block) === 'table' ? blockElement(place.block) : null
      if (!element) return place
      let text: string
      try { text = await session.paragraphText(place.block) } catch (error) {
        if (formatRefusal(error)) return place
        throw error
      }
      const drawn = domText(element)
      const at = cellParagraphIn(drawn, text, place.offset)
      if (!at) return place
      const within = place.offset - lineAround(drawn, place.offset).start
      const offset = at.isSame ? at.offset : isEnd ? (within === 0 ? at.start : at.end) : (within === at.length ? at.end : at.start)
      return { block: place.block, offset }
    }
    return [await inFile(start, false), await inFile(end, true)]
  }

  /** Block `block`'s drawing `drawn` is the file's as it was last fetched (a link's text in it, which the file's text does not count): waiting for another is in vain. */
  function isDrawnAsFetched(block: number, drawn: string): boolean {
    const html = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
    if (html === undefined) return false
    return htmlText(html) === drawn
  }
  /** What a drawing of `html` shows. */
  function htmlText(html: string): string {
    const fetched = hostWindow.document.createElement('template')      // inert: no picture in it loads
    fetched.innerHTML = `<div>${html}</div>`
    return domText(fetched.content.firstElementChild!)
  }

  /** `typed`: fields of a one-paragraph "text" edit (a caret format, a continued typing step). */
  function replace(start: Place, end: Place, text: string, typed?: TypedTextFields): Promise<Place> {
    return replaceLines(start, end, [text], undefined, typed)
  }

  /**
   * [start, end) becomes `lines`: within one paragraph one "text" edit, else one "replace" from end to end - only the two
   * ends are checked (the blocks between need not be mounted; the service checks them).
   */
  async function replaceLines(start: Place, end: Place, lines: string[], paragraphs?: FastDocViewPastedParagraph[], { ofSelection, ...typed }: TypedTextFields = {}): Promise<Place> {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)      // moved with what other views do while its paragraphs are read
    try {
      // a selection ending in body-level markup (the final section break) ends at the paragraph before's end
      if (kindAt(end.block) === 'other') {
        const previous = previousParagraph(end.block)
        if (previous < start.block) throw new RefusedEdit()
        end = { block: previous, offset: (await session.paragraphText(previous)).length, inModel: true }
        waited.places = [start, end]
      }
      const selected = shownBetween(start, end)
      if (end !== start) await checkEditable(end, !samePlace(start, end))
      await checkEditable(start)
      if (shownBetween(start, end) !== selected) throw new RefusedEdit()      // another view changed what was selected, not drawn here yet
      if (end.isLost) throw new RefusedEdit()
      const isOneText = start.block === end.block && lines.length === 1 && !paragraphs
      const selection = ofSelection && !samePlace(start, end) ? { ofSelection } : {}
      const startsInTable = kindAt(start.block) === 'table'
      if (isOneText) {
        if (end.offset > start.offset || lines[0]!.length > 0)
          await editHere({ action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text: lines[0]!, ...typed, ...selection })
      } else await editHere(paragraphs
        ? { action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines, paragraphs, ...selection }
        : { action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines, ...selection })
      // new lines in a table's cell are paragraphs of that cell: the same block. (A selection from a table's very start to a
      // later block takes the whole table out: the lines are paragraphs of the document then.)
      if (startsInTable && (start.block === end.block || start.offset > 0))
        return { block: start.block, offset: start.offset + lines.reduce((length, line) => length + line.length, lines.length - 1) }
      return lines.length === 1
        ? { block: start.block, offset: start.offset + lines[0]!.length }
        : { block: start.block + lines.length - 1, offset: lines.at(-1)!.length }
    } finally {
      waiting.delete(waited)
    }
  }

  /** Pasted text as plain lines over [start, end), the selection: a vertical tab / form feed breaks a line; other control characters but the tab dropped. */
  function insertLines(start: Place, end: Place, text: string): Promise<Place> {
    return replaceLines(start, end, text.replace(PASTED_LINE_BREAK, '\n').replace(PASTED_CONTROL, '').split('\n'), undefined, { ofSelection: true })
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
  async function levelsDrawn(target: CapturedSelection, blocks: number[], before: (string | null)[], acts: number): Promise<void> {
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
    for (let tries = 0; tries < 300 && userActs === acts; tries++) {
      await nextFrame()
      if (blocks.every(isDrawn) && (tries >= 60 || drawingsOf(blocks).some((html, index) => html !== null && html !== before[index]))) return
      if (tries === 0 && !target.selected && !blockElement(blocks[0]!)) options.revealIndex(blocks[0]!)
    }
  }
  /**
   * Tab / Shift+Tab over a selection of several paragraphs, or of one item from its start: every list item in it moves a
   * level, one edit and one undo step, the selection kept; plain paragraphs between stay (LibreOffice docnum.cxx
   * SwDoc::NumUpDown changes the nodes with a list rule alone; what Word does with them: no source found). An item at its
   * first / last level stays there (LibreOffice then changes none). False: no list item in it, nothing was changed.
   */
  async function changeListLevels(target: CapturedSelection, range: [Place, Place], steps: number, acts: number): Promise<boolean> {
    const [start, end] = range
    // a selection that ends before the last paragraph's first character takes nothing of it (its end mark is not selected),
    // but one to the document's end takes its last paragraph, empty too
    let last = end.block
    if (last > start.block && ((end.offset === 0 && target.selected?.end !== 'documentEnd') || kindAt(last) === 'other')) last = Math.max(start.block, previousParagraph(last))
    // a table alone has no item to move (the service refuses it)
    if (last === start.block && (kindAt(last) ?? 'paragraph') !== 'paragraph') return false
    const before = drawingsOf([start.block, end.block])
    // (what an undo and a redo select again: to the end of the last paragraph taken)
    const [first, final] = follow({ ...start }, last === end.block ? { ...end } : { block: last, offset: 0 })
    if (last !== end.block && kindAt(last) !== 'table') final.offset = (await session.paragraphText(last, true)).length
    if (first.isLost || final.isLost) throw new RefusedEdit()
    try {
      const result = await editHere({ action: 'paragraph', ...formatPlaces(first, final), indentSteps: steps, listItemsOnly: true })
      if (!result.hasListItem) return false
    } catch (error) {
      const refusal = formatRefusal(error)
      if (!refusal) throw error
      showToast(refusal, { variant: 'error', duration: 6000 })
    }
    void levelsDrawn(target, [start.block, end.block], before, acts).then(() => restoreSelection(target, range, null, acts))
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
  async function enterAt(at: Place): Promise<Place> {
    if (at.offset === 0 && await isEmptyListItem(at.block)) return leaveList(at.block)
    return replaceLines(at, at, ['', ''])
  }

  /**
   * A Space just typed, the caret at `at`: a list marker before it, in a paragraph that is no list item, becomes the list
   * (fastDocViewTypedLists.ts) - an edit of its own, so one undo gives the typed text back. The caret after it.
   */
  async function listFromMarker(at: Place): Promise<Place> {
    if (at.offset > LONGEST_TYPED_LIST_MARKER || !session.paragraphLooks || kindAt(at.block) === 'table') return at      // no lists in cells
    const list = typedListMarker((await session.paragraphText(at.block)).slice(0, at.offset))
    if (!list || await isListItem(at.block)) return at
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

  /** The drawn caret is in a list item (or a paragraph that may be one: isEmptySectionEnd) and `type` acts on the item: Backspace at its start, Enter when it is empty. */
  function isListItemKey(type: string, at: Place): boolean {
    if (at.offset !== 0 || (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteWordBackward')) return false
    const element = blockElement(at.block)
    if (!element || !(element.querySelector(`.list-marker, [${UNLABELLED_ITEM_ATTRIBUTE}]`) || isEmptySectionEnd(element))) return false
    return type !== 'insertParagraph' || ((typing?.block === at.block ? typing.text : textKnownHere(at.block) ?? domText(element)) === '' && showsOnlyItsLabel(element))
  }
  /** A marker the page's last key completed, made a list once the browser drew the key (onInput). */
  let typedMarkerAt: Place | null = null

  /**
   * A Backspace (`side` backward) or a Delete, made beside the letter the caret stood at when the key was pressed (VS Code takes it at the key:
   * cursorDeleteOperations.ts deleteLeft / deleteRight), whatever another view typed right there since. That view took the letter out itself:
   * nothing is left to delete, never the letter that stands there now.
   */
  async function deleteBeside<T>(caret: Place, side: keyof CaretSides, work: (at: Place) => Promise<T>): Promise<T | Place> {
    const letter = (caret.sides ??= sidesOf(caret))[side]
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
  function sidesOf({ block, offset }: Place): CaretSides {
    return { backward: offset > 0 ? [{ block, offset: offset - 1 }, { block, offset }] : block > 0 ? [{ block: block - 1, offset: Infinity }, { block, offset }] : undefined,
      forward: [{ block, offset }, { block, offset: offset + 1 }] }
  }

  const deleteBackward = (caret: Place): Promise<Place> => deleteBeside(caret, 'backward', deleteBefore)
  const deleteForward = (caret: Place): Promise<Place> => deleteBeside(caret, 'forward', deleteAfter)

  async function deleteBefore(at: Place): Promise<Place> {
    if (at.offset > 0) {
      const { shown, offset } = at
      await checkEditable(at)
      const text = await textAt(at)
      if (!at.inModel && shown !== undefined && text[at.offset - 1] !== shown[offset - 1]) {      // another view's edit there, not drawn here yet
        const change = textChangeBetween(shown, text)
        if (change.length > 0 || change.offset !== offset) return at      // it took the letter out
        at.offset = offset      // it typed right after the letter
      }
      if (text[at.offset - 1] === CELL_MARK) return at       // a cell's start: cells are never joined
      const length = at.offset >= 2 && /[\uDC00-\uDFFF]/.test(text[at.offset - 1]!) && /[\uD800-\uDBFF]/.test(text[at.offset - 2]!) ? 2 : 1
      return replace({ ...at, offset: at.offset - length }, at, '')
    }
    // at a list item's start the marker goes first (LibreOffice edtwin.cxx KEY_BACKSPACE), the next Backspace joins
    if (await isListItem(at.block)) return leaveList(at.block)
    const previous = previousParagraph(at.block)
    if (previous < 0 || kindAt(previous) === 'table' || kindAt(at.block) === 'table') return at      // a table is never joined to the text beside it
    const [to] = follow({ block: previous, offset: 0, inModel: at.inModel })
    to.offset = await checkEditable(to)
    await checkEditable(at)
    await editHere({ action: 'join', block: to.block })
    return to
  }

  async function deleteAfter(at: Place): Promise<Place> {
    const shown = at.inModel ? undefined : at.shown?.[at.offset]
    const length = await checkEditable(at)
    const text = await textAt(at)
    if (shown !== undefined && text[at.offset] !== shown) return at      // (as in deleteBefore)
    if (at.offset < length) {
      if (text[at.offset] === CELL_MARK) return at
      const size = /[\uD800-\uDBFF]/.test(text[at.offset]!) && at.offset + 1 < length ? 2 : 1
      return replace(at, { ...at, offset: at.offset + size }, '')
    }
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
  let typing: { block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number } } | null = null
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
  function typedChange({ sentText, text, caret, over }: NonNullable<typeof typing>): FastDocViewTextChange & { ofSelection?: true } {
    if (over) return { ...over, text: text.slice(over.offset, text.length - (sentText.length - over.offset - over.length)), ofSelection: true }
    return textChangeBetween(sentText, text, caret)
  }

  /** Sends the typed paragraph's text as one edit (the part that changed). `redraw`: the owner draws the blocks from the file next. */
  function sendTyping(redraw = false): void {
    if (!typing) return
    const { block, sentText, text, continuesUndoStep } = typing
    const change = typedChange(typing)
    typing = null
    // no net change (a character typed over itself): let go as releaseSent lets go - a redraw skipped while it was held comes now
    if (text === sentText) { undoUnknown(); if (!isBlockHeld(block)) fastDocument.refetchBlocks([block]); return }
    if (redraw) lastTyping = null
    // held from now until the file holds it: a fetch meanwhile would draw the text without it
    const held = { block }
    const flight = sentInFlight.send(block, text)
    const landed = () => sentInFlight.landed(flight)
    holdSent(block, 1)
    sentHolds.add(held)
    if (!redraw) typedInRow(block, sentText, change)
    editTrail('typing sent', () => ({ block, ...change, sentLength: sentText.length, newLength: text.length, redraw, shown: blockElement(block) ? domText(blockElement(block)!) : null }))
    let sent: Promise<FastDocViewEditResult>
    try {
      sent = editHere({ action: 'text', block, ...change, continuesUndoStep: continuesUndoStep && !redraw },
        redraw ? undefined : { text, origin: fastDocument.origin }, true)
    } catch (error) {
      sent = Promise.reject(error)
    }
    sent.then(() => { landed(); releaseSent(held) }, (error) => {
      landed()
      releaseSent(held)
      drawnEditFailed(error)
    }).catch((error) => console.error('[FastDocView] after a typed edit was saved, releasing its row failed', { block, error }))
  }

  /**
   * Another view changed the paragraph typed in, and the typing is not sent: it becomes an edit that waits its turn like any other, its
   * place moved with that change. Told only that the paragraph changed: it goes in when the paragraph's text is still what was typed on,
   * else it is refused and told. The row keeps its drawing till then, and the keys typed meanwhile go after it. The edit and the places that
   * wait are returned.
   */
  function handOverTyping(): { waited: WaitingRange; action: FastDocViewEditAction } {
    const { block, sentText, text } = typing!
    const change = typedChange(typing!)
    const at: [Place, Place] = [{ block, offset: change.offset }, { block, offset: change.offset + change.length }]
    const waited: WaitingRange = { places: at }, held = { block }
    // (a click since the last key put the caret elsewhere)
    const drawnCaret = selectionPlaces()?.[1], isCaretHere = typedCaret?.block === block && (!drawnCaret || samePlace(drawnCaret, typedCaret))
    typing = null
    typedCaret = null
    const flight = sentInFlight.send(block, text)
    flight.unknown = true
    holdSent(block, 1)
    sentHolds.add(held)
    waiting.add(waited)
    run(async () => {
      try {
        if (at[0].isLost && await session.paragraphText(at[0].block) !== sentText) throw new RefusedEdit()
        const [{ block, offset }, end] = at
        if (change.length || change.text) await editHere({ action: 'text', block, offset, length: end.offset - offset, text: change.text, ...(change.ofSelection && { ofSelection: true }) })
        return isCaretHere ? { block: at[0].block, offset: at[0].offset + change.text.length } : null
      } finally {
        waiting.delete(waited)
        sentInFlight.landed(flight)
        releaseSent(held)
      }
    })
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

  /** A drawn edit failed: the page shows what the file does not hold; drawn from the file again. */
  function drawnEditFailed(error: unknown): void {
    // after a failed one the owner skips the rest until the page is drawn from the file: that runs, or it failed and is tried again
    if (error instanceof FastDocViewEditSkipped) return drawAgain()
    console.error('[FastDocView] an edit could not be saved', error)
    typing = null
    typedRootDirty()
    sentInFlight.allUnknown()        // drawn from the file again: the flights still out land later (and go then)
    lastTyping = null
    showToast(error instanceof RefusedEdit ? t('notebooks.cannotEditHere') : messageOf(error), { variant: 'error', duration: 6000 })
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
  /** The text root the page's last key was typed into (kept when a redraw takes it out: the Pages view may put it back). */
  let lastTypedInto: HTMLElement | null = null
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
    if (composedRoot && !element?.contains(composedRoot)) compositionDropped()      // the other view shown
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

  function typeInPage(type: string, text: string, start: Place | null, end: Place | null): boolean {
    refusedBecause = 'other'
    const refuse = (why: string) => { refusedBecause = why; return false }
    if (pendingInputs > 0) return refuse('pending')
    if (virtual || !start || !end) return refuse('no place')
    if (start.block !== end.block) return refuse('several blocks')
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
        : type === 'deleteContentBackward' || type === 'deleteContentForward' || type === 'deleteWordBackward' || type === 'deleteWordForward' ? 'delete'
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
    const block = start.block
    const sentText = drawnTextKnown(block)
    if (sentText === null) return refuse(typing?.block === block ? 'typing' : !isTextKind(kindAt(block)) ? `not a paragraph (${kindAt(block) ?? 'unknown'})`
      : sentInFlight.stateOf(block) === 'unknown' ? 'flight unknown' : !blockElement(block) ? 'not drawn' : 'drawing differs')
    const shown = typing?.block === block ? typing.text : sentText
    // a cell's paragraph is its own line: nothing typed over its edge, nor emptied, by the browser
    if (crossesCellParagraph(shown.slice(start.offset, end.offset))) return refuse('over cells')
    const line = lineAround(shown, start.offset)
    if (kind === 'delete' && (end.offset === start.offset || line.end - line.start - (end.offset - start.offset) <= 0)) return false
    const backward = type === 'deleteContentBackward' || type === 'deleteWordBackward'
    const from = backward ? end.offset : start.offset
    // over a selection: a step of its own (coreCommands.ts BaseMoveToCommand.runCoreEditorCommand: making one pushes a stack element)
    const isOver = start.offset !== end.offset && !hostWindow.getSelection()?.isCollapsed
    const continues = !isOver && !!lastTyping && lastTyping.block === block && lastTyping.kind === kind && lastTyping.caret === from
      && (kind === 'delete' || start.offset === end.offset) && !(kind === 'insert' && lastTyping.endsWithSpace && !/^\s/.test(text))
    if (typing && (typing.block !== block || !continues || (typing.over && kind === 'delete'))) sendTyping()      // (a Backspace on takes letters before `over`)
    if (!typing) {
      const known = drawnTextKnown(block) ?? sentText
      typing = { block, sentText: known, text: known, kind, continuesUndoStep: continues, ...(isOver && { over: { offset: start.offset, length: end.offset - start.offset } }) }
      canUndo.value = true
      canRedo.value = false
    }
    // the key applied to the typed text now (the browser draws it; the text sent is this one)
    const typed = typing
    typed.text = typed.text.slice(0, start.offset) + (kind === 'insert' ? text : '') + typed.text.slice(end.offset)
    lastTyping = { block, kind, caret: start.offset, endsWithSpace: kind === 'insert' && /\s$/.test(text) }
    // where this key leaves the caret in the typed text (the model's caret while the typing is the paragraph's truth)
    typedCaret = { block, offset: kind === 'insert' ? start.offset + text.length : Math.min(start.offset, end.offset) }
    typing.caret = typedCaret.offset
    // the drawing shows this typing once the browser draws the key: the fast path's truth moves with it
    const typedInto = blockElement(block)
    lastTypedInto = typedInto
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
  /** The user's caret moves (caretMoves) when the caret landing now was sent there: one more, and lastCaret is where the user put it. */
  let landingMoves = 0
  /** A notebook just made: its start caret not placed yet (keys wait in the replay, as for a caret landing). */
  let startPending = !!session.startCaret
  let pendingInputs = 0

  /** Types one replayed input at the caret (it goes through beforeinput again; a paste as lines). */
  function typeReplayed(input: FastDocViewReplayedInput): void {
    editTrail('replayed', () => ({ type: input.type, data: input.data, action: !!input.action, caretMoves, modelCaretMoves, modelCaret, active: hostWindow.document.activeElement === host.value }))
    const outer = pressedAt
    pressedAt = input.moves ?? outer
    try { typeReplayedAt(input) } finally { pressedAt = outer }
  }
  function typeReplayedAt(input: FastDocViewReplayedInput): void {
    if (input.action) { input.action(); return }
    if (input.type === 'historyUndo' || input.type === 'historyRedo') { undoOrRedo(input.type === 'historyRedo'); return }
    const left = leftPlaces()
    if (left && input.type === 'deleteByCut') {
      copyCaptured({ selected: null, places: left }, true).catch((error) => console.error('[FastDocView] a queued cut failed', error))
      return
    }
    if (left) { typeReplayedIntoModel(input, left); return }
    // select all (or Ctrl+Shift+Home / End) made while keys waited: the key replaces all of it, as onBeforeInput does, not
    // its drawn rows
    if (virtual && input.type !== 'deleteByCut') {
      const selected = virtual
      virtual = null
      typeReplayedIntoModel(input, null, selected)
      return
    }
    // Typed at the drawn caret only when the editing host has the focus and the caret is in its text (the focus in the
    // find box or the note editor: not that box's caret). Otherwise the key goes to the model at the caret's last place (VS Code types into the model, whatever the DOM does); none known: dropped, told.
    // A key that waited for an edit goes where that edit left the model's caret (VS Code: the model's cursor, not the
    // drawing's, which may lag a redraw behind); resolved when its own turn comes, after the inputs queued before it.
    if (modelCaretFor(caretMoves) && input.type !== 'deleteByCut') {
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
      for (const left of [input, ...taken]) left.onTaken?.()
      const dropped = taken.length + 1
      console.warn(`[FastDocView] ${dropped} typed key(s) dropped: the caret did not land in the text`)
      showToast(t('notebooks.cannotEditHere'))
      return
    }
    if (input.type === 'insertFromPaste' || input.type === 'insertFromDrop') {
      const text = input.data ?? ''
      run(async () => {
        const at = placesNow() ?? places
        return insertLines(at[0], at[1], text)
      }, false, { places })
      return
    }
    // a cut replayed is not typed: the clipboard is the user's at that moment only
    if (input.type === 'deleteByCut') {
      // the cut event queues its own captured range (below); a bare one cuts the selection now, queued in order
      const captured = captureSelection()
      if (captured) copyCaptured(captured, true).catch((error) => console.error('[FastDocView] a queued cut failed', error))
      return
    }
    // VS Code: a replayed key edits the model at the place read now, before anything draws it. Never execCommand: Chromium
    // fires no beforeinput for it, so the browser drew the key unseen and the place read after it was one past the model
    // (run 49450731951: a key sent at offset 4 of a 3-character paragraph)
    typeReplayedIntoModel(input, places)
  }

  /** A replayed key typed as a model edit over [start, end) (no page typing): text, Enter, the deletes, word deletes too. */
  function typeReplayedIntoModel(input: FastDocViewReplayedInput, at: [Place, Place] | null, selected: VirtualSelection | null = null): void {
    const data = input.data ?? ''
    const type = input.type
    const queuedMoves = movesPressed()
    run(async () => {
      const [start, end] = at ?? (selected ? await rangeOf(selected) : null) ?? modelRangeFor(queuedMoves) ?? (lastCaret ? [lastCaret, lastCaret] : [null, null])
      if (!start || !end) {
        console.warn('[FastDocView] a queued key was dropped: no caret place is known', type)
        return null
      }
      follow(start, end)
      const collapsed = start.block === end.block && start.offset === end.offset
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
        case 'insertFromPaste': case 'insertFromDrop': return insertLines(start, end, data)
        case 'insertLineBreak': return replace(start, end, '\n', { ofSelection: true })
        case 'insertParagraph': return collapsed ? enterAt(start) : replaceLines(start, end, ['', ''], undefined, { ofSelection: true })
        case 'deleteContentBackward': return deleteBackward(start)
        case 'deleteContentForward': return deleteForward(start)
        case 'deleteWordBackward': case 'deleteWordForward': return deleteWordAt(start, type === 'deleteWordBackward')
        default:
          console.warn('[FastDocView] a queued input of an unknown kind was dropped', type)
          return null
      }
    }, type === 'insertText' || type === 'insertReplacementText', { places: at, selected })
  }
  const replay = new FastDocViewInputReplay<FastDocViewReplayedInput>(() => startPending || awaitingCaret > 0 || pendingInputs > 0, () => new Promise((resolve) => hostWindow.requestAnimationFrame(resolve)), typeReplayed)
  /** Puts an input behind the ones that wait, with the count of the user's caret moves it is pressed at. `at`: its places, moved while it waits. */
  function queue(input: FastDocViewReplayedInput, at?: WaitingRange | null): void {
    if (!at) { replay.push({ moves: caretMoves, ...input }); return }
    const { action, onTaken } = input, taken: WaitingRange = { ...at, moves: caretMoves }
    readFromDrawing(taken)
    waiting.add(taken)
    replay.push({ moves: caretMoves, ...input,
      // (let go after it: what it runs at these places goes on with them as they were moved, readFromDrawing)
      action: action && (() => { try { action() } finally { waiting.delete(taken) } }), onTaken: () => { waiting.delete(taken); onTaken?.() } })
  }
  /** The count the replayed input made now was pressed at; null: none is. */
  let pressedAt: number | null = null
  /** The user's caret moves counted when the input made now was pressed: every edit, caret and place it takes is of then. */
  const movesPressed = () => pressedAt ?? caretMoves

  /**
   * Puts the caret at `place` once its row is drawn (a new row mounts a frame later; with `text`, once it shows the
   * file's text), bringing it into view. Counted from the call on: keys typed meanwhile wait for it.
   */
  function placeCaretWhenDrawn(place: Place, text?: string, fromText?: string): Promise<boolean> {
    awaitingCaret++
    const moves = landingMoves = caretMoves
    selectionMade.value = null
    isUsersSelection = false
    lastCaret = placeOnly(place)      // keys flushed while it lands are typed here
    const changes = caretChanges
    const landing: WaitingRange = { places: [place.from ?? place, place], isLoose: true }
    waiting.add(landing)      // its paragraph's number moves with what other views do meanwhile
    return (async () => {
      try {
        await nextTick()        // the edit drawn first (a row's new HTML would take a caret placed before it)
        for (let tries = 0; tries < 60; tries++) {
          // an IME composes: the caret is the browser's until it ends (`place` is the model's caret, runNow). A row held behind an
          // edit (a word composed, not in the file yet) will not show that edit's `text`: the word's own edit places the caret
          if (compositionStart || (text !== undefined && isBlockHeld(place.block))) return false
          if (place.isLost) return false
          if (caretMoves !== moves) return false      // the user put it elsewhere meanwhile
          // another view changed its paragraph: `text` is not coming, and the caret is placed anew (keepCaretBehind)
          if (text !== undefined && changes !== caretChanges) return false
          const element = elementShowing(place)
          const offset = element && drawnOffset(place, element, text, tries)
          // the selection's other end; not known any more (another view's edit): a bare caret
          const from = place.from?.isLost ? undefined : place.from
          const isOneBlock = from?.block === place.block, fromElement = from && (isOneBlock ? element : elementShowing(from))
          const fromOffset = from && fromElement ? drawnOffset(from, fromElement, isOneBlock ? text : fromText, tries) : from?.offset ?? 0
          if (element && offset !== null && fromOffset !== null) {
            if (from) {
              const start = { block: from.block, offset: fromOffset }, end = { block: place.block, offset }
              if (!selectPlaces(start, end)) {
                const model = modelCaret
                selectFromUndrawn(start, end)
                modelCaret = model      // the keys that wait replace this same selection
              }
              // its rows may be drawn again yet: a format taken back changes no text to wait for
              caretPlace.value = null
              selectionMade.value = [start, end]
              return true
            }
            placeCaret(element, offset)
            // told now, not at the selectionchange to come: a page drawn again before it keeps this caret (keepCaret)
            if (caretPlace.value) caretPlace.value = { block: place.block, offset }
            if (kindAt(place.block) === 'table') revealCaretInTable()
            return true
          }
          if (tries === 0 && !place.isKept) options.revealIndex(place.block)
          await nextFrame()
        }
        const element = blockElement(place.block)
        console.warn('[FastDocView] the caret was not placed: its row was not drawn within 60 frames', {
          place, expectedText: text, mounted: !!element, shownText: element ? domText(element) : undefined })
        return false
      } finally {
        waiting.delete(landing)
        awaitingCaret--
      }
    })()
  }

  /**
   * Where `place`, counted in the file's `text`, is in the drawing `element`; null: that is not the file's drawing yet. With text the
   * file's does not count, or the other way (a link, a field), the two never read the same: they are lined up once it is.
   */
  function drawnOffset(place: Place, element: HTMLElement, text: string | undefined, tries: number): number | null {
    const drawn = domText(element)
    if (text === undefined || drawn === text) return place.offset
    const isTable = kindAt(place.block) === 'table'
    if (!(isTable && tries === 59) && !(tries % 5 === 4 && isDrawnAsFetched(place.block, drawn))) return null
    const aligned = alignDrawing(element, text)
    return aligned.drawnAt(place.offset) ?? (isTable ? sameCellParagraph(text, drawn, place.offset) : null) ?? aligned.nearestBefore(place.offset)
  }

  /** A table may be taller than the window: the caret's own line brought into view (the row alone may be shown without it). */
  function revealCaretInTable(): void {
    const root = host.value
    const selection = hostWindow.getSelection()
    const node = selection?.focusNode
    if (!root || !selection?.rangeCount || !node) return
    // an empty cell's caret has no box of its own: its paragraph's
    const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
    const rect = selection.getRangeAt(0).getClientRects()[0] ?? element?.closest('p, h1, h2, h3, h4, h5, h6')?.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return      // not drawn (a row another page shows)
    const view = root.getBoundingClientRect()
    if (rect.bottom > view.bottom) root.scrollTop += rect.bottom - view.bottom + 8
    else if (rect.top < view.top) root.scrollTop -= view.top - rect.top + 8
  }

  /** placeCaretWhenDrawn, not awaited: a failure logged. */
  function caretSoon(place: Place): void {
    placeCaretWhenDrawn(place).catch((error) => console.error('[FastDocView] placing the caret failed', { place, error }))
  }

  /** There is something to undo / redo, for the ribbon's buttons: as the last edit's result said; null: not known (no edit yet, or another view's since). */
  const canUndo = ref<boolean | null>(null)
  const canRedo = ref<boolean | null>(null)
  const undoUnknown = () => { canUndo.value = canRedo.value = null }
  /**
   * Every edit this editor sends names its view (`madeBy`): the splices it causes - and its own Enter / join drawn here -
   * come back marked as its own (onSpliced `own`), told apart from another view's without a flag held across an await.
   */
  function editHere(action: FastDocViewEditAction, drawn?: Parameters<typeof session.edit>[1], ownTyping = false, joinedAt?: Place): Promise<FastDocViewEditResult> {
    // any edit but the page's own typing changes the typed row's truth other than the drawing did: read it again
    if (!ownTyping) typedRootDirty()
    const sent: SentEdit = { action, isShown: !!drawn || ownTyping, joinedAt, isLost: false }
    sentEdits.add(sent)
    let edited: Promise<FastDocViewEditResult>
    try {
      edited = session.edit(action, drawn, fastDocument.origin, () => {
        sentEdits.delete(sent)
        if (sent.isLost) throw new RefusedEdit()
        return sent.action
      })
    } catch (error) {
      sentEdits.delete(sent)
      throw error
    }
    // a failure is the caller's to tell; text typed on and not sent yet is there to undo
    void edited.then((result) => { sentEdits.delete(sent); canUndo.value = result.canUndo || !!typing; canRedo.value = result.canRedo && !typing },
      () => { sentEdits.delete(sent); undoUnknown() })
    return edited
  }
  /**
   * The edits given to the session whose turn has not come, in order. One rule for every edit, caret and range of this view
   * (onSpliced), VS Code's: they go through each edit made before them (cursor.ts onModelContentChanged -> cursorCollection.ts
   * readSelectionFromMarkers). `isShown`: the page shows it already, so what comes after it stands in the text it left (`joinedAt`:
   * spliceAfter's). `isLost`: its place is not known any more, or both changed the same letters: refused and told.
   */
  interface SentEdit { action: FastDocViewEditAction; isShown: boolean; joinedAt?: Place; isLost: boolean }
  const sentEdits = new Set<SentEdit>()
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
  function structureInPage(type: string, start: Place | null, end: Place | null): boolean {
    if (pendingInputs > 0 || compositionStart || virtual || !start || !end) return false
    if (start.block !== end.block || start.offset !== end.offset) return deleteRangeInPage(type, start, end)
    if (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteContentForward') return false
    sendTyping()
    let first: number, second: number
    if (type === 'insertParagraph') first = second = start.block
    else if (type === 'deleteContentBackward') {
      if (start.offset !== 0) return false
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
    if (type === 'deleteContentForward' && start.offset !== firstText.length) return false
    lastTyping = null
    let caret: Place
    let joinedAt: Place | undefined
    let action: FastDocViewEditAction
    if (type === 'insertParagraph') {
      const halves = splitDrawnParagraph(firstElement, start.offset)
      if (!halves) return false
      fastDocument.drawLocally(first, first, [{ kind: 'paragraph', html: halves[0] }, { kind: 'paragraph', html: halves[1] }])
      session.drawLocally(first, 1, [[first, firstText.slice(0, start.offset)], [first + 1, firstText.slice(start.offset)]])
      action = { action: 'split', block: first, offset: start.offset }
      caret = { block: first + 1, offset: 0 }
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
      session.drawLocally(first, 1, [[first, firstText + secondText]])
      action = { action: 'join', block: first }
      caret = { block: first, offset: firstText.length }
      joinedAt = { block: second, offset: firstText.length }
    }
    // keys typed from now wait for the caret in its row (counted at once, before the row mounts)
    caretAfterDrawnEdit(caret)
    sendDrawn(action, joinedAt)
    joinLast = null
    return true
  }

  function sendDrawn(action: FastDocViewEditAction, joinedAt?: Place): void {
    let sent: Promise<unknown>
    try {
      sent = editHere(action, { origin: fastDocument.origin }, false, joinedAt)
    } catch (error) {
      sent = Promise.reject(error)
    }
    sent.catch(drawnEditFailed)
  }

  /** A delete over paragraphs (Backspace, Delete, cut over a selection): its two ends known as shown; the rows between need not be mounted. */
  function deleteRangeInPage(type: string, start: Place, end: Place): boolean {
    if (!type.startsWith('delete') || start.block === end.block) return false
    sendTyping()
    const startText = drawnParagraphText(start.block), endText = drawnParagraphText(end.block)
    const firstElement = blockElement(start.block), lastElement = blockElement(end.block)
    if (!firstElement || !lastElement || startText === null || endText === null) return false
    const html = cutDrawnParagraphs(firstElement, start.offset, lastElement, end.offset)
    if (html === null) return false
    lastTyping = null
    fastDocument.drawLocally(start.block, end.block, [{ kind: 'paragraph', html }])
    session.drawLocally(start.block, end.block - start.block + 1, [[start.block, startText.slice(0, start.offset) + endText.slice(end.offset)]])
    caretAfterDrawnEdit(start)
    sendDrawn({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines: [''], ofSelection: true })
    return true
  }

  /** The caret of an edit the page drew: the model's at once (an IME or a command begun before its row is drawn starts there), drawn soon. */
  function caretAfterDrawnEdit(place: Place): void {
    modelCaret = place
    modelCaretMoves = caretMoves
    selectionMade.value = null
    caretSoon(place)
  }

  function onInput(event: Event) {
    composedRootNow()
    if (compositionStart) compositionStart.composed = (event as InputEvent).data ?? ''
    const marker = typedMarkerAt
    typedMarkerAt = null
    if (marker && pendingInputs === 0 && !compositionStart) {
      run(() => listFromMarker(marker), false, { places: [marker, marker] })      // the typing goes first (run)
      return
    }
    if (!typing) return
    const element = blockElement(typing.block)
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
  const isInTable = ref(false)
  /** The selection reaches over more than one of its cells (Merge Cells). */
  const isOverCells = ref(false)
  /** The selection was made by a triple click (a paragraph; dragged on: several), not changed by a key since. */
  let isParagraphClicked = false
  /**
   * What the table commands and the formats act on, when an end is in a table. A triple click's selection may end at the start of the paragraph after (the next cell's,
   * seen as a selection of two cells): the end goes back to the end of the paragraph before. VS Code's line commands leave
   * out a last line the selection only touches at its start too (shiftCommand.ts getEditOperations: endColumn === 1).
   * Only after such a click: Shift+Down into an empty cell ends at its start and means that cell.
   */
  function tableRange(places: [Place, Place]): [Place, Place] {
    const [start, end] = places
    if (!isParagraphClicked || samePlace(start, end) || (kindAt(start.block) !== 'table' && kindAt(end.block) !== 'table')) return places
    const element = end.offset > 0 ? blockElement(end.block) : null
    if (element && crossesCellParagraph(domText(element).charAt(end.offset - 1))) return [start, { ...end, offset: end.offset - 1 }]
    const previous = end.offset === 0 ? previousParagraph(end.block) : -1
    const before = previous >= start.block ? blockElement(previous) : null
    return before ? [start, { block: previous, offset: domText(before).length, fields: Infinity }] : places
  }
  function selectionIsOverCells(places: [Place, Place], range: [Place, Place]): boolean {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || samePlace(...range)) return false
    const drawn = selection.getRangeAt(0)
    const showing = range === places ? null : elementShowing(range[1])
    const endNode = range === places ? drawn.endContainer : showing && domPosition(showing, range[1].offset)?.node
    // the cells around an end, the outermost first, by their place in the block (a table over two pages is drawn on each): the table's, the cell's
    const cellsOf = (node: Node | null | undefined) => {
      const cells: [number, number][] = []
      let cell = node && elementOfNode(node)?.closest('td')
      const root = cell?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
      const all = root ? [...root.querySelectorAll('table:not(.paged-repeated-header) td')] : []
      for (; cell && root?.contains(cell); cell = cell.parentElement?.closest('td')) cells.unshift([all.indexOf(cell.closest('table')!.querySelector('td')!), all.indexOf(cell)])
      return cells
    }
    const from = cellsOf(drawn.startContainer), to = cellsOf(endNode)
    const apart = from.findIndex((cell, depth) => cell[1] !== to[depth]?.[1])
    return apart >= 0 && from[apart]![0] === to[apart]?.[0]      // two cells of one table (not two tables in one cell)
  }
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
    const place = { block: previous, offset: text.length }
    const element = blockElement(previous)
    if (element) placeCaret(element, Math.min(place.offset, domText(element).length))
    return place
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
  useEventListener(hostWindow.document, 'selectionchange', () => {
    if (caretOutOfLabel() || caretBeforeMark()) return       // the selection moved: this runs again for the new place
    const followed = usersSelection(), places = followed ?? selectionPlaces()
    // a click or an arrow into the section mark: the caret goes to the text before it (this runs again for the new place)
    if (places && hostWindow.getSelection()?.isCollapsed && caretOutOfBodyMarkup(places[0])) return
    dropCaretFormatAwayFrom(places)
    // the selection moved while no input waits and no caret is landing: the user's (Ctrl+A, a find landing, a note jump,
    // a touch) - the next key goes there, not where the last queued edit left the model's caret
    if (pendingInputs === 0 && awaitingCaret === 0 && !replay.pending) modelCaret = null
    if (virtual && virtual !== keptVirtual && !virtualShown()) virtual = null
    if (places) isCaretGone = false
    caretPlace.value = places && places[0].block === places[1].block && places[0].offset === places[1].offset ? places[0] : null
    // the user's own, in rows that show the file: kept as the editor's is when they are drawn again, till it is put elsewhere
    if (isUsersSelection && places) selectionMade.value = followed || caretPlace.value || virtual ? null : isSelectedBackward() ? [places[1], places[0]] : places
    if (caretPlace.value) lastCaret = caretPlace.value
    // (the selection gone to a field of the ribbon leaves it as it was)
    if (places) {
      const range = tableRange(places)
      isInTable.value = range[0].block === range[1].block && kindAt(range[0].block) === 'table'
      isOverCells.value = isInTable.value && selectionIsOverCells(places, range)
    }
    // the caret's paragraph text fetched ahead, so the first key typed there is drawn by the page too
    if (places && places[0].block === places[1].block && session.knownText(places[0].block) === undefined
        && fastDocument.isBlockFresh(places[0].block) && isTextKind(kindAt(places[0].block)))
      // only for a fresh block: a stale drawing's kind (a whole redraw under way) may name a block that is no paragraph
      // now, which the service refuses. Best effort (the first key reads it anyway): a failure is a warning
      void session.paragraphText(places[0].block).catch((error) => console.warn('[FastDocView] reading the caret\'s paragraph ahead failed', error))
  })
  const keptPlace = () => caretPlace.value ?? selectionMade.value?.[1] ?? null
  const blockOf = (place: Place | null | undefined) => place && fastDocument.blockAt(place.block)
  watch([() => blockOf(keptPlace()), () => blockOf(selectionMade.value?.[0])], () => keepCaret(keptPlace()), { flush: 'post' })
  /** The caret put back at `place` when its drawing went away (its row or page drawn again) while the host has the focus. */
  function keepCaret(place: Place | null): void {
    const root = host.value
    if (!place || !root || hostWindow.document.activeElement !== root) return
    if (selectionMade.value && !compositionStart) { keepSelectionMade(...selectionMade.value); return }
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const anchorElement = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
    if (anchor && root.contains(anchor) && anchor.isConnected && anchorElement?.closest(BLOCK_ROW)) return
    // the editor's own typing wins: its caret (typedCaret, set as each key is typed) over a place read from the selection
    // before the row was drawn again, which may lag the last key (VS Code: the cursor is the model's, not the DOM's)
    const at = typedCaret && typedCaret.block === place.block && !compositionStart ? typedCaret : place
    const element = blockElement(at.block)
    if (element) placeCaret(element, Math.min(at.offset, domText(element).length))
  }

  /** The editor's own selection selected again when the drawing does not show it. Its end scrolled away: not till it is drawn. */
  function keepSelectionMade(start: Place, end: Place): void {
    const shown = virtual ? null : selectionPlaces()
    // (one put back backward stands from its end)
    const isShown = virtual ? virtualShown() : !!shown && [[start, end], [end, start]].some(([from, to]) => samePlace(shown[0], from!) && samePlace(shown[1], to!))
    if (isShown || isSelecting || !elementShowing(end)) return
    const isUsers = isUsersSelection
    if (selectPlaces(start, end)) { isUsersSelection = isUsers; return }
    // keys on their way take the model's selection, which a selection made now would drop (selectVirtual)
    if (pendingInputs === 0 && awaitingCaret === 0 && start.block < end.block) selectFromUndrawn(start, end)
  }

  // The document drawn anew shorter (an "all" change): the caret's places stay inside it.
  watch(count, (blocks) => {
    const clamp = (place: Place | null) => !place || place.block < blocks ? place
      : blocks > 0 ? { block: blocks - 1, offset: 0 } : null
    caretPlace.value = clamp(caretPlace.value)
    lastCaret = clamp(lastCaret)
    modelCaret = clamp(modelCaret)
  })

  // An edit renumbered the blocks (another window's, or an Enter / join drawn here): the editor's places move with them.
  // An undo and another view's edits reach this page as splices (onSpliced below, same-count text changes included:
  // useFastDocViewDocument's non-own branch). A change of the whole content (the 'all' change: reopened, replaced) is
  // not a splice: told on its own (onWholeChange), every flight unknown until it lands.
  onScopeDispose(fastDocument.onWholeChange((own) => {
    sentInFlight.allUnknown()
    typedRootDirty()
    undoUnknown()
    if (own) {      // (where it was is not told either: the places of what was pressed after the input that made it)
      for (const range of waiting) if (running && range.moves !== undefined && range.moves > running.moves) notToldIn(range)
      return
    }
    // another view's, and what it did is not told: nothing that waits goes in at its old place unless its paragraph says what it said
    othersEdits++
    for (const sent of sentEdits) if ('block' in sent.action) sent.isLost = true
    if (typing) handOverTyping()
    for (const range of [...waiting, ...(compositionStart ? [compositionStart] : [])]) notToldIn(range)
    modelCaret = null
  }))
  function notToldIn({ places, selected }: WaitingRange): void {
    for (const place of [...places ?? [], ...(selected ? [selected.start, selected.end] : [])])
      if (typeof place !== 'string' && !place.isLost) place.isLost = 'unlessSame'
  }
  onScopeDispose(() => sentInFlight.clear())
  options.fastDocument.onSpliced((_first, oldLast, newLast, own, textChangeIn, replaced) => {
    const full: FastDocViewSplice = { first: _first, oldLast, newLast, textIn: textChangeIn ?? (() => null), replaced }
    let splice: FastDocViewSplice = own ? { first: _first, oldLast, newLast, textIn: () => 'none' } : full
    // An edit this view makes tells its own caret where it is after it; for all that the user pressed or put after that key, it is an edit
    // made before it like any other: this is the one place where it moves (once: its splice is told once)
    const made = own ? running : null
    const isLater = (moves: number | undefined) => !!made && moves !== undefined && moves > made.moves && !(made.drawnIn === _first && oldLast === newLast)
    const change = made && made.isUndo && !replaced && textChangeIn ? untoldChange(made, full) : null
    if (isUsersSelection && selectionMade.value?.some(({ block }) => textChangeAt(full, block) !== 'none' || movedBlock(full, block) !== block)) selectionMade.value = null      // (put back by keepUsersSelection)
    splicing = full
    if (!made || made.drawnIn !== _first) rowsNotDrawnYet(full, own && !textChangeIn)
    splicing = null
    if (isLater(caretMoves)) keepUsersSelection(full)
    /** Typing not sent till now, and the edit as it comes to the file's text without it. */
    let handed: { waited: WaitingRange; splice: FastDocViewSplice } | null = null
    editTrail('spliced', () => ({ first: _first, oldLast, newLast, typingBlock: typing?.block ?? null }))
    typedRootDirty()      // an undo, a model edit or another view's: the typed row's truth is read again
    if (!own) {
      othersEdits++
      selectionMade.value = null      // its offsets are not known after another's edit
      undoUnknown()      // this view's own edit: its result tells, after this
      // made in the file before the edits that wait: they move, and it comes after those the page shows as if it were made on them
      for (const sent of sentEdits) {
        const { action } = sent, moved = movedAction(splice, action)
        if (moved) sent.action = moved
        else sent.isLost = true
        const { joinedAt } = sent
        if (joinedAt && 'block' in action)
          sent.joinedAt = { block: movedBlock(splice, joinedAt.block), offset: followedPlace(splice, { block: action.block, offset: joinedAt.offset })?.offset ?? joinedAt.offset }
        if (sent.isShown) splice = spliceAfter(splice, action, joinedAt)
      }
      if (typing && textChangeAt(splice, typing.block) !== 'none') {
        const { waited, action } = handOverTyping()
        handed = { waited, splice }
        splice = spliceAfter(splice, action)      // the page shows that typing
      }
      keepCaretBehind(splice)
    }
    const through = splice
    const moved = (index: number) => movedBlock(through, index)
    const followed = (place: Place, moves?: number): Place | null => { const splice = isLater(moves) ? full : through; const at = followedPlace(splice, place); return at && { ...place, ...at, ...(place.from && { from: { ...place.from, ...(followedPlace(splice, place.from) ?? { isLost: true as const }) } }) } }
    // all of it told on the text before the edit: worked out first, then put in place
    // (among paragraphs added or taken away, where is not told: no caret, keepCaretBehind)
    const kept = (place: Place): Place | null => followed(place, caretMoves) ?? (oldLast === newLast ? place : null)
    const caret = caretPlace.value && kept(caretPlace.value)
    const last = lastCaret && kept(lastCaret)
    const formatAt = caretFormat && followed(caretFormat.at, caretFormat.moves)
    const ranges: WaitingRange[] = [...waiting, ...(compositionStart ? [compositionStart] : []), { places: landedSelection, selected: virtual, isLoose: true, moves: caretMoves }]
    const moves: [Place, Place | null][] = []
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
    const model = modelCaret && followed(modelCaret, modelCaretMoves), typed = typedCaret && followed(typedCaret)
    for (const waited of ranges) {
      const { places, selected, isLoose } = waited, isLaterOne = isLater(waited.moves ?? (waited as ModelComposition).behind)
      const through = waited === handed?.waited ? handed.splice : isLaterOne ? full : splice
      if (places) {
        if (samePlace(places[0], places[1])) for (const caret of places) moveSides(caret, through, isLaterOne)
        const range = isLaterOne ? followedSelection(through, ...places) : isLoose ? null : followedRange(through, ...places)
        // (once not known, an edit after it does not tell either)
        for (const place of places) { throughOf.set(place, through); if (isLaterOne && change && place.isLost !== true) untold.add(place) }
        places.forEach((place, end) => moves.push([place, place.isLost === true ? null : isLoose && !isLaterOne ? followedPlace(through, place) : range && range[end]!]))
      }
      if (selected) for (const edge of [selected.start, selected.end]) if (typeof edge !== 'string') moves.push([edge, followedPlace(through, edge)])
    }
    // with the text it was read from, as the others left it (checkEditable compares it)
    for (const [place, at] of moves) shown.set(place, place.shown === undefined || place.isLost === true ? place.shown : shownAfter(throughOf.get(place) ?? splice, place, place.shown, at))
    for (const [place, at] of moves.map(([place, at]) => [place, { shown: shown.get(place), ...(at ?? { block: moved(place.block), isLost: true as const,
      ...(change && untold.has(place) && { told: { change, block: place.block, offset: place.offset } }) }) }] as const)) Object.assign(place, at)
    caretPlace.value = caret
    lastCaret = last
    modelCaret = model
    typedCaret = typed
    if (caretFormat) caretFormat = formatAt && { ...caretFormat, at: formatAt }
    if (compositionStart?.drawnIn !== undefined) compositionStart.drawnIn = moved(compositionStart.drawnIn)
    if (typing) typing.block = moved(typing.block)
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
  /** The input whose edits are made now: the count it was pressed at; `drawnIn`: the row that shows its text already (a word composed there); `changes`: what its undo changed. */
  let running: { moves: number; drawnIn?: number; isUndo?: boolean; caret?: { block: number; offset: number }; changes: UntoldChange[]; texts: Map<number, string> } | null = null

  // ---- What an undo changed: told as paragraphs alone (FastDocViewBlocksChange), so read from their texts before and after ----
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
  /** The mouse is down in the text: a selection may be being dragged. */
  let isSelecting = false
  /** What was selected when it was pressed: a click inside that gives it up only after pointerup (Chromium), so till then it says nothing new. */
  let selectedAtPress: [Place, Place] | null = null
  /** The user's caret or selection to put back, while an input for it waits; `drawn`: as it was read; `caret`: landing. */
  let keptSelection: { places: [Place, Place]; drawn: [Place, Place]; moves: number; isBackward: boolean; caret: Place | null } | null = null
  const sameRange = (a: readonly [Place, Place], b: readonly [Place, Place]) => samePlace(a[0], b[0]) && samePlace(a[1], b[1])
  /** An own edit changes or moves the paragraph the user's selection is in: it is put back where the edit moves it, once its rows are drawn (its places move in `waiting`). */
  function keepUsersSelection(splice: FastDocViewSplice): void {
    if (keptSelection?.moves === caretMoves || compositionStart || virtual || hostWindow.document.activeElement !== host.value) return
    const drawn = selectionPlaces()      // (the rows are still as before the edit)
    if (!drawn || drawn.every(({ block }) => textChangeAt(splice, block) === 'none' && movedBlock(splice, block) === block)) return
    putBackSoon(drawn, drawn)
  }
  function putBackSoon(places: readonly [Place, Place], drawn: readonly [Place, Place]): void {
    const moves = caretMoves, own = places.map((place) => ({ ...place })) as [Place, Place]
    const kept = keptSelection = { places: own, drawn: [{ ...drawn[0] }, { ...drawn[1] }], moves, isBackward: isSelectedBackward(), caret: null as Place | null }
    const shown = own.map((place) => place.shown)
    run(async () => {
      const model = modelRangeFor(moves)      // an input before it left it there
      if (model) return { ...model[1], ...(!samePlace(...model) && { from: model[0] }), isKept: true }
      if (keptSelection !== kept || caretMoves !== moves) return null
      const inFile = await Promise.all(own.map(placeNow))
      if (inFile.includes(null)) { noCaret(); return null }
      const [from, caret] = kept.isBackward ? [inFile[1]!, inFile[0]!] : [inFile[0]!, inFile[1]!]
      return kept.caret = { ...caret, isKept: true, ...(!samePlace(from, caret) && { from }) }
    }, true, { places: own, isLoose: true })
    if (places !== drawn) own.forEach((place, end) => { place.shown = shown[end] })      // (followed from a row not drawn yet: what that shows is not where they are)
    void inputs.then(() => { if (keptSelection === kept) keptSelection = null })
  }
  /** Not put back any more: the user has selected otherwise. */
  function letSelectionBe(): void {
    if (keptSelection?.caret) keptSelection.caret.isLost = true
    keptSelection = null
  }
  /** Where a kept place is now, its change found from the texts when it was not told (another view's undo); null: not known. */
  async function placeNow(place: Place): Promise<Place | null> {
    const text = await whereItIs(place, textOfCaretBlock)
    if (place.isLost && (text === undefined || place.shown === undefined || place.told && place.told.change.splice.oldLast !== place.told.change.splice.newLast)) return null
    const offset = place.isLost ? caretAfterTextChange(place.offset, textChangeBetween(place.shown!, text!)) : place.offset
    // found from the texts: the letters it stood between are not known, those beside it now are its own
    return { ...placeOnly(place), isEmptied: place.isEmptied, sides: place.isLost ? undefined : place.sides, offset: Math.min(offset, text?.length ?? offset) }
  }
  function noCaret(): void {
    isCaretGone = true
    if (selectionPlaces()) hostWindow.getSelection()?.removeAllRanges()
  }

  /**
   * Paragraphs an own edit changed, till their rows are drawn from the file: a click in one is read in the text its row still shows (`shown`,
   * of paragraph `was` before `splices`; `block`: its number now). `root`: that row; one drawn again under another number still shows it.
   */
  interface UndrawnRow { root: Element; shown: string; was: number; block: number; splices: FastDocViewSplice[]; typed?: FastDocViewTextChange; reading: unknown }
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
  /** One object for a reading of `block` from the file, whatever number it has since (its notes' list, which `withIndex` keeps); a new one when it is read again. */
  const readingOf = (block: number) => fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)?.notes
  /** Not let go (it is read anew when it is shown again), and not read again since, or read and its row not drawn from that yet (the Pages view draws later). */
  function undrawnNow({ block, reading, root, shown }: UndrawnRow): boolean {
    const now = fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)
    if (!now || now.notes === reading) return !!now
    if (htmlText(now.html) === shown) return false
    // (the rows have their old numbers till the next tick; another row may be the one that shows it, `was` drawn again under its new number)
    const row = root.isConnected ? root : notRenumbered.length === 0 ? blockElement(block) : null
    return row ? domText(row) === shown : notRenumbered.length > 0
  }
  /** The browser typed in a row: drawn again with what was read before (another number: an Enter above), it is without that till it is read again. */
  function typedInRow(block: number, shown: string, change: FastDocViewTextChange): void {
    undrawnRows = undrawnRows.filter(undrawnNow)
    const root = blockElement(block)
    if (root && !undrawnRows.some((one) => one.block === block)) undrawnRows.push({ root, shown, was: block, block, splices: [], reading: readingOf(block) })
    for (const one of undrawnRows) {
      if (one.block !== block) continue
      // typed on where it was typed: one change (`shown`: the text between the two)
      const typed = one.typed && joinedTextChange(one.typed, change, shown)
      if (typed) one.splices.pop()
      const told = one.typed = typed ?? change
      one.splices.push({ first: block, oldLast: block, newLast: block, textIn: () => told })
    }
  }
  const blockShownIn = (row: HTMLElement) => notRenumbered.reduce((at, before) => movedBlock(before, at), rowBlock(row))
  /** What the row `node` is in does not show yet; undefined: it shows its paragraph. */
  function undrawnIn(node: Node): UndrawnRow | undefined {
    const row = rowOf(node), root = row && rowTextRoot(row)
    if (!root || undrawnRows.length === 0) return undefined
    const block = blockShownIn(row), text = domText(root)
    const known = undrawnRows.filter((one) => one.block === block && one.shown === text && undrawnNow(one))
    const undrawn = known.find((one) => one.root === root) ?? known[0]
    // (the paragraph says that again: a letter typed and taken out, or typed after it was)
    if (!undrawn || (typing?.block === block ? typing.text : textKnownHere(block)) === text) return undefined
    undrawn.root = root
    return undrawn
  }
  /** `isDrawn`: the page drew the edit itself (drawLocally), its rows alone go by their new numbers. */
  function rowsNotDrawnYet(splice: FastDocViewSplice, isDrawn: boolean): void {
    undrawnRows = undrawnRows.filter((one) => undrawnNow(one) && !(isDrawn && one.block >= splice.first && one.block <= splice.oldLast))
    const changed = (block: number) => block >= splice.first && block <= splice.oldLast && textChangeAt(splice, block) !== 'none'
    if (!isDrawn) for (const row of host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []) {
      const block = blockShownIn(row), root = rowTextRoot(row)
      if (root && changed(block) && !undrawnIn(root)) undrawnRows.push({ root, shown: domText(root), was: block, block, splices: [], reading: readingOf(block) })
    }
    for (const row of undrawnRows) {
      row.splices.push(splice)
      row.typed = undefined
      row.block = movedBlock(splice, row.block)
    }
    if (splice.newLast === splice.oldLast) return
    notRenumbered.push(splice)
    void nextTick(() => { notRenumbered = [] })
  }
  /** The user's selection in the file's places, an end in a row not drawn yet through the edits it does not show: put there once drawn. Null: nothing to follow. */
  function usersSelection(): [Place, Place] | null {
    if (compositionStart || virtual) return null
    const drawn = isUsersSelection ? selectionPlaces() : null
    if (!drawn) return null
    if (keptSelection?.moves === caretMoves) {
      if (sameRange(drawn, keptSelection.drawn)) return keptSelection.places
      if (!isSelecting) return keptSelection.places      // (its row drawn again took it, till it is put back)
      if (!sameRange(drawn, keptSelection.places)) letSelectionBe()      // (dragged on)
    }
    const range = rangeNow()!
    const rows = [undrawnIn(range.startContainer), undrawnIn(range.endContainer)] as const
    if (!rows[0] && !rows[1]) return null
    /** `ends`, both in `row`, through the edits it does not show. */
    const through = (row: UndrawnRow | undefined, ends: [Place, Place]): [Place, Place] => {
      if (!row) return [{ ...ends[0] }, { ...ends[1] }]
      let at = ends.map(({ offset }): Place => ({ block: row.was, offset })) as [Place, Place]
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
  function placesNow(): [Place, Place] | null {
    const followed = usersSelection(), drawn = selectionPlaces()
    // (at the same offsets, and the rows show the letters there: read from the rows like any other)
    const isShown = (place: Place) => { const element = place.isLost ? null : blockElement(place.block); return !!element && place.shown === domText(element) }
    if (!followed || !drawn || (sameRange(followed, drawn) && followed.every(isShown))) return drawn
    return followed.map((place) => ({ ...place, inModel: true })) as [Place, Place]
  }

  /** The same, null while the caret an edit left is still landing: the drawing shows the one before (a caret put since is the user's). */
  const selectedNow = () => awaitingCaret > 0 && landingMoves === caretMoves ? null : placesNow()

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
      true, { places: [start, end], isLoose: true })
    start.shown = end.shown = undefined      // (read from the rows as they are drawn now: other paragraphs)
  }

  /** Times another view changed the caret's paragraph: a caret landing there waits for a text that is not coming. */
  let caretChanges = 0
  /** The caret or selection to put back after those edits, while an input for it waits. */
  let keptRange: { places: readonly [Place, Place]; moves: number; isBackward: boolean; isGone: boolean } | null = null
  /** The caret was in paragraphs another view added or took away, where is not told: there is none until the user puts it. */
  let isCaretGone = false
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
      restoreSelection({ selected: kept, places: null }, [edge, edge], drawingsOf([edge.block, edge.block]), userActs)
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
      const model = modelRangeFor(moves)      // an input before it left it there
      if (model) return { ...model[1], ...(!samePlace(...model) && { from: model[0] }), isKept: true }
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
    }, true, { places: drawn, isLoose: true })
    // its places moved through the edits before this one: the text with them as it was then, not the row as it is drawn now
    if (shownBefore) drawn.forEach((place, end) => { place.shown = shownBefore[end] })
  }
  /** `place` alone, not how it was come by. */
  const isEmptiedAt = (place: Place) => !!place.isEmptied && !place.isLost
  /** An emptied selection's place, for the next key: a caret like any other. */
  const caretOf = (place: Place): Place => ({ ...placeOnly(place), inModel: true })
  const placeOnly = ({ block, offset, fields }: Place): Place => ({ block, offset, fields })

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
  /** The model caret for an input queued when `moves` caret moves were counted, or null (the user moved the caret since). */
  const modelCaretFor = (moves: number): Place | null => modelCaret && modelCaretMoves === moves ? { ...modelCaret, from: undefined, inModel: true } : null
  /** What a key queued then replaces: the selection an undo put back (modelCaret's `from`; its place lost: the key is refused), else the model's caret, twice. */
  function modelRangeFor(moves: number): [Place, Place] | null {
    const caret = modelCaretFor(moves), from = caret && modelCaret?.from
    return caret && [from ? { ...from, inModel: true } : caret, caret]
  }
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
   * Where the caret (or the selection) was when the user moved it on while keys waited (replay), by the count they were pressed with: they
   * go there one after another, and the caret stays where the user put it (VS Code: a key edits at the cursor of its moment, cursor.ts
   * type -> _executeEditOperation, and the click moves the cursor after it).
   */
  const leftAt = new Map<number, WaitingRange & { places: [Place, Place] }>()
  /** `places` null: not known, the keys that go there are refused and told. */
  function leaveAt(moves: number, places: readonly [Place, Place] | null): WaitingRange & { places: [Place, Place] } {
    forgetLeft(moves)
    const lost: Place = { block: 0, offset: 0, isLost: true }
    const [start, end] = places ?? [lost, lost]
    const left = { places: [{ ...start, inModel: true }, { ...end, from: undefined, inModel: true }] as [Place, Place], isLoose: true, moves }
    leftAt.set(moves, left)
    waiting.add(left)      // moved with the edits made before those keys
    return left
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
  function userMovedCaret(): void {
    if (replay.pending) leaveAt(caretMoves, modelRangeFor(caretMoves) ?? (keptSelection?.moves === caretMoves ? keptSelection.places : null)
      ?? selectedNow() ?? (lastCaret && [lastCaret, lastCaret]))
    else for (const moves of [...leftAt.keys()]) forgetLeft(moves)
    if (!replay.pending && pendingInputs === 0 && caretFormat?.moves !== caretMoves) caretFormat = null
    caretMoves++
    isUsersSelection = true
    // keys still queued from before the move keep their model caret (modelCaretFor: by the count they were queued with)
    const model = pendingInputs > 0 ? modelCaret : null
    selectionIsDrawn()
    modelCaret = model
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
    if (!places) return
    landedSelection = null
    drawInactiveSelection(null)
    if (!selectPlaces(places[0], places[1])) console.warn('[FastDocView] the find match was not selected: its row is not drawn', places)
  })

  /**
   * `keepsTyping`: the work is typing that may continue the model's typing step (modelTypedTo); any other work ends it.
   * `at`: the places it was asked at, moved till it is done; not known any more when its turn comes: refused and told.
   * `moves`: the caret moves counted when its key was pressed. `made`: more of the input (running).
   */
  function run(work: () => Promise<Place | null>, keepsTyping = false, at: WaitingRange = { places: null }, moves = movesPressed(), made: { drawnIn?: number; isUndo?: boolean } = {}): void {
    if (!('behind' in at)) readFromDrawing(at)      // (a composition's were read when it began)
    at.moves = moves
    waiting.add(at)
    sendTyping()
    lastTyping = null
    pendingInputs++
    let workEnded!: () => void
    editsDone = new Promise<void>((resolve) => { workEnded = resolve })
    const inTurn = async () => {
      if (!keepsTyping) modelTypedTo = null
      const now = running = { moves, ...made, changes: [], texts: new Map() }
      try { return await workNow(now) } finally { running = null }
    }
    const workNow = async (now: NonNullable<typeof running>) => {
      await settleLost(at)
      if (!at.isLoose && !at.selected?.fate?.isReplaced && isLostRange(at)) throw new RefusedEdit()
      if (now.isUndo && ([...waiting].some((one) => one.moves !== undefined && one.moves > moves) || caretMoves > moves)) await readBesideLater(now)
      const caret = await work()
      if (now.changes.length > 0) await settleChanges(now)
      return caret
    }
    inputs = inputs.then(() => {
      const held = selectionMade.value
      // an edit changes its offsets; what this work itself selected stays
      return runNow(inTurn, workEnded, moves).finally(() => { if (selectionMade.value === held) selectionMade.value = null })
    }).finally(() => {
      pendingInputs--
      workEnded()
      waiting.delete(at)
      for (const followed of followedByInput.splice(0)) waiting.delete(followed)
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

  /** The count of the last input that failed: where the ones pressed with it go is not known by them any more. */
  let refusedAt = -1
  async function runNow(work: () => Promise<Place | null>, workEnded: () => void, moves: number): Promise<void> {
    try {
      let caret: Place | null
      try {
        caret = await work()
        // the model's caret moves with the edit (VS Code: the cursor state after the edit), for the keys queued before
        // any user move since; the user put the caret elsewhere since this was queued: it stays there (not placed)
        // never over a model caret set from a later move (a Ctrl+End that ran before this edit ended)
        if (moves >= modelCaretMoves) {
          // (a selection read from the drawing: the drawing's; one an undo put back is the model's)
          modelCaret = !caret || (caret.from && !caret.inModel) || caret.isLost ? null
            : { ...placeOnly(caret), isEmptied: caret.isEmptied, sides: caret.isKept && caret.sides, from: caret.from && { ...placeOnly(caret.from), isLost: caret.from.isLost } }
          modelCaretMoves = moves
        }
        // (the keys that wait from before that move go on from here)
        if (caret && leftAt.has(moves)) leaveAt(moves, [{ ...placeOnly(caret.from ?? caret), isLost: (caret.from ?? caret).isLost, isEmptied: caret.isEmptied }, { ...placeOnly(caret), isLost: caret.isLost, isEmptied: caret.isEmptied }])
        if (caretMoves !== moves) caret = null
        else if (caret) {
          lastCaret = placeOnly(caret)      // keys flushed after this edit are typed where it left the caret
          // a row drawn again now keeps this caret (keepCaret), not where the typing before this edit left it
          typedCaret = null
          if (caretPlace.value) caretPlace.value = lastCaret
          virtual = null
          // an IME started behind this edit: its text goes where the edit left the caret, as a key typed then does. (VS Code's
          // composed text is typed into the model at its cursor at each update: nativeEditContext.ts _onType -> ViewController.type,
          // or compositionType when characters beside the cursor are replaced.)
          if (compositionStart?.behind === moves) {
            const at: Place = { ...caret, inModel: true }
            Object.assign(compositionStart, { places: [caret.from ? { ...caret.from, inModel: true } : at, at], selected: null })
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
        await placeCaretWhenDrawn(caret, text, fromText)
      } finally {
        waiting.delete(landing)
      }
    } catch (error) {
      modelCaret = null
      refusedAt = moves
      // the drawing and the file disagree (the service refused a place past the paragraph, by its code): that block is
      // drawn from the file again, so the keys after this one are typed against the file's text, never refused one by one
      if (error instanceof FastDocViewPlaceOutsideParagraph) {
        // the service's own account kept visible (a run editor's offset bug would show here, not only a page drift)
        editTrail('place outside the paragraph', () => ({ first: error.first, last: error.last, detail: error.detail }))
        if (import.meta.env.DEV) console.warn('[FastDocView] an edit place was past the paragraph\'s text: drawn from the file again', { first: error.first, last: error.last, detail: error.detail })
        fastDocument.refetchRange(error.first, error.last)
        showToast(t('notebooks.cannotEditHere'))      // what was typed or pasted is not in the text: told, never silently lost
        return
      }
      if (error instanceof RefusedEdit) showToast(t('notebooks.cannotEditHere'))
      else {
        console.error('[FastDocView] edit failed', error)
        showToast(messageOf(error), { variant: 'error', duration: 6000 })
      }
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

  function undoOrRedo(redo: boolean, steps = 1): void {
    sentFormats.forget()
    if (movesPressed() === caretMoves) virtual = null
    run(async () => {
      const result = await editHere({ action: redo ? 'redo' : 'undo', steps })
      // where the undo step itself keeps it, a selection whose text it took out or that it formatted selected again (VS Code editStack.ts SingleModelEditStackElement.undo:
      // beforeCursorState; LibreOffice undobj.cxx SwUndRng::SetPaM)
      const { caretBlock, caretOffset, selectionStartBlock, selectionStartOffset } = result
      if (caretBlock < 0) return null
      if (running) running.caret = { block: caretBlock, offset: caretOffset ?? 0 }
      const from: Place | undefined = selectionStartBlock == null ? undefined : { block: selectionStartBlock, offset: selectionStartOffset ?? 0, inModel: true }
      return { block: caretBlock, offset: caretOffset ?? 0, inModel: true, from }
    }, false, { places: null }, movesPressed(), { isUndo: true })
  }

  function onBeforeInput(event: InputEvent) {
    userActs++
    if (event.isComposing || event.inputType === 'insertCompositionText') return
    const type = event.inputType
    if (type.startsWith('format')) { event.preventDefault(); return }      // the browser's own: ours are the shortcuts' and the ribbon's (applyFormatEdit)
    usersSelection()
    const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
    if (type.startsWith('delete')) editTrail('delete key', () => {
      const range = event.getTargetRanges()[0], selection = hostWindow.getSelection()
      const at = selection?.anchorNode
      return { type, nodes: at?.parentNode && [...at.parentNode.childNodes].map((node) => node.nodeName), ...(range ? rangeDrawnIn(range) : {}), caret: selection?.rangeCount ? rangeDrawnIn(selection.getRangeAt(0)).from : null, lastCaret, startPending, awaitingCaret, replay: replay.pending, pendingInputs }
    })
    // a caret still landing (an Enter's new row mounting) or inputs still replayed: the key waits its turn
    if (!replay.typingNow && (startPending || awaitingCaret > 0 || replay.pending)) {
      event.preventDefault()
      editTrail('key queued', () => ({ type, text, startPending, awaitingCaret, replay: replay.pending, pendingInputs }))
      queue({ type, data: text })
      return
    }
    // the selection is not in the text (its row was windowed away): the caret's row is brought back, the key typed there
    if (!replay.typingNow && !virtual && !selectionPlaces() && lastCaret) {
      event.preventDefault()
      editTrail('caret lost', () => {
        const anchor = hostWindow.getSelection()?.anchorNode
        const element = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)
        return { type, lastCaret, anchor: element ? `${element.tagName}.${element.className}` : null, connected: anchor?.isConnected ?? null, inHost: !!anchor && !!host.value?.contains(anchor), rowDrawn: !!lastCaret && !!blockElement(lastCaret.block), copies: lastCaret ? host.value?.querySelectorAll(`.paged-block[data-block="${lastCaret.block}"]`).length : null }
      })
      caretAfterDrawnEdit(lastCaret)      // (the model's caret: an IME may begin before its row is drawn)
      queue({ type, data: text })
      return
    }
    if (type === 'historyUndo' || type === 'historyRedo') {
      event.preventDefault()
      undoOrRedo(type === 'historyRedo')
      return
    }
    // a list item's own keys: never the browser's target range (the label alone, or the paragraph before)
    // (a real caret - a note's mark selected at the item's start has no length - in a drawing that shows the page's typing)
    if (pendingInputs === 0 && !virtual && hostWindow.getSelection()?.isCollapsed && !lostTypingCaret()) {
      const places = selectionPlaces()
      if (places && samePlace(places[0], places[1]) && isListItemKey(type, places[0])) {
        event.preventDefault()
        const at = places[0]
        run(() => type === 'insertParagraph' ? enterAt(at) : deleteBackward(at), false, { places })
        return
      }
    }
    // A word delete at a caret takes VS Code's word (cursorWordOperations.ts deleteWordLeft / deleteWordRight: punctuation
    // is a word of its own), from the model's text - not the browser's word range, which it would draw itself.
    const caretWordDelete = (type === 'deleteWordBackward' || type === 'deleteWordForward') && !virtual
      && !!hostWindow.getSelection()?.isCollapsed
    const target = pendingInputs === 0 && !virtual && !caretWordDelete ? event.getTargetRanges()[0] : undefined
    let targetPlaces = target ? [placeOf(target.startContainer, target.startOffset), placeOf(target.endContainer, target.endOffset)] as const : null
    // a Backspace / Delete at a cell paragraph's edge (or beside a table): the model says what it joins, not the browser's range
    if (targetPlaces?.[0] && targetPlaces[1] && type.startsWith('delete') && hostWindow.getSelection()?.isCollapsed
        && goesOverTableEdge(targetPlaces[0], targetPlaces[1])) targetPlaces = null
    // A range with no text in it that takes no drawn-only part either: the caret after a note's mark that is alone in its
    // paragraph (notebook-live 51279194515: from the caret's text node to the end of the run's span, both views), or from the
    // copy a page before holds hidden past its end. Nothing to delete there, so the model says what is before the caret
    // (VS Code cursorDeleteOperations.ts deleteLeft: at a line's start the line break before it), else the key was lost.
    if (target && !target.collapsed && targetPlaces?.[0] && targetPlaces[1] && samePlace(targetPlaces[0], targetPlaces[1]) && type.startsWith('delete')
        && hostWindow.getSelection()?.isCollapsed && !takesDrawnOnlyPart(target)) {
      editTrail('a delete range without text', () => ({ type, at: targetPlaces?.[0], ...rangeDrawnIn(target) }))
      targetPlaces = null
    }
    // a target over drawn-only parts alone (a picture, a list label): nothing of the text to delete - never the char before
    if (target && !target.collapsed && targetPlaces?.[0] && targetPlaces[1] && targetPlaces[0].block === targetPlaces[1].block
        && targetPlaces[0].offset === targetPlaces[1].offset && type.startsWith('delete')) {
      event.preventDefault()
      editTrail('a delete over drawn-only parts', () => ({ type, at: targetPlaces?.[0], ...rangeDrawnIn(target) }))
      // a note's reference mark: deleted with its note (Word), one service edit; the notes after it are numbered again
      const reference = noteReferenceIn(target)
      if (reference) {
        const at = targetPlaces[0]
        run(async () => {
          await editHere({ action: 'deleteNote', block: at.block, ordinal: reference.ordinal })
          return at
        }, false, { places: [at, at] })
      }
      return
    }
    const typedAt = targetPlaces ?? (pendingInputs === 0 ? selectionPlaces() : null)
    // typed at a caret format's place (Bold pressed at the caret, Ctrl+Space): one service edit types it with that format
    // (the browser would type it into the run before); anything else drops the caret format
    const pending = caretFormat
    // a place not known now (inputs still replayed): the caret format is kept for when it is
    if (typedAt?.[0]) caretFormat = null
    const formatted = !!pending && (type === 'insertText' || type === 'insertReplacementText') && !!text && !/[\r\n]/.test(text)
      && !!typedAt?.[0] && !!typedAt[1] && samePlace(typedAt[0], pending.at) && samePlace(typedAt[1], pending.at)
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
        await editHere({ action: 'text', block: at.block, offset: at.offset, length: 0, text, continuesUndoStep: continues || continuesModel, ...caretFormatFields(pending) })
        const after = { block: at.block, offset: at.offset + text.length }
        typedInModel(after, text)
        return text === ' ' ? listFromMarker(after) : after
      }, true, { places: [at, at] })
      // the keys typed next in the page continue this step (set after run, which ends the page's typing)
      lastTyping = { block: at.block, kind: 'insert', caret: at.offset + text.length, endsWithSpace: /\s$/.test(text) }
      return
    }
    if (!caretWordDelete && typeInPage(type, text, typedAt?.[0] ?? null, typedAt?.[1] ?? null)) {
      // the browser draws it; its drawing is read back (O(paragraph)) only where it may differ from the key's model edit:
      // no target range told where it goes, or a delete (a grapheme Backspace may take more than the range)
      if (typing) typing.checkDrawn = !targetPlaces || type.startsWith('delete')
      if (text === ' ' && type === 'insertText' && typing && typedCaret && kindAt(typedCaret.block) !== 'table' && typedListMarker(typing.text.slice(0, Math.min(typedCaret.offset, LONGEST_TYPED_LIST_MARKER + 1))))
        typedMarkerAt = typedCaret
      return
    }
    keysViaModel++
    if (caretWordDelete) refusedBecause = 'word delete'
    viaModelReasons[refusedBecause] = (viaModelReasons[refusedBecause] ?? 0) + 1
    editTrail('key via the model', () => ({ type, text, at: typedAt?.[0] ?? null, pendingInputs, known: typedAt?.[0] ? session.knownText(typedAt[0].block) ?? null : null, shown: typedAt?.[0] && blockElement(typedAt[0].block) ? domText(blockElement(typedAt[0].block)!) : null }))
    event.preventDefault()
    // the caret's paragraph drawn again without the typing still buffered or in flight (a relayout drew the copy): the
    // drawing's caret is stale - the typing goes first, and this key at the caret the typing left (VS Code: the model's
    // cursor, cursor.ts), never at the stale drawing's place
    const lost = pendingInputs === 0 && !virtual ? lostTypingCaret() : null
    if (lost) sendTyping()
    const caretAt = lost ? [{ ...lost, inModel: true }, { ...lost, inModel: true }] as [Place, Place] : pendingInputs === 0 && !virtual ? selectionPlaces() : null
    if (!lost && structureInPage(type, caretAt?.[0] ?? null, caretAt?.[1] ?? null)) return       // the page draws it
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
      : asked && isBlockHeld(asked[0].block) ? asked : placesNow()
    run(async () => {
      const model = modelRangeFor(queuedMoves)
      const places = selected ? await rangeOf(selected)
        : typedPlaces?.[0] && typedPlaces[1] ? typedPlaces
          : model ?? unled()
      const start = places?.[0], end = places?.[1]
      if (!start || !end) {
        console.warn('[FastDocView] a key was refused: the caret is not in the text', { type, text })
        throw new RefusedEdit()
      }
      follow(start, end)
      const collapsed = start.block === end.block && start.offset === end.offset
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
        case 'insertFromDrop':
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
    }, true, { places: typedPlaces?.[0] && typedPlaces[1] ? [typedPlaces[0], typedPlaces[1]] : asked, selected, isLoose: !!asked })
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
    const { block } = start
    const text = await session.paragraphText(block)
    // the drawing first shows the file's text - or is the file's, with a link's text more
    let root = blockElement(block)
    for (let frame = 0; frame < 60 && !(root && domText(root) === text); frame++) {
      if (root && frame % 5 === 4 && isDrawnAsFetched(block, domText(root))) break
      await nextFrame()
      root = blockElement(block)
    }
    if (!root) return null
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
    const first = { block, offset: domOffset(root, to, 0) }
    const last = { block, offset: domOffset(root, to, to.childNodes.length) }
    // Pages: the cell is on a page not drawn now (the table goes on there): scrolled to
    for (let frame = 0; frame < 20 && options.copyShowing?.(block, last.offset) === null && host.value; frame++) {
      host.value.scrollTop += (back ? -1 : 1) * host.value.clientHeight / 2
      await nextFrame()
    }
    if (!selectPlaces(first, last)) return null
    lastCaret = last
    // the caret is here now, not where the typing left it: a page drawn again meanwhile gives this selection back
    typedCaret = null
    caretPlace.value = null
    selectionMade.value = [first, last]
    revealCaretInTable()
    return null
  }

  /** The place across that Up / Down keeps over short lines and cells (VS Code cursor.ts leftoverVisibleColumns), while the caret stays where they left it. */
  let lineGoal: { x: number; node: Node | null; offset: number } | null = null
  /**
   * Up / Down where a table has a say (fastDocViewTableLines.ts): in a cell, and into a table from the paragraph beside it.
   * False: the browser's own move does it. 'waiting': a page of the table (or the row beside it) is not drawn now, the caret
   * lands once it is; keys wait for it and go after it, the user's own move meanwhile wins (as caretToDocumentEdge).
   */
  function lineMoveHere(down: boolean, extend: boolean): 'moved' | 'waiting' | false {
    const selection = hostWindow.getSelection()
    const node = selection?.focusNode
    const at = node && placeOf(node, selection.focusOffset)
    const row = node && elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW)
    const root = row && rowTextRoot(row)
    if (!selection || !node || !at || !root) return false
    const isTable = kindAt(at.block) === 'table'
    // the text beside (bookmarks and the like between are blocks of their own)
    let beside = at.block + (down ? 1 : -1)
    while (beside >= 0 && beside < count() && kindAt(beside) === 'other') beside += down ? 1 : -1
    if (!isTable && kindAt(beside) !== 'table') return false
    const box = caretBox(node, selection.focusOffset)
    if (!box) return false
    const x = lineGoal && lineGoal.node === node && lineGoal.offset === selection.focusOffset ? lineGoal.x : box.left
    // pages side by side: the place across is taken from each page's own edge
    const edgeOf = (element: Element) => (element.closest('.paged-page-body') ?? host.value!).getBoundingClientRect().left
    const across = x - edgeOf(root)
    let target: { block: number; start: number | null }
    if (isTable) {
      const step = tableLineStep(root, node, selection.focusOffset, down, x)
      if (step.to === 'native') return false
      target = step.to === 'paragraph' ? { block: at.block, start: step.start } : { block: beside, start: null }
    } else {
      if (!isOnBlockEdgeLine(root, node, selection.focusOffset, down)) return false
      target = { block: beside, start: null }
    }
    if (target.block < 0 || target.block >= count()) return 'moved'      // nothing there: the caret stays
    const land = (): Place | null => {
      let drawn = target.start === null ? blockElement(target.block) : elementShowing({ block: target.block, offset: target.start })
      if (!drawn) return null
      let paragraph: Element | null
      if (target.start !== null) paragraph = paragraphAt(drawn, target.start)
      else {
        const table = kindAt(target.block) === 'table' ? drawn.querySelector<HTMLTableElement>('table:not(.paged-repeated-header)') : null
        paragraph = table ? edgeRowParagraph(table, edgeOf(drawn) + across, !down) : drawn.querySelector(PARAGRAPH_SELECTOR) ?? drawn
        if (table && paragraph) {
          // (the first / last row may be on another page's copy)
          const start = domOffset(drawn, paragraph, 0)
          drawn = elementShowing({ block: target.block, offset: start }) ?? drawn
          paragraph = paragraphAt(drawn, start)
        }
      }
      if (!paragraph) return null
      const place = { block: target.block, offset: offsetAt(drawn, paragraph, edgeOf(drawn) + across, !down) }
      const [anchorNode, anchorOffset] = [selection.anchorNode, selection.anchorOffset]
      placeCaret(drawn, place.offset)
      selectionMade.value = null
      if (extend && anchorNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, selection.focusNode!, selection.focusOffset)
      lineGoal = { x: edgeOf(drawn) + across, node: selection.focusNode, offset: selection.focusOffset }
      revealCaretInTable()
      return place
    }
    const isDrawn = () => target.start === null || kindAt(target.block) !== 'table'
      ? !!blockElement(target.block) : options.copyShowing?.(target.block, target.start) !== null
    if (isDrawn() && land()) return 'moved'
    const moves = caretMoves
    awaitingCaret++
    void (async () => {
      try {
        if (target.start === null) options.revealIndex(target.block)
        for (let frame = 0; frame < 40 && host.value && caretMoves === moves; frame++) {
          if (isDrawn()) break
          if (target.start !== null) host.value.scrollTop += (down ? 1 : -1) * host.value.clientHeight / 2
          await nextFrame()
        }
        if (caretMoves !== moves) return
        const place = land()
        if (!place) console.warn('[FastDocView] the caret was not moved: the line beside the table was not drawn', { at, target })
        else if (extend) selectionIsDrawn()      // a selection made: the drawing's
        else { modelCaret = place; modelCaretMoves = moves; lastCaret = place }
      } catch (error) {
        console.error('[FastDocView] moving the caret by a line failed', { at, target, error })
      } finally { awaitingCaret-- }
    })()
    return 'waiting'
  }

  async function editTable(start: Place, end: Place, command: FastDocViewTableCommand | { rows: number; columns: number }, fromModel = false): Promise<Place | null> {
    const [from] = follow(fromModel ? start : await placeInFile(start)), [to] = follow(fromModel ? end : await placeInFile(end))
    if (from.isLost || to.isLost) throw new RefusedEdit()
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
    const captured = target.places && tableRange(target.places)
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
          else if (shown) { places = tableRange(shown); fromModel = false }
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
    }, false, { places: captured, selected: target.selected, isLoose: isBehind }), { places: captured, selected: target.selected, isLoose: isBehind })
    host.value?.focus({ preventScroll: true })
  }

  /** Insert > Table: `rows` x `columns` empty cells at the caret (a selection's end, which stays), the caret in the first. */
  function insertTable(rows: number, columns: number): void {
    runTableEdit(async (_start, at) => {
      await checkEditable(at)
      const result = await editHere({ action: 'insertTable', block: at.block, offset: at.offset, rows, columns })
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
   * The note reference mark a delete's target range covers (the mark has no length in the text: VS Code's injected text,
   * which the caret steps over): its block and its place among the block's references (body order), or null.
   */
  function noteReferenceIn(target: StaticRange): { block: number; ordinal: number } | null {
    const range = hostWindow.document.createRange()
    range.setStart(target.startContainer, target.startOffset)
    range.setEnd(target.endContainer, target.endOffset)
    const start = target.startContainer.nodeType === Node.ELEMENT_NODE ? target.startContainer as Element : target.startContainer.parentElement
    const row = start?.closest<HTMLElement>(BLOCK_ROW)
    if (!row) return null
    const references = blockNoteReferences(row)
    const ordinal = references.findIndex((element) => range.intersectsNode(element))
    return ordinal < 0 ? null : { block: rowBlock(row), ordinal }
  }

  /**
   * Insert footnote / endnote (doc.insertFootnote Ctrl+Alt+F, doc.insertEndnote Ctrl+Alt+D, as Word's): a reference at the
   * caret - a selection's end - and an empty note; `inserted` gets the new note (its paragraph and place among the
   * paragraph's references) for its editor.
   */
  function insertNote(inserted: (block: number, ordinal: number) => void, kind: FastDocViewNoteKind = 'footnote'): void {
    inTurn(() => {
      const left = leftPlaces()
      const places = left ?? (virtual ? null : placesNow())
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
        const result = await editHere({ action: 'insertNote', block: at.block, offset: at.offset, noteKind: kind })
        made = result.noteOrdinal ?? -1
        return at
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
      placeCaret(element, Math.min(from.offset, domText(element).length))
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
    options.revealIndex(block)
    for (let tries = 0; tries < 60; tries++) {
      const row = blockElement(block)?.closest(BLOCK_ROW)
      if (row) {
        const references = blockNoteReferences(row, kind)
        const target = forward ? references[0] : references[references.length - 1]
        if (!target) return false
        caretBeforeReference(target)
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
  function editNote(note: () => { block: number; ordinal: number; noteId: number }, noteEdits: FastDocViewNoteEdit[]): Promise<boolean> {
    return new Promise((resolve) => {
      run(async () => {
        try {
          const result = await editHere({ action: 'note', ...note(), noteEdits })
          if (result.unformattedRuns > 0) showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          resolve(true)
        } catch (error) {
          resolve(false)
          const refusal = formatRefusal(error)
          if (!refusal) throw error
          showToast(refusal, { variant: 'error', duration: 6000 })
        }
        return null
      })
    })
  }
  /** Undo / redo pressed while a note is typed in: the document's own steps, the body's caret left alone. */
  function undoInNote(redo: boolean, steps = 1): Promise<boolean> {
    return new Promise((resolve) => {
      run(async () => {
        try { await editHere({ action: redo ? 'redo' : 'undo', steps }); resolve(true) } catch (error) { resolve(false); throw error }
        return null
      })
    })
  }

  // An IME composes in the DOM. The typing before it is sent when it begins, and the word is one edit when it ends, over the range it
  // began on (checked against the text shown before it): whatever else is done meanwhile - an undo, a save, another view's edit - comes in
  // order between them. The DOM it changed is drawn from the file again.
  // `behind`: the caret moves (caretMoves) when it began: an edit's caret since then is where the word goes; `drawnIn`: the block the
  // browser composes in, not drawn again until the composition ends; `composed`: the word as the browser has drawn it so far; `saved`: as
  // much of it as a save put in the file, `places` then being where.
  interface ModelComposition extends WaitingRange { places: [Place, Place] | null; selected: VirtualSelection | null
    format?: NonNullable<typeof caretFormat>; behind: number; drawnIn?: number; composed?: string; saved?: string }
  let compositionStart: ModelComposition | null = null
  /** The IME composes where the browser has the selection: over a selection it may have taken out the root it began in. */
  function composedRootNow(): void {
    const node = compositionStart ? rangeNow()?.startContainer : null
    const root = (node && elementOfNode(node)?.closest(ROOT_SELECTOR)) ?? null
    if (root === composedRoot) return
    composedRoot = root
    browserTypesIn(root)
  }
  function rangeNow(): Range | null {
    const selection = hostWindow.getSelection()
    return selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
  }

  function onCompositionStart() {
    compositionStart = startComposition()
    composedRootNow()
    const drawnIn = selectionPlaces()?.[0].block
    if (drawnIn === undefined) return
    compositionStart.drawnIn = drawnIn
    if (!composedRoot) browserTypesIn(blockElement(drawnIn))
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
      const model = modelRangeFor(caretMoves) ?? (awaitingCaret > 0 && landingMoves === caretMoves && lastCaret ? [lastCaret, lastCaret] : null)
      const places: [Place, Place] | null = model ? [{ ...model[0] }, { ...model[1] }] : drawn
      if (!model) readFromDrawing({ places })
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
  /**
   * The root composed in was drawn again, moved or taken out by our code (rootReplaced): Chromium has dropped the composition
   * and tells nothing. Let go here, where it happens, so nothing after it - a key, a command, a click - finds the block
   * still held. The word comes again, in a composition begun anew or as a plain insertText: the caret goes where it began.
   */
  function compositionDropped(): void {
    const started = compositionStart
    compositionStart = null
    composedRoot = null
    if (!started) return
    if (started.drawnIn !== undefined && !isBlockHeld(started.drawnIn)) fastDocument.refetchBlocks([started.drawnIn])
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
    // begun in a row whose paragraph was not drawn yet: the word is in no paragraph, and no drawing of one takes it away
    const drawnAt = composedRoot ? null : rangeNow()?.startContainer
    if (drawnAt?.nodeType === Node.TEXT_NODE && host.value?.contains(drawnAt) && !elementOfNode(drawnAt)?.closest(ROOT_SELECTOR)) (drawnAt as Text).remove()
    compositionStart = null
    composedRoot = null
    const text = event.data ?? ''
    if (!started) { endedUnknown(text); return }
    waiting.add(started)
    // the row composed in shows the text before the file has it: held until then, as typing sent
    const held = started.drawnIn === undefined ? null : { block: started.drawnIn }
    if (held) { holdSent(held.block, 1); sentHolds.add(held) }
    const letGo = () => { waiting.delete(started); if (held) releaseSent(held) }
    const putIn = () => putComposed(started, text, letGo)
    // keys queued before it go first (their caret is its place)
    if (replay.pending) queue({ type: 'insertText', data: text, action: putIn, onTaken: letGo, moves: started.behind })
    else putIn()
  }

  /** The word composed put in the file, in its turn: whole (`ended`), or as much of it as there is now (a save): the rest then takes its place. */
  function putComposed(started: ModelComposition, text: string, ended?: () => void): void {
    run(async () => {
      const changed: number[] = []
      try {
        await settleLost(started)
        const model = modelRangeFor(started.behind)      // an edit since it began left its caret there
        if (!model && started.saved === text) return ended && started.places && !isLostRange(started) ? started.places[1] : null
        const range = model ?? (isLostRange(started) ? null : started.selected ? await rangeOf(started.selected) : started.places)
        if (!range) {
          if (text) throw new RefusedEdit()      // told: the word is in no place
          return null
        }
        const [start, end] = range
        for (let index = start.block; index <= Math.min(end.block, start.block + 100); index++) changed.push(index)
        const format = started.format ?? caretFormatAt(start)      // (Bold pressed at that caret meanwhile: as a key typed there)
        if (format) caretFormat = null
        const after = await replace(start, end, text,
          { ...continuingTyping(started.saved === undefined || model ? start : end, text), ...(format ? caretFormatFields(format) : {}), ofSelection: !!model || started.saved === undefined })      // (what a save put in is the word's own)
        typedInModel(after, text)
        if (ended) return after
        started.saved = text
        started.places = [{ block: after.block, offset: after.offset - text.length, inModel: true }, { ...after, inModel: true }]
        started.selected = null
        return null
      } finally {
        ended?.()
        const others = changed.filter((index) => index !== started.drawnIn)
        if (others.length) fastDocument.refetchBlocks(others)
      }
    }, true, { places: null }, started.behind, { drawnIn: started.drawnIn })
  }

  /**
   * An IME ended with no beginning told: the page shows a word that is in no text. Never ignored: it goes where the model's caret is known
   * to be, else the user is told; the row is drawn from the file again.
   */
  function endedUnknown(text: string): void {
    if (!text) return
    const drawnIn = selectionPlaces()?.[0].block
    const moves = caretMoves
    console.warn('[FastDocView] an IME ended that was not known to run', { length: text.length, drawnIn })
    run(async () => {
      try {
        const at = modelRangeFor(moves)
        if (!at) throw new RefusedEdit()
        return await replace(...at, text, { ofSelection: true })
      } finally {
        if (drawnIn !== undefined && !isBlockHeld(drawnIn)) fastDocument.refetchBlocks([drawnIn])
      }
    })
  }

  /**
   * The selection's text to the clipboard from the service (its rows are not all drawn): a virtual selection, or a
   * selection over several paragraphs. Resolves true once the clipboard holds it, false when that failed, and null
   * when the selection is the browser's to copy (drawn rows only).
   */
  function copySelection(cut = false): Promise<boolean | null> {
    const captured = captureSelection()
    if (!captured || (!captured.selected && captured.places![0].block === captured.places![1].block)) return Promise.resolve(null)
    return copyCaptured(captured, cut)
  }

  /** The selection as it is now (a virtual one, or the text's): null when nothing is selected. */
  function captureSelection(isCut = false): CapturedSelection | null {
    const selected = virtual
    const places = selected ? null : placesNow()
    if (!selected && (!places || (places[0].block === places[1].block && places[0].offset === places[1].offset && !(isCut && isEmptiedAt(places[0]))))) return null
    return { selected, places: places ? [places[0], places[1]] : null }
  }

  /**
   * Copies a captured selection from the service (and with `cut`, deletes it as one replace). Its work is queued on the
   * edits at once (synchronously): keys queued after it run after it.
   */
  function copyCaptured({ selected, places }: CapturedSelection, cut: boolean): Promise<boolean> {
    if (cut) {
      if (movesPressed() === caretMoves) virtual = null
      userActs++
    }
    return new Promise<boolean>((resolve) => {
      let written = false
      run(async () => {
        try {
          const range = selected ? await rangeOf(selected) : places
          if (!range) return null
          const [start, end] = range
          if (start.isLost || end.isLost) throw new RefusedEdit()
          if (cut && isEmptiedAt(start)) { showToast(t('notebooks.nothingLeftToCut')); return caretOf(start) }
          if (samePlace(start, end)) return selected?.fate?.isReplaced ? start : null      // replaced meanwhile (a Tab): nothing to copy, the clipboard stays
          await writeSelectionToClipboard(start, end)
          written = true
          resolve(true)
          return cut ? await replace(start, end, '', { ofSelection: true }) : null
        } finally {
          if (!written) resolve(false)
        }
      }, false, { places, selected, isLoose: !cut })      // (a copy takes what another view typed inside it too)
    })
  }

  /**
   * [start, end) onto the clipboard from the service: its plain text and, as VS Code's copy writes text/html beside
   * text/plain (clipboardUtils.ts ClipboardEventUtils.setTextData), its HTML - Word-like paragraphs, headings, lists and run
   * formatting, built by the service in windows of blocks. Both read after the edits queued before (one queue).
   */
  async function writeSelectionToClipboard(start: Place, end: Place): Promise<void> {
    ;[start, end] = await copyEnds(start, end)
    const [text, html] = await Promise.all([
      session.selectionText(start.block, start.offset, end.block, end.offset),
      session.selectionHtml?.(start.block, start.offset, end.block, end.offset) ?? Promise.resolve(''),
    ])
    const clipboard = hostWindow.navigator.clipboard
    if (!html) { await clipboard.writeText(text); return }
    const wrapped = `<html><body><!--StartFragment-->${html}<!--EndFragment--></body></html>`
    // the clipboard item and its blobs of the window the editor is drawn in (every window alike)
    const realm = hostWindow as unknown as typeof globalThis
    await clipboard.write([new realm.ClipboardItem({
      'text/html': new realm.Blob([wrapped], { type: 'text/html' }),
      'text/plain': new realm.Blob([text], { type: 'text/plain' }),
    })])
  }

  function onCopyOrCut(event: ClipboardEvent, cut: boolean) {
    const multiParagraph = (() => { const places = selectionPlaces(); return !!places && places[0].block !== places[1].block })()
    // a cut over paragraphs is one replace here
    // a cut while a caret is landing: its range taken now, the cut (copy + one replace) done in its turn on that range
    if (cut && !replay.typingNow && (awaitingCaret > 0 || replay.pending)) {
      const captured = captureSelection(true)
      event.preventDefault()
      event.stopPropagation()
      if (captured) {
        virtual = null
        queue({ type: 'action', data: null, cut: captured, action: () => {
          copyCaptured(captured, true).catch((error) => console.error('[FastDocView] a queued cut failed', error))
        } }, captured)
      }
      return
    }
    // a copy over paragraphs is the service's too (text and HTML, as VS Code's copy handles the event itself): one paragraph's
    // drawn text stays the browser's
    if (!virtual && !multiParagraph) return
    event.preventDefault()
    event.stopPropagation()
    copySelection(cut).catch((error) => console.error('[FastDocView] copying the selection failed', error))
  }

  /** Ctrl+Home / Ctrl+End: the caret to the document's start or end (landed there: the rows are windowed). */
  async function caretToDocumentEdge(toEnd: boolean, moves: number): Promise<void> {
    awaitingCaret++      // keys typed from the key on wait for the caret at the edge
    // `moves`: counted at the key: a move since is the user's caret, not overridden
    try {
      sendTyping()
      if (caretMoves === moves) virtual = null
      // the keys queued before this one first (VS Code: Ctrl+End reads the model, which already holds every key typed):
      // the document's end is read after them, else a key still queued lands after the caret (an Enter split it off)
      await inputs.catch(() => {})
      let place: Place
      if (!toEnd) place = { block: 0, offset: 0 }
      else {
        try {
          place = await documentEnd()
        } catch (error) {
          if (!(error instanceof FastDocViewStaleFetchError)) throw error
          place = await documentEnd()      // an edit landed meanwhile: once more
        }
      }
      if (caretMoves !== moves) {      // the user put the caret elsewhere since: the keys typed before that go here
        leaveAt(moves, [place, place])
        return
      }
      // the model's caret moves there (VS Code: Ctrl+End sets the cursor in the model): keys typed from here go after it
      modelCaret = place
      modelCaretMoves = moves
      options.scrollToIndex(place.block, toEnd ? 'end' : 'start')
      await placeCaretWhenDrawn(place)
    } finally {
      awaitingCaret--
    }
  }

  /** Runs a key's action now, or in its turn after the keys still waiting (an undo never overtakes typing queued before it). */
  /**
   * A paste the clipboard handler built (useFastDocViewClipboard; VS Code clipboardUtils.ts createClipboardPasteEvent ->
   * setHandled, the editor then makes the edit itself): `lines` over the selection (the virtual one too) or at `at`, one
   * edit / one undo step, in its turn after the keys before it. `paragraphs`: a rich paste's runs and styles. Resolves with
   * where the pasted text starts and ends (the paste options' place), null when nothing was pasted.
   */
  function pasteContent(lines: string[], paragraphs?: FastDocViewPastedParagraph[], at?: Place): Promise<[Place, Place] | null> {
    userActs++
    return new Promise((resolve) => inTurn(() => {
      const queuedMoves = movesPressed()
      const left = at ? null : leftPlaces()
      const selected = at || left ? null : virtualToTake()
      if (!at && !left) virtual = null
      const places: [Place, Place] | null = at ? [at, at] : left ?? (selected ? null : placesNow())
      const isBehind = !left && pendingInputs > 0
      run(async () => {
        // behind an edit (an undo): where that edit left the caret, not what the drawing had selected at the press
        const model = isBehind && !at && !selected ? modelRangeFor(queuedMoves) : null
        let range: [Place, Place] | null = model ?? (selected ? await rangeOf(selected) : places)
        range ??= modelRangeFor(queuedMoves) ?? (lastCaret && [lastCaret, lastCaret])
        if (!range) {
          console.warn('[FastDocView] a paste was dropped: the caret is not in the text')
          resolve(null)
          return null
        }
        try {
          const end = await replaceLines(range[0], range[1], lines, paragraphs, { ofSelection: true })
          resolve([range[0], end])
          return end
        } catch (error) {
          resolve(null)
          throw error
        }
      }, false, { places, selected, isLoose: isBehind })
    }, at && { places: [at, at] }))
  }

  function inTurn(action: () => void, at?: WaitingRange): void {
    if (awaitingCaret > 0 || replay.pending) queue({ type: 'action', data: null, action }, at)
    else action()
  }

  /**
   * A navigation key's move as the selection can make it (Selection.modify), or null. VS Code moves the model's cursor
   * (cursorMoveCommands.ts CursorMoveCommands.moveTo / _moveLeft / moveToBeginningOfLine / moveToEndOfLine, cursor.ts
   * setStates): here the drawing is the model's once the queued inputs are in, so the move runs in turn after them.
   */
  function caretMoveOf(event: KeyboardEvent): { alter: 'move' | 'extend'; direction: 'left' | 'right' | 'backward' | 'forward'; granularity: 'character' | 'word' | 'line' | 'lineboundary'; times: number } | null {
    const alter = event.shiftKey ? 'extend' : 'move'
    const control = event.ctrlKey || event.metaKey
    const pageLines = () => {
      const root = host.value?.querySelector<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
      const line = root ? parseFloat(hostWindow.getComputedStyle(root).lineHeight) || 20 : 20
      return Math.max(1, Math.floor((host.value?.clientHeight ?? 600) / line) - 1)
    }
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

  /** The paragraph's own direction (w:bidi drawn as its element's direction), not the host's. */
  function blockIsRtl(block: number): boolean {
    const element = blockElement(block)
    return element ? hostWindow.getComputedStyle(element).direction === 'rtl' : hostWindow.getComputedStyle(host.value ?? hostWindow.document.body).direction === 'rtl'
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
    const forward = direction === 'forward' ? true : direction === 'backward' ? false : (direction === 'right') !== blockIsRtl(from.block)
    return forward ? wordRight(from, textKnownHere, fastDocument.blockCount.value) : wordLeft(from, textKnownHere)
  }

  /** A character or word move from `range`'s caret (its end) in the model's text; null: not such a move, or a text is not known here. */
  function modelMove(move: NonNullable<ReturnType<typeof caretMoveOf>>, range: [Place, Place]): Place | null {
    const from = range[1]
    if (move.alter !== 'move') return null
    // VS Code's WordOperations over the paragraphs' model text (fastDocViewWordOperations.ts wordLeft / wordRight)
    if (move.granularity === 'word') return wordMoveFrom(from, move.direction)
    if (move.granularity !== 'character') return null
    const forward = move.direction === 'forward' ? true : move.direction === 'backward' ? false
      : (move.direction === 'right') !== blockIsRtl(from.block)
    // from a selection the first step goes to its end on that side (cursorMoveOperations.ts moveLeft / moveRight: hasSelection)
    const isSelection = !range[0].isLost && !samePlace(...range)
    let place: Place | null = isSelection && !forward ? range[0] : from
    for (let i = isSelection ? 1 : 0; i < move.times && place; i++) place = characterStep(place, forward, textKnownHere, fastDocument.blockCount.value)
    return place
  }
  function moveInTurn(move: NonNullable<ReturnType<typeof caretMoveOf>>, movesBefore: number): void {
    const left = leftPlaces(movesBefore)
    if (left) {      // the user has moved the caret since: only the keys after this move go by it
      run(async () => {
        const { block } = left[1]
        for (const beside of [block - 1, block, block + 1])
          if (beside >= 0 && beside < count() && isTextKind(kindAt(beside)) && textKnownHere(beside) === undefined) await textOfCaretBlock(beside)
        const place = left[1].isLost ? null : modelMove(move, left)
        leaveAt(movesBefore, place && [place, place])
        return null
      }, true, { places: left, isLoose: true })
      return
    }
    const from = modelCaretFor(movesBefore), range = modelRangeFor(movesBefore)
    const setModel = (place: Place) => { modelCaret = place; modelCaretMoves = movesBefore; virtual = null; selectionMade.value = null }
    const place = range && modelMove(move, range)
    if (place) {
      editTrail('move in turn, model', () => ({ from, to: place }))
      setModel(place)
      caretSoon(place)
      return
    }
    const isSelection = !!range && !range[0].isLost && !samePlace(...range)
    const selection = selectionPlaces()
    const isShown = (places: readonly [Place, Place] | null) => !!selection && !!places && samePlace(selection[0], places[0]) && samePlace(selection[1], places[1])
    // a selection an undo put back and drawn is extended as it is drawn (cursorCommon.ts SingleCursorState.move: selectionStart stays, the
    // position moves); drawn in part (its start scrolled away): its end moves alone, and it is selected from its start again
    const atModel = move.alter === 'extend' && isSelection ? !virtual && (isShown(range) || isShown(selectionMade.value)) : !!from && isShown([from, from])
    const anchor = move.alter === 'extend' && isSelection && !atModel ? placeOnly(range[0]) : null
    // up from a selection: from its start (cursorMoveOperations.ts moveUp)
    const origin = move.alter === 'move' && isSelection && move.granularity === 'line' && move.direction === 'backward' ? range[0] : from
    const domMove = () => {
      const selection = hostWindow.getSelection()
      const line = move.granularity === 'line' && move.times === 1 && lineMoveHere(move.direction === 'forward', move.alter === 'extend' && !anchor)
      if (line === 'waiting') { virtual = null; return }      // the model's caret is set where it lands
      if (!line)
        for (let i = 0; i < move.times; i++) selection?.modify(anchor ? 'move' : move.alter, move.direction, move.granularity)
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
      if (samePlace(start, end) && start.offset === 0 && await isListItem(start.block)) {
        await editHere({ action: 'paragraph', block: start.block, offset: 0, endBlock: start.block, endOffset: 0, indentSteps: back ? -1 : 1 })
        return start
      }
      return replace(start, end, '\t', { ofSelection: true })
    }, false, { places })
  }

  function onKeyDown(event: KeyboardEvent) {
    // (the browser sends no input without a selection: the key would go unsaid)
    if (isCaretGone && wouldEdit(event) && hostWindow.document.activeElement === host.value) showToast(t('notebooks.cannotEditHere'))
    if (event.key === 'Enter' && !event.shiftKey) caretOffSectionBreak()
    caretOutOfLabel(!NAVIGATION_KEYS.has(event.key))      // (a key may come before the last move's selectionchange ran)
    // the keys that move the caret or the selection, or edit without a beforeinput (typing counts in onBeforeInput): Ctrl+S,
    // Ctrl+C, Escape or a modifier alone leave a selection waiting to be put back after a format
    if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab'
        || ((event.ctrlKey || event.metaKey) && ['KeyA', 'KeyZ', 'KeyY'].includes(event.code))) userActs++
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
    if (virtual && NAVIGATION_KEYS.has(event.key) && !(control && event.shiftKey && (event.key === 'Home' || event.key === 'End'))) virtual = null
    // by the key's place, not its letter: a Hebrew layout types other letters on these keys
    if (control && !event.altKey && (event.code === 'KeyZ' || event.code === 'KeyY')) {
      event.preventDefault()
      event.stopPropagation()
      const redo = event.code === 'KeyY' || event.shiftKey
      inTurn(() => undoOrRedo(redo))
    } else if (control && !event.altKey && event.code === 'KeyS') {
      event.preventDefault()
      event.stopPropagation()
      inTurn(() => {
        sendTyping()
        void session.save().catch((error) => console.error('[FastDocView] save failed', error))
      })
    } else if (control && !event.altKey && !event.shiftKey && event.code === 'KeyA') {
      event.preventDefault()
      event.stopPropagation()
      selectionActs++
      userMovedCaret()
      const moves = caretMoves
      inTurn(() => { if (caretMoves === moves) selectAll(); else leaveAt(moves, null) })      // (the user has moved the caret since)
    } else if (event.key === 'Tab' && !control && !event.altKey) {
      event.preventDefault()
      const back = event.shiftKey
      const acts = userActs      // this key's own count, also when its turn comes later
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
          if (model?.[0].isLost) throw new RefusedEdit()
          const places = model ?? tabs?.range ?? await rangeOf(selected)
          if (!places) return null
          const reachesItems = places[0].block !== places[1].block || (places[0].offset === 0 && places[1].offset > 0 && kindAt(places[0].block) !== 'table')
          if (tabs && !tabs.isOver && reachesItems) {
            tabs.range = [places[0], places[1]]
            if (await changeListLevels(tabs.target, tabs.range, back ? -1 : 1, acts)) return null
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
          if (samePlace(places[0], places[1]) && places[0].offset === 0 && await isListItem(places[0].block)) {
            await editHere({ action: 'paragraph', block: places[0].block, offset: 0, endBlock: places[0].block, endOffset: 0, indentSteps: back ? -1 : 1 })
            return places[0]
          }
          return replace(places[0], places[1], '\t', { ofSelection: true })
        }, false, { places: tabs?.range ?? tabs?.target.places ?? null, selected: tabs?.target.selected, isLoose: true })
      })
    } else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && !control && !event.altKey && !compositionStart
               && lineMoveHere(event.key === 'ArrowDown', event.shiftKey)) {
      event.preventDefault()
      event.stopPropagation()
    } else if ((event.key === 'Home' || event.key === 'End') && control) {
      event.preventDefault()
      event.stopPropagation()
      const toEnd = event.key === 'End', moves = caretMoves
      // in turn after the queued inputs too (the anchor is the caret they leave in the model)
      if (event.shiftKey) {
        if (startPending || pendingInputs > 0 || awaitingCaret > 0 || replay.pending) queue({ type: 'action', data: null, action: () => { if (caretMoves === moves) extendToDocumentEdge(toEnd, movesBefore); else leaveAt(moves, null) } })
        else extendToDocumentEdge(toEnd, movesBefore)
      }
      else inTurn(() => { caretToDocumentEdge(toEnd, moves).catch((error) => console.error('[FastDocView] moving the caret to the document edge failed', error)) })
    } else if (control && !event.shiftKey && !event.altKey && !virtual && (event.code === 'ArrowLeft' || event.code === 'ArrowRight')
               && wordMoveHere(event.code === 'ArrowRight' ? 'right' : 'left')) {
      event.preventDefault()
      event.stopPropagation()
    } else if (event.key === 'Home' || event.key === 'End' || (control && (event.code === 'ArrowLeft' || event.code === 'ArrowRight'))) {
      // the caret's line start / end and word moves, not the scroller's or the page's jumps
      event.stopPropagation()
    }
  }

  /** A word move now (nothing queued) from the drawn caret, placed at once; false when the browser's move is kept. */
  function wordMoveHere(direction: 'left' | 'right'): boolean {
    const places = selectionPlaces()
    if (!places || places[0].block !== places[1].block || places[0].offset !== places[1].offset) return false
    // the drawn caret's text is the model's here (typing drawn and buffered included)
    const textOf = (block: number) => typing?.block === block ? typing.text : textKnownHere(block)
    const from = places[0]
    const forward = (direction === 'right') !== blockIsRtl(from.block)
    const place = forward ? wordRight(from, textOf, fastDocument.blockCount.value) : wordLeft(from, textOf)
    const element = place && blockElement(place.block)
    if (!place || !element) return false
    editTrail('word move', () => ({ from, to: place }))
    isUsersSelection = false
    placeCaret(element, place.offset)      // at once (VS Code: setCursorStates, then reveal)
    return true
  }

  // Listened on the scroller's own element, before its viewport (capture): Home / End stay the caret's.
  const listenOn = () => host.value?.parentElement ?? null
  useEventListener(listenOn, 'keydown', onKeyDown, { capture: true })
  // a left click selects anew; a right click (the context menu) keeps the selection
  useEventListener(host, 'mousedown', (event: MouseEvent) => { userActs++; if (event.button === 0) { virtual = null; isParagraphClicked = event.detail >= 3 } })
  useEventListener(listenOn, 'keydown', (event: KeyboardEvent) => { if (NAVIGATION_KEYS.has(event.key) || event.key === 'Tab') isParagraphClicked = false }, { capture: true })
  // VS Code sets the cursor from the mouse explicitly: a click or touch puts the caret where it lands, queued keys follow it
  useEventListener(host, 'pointerdown', () => { selectionActs++; userMovedCaret(); isSelecting = true; selectedAtPress = selectionPlaces() })
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], () => {
    if (isSelecting) {      // where the drag ended: its selectionchange comes after this
      const drawn = selectionPlaces()
      if (drawn && !(selectedAtPress && sameRange(drawn, selectedAtPress))) usersSelection()
    }
    isSelecting = false
  }, { capture: true })
  useEventListener(host, 'beforeinput', onBeforeInput as (event: Event) => void)
  useEventListener(host, 'input', onInput)
  useEventListener(host, 'compositionstart', onCompositionStart)
  useEventListener(host, 'compositionend', onCompositionEnd as (event: Event) => void)
  useEventListener(host, 'copy', (event: ClipboardEvent) => onCopyOrCut(event, false))
  useEventListener(host, 'cut', (event: ClipboardEvent) => onCopyOrCut(event, true))

  /**
   * Typing drawn and not sent (an IME still composing too: what it has so far) goes to the owner now: it closes or saves next. Resolves once
   * every edit it makes is queued on the session (an edit still running, a select-all cut's range read first): a close
   * queued after them.
   */
  function flush(): Promise<void> {
    // a hidden window draws no frames: the caret waits give up (a visible one lands them as usual)
    if (hostWindow.document.visibilityState === 'hidden') stopFrameWaits(false)
    if (compositionStart?.composed !== undefined) putComposed(compositionStart, compositionStart.composed)
    sendTyping()
    const noteSent = options.beforeFlush?.()
    // the edits still running, not their carets (a caret waits for frames, which stop in a hidden or closing window)
    return Promise.all([editsDone, flushWaitingKeys(), noteSent?.then(() => editsDone)]).then(() => undefined)
  }

  /**
   * Keys still waiting for their caret when the page closes: typed at the caret's last place as edits (text, Enter,
   * Backspace within the text typed here); anything else is dropped with a warning.
   */
  function flushWaitingKeys(): Promise<void> {
    const keys = replay.takeAll()
    if (keys.length === 0) return Promise.resolve()
    for (const input of keys) input.onTaken?.()
    // after the edit running now has reached the session (the keys were typed after it), from where it left the caret
    return editsDone.then(async () => {
      // the keys pressed with one count go where the caret was then, the places after them moved by what they do
      const batches: ClosingKeys[] = []
      for (const key of keys) {
        const moves = key.moves ?? caretMoves, last = batches.at(-1)
        if (last?.moves === moves) last.keys.push(key)
        else {
          const places = leftPlaces(moves) ?? modelRangeFor(moves) ?? selectedNow() ?? (lastCaret && [{ ...lastCaret }, { ...lastCaret }])
          batches.push({ moves, keys: [key], places: places && !places[1].isLost && !places[0].isLost ? places : null })
        }
      }
      while (batches.length > 0) await typeClosingKeys(batches.shift()!, batches, 0)
    })
  }

  /** Keys left at close, pressed with one count of the user's caret moves: `places`: where the caret (or the selection) was then. */
  interface ClosingKeys { moves: number; keys: FastDocViewReplayedInput[]; places: [Place, Place] | null }
  /**
   * Types keys left at close, in order, from `places`; the places of what comes `later` are moved by what they do. A cut over a virtual selection (select all) needs its range read first
   * (documentEnd: a couple of blocks): the keys after it are typed once that read is done, so none overtakes it.
   */
  function typeClosingKeys({ moves, keys, places }: ClosingKeys, later: readonly ClosingKeys[], dropped: number): Promise<void> {
    let at: Place | null = places?.[1] ?? null
    /** The selection the first key replaces. */
    let over = places && !samePlace(...places) ? places : null
    const send = (action: FastDocViewEditAction, type: string) => {
      sendClosing(action, type)
      const replaced = replacedBy(action)
      if (!replaced || !('block' in action)) return
      // (a cell's new line is in its block)
      const lines = kindAt(action.block) === 'table' && replaced.endBlock === action.block ? [replaced.lines.join(PARAGRAPH_MARK)] : replaced.lines
      const splice: FastDocViewSplice = { first: action.block, oldLast: replaced.endBlock, newLast: action.block + lines.length - 1, textIn: () => null, replaced: { ...replaced, lines } }
      const moved = (places: readonly [Place, Place]) => places.map((place) => followedPlace(splice, place) ?? { block: action.block, offset: replaced.offset }) as [Place, Place]
      for (const one of later) if (one.places) one.places = moved(one.places)
      for (const { cut } of [...keys.slice(done), ...later.flatMap((one) => one.keys)]) if (cut?.places) cut.places = moved(cut.places)
    }
    let done = 0
    for (let index = 0; index < keys.length; index++) {
      const input = keys[index]!
      done = index + 1
      if (input.cut) {
        if (input.cut.places) {
          at = closingCut(input.cut.places, send)
          continue
        }
        const selected = input.cut.selected
        const rest = keys.slice(index + 1)
        const before = at
        return rangeOf(selected).then((range) => {
          if (!range) {
            console.warn('[FastDocView] a select-all cut typed while closing was dropped: its range could not be read', selected)
            return typeClosingKeys({ moves, keys: rest, places: before && [before, before] }, later, dropped + 1)
          }
          const cut = closingCut(range, send)
          return typeClosingKeys({ moves, keys: rest, places: [cut, cut] }, later, dropped)
        }, (error) => {
          console.error('[FastDocView] a select-all cut typed while closing failed: its range could not be read', { selected, error })
          return typeClosingKeys({ moves, keys: rest, places: before && [before, before] }, later, dropped + 1)
        })
      }
      if (!at) { dropped++; continue }
      const place = at
      if (over) {
        const [start, end] = over
        const lines = input.type === 'insertText' || input.type === 'insertReplacementText' ? input.data ? [input.data] : null
          : input.type === 'insertParagraph' ? ['', ''] : input.type.startsWith('delete') ? [''] : null
        if (!lines) { dropped++; continue }
        over = null
        send({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines, ofSelection: true }, input.type)
        at = lines.length === 1 ? { block: start.block, offset: start.offset + lines[0]!.length }
          : kindAt(start.block) === 'table' ? { block: start.block, offset: start.offset + 1 } : { block: start.block + 1, offset: 0 }
        continue
      }
      if ((input.type === 'insertText' || input.type === 'insertReplacementText') && input.data) {
        send({ action: 'text', block: place.block, offset: place.offset, length: 0, text: input.data }, input.type)
        at = { block: place.block, offset: place.offset + input.data.length }
      } else if (input.type === 'insertParagraph') {
        if (kindAt(place.block) === 'table') {
          send({ action: 'replace', block: place.block, offset: place.offset, endBlock: place.block, endOffset: place.offset, lines: ['', ''] }, input.type)
          at = { block: place.block, offset: place.offset + 1 }
          continue
        }
        send({ action: 'split', block: place.block, offset: place.offset }, input.type)
        at = { block: place.block + 1, offset: 0 }
      } else if (input.type === 'deleteContentBackward' && place.offset > 0) {
        // within the paragraph (the char before; a surrogate pair is one); a join at its start is dropped
        const known = session.knownText(place.block)
        if (known?.[place.offset - 1] === CELL_MARK) continue       // a cell's start: nothing to delete
        const size = place.offset > 1 && known !== undefined && /[\uDC00-\uDFFF]/.test(known[place.offset - 1] ?? '') ? 2 : 1
        send({ action: 'text', block: place.block, offset: place.offset - size, length: size, text: '' }, input.type)
        at = { block: place.block, offset: place.offset - size }
      } else dropped++
    }
    if (dropped) console.warn(`[FastDocView] ${dropped} key(s) typed while closing were dropped`)
    return Promise.resolve()
  }

  /**
   * A cut at close over [start, end): its text copied from the service (queued before the delete, so it reads the text
   * first), then one replace. The caret's place after it: its start.
   */
  function closingCut([start, end]: [Place, Place], send: (action: FastDocViewEditAction, type: string) => void): Place {
    session.selectionText(start.block, start.offset, end.block, end.offset)
      .then((text) => hostWindow.navigator.clipboard.writeText(text))
      .catch((error) => console.error('[FastDocView] copying a cut typed while closing failed', { start, end, error }))
    send({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines: [''], ofSelection: true }, 'deleteByCut')
    return start
  }

  /** One edit of a key typed while closing: a throw or a rejection logged, the flush always goes on. */
  function sendClosing(action: FastDocViewEditAction, inputType: string): void {
    try {
      editHere(action).catch((error) => console.error('[FastDocView] a key typed while closing was not saved', { inputType, action, error }))
    } catch (error) {
      console.error('[FastDocView] a key typed while closing was not saved', { inputType, action, error })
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
  function captureFormatTarget(): CapturedSelection | null {
    if (virtual) return { selected: virtual, places: null }
    let places = placesNow() ?? (lastCaret ? [{ ...lastCaret }, { ...lastCaret }] as [Place, Place] : null)
    // a caret while keys still wait in the model (Ctrl+B right after typing): the caret is where they end (the model's
    // caret, VS Code), not where the drawing has it now
    const queuedCaret = pendingInputs > 0 || awaitingCaret > 0 || replay.pending ? modelRangeFor(caretMoves) : null
    if (queuedCaret && places && samePlace(places[0], places[1])) places = queuedCaret
    return places ? { selected: null, places } : null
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
    const range = formatRange(captureFormatTarget())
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
    const typed = typedServiceError(error)
    if (typed?.code !== FAST_DOC_VIEW_EDIT_REFUSED) return null
    const reason = editRefusalReason(typed.data.reason)
    return t(`fastDocView.formatBar.${message}`, { reason: t(`fastDocView.formatBar.refusedReason.${reason}`) })
  }

  /** Counts the user's edits, caret moves and clicks in the text: a selection put back after formatting never overrides one. */
  let userActs = 0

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
    placeCaret(endElement, end.offset)
    if (selection.rangeCount === 0) return false
    const endRange = selection.getRangeAt(0)
    const [endNode, endOffset] = [endRange.startContainer, endRange.startOffset]
    placeCaret(startElement, start.offset)
    selection.extend(endNode, endOffset)
    return true
  }

  /**
   * After a format / style edit: the focus back in the text and the selection back over the same places, once the
   * edit's rows are drawn anew (`before`: their drawing before it; null when nothing was changed, as a refusal).
   * A virtual selection (select all) is drawn again from its ends.
   */
  async function restoreSelection(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number): Promise<void> {
    // Keys are not held while the redraw is awaited (a format that changes nothing would hold them for nothing): a key
    // or a click since the format was asked for (`actsBefore`: userActs then) is the user's own move, and the selection is
    // then left as they made it - never put back over a key typed while the edit ran.
    await nextTick()
    const blocks = [range[0].block, range[1].block]
    // a virtual selection (select all, Ctrl+Shift+Home / End): no jump to its ends, only its mounted ends awaited
    const ends = target.selected ? blocks.filter((block) => blockElement(block)) : blocks
    for (let tries = 0; before && ends.length && tries < 60 && userActs === actsBefore && host.value?.isConnected; tries++) {
      const now = drawingsOf(ends)
      if (now.every((html) => html !== null) && now.some((html, index) => html !== before[blocks.indexOf(ends[index]!)])) break
      if (tries === 0 && !target.selected) options.revealIndex(range[0].block)
      await nextFrame()
    }
    // the document closed meanwhile: the selection is someone else's
    if (userActs !== actsBefore || !host.value?.isConnected) return
    // another control took the focus meanwhile (an input): it keeps it
    const active = hostWindow.document.activeElement
    if (active && !host.value?.contains(active) && !givesFocusBack(active)) return
    host.value?.focus({ preventScroll: true })
    selectTarget(target, range)
    // a triple click's end already taken back (tableRange): not once more by the next command
    if (range !== target.places) isParagraphClicked = false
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
        selectAll()
        return
      }
      // Ctrl+Shift+Home / End: drawn again from its anchor to the host's edge, as extendToDocumentEdge draws it
      const anchor = start === 'documentStart' ? end : start
      const toEnd = end === 'documentEnd'
      if (anchor === 'documentStart' || anchor === 'documentEnd' || !blockElement(anchor.block)) return
      selectVirtual(start, end, (selection, root) => {
        placeCaret(blockElement(anchor.block)!, anchor.offset)
        selection.extend(root, toEnd ? root.childNodes.length : 0)
      })
      return
    }
    if (range && !selectPlaces(range[0], range[1]))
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
    selectTarget(target, target.places)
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
      const { start, end } = target.selected
      if (start === 'documentStart' && end === 'documentEnd') { selectAll(); return }
      const drawnEnd = [start, end].find((edge): edge is Place => typeof edge !== 'string' && !!blockElement(edge.block))
      selectVirtual(start, end, (selection, root) => {
        if (!drawnEnd) { selection.selectAllChildren(root); return }
        if (typeof start !== 'string' && typeof end !== 'string' && blockElement(start.block) && blockElement(end.block)) { selectPlaces(start, end); return }
        placeCaret(blockElement(drawnEnd.block)!, drawnEnd.offset)
        selection.extend(root, drawnEnd === start ? root.childNodes.length : 0)
      })
      return
    }
    const places = target.places
    if (!places) return
    const [start, end] = places, moves = caretMoves
    await placeCaretWhenDrawn(end)
    if (caretMoves !== moves) return      // the user put the caret elsewhere meanwhile
    if (samePlace(start, end) || selectPlaces(start, end)) return
    selectFromUndrawn(start, end)
  }
  /** Selects [start, end) whose start's row is not drawn (scrolled away): the whole range, its drawn part shown from the end back. */
  function selectFromUndrawn(start: Place, end: Place): void {
    selectVirtual(start, end, (selection, root) => {
      const endElement = blockElement(end.block)
      if (!endElement) { selection.selectAllChildren(root); return }
      placeCaret(endElement, end.offset)
      selection.extend(root, 0)
    })
  }

  /** restoreSelection, not awaited: a failure logged. */
  function reselect(target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number): void {
    restoreSelection(target, range, before, actsBefore)
      .catch((error) => console.error('[FastDocView] putting the selection back after formatting failed', { range, error }))
  }

  /**
   * A format's range as the file counts it. Its ends come from the drawing: a run format's are checked against the file, as a
   * replace's (a block that is no text is the service's to skip); a paragraph format's need only their cell paragraph. An end
   * in a table whose drawing differs (a link in a cell) leaves that table out of a range over several blocks. `isPartial`: part
   * of the range is left as it is (such a table, a link at its end).
   */
  async function formatEnds(start: Place, end: Place, isRunFormat: boolean, isEndInFile: boolean): Promise<{ start: Place; end: Place; isPartial: boolean }> {
    const severalBlocks = start.block !== end.block
    const checked = async (place: Place): Promise<Place | null> => {
      const kind = kindAt(place.block)
      if (!isRunFormat) return follow(await placeInFile(place))[0]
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
    // a link is drawn with its text, which the file's text does not count and a run format leaves
    const leavesLink = async (from: number) => {
      const element = isRunFormat && isTextKind(kindAt(end.block)) ? blockElement(end.block) : null
      return !!element?.querySelector('a') && alignDrawing(element, await session.paragraphText(end.block, true)).hasLinkIn(from, isEndInFile ? Infinity : end.offset)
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
    return { start: from, end: to, isPartial: !first || !last || await leavesLink(0) }
  }

  /**
   * One format / style edit over `target`, in its turn after the keys still waiting (as typing); the focus and the
   * selection go back where they were (refused or not). `decide`: awaited in that turn, before the action is made.
   */
  function applyFormatEdit(target: CapturedSelection | null, makeAction: (start: Place, end: Place) => FastDocViewEditAction | null,
                           decide?: (start: Place) => Promise<void>, sent: SentFormat | null = null): void {
    if (!target) {
      showToast(t('fastDocView.formatBar.noSelection'))
      sent?.done()
      return
    }
    focusBackSoon(target)
    const acts = userActs
    const places = target.places && tableRange(target.places)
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
          await decide?.(range[0])
          const wanted = makeAction(range[0], range[1])
          if (!wanted) return null
          const [start, end] = range
          follow(start)      // (two carets: a letter another view puts between them is formatted too)
          follow(end)
          const ends = await formatEnds(start, end, wanted.action === 'format', target.selected?.end === 'documentEnd')
          if (ends.start.isLost || ends.end.isLost) throw new RefusedEdit()
          const action = makeAction(ends.start, ends.end)
          if (!action) return null
          const drawnBefore = drawingsOf([range[0].block, range[1].block])
          answered = sent && untilDrawn(sent)
          try {
            const result = await editHere(action)
            before = drawnBefore
            isChanged = result.caretBlock >= 0
            if (result.unformattedRuns > 0 || result.skippedTables > 0 || ends.isPartial)
              showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          } catch (error) {
            const refusal = formatRefusal(error)
            if (!refusal) throw error
            showToast(refusal, { variant: 'error', duration: 6000 })
          }
          return null
        } finally {
          // every exit (refused, failed, nothing to do): the selection goes back. Not awaited: the edit's work ends
          // here (a flush never waits for frames)
          if (range) reselect(target, range, before, acts)
          if (answered) answered(isChanged)
          else sent?.done()
        }
      }, false, { places, selected: target.selected, isLoose: true })
    }, { places, selected: target.selected, isLoose: true })
  }

  /** Where a format or a style goes; of a selection, not of a caret's paragraph: an undo and a redo of it select it again (unattr.cxx SwUndoAttr::UndoImpl / RedoImpl). */
  const formatPlaces = (start: Place, end: Place) =>
    ({ block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, ...(!samePlace(start, end) && { ofSelection: true }) })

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
      return { action: 'format', ...formatPlaces(start, end), ...format }
    }, undefined, sent)
  }

  /**
   * Word's caret formatting: a run format (Bold, a size, a colour... any run property) or "Clear character formatting"
   * (Ctrl+Space) applied with nothing selected is kept for the text typed next at this place, which gets it in the same
   * edit; shown pressed on the ribbon (selectionLooks). Dropped once the caret moves elsewhere or the text is typed (the
   * text after it joins that run and takes its formatting).
   */
  let caretFormat: { at: Place; format: FastDocViewRunFormat; clear: boolean; moves: number } | null = null
  /** The two sides of a page number (no text in the drawing) are two places, when both are known. */
  const samePlace = (a: Place, b: Place) => a.block === b.block && a.offset === b.offset && (a.fields === undefined || b.fields === undefined || a.fields === b.fields)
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
      const moves = caretMoves, at: WaitingRange = { places: [{ ...caret[0] }, { ...caret[1] }], isLoose: true }
      inTurn(() => {
        at.moves = moves
        waiting.add(at)
        // counted as a queued input once chained (not before: the replay waits while inputs are pending): the keys typed
        // meanwhile queue behind it and take it (the model-path run below)
        pendingInputs++
        inputs = inputs.then(() => {
          try {
            // (the user moved the caret since: for the keys pressed after it and before that)
            const now = caretMoves === moves ? captureFormatTarget()?.places : modelRangeFor(moves) ?? leftAt.get(moves)?.places ?? at.places
            if (!now || !samePlace(now[0], now[1]) || now[1].isLost) return
            placeCaretFormat({ ...now[1] }, format, clear, moves)
            caretFormatVersion.value++
          } catch (error) {
            console.error('[FastDocView] setting the caret format after the queued keys failed', error)
          }
        }).finally(() => { pendingInputs--; waiting.delete(at); isSet() })
      }, at)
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
    const places = caretFormat ? selectionPlaces() : null
    return places && samePlace(places[0], places[1]) ? caretFormatAt(places[0]) : null
  }
  /** The edit fields of a caret format (a text edit typed at its place). */
  const caretFormatFields = (pending: NonNullable<typeof caretFormat>) => ({ ...pending.format, ...(pending.clear ? { clearFormat: true } : {}) })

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
      return { action: 'format', ...formatPlaces(start, end), clearFormat: true, resetParagraphs }
    }, undefined, sent)
  }

  /** A paragraph style on every paragraph the selection touches (the caret's paragraph alone too). */
  function applyParagraphStyle(target: CapturedSelection | null, styleId: FastDocViewParagraphStyleId | string | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'style', ...formatPlaces(start, end), styleId }))
  }

  /** Word's Create a Style: a new paragraph style with the look of the selection's first text, on every paragraph it touches. */
  function createParagraphStyle(target: CapturedSelection | null, styleName: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'createStyle', ...formatPlaces(start, end), styleName, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /** Word's Update to Match Selection: the style gets the look of the selection's first text, and goes on every paragraph it touches. */
  function updateParagraphStyle(target: CapturedSelection | null, styleId: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'updateStyle', ...formatPlaces(start, end), styleId, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /**
   * The user's own style renamed, or deleted (no name), in its turn after the keys still waiting. No place in the text is meant; the
   * selection, when there is one, goes back after it (as applyFormatEdit's).
   */
  function changeOwnStyle(target: CapturedSelection | null, styleId: string, styleName: string | null): void {
    if (target) focusBackSoon(target)
    const acts = userActs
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
            const typed = typedServiceError(error)
            if (typed?.code !== FAST_DOC_VIEW_EDIT_REFUSED) throw error
            const isName = editRefusalReason(typed.data.reason) === 'StyleName'
            showToast(t(`fastDocView.stylesGroup.${isName ? 'renameRefused' : 'notChanged'}`), { variant: 'error', duration: 6000 })
          }
          return null
        } finally {
          if (target && range) reselect(target, range, before, acts)
        }
      }, false, { places: target?.places ?? null, selected: target?.selected, isLoose: true })
    })
  }

  /** Home > Paragraph: paragraph properties on the paragraphs the selection touches (a caret: its paragraph, as Word). */
  function applyParagraphFormat(target: CapturedSelection | null, format: FastDocViewParagraphFormat | ((start: Place) => Promise<FastDocViewParagraphFormat>)): void {
    let decided = typeof format === 'function' ? null : format
    applyFormatEdit(target,
      (start, end) => decided && { action: 'paragraph', ...formatPlaces(start, end), ...decided },
      typeof format === 'function' ? async (start) => { decided = await format(start) } : undefined)
  }

  /** More > Sort: the selected paragraphs in order of their text. */
  function sortParagraphs(target: CapturedSelection | null, descending: boolean): void {
    applyFormatEdit(target, (start, end) => end.block > start.block ? { action: 'sortParagraphs', block: start.block, endBlock: end.block, descending } : null)
  }

  session.attachEditor({ shapeOf, beforeRedraw: () => {
    void options.beforeFlush?.()
    sendTyping(true)
  }, redrawn: () => {
    // every block drawn from the file again: a flight still out is not in that drawing - unknown until it lands
    // (never dropped: its key would then be typed on the stale drawing)
    sentInFlight.allUnknown()
    typedRootDirty()
    fastDocument.redrawFromFile()
  }, flush })

  // The first typing of a notebook just made: the caret goes where it ended, then the keys typed meanwhile.
  /** One input typed as edits at `at` (the model's place), the place after it returned; an input of another kind is told. */
  /** The previous / next word edge from `offset` in `text` (spaces skipped first): Ctrl+Backspace / Ctrl+Delete in the model. */
  /** A word delete at a caret, as VS Code's (at a paragraph's edge: the join a Backspace / Delete makes there). */
  const deleteWordAt = (caret: Place, backward: boolean): Promise<Place | null> => deleteBeside(caret, backward ? 'backward' : 'forward', (at) => deleteWordFrom(at, backward))
  async function deleteWordFrom(at: Place, backward: boolean): Promise<Place | null> {
    if (!backward || at.offset > 0) await checkEditable(at)
    const whole = await textAt(at)
    const line = lineAround(whole, at.offset)
    const edge = line.start + wordEdge(whole.slice(line.start, line.end), at.offset - line.start, backward)
    if (edge === at.offset) return backward ? deleteBefore(at) : deleteAfter(at)
    const from = Math.min(edge, at.offset), to = Math.max(edge, at.offset)
    return replace({ ...at, offset: from }, { ...at, offset: to }, '')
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
      if (at.offset > 0) {
        const known = await session.paragraphText(at.block)
        const from = type === 'deleteWordBackward' ? wordEdge(known, at.offset, true)
          : at.offset - (at.offset > 1 && /[\uDC00-\uDFFF]/.test(known[at.offset - 1] ?? '') ? 2 : 1)
        await editHere({ action: 'text', block: at.block, offset: from, length: at.offset - from, text: '' })
        return { block: at.block, offset: from }
      }
      if (await isListItem(at.block)) return leaveList(at.block)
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
        const to = type === 'deleteWordForward' ? wordEdge(known, at.offset, false)
          : at.offset + (/[\uD800-\uDBFF]/.test(known[at.offset] ?? '') && at.offset + 1 < known.length ? 2 : 1)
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
      if (at.offset === 0 && await isEmptyListItem(at.block)) return leaveList(at.block)
    }
    let place = at
    const lines = text.split(/\r\n?|\n/)
    // a caret format at this place (the draft's Bold carried over): every line typed with it; after an Enter it moves to
    // the new paragraph's start (Word keeps the look across Enter)
    const pending = caretFormatAt(at)
    for (let index = 0; index < lines.length; index++) {
      if (index > 0) {
        await editHere({ action: 'split', block: place.block, offset: place.offset })
        place = { block: place.block + 1, offset: 0 }
        if (pending && !lines.slice(index).some(Boolean)) caretFormat = { ...pending, at: place }
      }
      const line = lines[index]!
      if (!line) continue
      if (pending) caretFormat = null
      await editHere({ action: 'text', block: place.block, offset: place.offset, length: 0, text: line, ...(pending ? caretFormatFields(pending) : {}) })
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
    composedBlock,
    /** The text root the IME composes in now, or null. */
    composedRoot: () => composedRoot,
    /** The block the page's typing is in and its typed text (buffered or in flight), or null (none, or an IME composing). */
    typedText: (): { block: number; text: string; root: HTMLElement | null } | null => {
      if (!typedCaret || compositionStart) return null
      const text = typing?.block === typedCaret.block ? typing.text : sentInFlight.stateOf(typedCaret.block)
      return typeof text === 'string' && text !== 'unknown' ? { block: typedCaret.block, text, root: lastTypedInto } : null
    },
    /** Typing still buffered (100-500 ms) sent now, queued before anything asked after it (a find sees every key). */
    sendPendingTyping: () => sendTyping(),
    /** No key waiting (a caret landing, keys queued for replay, an edit running): the test hook's settle flag. */
    inputIdle: () => !startPending && awaitingCaret === 0 && !replay.pending && pendingInputs === 0,
    landOnMatch,
    holdSelection,
    findSelection,
    isSelectionFound: () => isSelectionFound,
    userMovedCaret,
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
    isOverCells,
    editNote,
    undoInNote,
    setNoteProperties,
    caretToNoteReferenceInRow,
    caretToNoteReference,
    /** The caret put at `place` once its row is drawn (a dialog closed: the caret back where it was). */
    caretTo: (place: Place) => caretSoon(place),
    /** The selection (select all and Ctrl+Shift+Home / End included; else the caret) to put back later with selectionTo. */
    selectionOrCaret: (): CapturedSelection | null => {
      if (virtual) return { selected: { start: virtual.start, end: virtual.end, shown: null }, places: null }
      const places = placesNow() ?? (caretPlace.value ?? lastCaret ? [caretPlace.value ?? lastCaret!, caretPlace.value ?? lastCaret!] as [Place, Place] : null)
      return places ? { selected: null, places } : null
    },
    /** A selection from selectionOrCaret put back whole, its rows drawn or not (a collapsed one as the caret). */
    selectionTo: (target: CapturedSelection) => {
      selectionBack(target).catch((error) => console.error('[FastDocView] putting the selection back failed', { target, error }))
    },
    /** The caret (a selection's end), else where it last was: where Next Footnote counts from. */
    caretOrLast: (): Place | null => (virtual ? null : placesNow()?.[1]) ?? caretPlace.value ?? lastCaret,
    /** Select all (the context menu's too): the whole document, as a virtual selection. */
    selectAll,
    /** The selection's text to the clipboard when the rows are not all drawn (select all, paragraphs): awaited before "into Word". */
    copySelection: () => copySelection(false),
    /** The caret's row: pinned while editing (windowing never unmounts it). */
    caretBlock: computed(() => caretPlace.value?.block ?? null),
    captureFormatTarget,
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
      const captured = captureSelection(true)
      if (captured) inTurn(() => { copyCaptured(captured, true).catch((error) => console.error('[FastDocView] cutting from the menu failed', error)) }, captured)
    },
    pasteContent,
    /** Undo, as Ctrl+Z (the paste options take a paste back before they make it again another way, VS Code postEditWidget.ts). */
    undo: () => undoOrRedo(false),
    /** The ribbon's Undo / Redo: as Ctrl+Z / Ctrl+Y, after the keys typed before the press. */
    undoInTurn: (redo: boolean, steps = 1) => { userActs++; inTurn(() => undoOrRedo(redo, steps)) },
    /** The undo and redo steps, the keys typed before the press among them. */
    editHistory: () => new Promise<FastDocViewEditHistory>((resolve, reject) => inTurn(() => {
      sendTyping()
      inputs.then(() => session.editHistory?.() ?? NO_EDIT_HISTORY).then(resolve, reject)
    })),
    canUndo,
    canRedo,
    /** The context menu's paste: `text` (read from the clipboard) typed over the selection as a paste, in its turn. */
    pasteText: (text: string) => inTurn(() => typeReplayed({ type: 'insertFromPaste', data: text })),
    /** The caret put back where it was when its drawing went away (the Pages view drew its page again). */
    keepCaret: () => keepCaret(keptPlace() ?? lastCaret),
    /** The block and text offset of a DOM position in the editing host (a right-clicked word), or null outside every block's text. */
    placeAt: (node: Node, offset: number) => placeOf(node, offset),
    /**
     * Text `[offset, offset + length)` of paragraph `block` becomes `text` (a spelling suggestion picked): the editor's own
     * edit path, after the typing waiting to be sent - one undo step, saved as any edit.
     */
    replaceText: (block: number, offset: number, length: number, text: string) => {
      const at: [Place, Place] = [{ block, offset }, { block, offset: offset + length }]
      run(() => replace(...at, text), false, { places: at })
    },
    /**
     * Find / replace (useFastDocViewFindReplace): one replace edit the service makes over its own matches, after the
     * typing sent before it and the edits running (one undo step); resolves with the edit's result. The caret is not
     * moved. Not queued behind keys waiting for their caret (those may be dropped, and this must always settle).
     */
    replaceMatches: (action: Extract<FastDocViewEditAction, { action: 'replaceMatches' | 'replaceEach' | 'replacePlain' }>): Promise<FastDocViewEditResult> =>
      new Promise((resolve, reject) => {
        run(async () => {
          try { resolve(await editHere(action)) } catch (error) { reject(error) }
          return null
        })
      }),
  }
}
