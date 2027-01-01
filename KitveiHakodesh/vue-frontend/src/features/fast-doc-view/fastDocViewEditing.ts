import type { FastDocViewPastedBlock, FastDocViewPastedParagraph, FastDocViewPastedTable, FastDocViewHeaderFooterState, FastDocViewHeaderFooterText, FastDocViewSelectionCopy, FastDocViewSelectionSides, FastDocViewEditAction, FastDocViewEditResult, FastDocViewRunFormat, FastDocViewFindOptions, FastDocViewFindTexts, FastDocViewPlainFind, FastDocViewPlainFindMore, FastDocViewPlainMatches, FastDocViewFoundPlaces, FastDocViewNoteText, FastDocViewNoteProperties, FastDocViewParagraphLooks, FastDocViewQuickStyle, FastDocViewEditHistory } from '@/webview-host/notebooksApi'
import type { FastDocViewSearchStep } from '@/webview-host/fastDocViewApi'
import type { FastDocViewRibbonContext } from './ribbon/fastDocViewRibbon'
import type { ParagraphsNow, ViewBefore } from './fastDocViewReopened'

/**
 * FastDocViewPage in editing mode: the page shows a file whose edits another owner makes (a notebook,
 * useNotebookDocument) - every FastDocView feature, with editing layered on top (docs/EDITING-PLAN.md).
 *
 * The owner holds the file's shared service copy (fastDocViewSharedOpens) and makes every edit, save, undo and journal
 * call on it; the page attaches to that same copy like any read-only view of the file and follows the owner's saves (a
 * new id), content changes and reopens through the copy's handle. It never retires or reopens the copy itself: a copy
 * gone or changed on disk goes to `recoverCopy`. The page's editor (useFastDocViewEditor) draws typing, Enter, joins and
 * deletes over paragraphs at once and sends them here as edits.
 */
/** What an edit does in its turn before it is made, with the document as the edit finds it (a cut: its text to the clipboard); throwing, the edit is not made. `read`: selectionCopy, not queued. */
export type FastDocViewBeforeEdit = (action: FastDocViewEditAction, read: FastDocViewEditingSession['selectionCopy']) => Promise<void>

export interface FastDocViewEditingSession {
  /** The file edited; the page opens it after the owner did (it attaches to the owner's copy). */
  readonly filePath: string
  /** Where the caret starts (the first typing of a notebook just made), else nowhere. */
  readonly startCaret?: { block: number; offset: number }
  /** One edit. `drawn`: the page drew it already (typing: the paragraph's new text); `origin` names the page's own edits. */
  /** `madeBy`: the document view whose editor made the edit (drawn or not): its holders tell their own splices from others'. */
  /** `atTurn`: asked for the edit to make when its turn comes, after the edits queued before (another view's too); null: none, the edit fails (FastDocViewTextChanged). Asked again when the file was opened again. */
  /** `drawn.takeBack`: asked in its turn when a drawn edit failed and the file is as it was: true, the page took it back and the edits after it are made; else they are skipped. */
  edit(action: FastDocViewEditAction, drawn?: { text?: string; origin?: unknown; takeBack?: () => boolean }, madeBy?: unknown, atTurn?: () => FastDocViewEditAction | null, beforeEdit?: FastDocViewBeforeEdit): Promise<FastDocViewEditResult>
  /** How many times the file was opened again: a place chosen at another count may be other text now (another program saved the file). */
  opens?(): number
  /** The page drew an Enter, a join or a delete over paragraphs: `removed` blocks from `first` became `added`, with the paragraph texts it now knows there (by block). */
  drawLocally(first: number, removed: number, added: number, texts: [number, string][]): void
  /** A paragraph's text as edit offsets count it (after the edits queued before), and the same when known at once.
   * A field is one character of it, or its own text (the library's DocxNoteFields). Refused for a field that begins or ends in another paragraph or a tracked deletion in it, unless `keepsCodes` (an edit of the look: they count no text). */
  paragraphText(block: number, keepsCodes?: boolean): Promise<string>
  knownText(block: number): string | undefined
  /** `ready`: what it waits for before it takes its turn after the edits. */
  save(ready?: Promise<unknown>): Promise<void>
  /** Every edit made is in the file and no save runs (the live tests read the file then). */
  isSaved?(): boolean
  /** Typing drawn outside the page's own element (a note's field) and not sent yet; `composing`: an IME holds it. */
  noteTyped?(composing: boolean): void
  /** Inputs wait in the editor, or are being made (a key pressed before its caret landed), and are given to no edit yet; or none does any more. */
  inputsWait?(areWaiting: boolean): void
  /** No input now (the file is being written under another name). Reactive. */
  isLocked?(): boolean
  /** Draws every view from the file again (after a drawn edit failed, an IME changed the DOM). */
  reloadAll(): Promise<void>
  /** What stands between two places for the clipboard (copy / cut), after the edits queued before: its text, and its HTML (paragraphs, headings, lists, run formatting inline). */
  selectionCopy(block: number, offset: number, endBlock: number, endOffset: number, sides?: FastDocViewSelectionSides): Promise<FastDocViewSelectionCopy>
  /** The note referenced `ordinal`-th in paragraph `block` as it is edited in place, after the edits queued before. */
  noteText(block: number, ordinal: number): Promise<FastDocViewNoteText>
  /** The footnote and endnote properties (Word's "Footnote and Endnote" dialog), after the edits queued before. */
  noteProperties?(): Promise<FastDocViewNoteProperties>
  /** The headers and footers of the section holding block `block` (the buttons), after the edits queued before. */
  headerFooterState?(block: number): Promise<FastDocViewHeaderFooterState>
  /** The header or footer `id` as it is edited in place, after the edits queued before. */
  headerFooterText?(id: number): Promise<FastDocViewHeaderFooterText>
  /** Paragraph `block`'s resolved look (in a table: its cell paragraph at `offset`; with `noteOrdinal` paragraph `offset` of that note of `block`, with `partName` of that header or footer; Home > Paragraph's lit buttons, the Paragraph dialog), after the edits queued before. */
  paragraphLooks?(block: number, offset?: number, noteOrdinal?: number, partName?: string): Promise<FastDocViewParagraphLooks | null>
  /** Home > Styles' gallery (the document's Quick Styles), after the edits queued before; null before the notebook is made. */
  quickStyles?(): Promise<FastDocViewQuickStyle[] | null>
  /** The undo and redo steps (the ribbon's drop-downs), after the edits queued before. */
  editHistory?(): Promise<FastDocViewEditHistory>
  /** A find step on the edited copy, queued after the edits and saves before it (never on a copy a save replaced). */
  find?(options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number): Promise<FastDocViewSearchStep>
  /** Where the find's matches are in the paragraphs `blocks` (the shown ones), queued as `find`. */
  findPlaces?(options: FastDocViewFindOptions, blocks: readonly number[]): Promise<FastDocViewFoundPlaces[]>
  /** One short step of the page's own find, searched in the service (fastDocViewFindPlain). */
  findPlain?(find: FastDocViewPlainFind, fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number, more?: FastDocViewPlainFindMore): Promise<FastDocViewPlainMatches>
  /** Start and end of each stretch of table `block`'s text in the selected cells, `cells` being the selection's two places (fastDocViewCellPlaces), queued as `find`. */
  cellPlaces(block: number, cells: number[], isCell: boolean): Promise<number[]>
  /** Consecutive blocks' texts for the editor's own find (useVsCodeFind), queued as `find`. */
  findTexts?(fromBlock: number, maxBlocks: number, containing?: string): Promise<FastDocViewFindTexts>
  /** Resolves once every edit queued before is made and its change told to the page. */
  settled(): Promise<void>
  /** The copy `documentId` failed a read (gone, changed on disk): the owner brings it back. */
  recoverCopy(documentId: string): Promise<void>
  /** The page's editor: how it counts an edit's shape, the typing it sends before the owner redraws, a redraw from the file. */
  attachEditor(editor: FastDocViewEditorHooks): void
  /** Keys typed while the page was being shown (a notebook just made): replayed at the start caret. */
  takeTypedMeanwhile?(): { type: string; data: string | null }[]
  /** The draft's pressed run looks not typed yet (Bold pressed, nothing typed with it): the editor's caret format at the start caret. */
  startFormat?: FastDocViewRunFormat
  /** The page's ribbon actions (formatting, clipboard, find), once the page is set up: ribbon presses made before the editor was up run on them. */
  ribbonReady?(ribbon: FastDocViewRibbonContext): void
  /** The hand-over of a notebook just made ended; `caretPlaced`: the keys typed meanwhile replayed and the caret placed (false: it failed). */
  handedOver?(caretPlaced: boolean): void
  /** The page could not show the file: its message is to be seen, not the draft over it. */
  openFailed?(): void
}

/** A clipboard with a table in it, to paste: all of it in order, and the table it begins with, for a place in a table; the one that is asked for is made. */
export interface FastDocViewPastedTables { blocks: () => FastDocViewPastedBlock[]; cells?: () => FastDocViewPastedTable }
/** What a paste puts in: its lines, a rich one's runs and styles, and the tables in it. */
export interface FastDocViewPasteBuilt { lines: string[]; paragraphs?: FastDocViewPastedParagraph[]; tables?: FastDocViewPastedTables }

/** A paste that was made. */
export interface FastDocViewPasteMade {
  /** What it was put over. */
  over: [{ block: number; offset: number }, { block: number; offset: number }]
  /** It went in as cells of a table; `cellsLeftOut`: those there was no column for. */
  isOfCells?: boolean
  cellsLeftOut?: number
}

export interface FastDocViewEditorHooks {
  shapeOf: (action: FastDocViewEditAction) => { before: number; last: number }
  /** The blocks [first, end) the view shows: those an edit changes come back drawn with its reply. */
  shownRange?: () => readonly [number, number] | null
  beforeRedraw: () => void
  /** The file is about to be opened again (another program wrote it, the service was started anew): the rows still show it as it was. `opened`: where those it answers with are, once it is open (the rows follow later). */
  opensAgain?: (opened: Promise<ParagraphsNow>) => ViewBefore
  /** The edit whose turn it is has no known place in the file opened again: it is not made. Told before the next one's turn. */
  placeLost?: () => void
  redrawn: () => void
  /** Sends typing not sent yet (an IME still composing too): the owner calls it before it closes or saves on leaving. */
  flush: () => Promise<void>
  /** Inputs wait in the editor or are being made (a key pressed before the caret landed, Bold behind it): the owner has not been given their edits. */
  isBusy?: () => boolean
}

/** The text an edit was for changed before its turn (another window's edit, the file opened again): not made. */
export class FastDocViewTextChanged extends Error {}
/** The paragraph something was put in at a caret (letters, an Enter) is not known in the file opened again: it is not written. */
export class FastDocViewPlaceChanged extends FastDocViewTextChanged {}

/** The page refuses an edit itself: its place is not edited, or is not known any more. */
export class RefusedEdit extends Error {}
/** Its place was read from a row that does not show the file's text yet. */
export class RefusedAsNotDrawn extends RefusedEdit {}
/** The text at its place changed since it was asked for (another window's edit or undo, the file opened again), so the place is lost: it is not made anywhere. */
export class RefusedAsChanged extends RefusedEdit {}

/** An edit the page drew was not made (`cause`), and the page took it back itself in its turn: what was drawn after it stands, and is sent. */
export class FastDocViewDrawnEditTakenBack extends Error {
  constructor(readonly cause: unknown) { super(cause instanceof Error ? cause.message : String(cause)) }
}

/** An edit the page drew was not sent: an earlier one failed, and the page is being drawn from the file again (no message). */
export class FastDocViewEditSkipped extends Error {}

/**
 * The service refused a place past a paragraph's text (code FastDocViewPlaceOutsideParagraph): the page and the file
 * disagree in blocks [first, last] (the one block the service told, or the edit's whole range when it did not), and
 * `detail` is the service's own account (kept visible: a run editor's offset bug shows up there).
 */
export class FastDocViewPlaceOutsideParagraph extends Error {
  constructor(readonly first: number, readonly last: number, readonly detail: string, readonly refusal: unknown) {
    super(refusal instanceof Error ? refusal.message : String(refusal))
  }
}
