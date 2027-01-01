/** What the editor's parts (useFastDocViewEditor.ts) share of types and of a few plain values. */
import type { Ref } from 'vue'
import type { FastDocViewEditAction, FastDocViewEditResult, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { FastDocViewBeforeEdit, FastDocViewEditingSession } from './fastDocViewEditing'
import type { FastDocViewSplice, FastDocViewTextChange } from './fastDocViewTextChange'
import type { ClipboardWriting } from './fastDocViewClipboardWriting'
import type { CaretFormat, Place, VirtualSelection, UntoldChange } from './fastDocViewCaretState'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, GHOST_TEXT_CLASS, PAGE_MARK_LINE_CLASS } from './fastDocViewEditableParts'
import type { useFastDocViewDocument } from './useFastDocViewDocument'

/** What the editor asks of the document's drawing (useFastDocViewDocument.ts). */
export type EditorDocument = Pick<ReturnType<typeof useFastDocViewDocument>,
  'blockAt' | 'isBlockFresh' | 'blockCount' | 'drawLocally' | 'drawFormatLocally' | 'redrawFromFile' | 'takeBackDrawn' | 'drawingAgainFailed' | 'refetchBlocks' | 'refetchRange' | 'shownRange' | 'onSpliced' | 'onWholeChange' | 'readBlocks' | 'origin' | 'summary'>

export interface EditorOptions {
  session: FastDocViewEditingSession
  fastDocument: EditorDocument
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
}

/**
 * Fields of a one-paragraph "text" edit besides its place and text: a caret format, a continued typing step. `ofSelection` (a "replace"
 * too): the range was selected, not taken beside a caret (Backspace, Delete, an autocorrection), so its undo selects it again.
 */
/** `isPasted`: over cells the text goes into every one (LibreOffice fecopy.cxx SwFEShell::Paste), a typed one into the later alone: only a "replace" says so. */
export type TypedTextFields = FastDocViewRunFormat & { continuesUndoStep?: boolean; clearFormat?: boolean; ofSelection?: boolean; isPasted?: boolean }
/** A selection taken at a key press or a click. */
export type CapturedSelection = { selected: VirtualSelection | null; places: [Place, Place] | null
  /** session.opens when it was chosen; none: the whole document. */
  opens?: number
  /** One paragraph's, drawn: its letters as drawn. */
  drawn?: string }
/**
 * What waits for its turn: its places are moved, in place, with every edit made before it (onSpliced). `isLoose`: its ends are two
 * carets (a selection kept, a format), not text to be replaced. `keepsDropped`: a word dropped before it may still come again (droppedWord). `moves`: the user's caret moves counted when it was taken. `composed`: what the rows show in place of it already, not given to the session yet (a word; typing handed over, the caret moves counted at its last key `typedAt`).
 */
export interface WaitingRange { places: readonly [Place, Place] | null; composed?: string; typedAt?: number; selected?: VirtualSelection | null; isLoose?: boolean; keepsDropped?: true; moves?: number }
/**
 * A selection being cut, waiting from the key press until its delete is made; `isChanged`: another view changed text in it that its two ends do
 * not tell of (isInCut); `acts`, `presses`: userActs and windowPresses at the key.
 */
export type CapturedCut = CapturedSelection & { isChanged?: true; acts?: number; presses?: number; moves?: number; writing?: ClipboardWriting }

/** What an empty paragraph may show. */
export const EMPTY_PARAGRAPH_PARTS = `.list-marker, .te-label, .${PAGE_MARK_LINE_CLASS}, .${GHOST_TEXT_CLASS}`

export const elementOfNode = (node: Node) => node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
/** `places` of a place behind all that stands there. */
export const ALL_PLACES = 0x7fffffff
export const NAVIGATION_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])
export const MODIFIER_KEYS = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta'])

/** An input the editor replays once the caret is where it belongs (keys typed while a new row was still mounting). */
/**
 * An IME's word. `behind`: the caret moves (caretMoves) when it began: an edit's caret since then is where the word goes; `drawnIn`: the block the
 * browser composes in, not drawn again until the composition ends; `row`: that row, whatever its number; `composed`: the word as the browser has drawn it so far; `isPut`: a save puts
 * it in, or has; `puts`: how many of those still wait. `saved`: as much of it as a save has put in the file. From then on `places`, where that is, is the word's only place: moved with every
 * edit (onSpliced), and what the word becomes replaces it (putWord). `others`: othersEdits when it began.
 */
export interface ModelComposition extends WaitingRange { places: [Place, Place] | null; selected: VirtualSelection | null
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
export interface DrawnFormat { blocks: { block: number; html: string; isOutdated?: true }[] }
/** A shown paragraph of a format's range, with the letters of it in the range. */
export interface ShownParagraph { block: number; html: string; isListed: boolean; from: number; to: number }

/** Takes back a drawn edit that was not made, in its turn, told where it is by then (FastDocViewDocument.takeBackDrawn); false: not known how. */
export type TakeBack = (action: FastDocViewEditAction) => boolean
/**
 * The edits given to the session whose turn has not come, in order. One rule for every edit, caret and range of this view
 * (onSpliced), VS Code's: they go through each edit made before them (cursor.ts onModelContentChanged -> cursorCollection.ts
 * readSelectionFromMarkers). `isShown`: the page shows it already, so what comes after it stands in the text it left (`joinedAt`:
 * spliceAfter's). `isInRow`: its row shows its text already though its splice is told (a word: the row it was composed in; typing sent before a redraw). `isLost`: its place is not known any more, or both changed the same letters: refused and told. `isAllChanged`: another
 * view changed the whole content, how is not told; `given`: session.opens when it was given. `moves`: its input's, `word`: the one it puts in, `format`: what the page drew of it.
 */
export interface SentEdit { action: FastDocViewEditAction; isShown: boolean; isInRow: boolean; word?: ModelComposition; moves?: number; joinedAt?: Place; isLost: boolean; isAllChanged?: true; given: number; format?: DrawnFormat }
/** What goes with a drawn edit: done in its turn before it (`beforeEdit`), and told once it is made, or is not (`over`), its turn come or not. */
export interface EditTurn { beforeEdit: FastDocViewBeforeEdit; over: () => void }
/**
 * Paragraphs an own edit changed, till their rows are drawn from the file: a click in one is read in the text its row still shows (`shown`,
 * of paragraph `was` before `splices`; `block`: its number now; `marks`: how many things with a place and no letter it draws, put in or taken out they change no letter). `root`: that row; one drawn again under another number still shows it.
 */
export interface UndrawnRow { root: Element; shown: string; marks: number; was: number; block: number; splices: FastDocViewSplice[]; typed?: FastDocViewTextChange; reading: unknown }
export type LeftRange = WaitingRange & { places: [Place, Place]; isBackward: boolean }
/** The input whose edits are made now: the count it was pressed at; `word`: the word it puts in; `changes`: what its undo changed. */
/** `opens`: the Place's it is made at. */
export interface RunningInput { opens?: number; moves: number; word?: ModelComposition; isUndo?: boolean; caret?: { block: number; offset: number }; over?: readonly [Place, Place]; changes: UntoldChange[]; texts: Map<number, string> }
/** A row of a long table that a page has but does not lay out: it stands on another one (FastDocView pagedOwnRows.ts). */
export const ROW_ELSEWHERE = '.paged-row-elsewhere'
export const ROOT_SELECTOR = `[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`
