import type { FastDocViewEditPlaces, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { ModelComposition } from './fastDocViewEditorParts'
import type { DrawnText } from '@/features/notebooks/notebookDomText'
import type { FastDocViewSplice } from './fastDocViewTextChange'
import type { ParagraphBefore } from './fastDocViewReopened'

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
export interface Place { /** With 'unlessSame': its paragraph in the file as it was before it was opened again, by which it is found once what the page drew before it is made. */ was?: ParagraphBefore; /** Of a caret an input left: the selection stands as it was, nothing is put anywhere. */ isStanding?: true; /** session.opens of the row it was read from, which showed the file as it was before it was opened again. */ opens?: number; places?: number; within?: number; /** A selection's start, its caret there: it was moved backwards. */ isPoint?: true; /** A selection's start: it is one cell of a table, selected as a cell. */ isCell?: true; isEmptied?: true; told?: { change: UntoldChange; block: number; offset: number }; sides?: CaretSides; block: number; offset: number; fields?: number; drawn?: DrawnText; isDocumentEdge?: true; inModel?: true; shown?: string; isLost?: true | 'unlessSame'; isKept?: true; from?: Place; isBefore?: ReadonlySet<number> }
export interface CaretSides { backward?: [Place, Place]; forward: [Place, Place] }
/** Paragraphs an undo changed: `splice` gets its `replaced` once it is read; `was`: their texts before it (null: not known); `others`: the other views' edits till then. */
export interface UntoldChange { splice: FastDocViewSplice; was: string[] | null; others: number }
/** A virtual selection's end: a place, or the document's own start / end (found when needed). */
export type Edge = Place | 'documentStart' | 'documentEnd'
export type TypingKind = 'insert' | 'delete'
/** A virtual selection: its ends, and the DOM selection drawn for it (the mounted part). */
export type VirtualSelection = {
  start: Edge; end: Edge; shown: { start: [Node, number]; end: [Node, number]; inside: Node[] } | null
  /** One object for a selection and its copies (moved with the blocks): a Tab replaced it, so an input that took it before that acts at the caret the Tab left. */
  fate?: { isReplaced: boolean }
  /** session.opens when it was made. */
  opens?: number
  /** Its caret is its start; else its end. (VS Code keeps where it was begun: cursorCommon.ts SingleCursorState.selectionStart.) */
  isBackward?: boolean
}
/** A format set at a caret, for the text typed there next; `moves`: caretMoves then. */
export interface CaretFormat { at: Place; format: FastDocViewRunFormat; clear: boolean; moves: number }

/** Where the editor's caret and selection are, for its parts: values only, nothing is done here. Each part writes what it sets itself. */
export interface CaretState {
  /** The caret's last place in the text (kept when its row is windowed away; pinned while editing). */
  lastCaret: Place | null
  /** The caret the last key typed into the page left, in its paragraph's typed text (typing buffered or in flight). */
  typedCaret: Place | null
  /** The typing sent last: a key that goes on from there continues its undo step. */
  lastTyping: { block: number; kind: TypingKind; caret: number; endsWithSpace: boolean } | null
  /**
   * The typing not sent: its paragraph, its text as the file has it, and `text`: the paragraph with every key typed so far
   * applied, at the key's beforeinput (VS Code's cursor `type()` edits the model at the key; the view only draws it). What
   * is sent is this text, never read back from the DOM: a Pages relayout may redraw or swap the block's copy mid-typing.
   * `over`: the selection its first key replaced; every key after it is typed on behind that place.
   */
  typing: { block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; opens: number; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number; pointIsStart?: true }; sides?: FastDocViewEditPlaces } | null

  /** The text root the page's last key was typed into (kept when a redraw takes it out: the Pages view may put it back), and its block. */
  lastTypedInto: HTMLElement | null

  lastTypedBlock: number

  /** The word an IME composes now. */
  compositionStart: ModelComposition | null
  /** Where the last queued input left the model's caret (null: unknown); the next queued key is typed there. */
  modelCaret: Place | null
  /**
   * The user's caret moves (caretMoves) counted when the input that set modelCaret was queued: a key queued with the same
   * count follows it (typed before any move since); a key queued after a move goes where the user put the caret.
   */
  modelCaretMoves: number
  /**
   * Where the model's last typed text ended (a formatted key, a key typed while edits were in flight): a key typed there
   * next continues its undo step (VS Code's typing merge); null after any other edit.
   */
  modelTypedTo: { place: Place; endsWithSpace: boolean } | null
  /** Ctrl+A, Ctrl+Shift+Home / End. */
  virtual: VirtualSelection | null
  /** The user made the selection (a click, a key of the browser's), in the rows as they are drawn; false: the program put it, by the file's text. */
  isUsersSelection: boolean
  /** The selection was made by a triple click (a paragraph; dragged on: several), not changed by a key since. */
  isParagraphClicked: boolean
  /** The user or the editor has put a caret since the text lost its one (isCaretGone). Chromium puts one too, at the start of the document, at any key (also one it is not to act on), told before the key or after it: that one is not the user's. */
  isCaretPut: boolean
  /** The caret went away while the focus was elsewhere: the drawn one still stands in another paragraph (caretAway). */
  isAwayAtFocus: boolean
  /** Carets still to land after an edit: the keys typed meanwhile wait. */
  awaitingCaret: number
  /** A move over a page's edge or into a table whose line is not drawn yet (landWhenDrawn). */
  landing: Promise<void> | null
  /**
   * The text root the IME composes in. Our own code replacing its nodes, moving it or taking it out ends Chromium's composition, with
   * no compositionend: whoever does it tells (rootReplaced -> compositionDropped). Never read from the DOM's mutations: over a selection
   * the browser itself takes the node out that the IME began in, and composes on in another (tried in Chromium, 2026-12-25).
   */
  composedRoot: Element | null
  /**
   * Word's caret formatting: a run format (Bold, a size, a colour... any run property) or "Clear character formatting"
   * (Ctrl+Space) applied with nothing selected is kept for the text typed next at this place, which gets it in the same
   * edit; shown pressed on the ribbon (selectionLooks). Dropped once the caret moves elsewhere or the text is typed (the
   * text after it joins that run and takes its formatting).
   */
  caretFormat: CaretFormat | null
  /** An edit was refused and that was told, and no key or button was pressed anew since. */
  isHeldOff: boolean
  /** Counts the user's edits, caret moves and clicks in the text: a selection put back after formatting never overrides one. */
  userActs: number
  /** The letter of the key pressed last, whose text is told right after it (null: a key an IME takes). An IME's text comes with none. */
  keyLetter: string | null
  /**
   * Where an IME composes when the drawn caret is not the text's (composesAway): a box of its own over the text, so that what it draws is in no
   * paragraph. VS Code: the IME always writes into a text area beside the text, textAreaEditContextInput.ts. Null: it composes in the text.
   */
  composeBox: HTMLElement | null
  /** The DOM selection as it was read last. */
  toldSelection: StaticRange | null
  /** The pointer that is down in the text, with the buttons it was pressed with: a selection may be being dragged. */
  dragPointer: { id: number; buttons: number } | null
  /** Its moves, counted: one since what it selected was read last (keptSelection.dragMoves) may have selected on; nothing else says so, a row drawn again puts a caret back too (FastDocViewBlock). */
  dragMoves: number
  /** How many there were at the press, and the clicks it was the last of (2: a word, 3: a paragraph). */
  movesAtPress: number
  /** Of the press that is down or was last: 1, 2 for a double one, 3. */
  clicks: number
  /** Its moves when the editor's own selection or caret landed while it was down; null: none did. */
  movesAtLanding: number | null
  /** The user's caret or selection to put back, while an input for it waits; `drawn`: as it was read; `caret`: landing. */
  keptSelection: { places: [Place, Place]; drawn: [Place, Place]; range: StaticRange; moves: number; isBackward: boolean; caret: Place | null; isBegunElsewhere: boolean; dragMoves: number } | null
  /** The caret was in paragraphs another view added or took away, where is not told: there is none until the user puts it. */
  isCaretGone: boolean
  /** The virtual selection whose end's row another view's edit has drawn again, until it is shown again. */
  keptVirtual: VirtualSelection | null
  /** The user's clicks, touches and Ctrl+A in the text. */
  selectionActs: number
}
export const newCaretState = (): CaretState => ({
  lastCaret: null, typedCaret: null, lastTyping: null, typing: null, compositionStart: null, lastTypedInto: null, lastTypedBlock: -1, modelCaret: null, modelCaretMoves: 0, modelTypedTo: null, virtual: null, isUsersSelection: false, isParagraphClicked: false,
  isCaretPut: false, isAwayAtFocus: false, awaitingCaret: 0, landing: null, composedRoot: null, caretFormat: null, isHeldOff: false, userActs: 0,
  keyLetter: null, composeBox: null,
  toldSelection: null, dragPointer: null, dragMoves: 0, movesAtPress: 0, clicks: 1, movesAtLanding: null, keptSelection: null, isCaretGone: false, keptVirtual: null, selectionActs: 0,
})
