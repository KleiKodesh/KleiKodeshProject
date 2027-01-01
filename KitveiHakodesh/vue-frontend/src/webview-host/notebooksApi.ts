/**
 * Notebooks: the book's notebook file, and editing an open .docx through FastDocView (Core
 * FastDocViewOpenDocuments.Editing + NotebookFiles; one Dispatcher case per op).
 */
import { ServiceError, serviceCall, typedServiceError } from './serviceClient'
import { clickedWindow } from './serviceReplyBuffer'
import type { FastDocViewBlocks, FastDocViewSearchStep, FastDocViewSummary } from './fastDocViewApi'

export interface NotebookFile {
  path: string
  exists: boolean
}

/** The document after an edit: lay it out again from `blockCount`; the caret goes in `caretBlock` (-1: nothing changed). */
export interface FastDocViewEditResult {
  blockCount: number
  /** The copy's version with this edit in it (FastDocViewBlocks.version) */
  version: number
  caretBlock: number
  /** 'insertTable' / 'table' / 'splitCell' / 'undo' / 'redo': the caret's place in `caretBlock`; 'join': where the two paragraphs met */
  caretOffset?: number
  /** ... how many of the things standing there without text are before it (FastDocViewEditPlaces); 'join', 'deleteBeside' too */
  caretPlacesBefore?: number | null
  /** 'undo' of an edit `ofSelection`, 'redo' of a format of one: the selection put back starts here and ends at the caret; none: a bare caret */
  selectionStartBlock?: number | null
  selectionStartOffset?: number | null
  selectionStartPlacesBefore?: number | null
  /** 'deleteBeside': nothing stood on that side of the caret in its paragraph, nothing was changed */
  isAtParagraphEdge?: boolean
  /** The edit was over cells of a table: the caret goes to `caretOffset` of `caretBlock`, not to the end of what was put in */
  isOfCells?: boolean
  /** An edit over cells, or over several paragraphs of one: what it did to the text of its table, one change for each cell in order, all by the text before it (FastDocViewTextChanges) */
  textChanges?: { offset: number; length: number; text: string; isBehind?: boolean; placesBefore?: number; endPlacesBefore?: number; things?: number }[] | null
  /** 'pasteTable': copied cells there was no column for */
  cellsLeftOut?: number
  hasEdits: boolean
  canUndo: boolean
  canRedo: boolean
  /** `start`: unsaved edits of an earlier session were recovered. */
  recovered: boolean
  /** `start`: unsaved edits of an earlier session were dropped (the file was changed outside since). */
  droppedEdits: boolean
  /** `start`: unsaved edits of an earlier session were saved as this separate file (the file was changed outside since). */
  rescuedPath?: string | null
  /** `start`: the file the copy reads (FastDocViewSummary.fileStamp) */
  fileStamp?: string | null
  /** Where the service's journal of unsaved edits ends: given to the `start` after the service ended. */
  journalPlace?: string
  /** `start`: other versions of the document kept beside it (a save cut short, or another program saving just then), newest first, until `fastDocViewKeptVersions` is told the user knows. */
  keptVersionPaths?: string[]
  /** 'format': runs left unformatted (inside links, content controls, ...: not formatted yet); tell the user when > 0 */
  unformattedRuns: number
  /** 'format': tables in the range, left unformatted (not formatted yet); tell the user when > 0 */
  skippedTables: number
  /** 'replaceMatches': how many matches were replaced (0: nothing changed, no undo step) */
  replaced?: number
  /** What the edit, undo or redo changed: the block ranges, in the order they were made, and what else reads otherwise (empty: nothing) */
  blocksChanged?: FastDocViewBlocksChange[]
  /** The changed blocks among those the page said it shows, as they are drawn now: not asked for again */
  drawn?: FastDocViewBlocks | null
  /** Which headers and footers the sections show may be others now: the sections are read again, no block is drawn otherwise */
  hasOtherHeaders?: boolean
  /** The headers and footers whose text changed (their ids), drawn again where they are shown; null: any may have */
  headerStories?: number[] | null
  /** 'undo' / 'redo' of which headers are shown, or of a header's text: the body's caret stays, `caretBlock` is a block of the section it was made from */
  keepsCaret?: boolean
  /** 'undo' / 'redo' of a header's or footer's text: what is selected in it now, [paragraph, offset, end paragraph, end offset, places before the start, before the end (FastDocViewEditPlaces)] (the same place twice: a caret) */
  storySelection?: number[] | null
  /** 'replacePlain': the range replaced holds no match any more (not searched again); false: it may */
  hasNoMatchLeft?: boolean
  /** 'replaceEach' / 'replacePlain': matches left as they were, in locked content controls or over the end of a section; tell the user when > 0 */
  leftOutMatches?: number
  /** 'replaceEach' / 'replacePlain': where the places of `keep` are now */
  kept?: number[] | null
  /** 'paragraph' with indentSteps: the range holds a list item (changed, or at its first / last level already) */
  hasListItem?: boolean
  /** 'deleteBeside': how much text the key took, a character's length; 0: a field that is a range of text alone, or nothing (a cell's edge) */
  deletedLength?: number
  /** 'deleteBeside': on which side of what counts no text the taken part ends (it starts at caretPlacesBefore); null: nothing was taken, or a field that is a range of text */
  deletedEndPlacesBefore?: number | null
  /** 'undo', 'redo': the change of text it made, in a table one for each cell; empty: none, only looks; null: at several places, its blocks are to be read */
  stepText?: FastDocViewStepChange[] | null
  /** Counts up when the notes may have changed (a note made, deleted, renumbered, its text edited): the notes are listed again. */
  noteVersion?: number
  /** 'text': the paragraph is no heading and was none: the outline holds, it is not read again */
  outlineKept?: boolean
  /** 'insertNote': the new reference's place among the paragraph's note references (typed there) */
  noteOrdinal?: number
}

/**
 * The text from `offset` of `block` to `endOffset` of `endBlock` became `text`, or `lines` paragraphs, the first `text` and the last `textLast`; the counts as for the edits (FastDocViewEditPlaces),
 * `things`: how many without a letter were put in at its end.
 */
export interface FastDocViewStepChange { block: number; offset: number; endBlock: number; endOffset: number; text: string; lines: number; textLast?: string | null; placesBefore: number; endPlacesBefore: number; things: number }

/** Blocks [first, oldLast] are [first, newLast] now, each change by the numbering the ones before it left. */
export interface FastDocViewBlocksChange {
  first: number
  oldLast: number
  newLast: number
  /** the lists that count otherwise after the range: the items of `list` (null: of any) in [first, end) whose label shows one of `levels` (a bit each) */
  renumbered?: { list: number | null; levels: number; first: number; end: number }[] | null
  /** the notes of the blocks from this one on have another number; null: none */
  notesFrom?: number | null
  /** the counted fields (SEQ, AUTONUM, LISTNUM) of blocks [first, end) may show another number; null: none */
  counted?: { first: number; end: number } | null
  /** every block from this one on may read otherwise (a field open over the range's end); null: none */
  renumbersFrom?: number | null
  /** what a field elsewhere may read of the changed blocks is another now */
  isReadElsewhere?: boolean
  /** the table cells that came and went, each counted for itself: none of either, every cell is where it was among its table's; null: not known */
  cells?: { added: number; removed: number } | null
  /** any block may look otherwise (a style, a section): drawn whole again */
  isWhole: boolean
  /** the blocks really changed, [first, last] pairs; null: the whole range */
  changedBlocks?: number[] | null
}

/** A save: the saved file opened again, or `changedOutside` (nothing written, the edits kept: ask the user). */
export interface FastDocViewSaveResult {
  summary: FastDocViewSummary | null
  changedOutside: boolean
  /** `overwrite` refused: the file's images, lists or styles changed too (only taking the file's version is left). */
  cannotOverwrite: boolean
  /** Undo goes on across the save (false: the saved file differed, undo starts anew). */
  historyKept: boolean
}

/** The service's error when the file changed on disk while unsaved edits are held (the copy stays open). */
export const FAST_DOC_VIEW_CHANGED_OUTSIDE = 'FastDocViewChangedOutside'
/**
 * The service's error when an edit, or a cut's check, was refused: `FastDocViewEditRefused:<reason>: detail`. The reason (data `reason`, FastDocView's DocxEditRefusal)
 * is the place's: Field (a field's code), TrackedChange (a tracked deletion), Style (a style the document lacks), StyleName (a name taken, or no style's name),
 * NotRectangle and TooManyColumns (table cells), Lists (a damaged numbering part), Other; or the document's, which takes no edit anywhere: ChangedOutside (a big file changed
 * on disk during edits; data `keptAt`: the journal they are kept in), Indexing, WaitingEdits (another version's unsaved edits), TooBig (2 GiB); or TooMuchPasted (text of too many lines over table cells). Data `block`: refusedBlock.
 */
export const FAST_DOC_VIEW_EDIT_REFUSED = 'FastDocViewEditRefused'
export const isEditRefused = (error: unknown) => typedServiceError(error)?.code === FAST_DOC_VIEW_EDIT_REFUSED
/** The block that refused an edit of many (a Replace All); null: not told, or another error. */
export const refusedBlock = (error: unknown): number | null => {
  const block = isEditRefused(error) ? Number(typedServiceError(error)!.data.block ?? -1) : -1
  return block >= 0 ? block : null
}
/** The service's error when an edit's place is past the paragraph's text or runs (the page and the file disagree). */
export const FAST_DOC_VIEW_PLACE_OUTSIDE_PARAGRAPH = 'FastDocViewPlaceOutsideParagraph'
/** The service's error when a save could not write the file: Word holds it without sharing (try again later). */
export const FAST_DOC_VIEW_FILE_BUSY = 'FastDocViewFileBusy'

/**
 * How many of the things with a place and no text (a picture, a symbol, a note's mark, a content control) that stand at an edit's `offset` are before it, and at
 * `endOffset` before its end (DocxParagraphEdit.PlacesBefore, EndPlacesBefore). Not told: text goes in before all of them, a deletion leaves those at its ends.
 */
export interface FastDocViewEditPlaces { placesBefore?: number; endPlacesBefore?: number }

export type FastDocViewEditAction =
  /** revert: the unsaved edits are dropped and the document closed (the user took the file's version); open it again */
  /** deleted: as revert, once the user deleted the file (edits of other app versions go too) */
  /** `journalPlace`: the last answer's; the edits after it, which had none, are not brought back (they are sent again). `version`: of the blocks shown, which goes on when the journal ends there */
  | { action: 'start'; journalPlace?: string; version?: number }
  | { action: 'flush' | 'revert' | 'deleted' }
  /** steps: how many at once (a step picked in the undo list), one without it */
  | { action: 'undo' | 'redo'; steps?: number }
  /** continuesUndoStep: the typing goes on, one undo step takes this edit back with the ones before it */
  /** ofSelection ('replace', the formats and styles too): what it takes out or formats was selected, not beside a caret: its undo selects it again, and a format's redo. pointIsStart: its caret is its start; over a table's cells a delete and Enter leave the caret there */
  /** clearFormat: the new text has no direct run formatting (typed after "Clear character formatting" at a caret) */
  /** a run format's fields: the new text gets them in the same edit (Word's caret formatting: Bold pressed at a caret) */
  | ({ action: 'text'; block: number; offset: number; length: number; text: string; continuesUndoStep?: boolean; clearFormat?: boolean; ofSelection?: boolean; pointIsStart?: boolean } & FastDocViewRunFormat & FastDocViewEditPlaces)
  | { action: 'split'; block: number; offset: number; placesBefore?: number }
  | { action: 'join'; block: number }
  /** Backspace (`backward`) or Delete with nothing selected: a field that is a range of text and ends / begins at `offset` goes, its text stays; else the character there, as long as the document says it is. `deletedLength` tells how much text went: 0 for such a field. */
  /** A thing with a place and no text that stands there goes alone. `isAtParagraphEdge`: nothing stands on that side, nothing was changed */
  | { action: 'deleteBeside'; block: number; offset: number; backward: boolean; placesBefore?: number }
  /** paste / typing over a selection: [block offset, endBlock endOffset) becomes `lines`, one paragraph each, one undo step */
  /** isCut: a cut of every cell of a table takes the table (LibreOffice). isCell: the range is one cell, selected as a cell */
  /** paragraphs: a rich paste (Keep Source / Merge Formatting) - `lines` with each run's formatting and each pasted mark's style */
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[]; paragraphs?: FastDocViewPastedParagraph[]; ofSelection?: boolean; pointIsStart?: boolean; isCut?: boolean; isCell?: boolean } & FastDocViewEditPlaces
  /** the cells a clipboard begins with, pasted in a table: over its cells from the place on, or over the selected ones (LibreOffice); one undo step. The result says what was left out and what is selected again */
  | { action: 'pasteTable'; block: number; offset: number; endBlock: number; endOffset: number; table: FastDocViewPastedTable; ofSelection?: boolean; pointIsStart?: boolean } & FastDocViewEditPlaces
  /** a clipboard with a table in it, pasted over the range: paragraphs, and tables that stand as tables where the place is (LibreOffice); one undo step. The result says where the caret is */
  | { action: 'pasteBlocks'; block: number; offset: number; endBlock: number; endOffset: number; blocks: FastDocViewPastedBlock[]; ofSelection?: boolean; pointIsStart?: boolean } & FastDocViewEditPlaces
  /** Enter with a look chosen at the caret (Bold, then Enter): the new paragraph mark has it, at the paragraph's end what is typed next too */
  | ({ action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: ['', '']; paragraphs?: undefined; clearFormat?: boolean } & FastDocViewRunFormat & FastDocViewEditPlaces)
  /** run formatting over [block offset, endBlock endOffset), one undo step; a field left out is not touched */
  /**
   * clearFormat: Word's "Clear character formatting" (every direct run property removed first); resetParagraphs: "Clear All
   * Formatting" (the paragraphs the range touches reset to Normal too); toDocumentEnd: the selection goes on to the document's end
   * (Ctrl+A, Ctrl+Shift+End), its last paragraph mark included
   */
  | ({ action: 'format'; block: number; offset: number; endBlock: number; endOffset: number; clearFormat?: boolean; resetParagraphs?: boolean; ofSelection?: boolean; pointIsStart?: boolean; toDocumentEnd?: boolean } & FastDocViewRunFormat & FastDocViewEditPlaces)
  /** paragraph style on paragraphs block..endBlock (in a table: its cell paragraphs from offset to endOffset); styleId null = Normal */
  /** styleId: a notebook style id (Normal, Heading1-6: added when missing) or a document style's Word name (Home > Styles' gallery) */
  | { action: 'style'; block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean; toDocumentEnd?: boolean; styleId: FastDocViewParagraphStyleId | string | null } & FastDocViewEditPlaces
  /** Home > Styles > Create a Style: a paragraph style `styleName` with the look of the text at `offset`, put on paragraphs block..endBlock, one undo step */
  /** the run format fields: a format pending at the caret, part of the look */
  | ({ action: 'createStyle'; block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean; toDocumentEnd?: boolean; styleName: string; clearFormat?: boolean } & FastDocViewRunFormat & FastDocViewEditPlaces)
  /** a style's right-click menu > Update to Match Selection: the style gets the look of the text at `offset` (and goes on block..endBlock); styleId as in 'style' */
  | ({ action: 'updateStyle'; block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean; toDocumentEnd?: boolean; styleId: string; clearFormat?: boolean } & FastDocViewRunFormat & FastDocViewEditPlaces)
  /** the user's own style (by its id) renamed / deleted, its paragraphs then in the default style; `block`: where the caret is */
  | { action: 'renameStyle'; block: number; styleId: string; styleName: string }
  | { action: 'deleteStyle'; block: number; styleId: string }
  /** Home > Paragraph / the Paragraph dialog: paragraph properties on paragraphs block..endBlock (a field left out is not touched), one undo step */
  | ({ action: 'paragraph'; block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean; toDocumentEnd?: boolean } & FastDocViewParagraphFormat & FastDocViewEditPlaces)
  /** Home > Sort: paragraphs block..endBlock in order of their text, one undo step */
  | { action: 'sortParagraphs'; block: number; endBlock: number; descending?: boolean }
  /**
   * find / replace: every match (FastDocViewFindOptions) in paragraphs block..endBlock that can be replaced (words standing
   * together in the typed order; one word always) becomes `text`, or with `occurrence` >= 0 only that match of paragraph `block`; one undo step
   */
  | ({ action: 'replaceMatches'; block: number; endBlock: number; text: string; occurrence: number } & FastDocViewFindOptions)
  /**
   * the editor's own find / replace (useVsCodeFind): `places` holds four numbers a change - block, offset, end block, end offset -
   * ascending, as the text was before any of them; `replacements` a text each, or one for all ('\n': a new paragraph); one undo step. `keep`: as in replacePlain
   */
  | { action: 'replaceEach'; block: number; endBlock: number; places: number[]; replacements: string[]; keep?: number[] }
  /**
   * the editor's own Replace All (`query` as fastDocViewFindPlain reads it), found and replaced in one step: every match from `offset` of paragraph
   * `block` to `endOffset` of `endBlock` becomes `text` (with `isRegex` its $1, \u and the like are read, as in VS Code; a line end in it starts a new paragraph); one undo step.
   * `keep`: places (block and offset for each, the ends of the selection) told where they are after it (`kept`).
   * `cells`, `isCell`: only in those cells of `block` (as fastDocViewFindPlain's).
   * `stopId`: fastDocViewStop with it stops the search, nothing changed (refused, 'Stopped')
   */
  | ({ action: 'replacePlain'; block: number; offset: number; endBlock: number; endOffset: number; text: string; preserveCase: boolean; keep?: number[]; stopId?: string; cells?: number[]; isCell?: boolean } & FastDocViewPlainFind)
  /** a footnote (Ctrl+Alt+F) or an endnote (Ctrl+Alt+D) at `offset` of paragraph `block`: its reference and a new empty note, one undo step */
  | { action: 'insertNote'; block: number; offset: number; placesBefore?: number; noteKind?: FastDocViewNoteKind }
  /** Word's "Footnote and Endnote" dialog, whole document: every section's notes of `noteKind` get these properties, one undo step */
  | ({ action: 'noteProperties'; noteKind: FastDocViewNoteKind } & FastDocViewNoteKindPropertiesFields)
  /** the note referenced `ordinal`-th in paragraph `block` (body order, both kinds) edited where it is drawn: `noteEdits` in order, one undo step */
  | { action: 'note'; block: number; ordinal: number; noteId: number; noteKind: FastDocViewNoteKind; noteEdits: FastDocViewNoteEdit[] }
  /** a header, a footer, a different first page, or different odd and even pages put on or off in the section of block `block` (`wholeDocument`: in all), one undo step */
  | { action: 'headerFooter'; block: number; headerFooter: FastDocViewHeaderFooterSwitch; isOn: boolean; wholeDocument?: boolean }
  /** Word's Link to Previous: that section shows the header or footer of the section before, or gets a copy of its own */
  | { action: 'linkHeaderFooter'; block: number; headerFooter: 'header' | 'footer'; headerFooterKind: FastDocViewHeaderFooterKind; isOn: boolean }
  /** a header or footer edited where a page draws it: `noteEdits` in order, one undo step; `block`: the page's first, where an undo goes back to */
  | { action: 'headerFooterText'; block: number; partName: string; noteEdits: FastDocViewNoteEdit[] }
  /** Insert > Table: rows x columns empty cells at `offset` (a paragraph is split there; in a cell: a table in it); caretBlock / caretOffset: its first cell */
  | { action: 'insertTable'; block: number; offset: number; placesBefore?: number; rows: number; columns: number }
  /** a command on the innermost table at [offset, endOffset) of table `block`, one undo step */
  | { action: 'table'; block: number; offset: number; endOffset: number; command: FastDocViewTableCommand }
  /** the cell at [offset, endOffset) of table `block` made rows x columns cells, its text in the first; several cells are merged first (one undo step) */
  | { action: 'splitCell'; block: number; offset: number; endOffset: number; rows: number; columns: number }

/** An edit inside a note, a header or a footer: the body's own, its blocks counting its paragraphs from 0 (no lists, styles or tables). */
export type FastDocViewNoteEdit =
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[] } & FastDocViewEditPlaces
  /** one press beside a picture or the like, which stands with `placesBefore` of them before the caret; what has a letter is a 'replace' */
  | { action: 'deleteBeside'; block: number; offset: number; placesBefore: number; backward: boolean }
  /** a field in place of [offset, endOffset): one character of the text after it; `fieldResult`: what it shows until it is counted */
  | { action: 'insertField'; block: number; offset: number; endBlock: number; endOffset: number; fieldCode: string; fieldResult: string } & FastDocViewEditPlaces
  | Extract<FastDocViewEditAction, { action: 'format' | 'paragraph' }>

/** insertRowBelow: an empty row like the selection's last one, below it. */
/** Columns go in the table's own order: in a right-to-left table "before" is at the right. */
export type FastDocViewTableCommand = 'deleteTable' | 'insertRowBelow' | 'insertRowsAbove' | 'insertRowsBelow'
  | 'insertColumnsBefore' | 'insertColumnsAfter' | 'deleteRows' | 'deleteColumns' | 'mergeCells'

export type FastDocViewHeaderFooterSwitch = 'header' | 'footer' | 'firstPage' | 'oddEven'
export type FastDocViewHeaderFooterKind = 'default' | 'first' | 'even'
/** The headers and footers of one section, for the buttons. The lists: the default, first and even header, then the footers. */
export interface FastDocViewHeaderFooterState {
  section: number
  sectionCount: number
  hasDifferentFirstPage: boolean
  hasDifferentOddAndEven: boolean
  /** the story ids shown, the section's own or the one before's; 0: none */
  shown: number[]
  isLinked: boolean[]
}
/** A document without headers and footers. */
export const NO_HEADERS_FOOTERS: FastDocViewHeaderFooterState = { section: 0, sectionCount: 1, hasDifferentFirstPage: false, hasDifferentOddAndEven: false, shown: [0, 0, 0, 0, 0, 0], isLinked: [true, true, true, true, true, true] }
/** The headers and footers of the section holding block `block`. */
export async function fastDocViewHeaderFooterState(documentId: string, block: number): Promise<FastDocViewHeaderFooterState> {
  return (await serviceCall<FastDocViewHeaderFooterState>('fastDocViewHeaderFooterState', { documentId, block }))!
}
/** A header or footer as it is drawn, to edit in place; its paragraphs' texts as the edit's offsets count them (null: not edited). */
export interface FastDocViewHeaderFooterText { partName: string; html: string; paragraphs: (string | null)[] }
export const NO_HEADER_FOOTER_TEXT: FastDocViewHeaderFooterText = { partName: '', html: '', paragraphs: [] }
export async function fastDocViewHeaderFooterText(documentId: string, id: number): Promise<FastDocViewHeaderFooterText> {
  return (await serviceCall<FastDocViewHeaderFooterText>('fastDocViewHeaderFooterText', { documentId, id }))!
}

export type FastDocViewNoteKind = 'footnote' | 'endnote'
/** Where a note kind's notes go (ST_FtnPos / ST_EdnPos): a footnote's page bottom or below the text, an endnote's section or document end. */
export type FastDocViewNotePosition = 'pageBottom' | 'beneathText' | 'sectEnd' | 'docEnd'
/** When a note kind's numbering starts again (ST_RestartNumber). */
export type FastDocViewNoteRestart = 'continuous' | 'eachSect' | 'eachPage'

/** One note kind's properties: Word's "Footnote and Endnote" dialog (numFormat: an ST_NumberFormat name, e.g. 'decimal', 'hebrew1'). */
export interface FastDocViewNoteKindProperties {
  position: FastDocViewNotePosition
  format: string
  start: number
  restart: FastDocViewNoteRestart
}
/** The same, as the 'noteProperties' edit sends them. */
export interface FastDocViewNoteKindPropertiesFields {
  notePosition: FastDocViewNotePosition
  noteFormat: string
  noteStart: number
  noteRestart: FastDocViewNoteRestart
}
/** The footnote and endnote properties of the document's last section (the dialog opens on them). */
export interface FastDocViewNoteProperties {
  footnote: FastDocViewNoteKindProperties
  endnote: FastDocViewNoteKindProperties
}

/** Word's defaults (a section without w:footnotePr / w:endnotePr): footnotes 1, 2, 3 at the page's bottom, endnotes i, ii, iii at the document's end. */
export const DEFAULT_NOTE_PROPERTIES: FastDocViewNoteProperties = {
  footnote: { position: 'pageBottom', format: 'decimal', start: 1, restart: 'continuous' },
  endnote: { position: 'docEnd', format: 'lowerRoman', start: 1, restart: 'continuous' },
}

export async function fastDocViewNoteProperties(documentId: string): Promise<FastDocViewNoteProperties> {
  return (await serviceCall<FastDocViewNoteProperties>('fastDocViewNoteProperties', { documentId }))!
}

/** A rich paste's run: its text and formatting (clearFormat: the formatting of the text it joins dropped first). */
export interface FastDocViewPastedRun extends FastDocViewRunFormat, FastDocViewSetsApart {
  text: string
  clearFormat?: boolean
}

export interface FastDocViewSetsApart {
  /** The Latin letters' formatting and the right-to-left ones' differ (Word keeps both for every run): bold, italic, size and font are then the Latin set's alone, the bidi ones the other's. */
  setsApart?: boolean
  bidiBold?: boolean
  bidiItalic?: boolean
  bidiFontSizeHalfPoints?: number
  bidiFontName?: string
}

/**
 * A rich paste's paragraph: its runs, its mark's style (omitted: it keeps the destination paragraph's), and its list
 * (listKind omitted: not a list item; listLevel 0-8): the service gives it a docx list of that kind.
 */
export interface FastDocViewPastedParagraph {
  runs: FastDocViewPastedRun[]
  /** A notebook style's id, or any style's Word name. */
  styleId?: FastDocViewPastedStyleId | string
  /** The look of the style `styleId` names, for a notebook that lacks it: on the style's first paragraph of the paste. */
  style?: FastDocViewPastedStyle
  listKind?: 'bullet' | 'number'
  listLevel?: number
}

/**
 * A copied table, or copied cells of one, its look (omitted: a new table's) as WordprocessingML: `properties` of the table (w:tblPr, its style by its name), of a row (w:trPr) and of a cell
 * (w:tcPr); `widths` of its columns in twips; `styles`: the w:style elements of its style, for a document that lacks it. `before`: the columns left out before a row's first cell; `isCovered`: the cell above goes down over it, it holds nothing. */
export interface FastDocViewPastedTable {
  properties?: string
  widths?: number[]
  styles?: string[]
  /** The rows' and cells' own properties, each once: `look` is its place here. */
  looks?: string[]
  rows: { before?: number; look?: number; cells: { span?: number; isCovered?: boolean; look?: number; content: FastDocViewPastedBlock[] }[] }[]
}
/** A paragraph in a pasted cell, or a table there. */
export type FastDocViewPastedBlock = { paragraph: FastDocViewPastedParagraph } | { table: FastDocViewPastedTable }

/** A paragraph style a paste brings: its Word name and what of its look differs from Normal's (twips, half-points, RRGGBB; alignment as w:jc). */
export interface FastDocViewPastedStyle {
  name: string
  /** Shown in Home > Styles. */
  gallery: boolean
  /** Of the Latin letters, the bidi ones of the right-to-left ones. */
  bold?: boolean
  bidiBold?: boolean
  italic?: boolean
  bidiItalic?: boolean
  underline?: boolean
  color?: string
  shading?: string
  fontName?: string
  bidiFontName?: string
  sizeHalfPoints?: number
  bidiSizeHalfPoints?: number
  alignment?: 'left' | 'center' | 'right' | 'both'
  spaceBefore?: number
  spaceAfter?: number
  indentStart?: number
  indentEnd?: number
  firstLine?: number
  line?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  /** 0-8: a heading of level 1-9. */
  outlineLevel?: number
}

/** The styles a rich paste brings by id: the notebook's own, and Word's Title, Subtitle and heading 4-6 (the service adds the style when missing). */
export type FastDocViewPastedStyleId = FastDocViewParagraphStyleId | 'Title' | 'Subtitle' | 'Heading4' | 'Heading5' | 'Heading6'

/**
 * What find / replace looks for, read as the in-document search reads it: one plain word a substring (niqqud ignored), several
 * words or operator signs the library search's query language, with its word distance and order when given.
 */
export interface FastDocViewFindOptions {
  query: string
  maxWordDistance?: number
  requireOrdered?: boolean
}

/** A paragraph's matches: [start, length, ...] as offsets in `text`, its text as the edit offsets count it. */
export interface FastDocViewFoundPlaces {
  block: number
  text: string
  startsAndLengths: number[]
}

/** Paragraph styles the notebook template defines (NotebookTemplate.cs). */
export type FastDocViewParagraphStyleId = 'Normal' | 'Heading1' | 'Heading2' | 'Heading3'

/**
 * Paragraph properties (w:pPr), twips. alignment: ST_Jc 'left' | 'center' | 'right' | 'both', logical (left = the paragraph's start,
 * as the renderer reads w:jc), '' removes it. indentSteps: Increase (+1) / Decrease (-1) Indent (a list item changes level).
 * firstLine: negative = hanging. shading: RRGGBB, '' removes. borders: 'none' or sides with + / -, e.g. 'bottom+,top-' (left / right: the physical sides).
 * list: 'none', 'bullet:<char>', 'number:<ST_NumberFormat>:<lvlText>' ('continue:' before it joins any number list above), 'multilevel:decimal|outline|hebrew'.
 */
export interface FastDocViewParagraphFormat {
  /** 'visualLeft', 'visualRight': the side seen; the service makes it logical by the first paragraph's direction. */
  alignment?: 'left' | 'center' | 'right' | 'both' | 'visualLeft' | 'visualRight' | ''
  rightToLeft?: boolean
  indentStart?: number
  indentEnd?: number
  firstLine?: number
  indentSteps?: number
  /** `indentSteps` for the range's list items alone (Tab / Shift+Tab over a selection): plain paragraphs and tables stay. */
  listItemsOnly?: boolean
  spaceBefore?: number
  spaceAfter?: number
  line?: number
  lineRule?: 'auto' | 'exact' | 'atLeast'
  shading?: string
  borders?: string
  list?: string
  /** This many characters at the first paragraph's start deleted in the same edit (a list marker typed as text). */
  deleteTextStart?: number
  /** A button pressed: what the format gives is taken away where it is there already, which the service reads in the edit (DocxParagraphFormat.Toggle). */
  toggle?: 'bullet' | 'number' | 'list' | 'borders' | 'spaceBefore' | 'spaceAfter'
}

/** A paragraph's resolved look (style + its own properties), twips; alignment logical as FastDocViewParagraphFormat's. */
export interface FastDocViewParagraphLooks {
  alignment: 'left' | 'center' | 'right' | 'both'
  rightToLeft: boolean
  indentStart: number
  indentEnd: number
  firstLine: number
  spaceBefore: number
  spaceAfter: number
  line: number
  lineRule: 'auto' | 'exact' | 'atLeast'
  shading: string | null
  borders: string[]
  listKind: 'bullet' | 'number' | null
  listFormat: string | null
  listText: string | null
  listLevel: number
  /** the paragraph's style id (its w:pStyle; the default paragraph style when it has none) */
  styleId?: string | null
}

/** In a table: its cell paragraph at `offset`. null: the block has no paragraph to edit (a note drawn after the text). */
/** `noteOrdinal`: a paragraph of the note referenced there in `block` instead, `offset` its number in the note. */
export async function fastDocViewParagraphLooks(documentId: string, block: number, offset = 0, noteOrdinal = -1, partName?: string): Promise<FastDocViewParagraphLooks | null> {
  return (await serviceCall<FastDocViewParagraphLooks>('fastDocViewParagraphLooks', { documentId, block, offset, noteOrdinal, partName })) ?? null
}

/**
 * Home > Styles' gallery entry (the document's Quick Styles, then the notebook's Heading 1-3 it lacks). `apply`: the style edit's
 * styleId; `id`: the style id a paragraph's look names (null until the style is in the document). The look: size in half-points
 * (0 = default), color RRGGBB or null, font or null.
 */
export interface FastDocViewQuickStyle {
  id: string | null
  name: string
  apply: string
  isDefault: boolean
  sizeHalfPoints: number
  bold: boolean
  italic: boolean
  underline: boolean
  allCaps: boolean
  color: string | null
  fontName: string | null
  /** the user's own style, not one of Word's: it can be renamed and deleted */
  isCustom?: boolean
}

export type FastDocViewEditStepKind = 'Other' | 'Typing' | 'Delete' | 'NewParagraph' | 'Paste' | 'Replace' | 'Format' | 'Style' | 'Paragraph'
  | 'List' | 'Sort' | 'InsertNote' | 'Note' | 'DeleteNote' | 'InsertTable' | 'Table' | 'HeaderFooter'
/** One undo step: what it did, and for typing the text typed (its start). */
export interface FastDocViewEditStep { kind: FastDocViewEditStepKind; text: string }
/** The undo and redo lists, the next step first. */
export interface FastDocViewEditHistory { undo: FastDocViewEditStep[]; redo: FastDocViewEditStep[] }
export const NO_EDIT_HISTORY: FastDocViewEditHistory = { undo: [], redo: [] }
export async function fastDocViewEditHistory(documentId: string): Promise<FastDocViewEditHistory> {
  return (await serviceCall<FastDocViewEditHistory>('fastDocViewEditHistory', { documentId })) ?? NO_EDIT_HISTORY
}

export async function fastDocViewQuickStyles(documentId: string): Promise<FastDocViewQuickStyle[]> {
  return (await serviceCall<FastDocViewQuickStyle[]>('fastDocViewQuickStyles', { documentId })) ?? []
}

/** Word's highlight colors (ECMA-376 ST_HighlightColor); 'none' removes the highlight. */
export type FastDocViewHighlight =
  | 'black' | 'blue' | 'cyan' | 'green' | 'magenta' | 'red' | 'yellow' | 'white' | 'darkBlue' | 'darkCyan'
  | 'darkGreen' | 'darkMagenta' | 'darkRed' | 'darkYellow' | 'darkGray' | 'lightGray' | 'none'

/** true / false sets on / off (the page toggles from what the selection shows). */
export interface FastDocViewRunFormat {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  /** RRGGBB (no '#') or 'auto'; '' removes it */
  color?: string
  highlight?: FastDocViewHighlight
  /** half-points (24 = 12 pt); 0 removes it */
  fontSizeHalfPoints?: number
  /** Word's underline styles (ECMA-376 ST_Underline); 'none' turns it off */
  underlineStyle?: FastDocViewUnderlineStyle
  strike?: boolean
  vertAlign?: 'superscript' | 'subscript' | 'baseline'
  /** a font face for every script; '' removes it */
  fontName?: string
  /** Word's Change Case: the text itself changes */
  changeCase?: FastDocViewCaseChange
  /** Grow (+) / Shrink (-) Font steps on Word's size list; runs without their own size start from growBaseHalfPoints */
  growSteps?: number
  growBaseHalfPoints?: number
}

/** Word's Home > Font underline menu (ST_Underline values). */
export type FastDocViewUnderlineStyle = 'single' | 'words' | 'double' | 'thick' | 'dotted' | 'dash' | 'dotDash' | 'dotDotDash' | 'wave' | 'none'
export type FastDocViewCaseChange = 'sentence' | 'lower' | 'upper' | 'title' | 'toggle'

/** The book's notebook under `folder` (the catalog's folders, the book's title); `create` makes it (folders + empty notebook). */
export async function notebookFile(folder: string, categoryPath: string[], title: string, create: boolean): Promise<NotebookFile> {
  return (await serviceCall<NotebookFile>('notebookFile', { folder, categoryPath, title, create }))!
}

/** The versions kept beside the document at `path` (there or missing) the user was not told of yet, newest first; `told`: the user was told of these, never again; `withTold`: all of them. */
export async function fastDocViewKeptVersions(path: string, told: string[] = [], withTold = false): Promise<string[]> {
  return (await serviceCall<{ paths: string[] }>('fastDocViewKeptVersions', { path, told, withTold }))!.paths
}

/** The notebooks folder changed: every notebook moves to the same place under `to`; `skipped` stayed in `from` (already there, or open). */
export async function moveNotebooks(from: string, to: string): Promise<{ moved: number; skipped: number }> {
  return (await serviceCall<{ moved: number; skipped: number }>('notebooksMoveTo', { from, to }))!
}

/** Stops what was sent, or is about to be, with this `stopId`: a Replace All (past its search it is made all the same). */
export async function fastDocViewStop(stopId: string): Promise<void> {
  await serviceCall('fastDocViewCancelOpen', { openId: stopId })
}
/** The Replace Alls stopped and not over yet: one may still wait in the notebook's queue, and the service remembers a stop that comes first for a short time only. */
const stoppedReplaces = new Set<string>()
/** Stops a Replace All (fastDocViewStop), also one not sent yet. */
export async function fastDocViewStopReplace(stopId: string): Promise<void> {
  stoppedReplaces.add(stopId)
  await fastDocViewStop(stopId)
}
/** `shown`: the blocks [first, end) the page shows, by its numbers before the edit: those the edit changes come back drawn. */
export async function fastDocViewEdit(documentId: string, edit: FastDocViewEditAction, shown?: readonly [number, number] | null): Promise<FastDocViewEditResult> {
  const stopId = edit.action === 'replacePlain' ? edit.stopId : undefined
  try {
    if (stopId && stoppedReplaces.has(stopId)) await fastDocViewStop(stopId)      // told again just ahead of it: refused as stopped
    return (await serviceCall<FastDocViewEditResult>('fastDocViewEdit', { documentId, block: 0, offset: 0, length: 0, ...edit, ...(shown ? { shownFirst: shown[0], shownEnd: shown[1] } : {}) }, undefined, { frameOf: clickedWindow() }))!
  } finally { if (stopId) stoppedReplaces.delete(stopId) }
}

/**
 * One bounded find step of find / replace: up to `maxBlocks` blocks from `fromBlock` (the service caps it at 2000), each
 * paragraph's text as edit offsets count it; hit blocks and counts only (the in-document search's step). Tables are not
 * searched. An invalid regular expression rejects.
 */
export async function fastDocViewFind(documentId: string, options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number): Promise<FastDocViewSearchStep> {
  return (await serviceCall<FastDocViewSearchStep>('fastDocViewFind', { documentId, ...options, fromBlock, maxBlocks }))
    ?? { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }
}

/** Consecutive blocks' texts as edit offsets count them (null: no text to edit, or not the text asked for) and their note marks' spans ([start, end, ...], null: none). */
export interface FastDocViewFindTexts {
  texts: (string | null)[]
  marks: (number[] | null)[]
  /** What stands at each one's ends (vsCodeFindPlaces.ts EDGES). */
  edges: number[]
  nextBlock: number
  reachedEnd: boolean
}

/** One bounded step of the page's own find: the texts of up to `maxBlocks` blocks (the service caps it at 2000) from `fromBlock`; with `containing` only those that have it (case aside). */
export async function fastDocViewFindTexts(documentId: string, fromBlock: number, maxBlocks: number, containing?: string): Promise<FastDocViewFindTexts> {
  return (await serviceCall<FastDocViewFindTexts>('fastDocViewFindTexts', { documentId, fromBlock, maxBlocks, containing })) ?? { texts: [], marks: [], edges: [], nextBlock: -1, reachedEnd: true }
}

/** A text or an expression to find (a text over lines is sent as an expression); a text with the case aside: only ASCII letters and texts of one case (vsCodeFind.ts `inService`). */
export interface FastDocViewPlainFind {
  query: string; matchCase: boolean; wholeWord: boolean; isRegex: boolean
  /** The expression's \p{...} and \P{...}, as written there, and the characters of each: first and last of every range (vsCodeFind.ts propertiesOf). */
  propertyNames?: string[]; propertyRanges?: number[][]
}
/**
 * `seesLines`: an expression sees what stands before the first place on its line, and past the last; else that part of the text is all there is.
 * `startBlock`, `startOffset`: for an expression with a line end in it, where the range searched begins, as a step may begin after it; `isGoingOn`: a match ended where the step begins.
 * `replaceText` (with `preserveCase`): what each match becomes is told too, when it depends on the match.
 */
export interface FastDocViewPlainFindMore { seesLines?: boolean; startBlock?: number; startOffset?: number; isGoingOn?: boolean; replaceText?: string; preserveCase?: boolean; cells?: number[]; isCell?: boolean }

/** Start and end of each stretch of table `block`'s text that is in the selected cells, `cells` being the selection's two places in it (`isCell`: one cell, selected as a cell). */
export async function fastDocViewCellPlaces(documentId: string, block: number, cells: number[], isCell: boolean): Promise<number[]> {
  return (await serviceCall<{ places: number[] }>('fastDocViewCellPlaces', { documentId, block, cells, isCell }))?.places ?? cells
}

/**
 * The matches of one step: block and start for each, ascending; `nextBlock` -1: the end reached; the step's first block again when its time was up before it
 * got past it (one match may take any time); `nextOffset` not -1: a match ended there, and the next step goes on from it. `lengths` null: all as long as the text;
 * `ends`: for an expression with a line end in it, block and offset of each match's end.
 * `refused`: nothing was searched, for the service does not read this expression (the page does).
 */
export interface FastDocViewPlainMatches { places: number[]; nextBlock: number; nextOffset?: number; lengths?: number[] | null; ends?: number[] | null; texts?: string[] | null; refused?: 'FindNotRead' | null }

/**
 * `finder`: who asks, step after step: a slow match is searched on between its steps, until it asks for something else or not at all.
 * One short step of the page's own find, from `fromOffset` of `fromBlock` to `endOffset` of `endBlock`, at most `limit` matches (the last block's all).
 */
export async function fastDocViewFindPlain(documentId: string, finder: string, find: FastDocViewPlainFind, fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number, more?: FastDocViewPlainFindMore): Promise<FastDocViewPlainMatches> {
  return (await serviceCall<FastDocViewPlainMatches>('fastDocViewFindPlain', { documentId, finder, ...find, ...more, fromBlock, fromOffset, endBlock, endOffset, limit })) ?? { places: [], nextBlock: -1 }
}

/** Where a find's matches are in the paragraphs `blocks` (the shown rows, 500 at most): the matches fastDocViewFind counts. */
export async function fastDocViewFindPlaces(documentId: string, options: FastDocViewFindOptions, blocks: readonly number[]): Promise<FastDocViewFoundPlaces[]> {
  return (await serviceCall<FastDocViewFoundPlaces[]>('fastDocViewFindPlaces', { documentId, ...options, blocks: [...blocks] })) ?? []
}

/** The note referenced `ordinal`-th in paragraph `block`, for typing in it where it is drawn. */
export interface FastDocViewNoteText {
  /** The note's id: sent back with its edits (refused when the reference points at another note by then). */
  noteId: number
  /** Each kind counts its own ids. */
  noteKind?: FastDocViewNoteKind
  /** The note as it is drawn. */
  html: string
  /** Its own paragraphs' texts, as FastDocViewNoteEdit offsets count them; null: a paragraph that is not edited. */
  paragraphs: (string | null)[]
}

/** No note (a notebook not made yet). */
export const NO_NOTE_TEXT: FastDocViewNoteText = { noteId: -1, html: '', paragraphs: [] }

export async function fastDocViewNoteText(documentId: string, block: number, ordinal: number): Promise<FastDocViewNoteText> {
  return (await serviceCall<FastDocViewNoteText>('fastDocViewNoteText', { documentId, block, ordinal })) ?? NO_NOTE_TEXT
}

/**
 * The paragraph's text as edit offsets count it (its runs' texts; a tab '\t', a line break '\n'). One whose text is not edited throws what
 * the edit itself would (FAST_DOC_VIEW_EDIT_REFUSED): the service only answers so, the call did not fail.
 */
export async function fastDocViewParagraphText(documentId: string, block: number, keepsCodes = false): Promise<string> {
  const read = await serviceCall<{ text: string; refusedReason?: string | null; refusedMessage?: string | null; refusedKeptAt?: string | null }>('fastDocViewParagraphText', { documentId, block, keepsCodes })
  if (read?.refusedReason) throw new ServiceError(read.refusedMessage ?? '', FAST_DOC_VIEW_EDIT_REFUSED, { reason: read.refusedReason, ...(read.refusedKeptAt && { keptAt: read.refusedKeptAt }) })
  return read?.text ?? ''
}

/**
 * Writes the edits into the file; the reply holds the saved file opened again (a new document id), or `changedOutside`
 * when the file changed on disk since it was opened (`overwrite` writes over it anyway: the user chose their version).
 */
export async function fastDocViewSaveEdits(documentId: string, overwrite = false): Promise<FastDocViewSaveResult> {
  return (await serviceCall<FastDocViewSaveResult>('fastDocViewSaveEdits', { documentId, overwrite }))!
}

/**
 * Which of what the offsets do not count (a picture, a link holding a field's code) the range takes at its ends: FastDocViewEditPlaces (the end not told: only
 * at the paragraph's end).
 * `cutOffset`, `cutEndOffset`: it is asked for a cut, whose "replace" will have these offsets: refused where the edit would be, nothing is edited.
 */
export interface FastDocViewSelectionSides extends FastDocViewEditPlaces { cutOffset?: number; cutEndOffset?: number; /** The range is one cell of a table, selected as a cell. */ isCell?: boolean; story?: FastDocViewSelectionStory }
/** In a "replace": `offset`, the document's start with all that stands there; `endOffset`, its end (the service's DocxParagraphReplaceRange.DocumentEdge). */
export const FAST_DOC_VIEW_DOCUMENT_EDGE = -1

export interface FastDocViewSelectionCopy { text: string; html: string }
/** The note (referenced `ordinal`-th in block `block`), header or footer (`partName`) a selection is in, whose own paragraphs its blocks then are; `shownFields`: what each one's fields that are one character show. */
export type FastDocViewSelectionStory = ({ block: number; ordinal: number; noteId: number; noteKind: FastDocViewNoteKind } | { partName: string }) & { shownFields?: string[][] }

/**
 * The range for the clipboard (copy / cut, select-all included): `html`, Word-like paragraphs, headings, lists, run formatting inline; `text`, the plain text from `offset` of `block` to `endOffset` of `endBlock`, shaped as the
 * page copy: one line per paragraph, counted as edit offsets count them, hyperlink / content control text where it sits,
 * a text box's paragraphs after their paragraph; no trailing line end, out-of-range blocks clamped. A table, or a
 * paragraph the editor does not model (a field, a tracked deletion), gives all its paragraphs whole: offsets are not
 * applied inside it (a selection starting or ending there takes all of that block).
 */
export async function fastDocViewSelectionCopy(documentId: string, block: number, offset: number, endBlock: number, endOffset: number, sides?: FastDocViewSelectionSides): Promise<FastDocViewSelectionCopy> {
  return (await serviceCall<FastDocViewSelectionCopy>('fastDocViewSelectionCopy', { documentId, block, offset, endBlock, endOffset, ...sides })) ?? { text: '', html: '' }
}

export interface FastDocViewSaveCopyResult {
  /** the new file, beside the notebook: "<name> (my version).docx" (a number added when taken) */
  path: string
  /** the file changed outside so this version no longer fits its other parts: only the text was kept */
  textOnly: boolean
  /** a big document whose file changed outside: only the text of the paragraphs edited was kept */
  editedTextOnly: boolean
  /** the same, and what was changed holds no text (paragraphs deleted or emptied): no file was written, `path` is empty */
  nothingToKeep: boolean
  /** Save As: the new file starts with no undo (the old text it needs could not be kept, or only the text was) */
  undoDropped: boolean
}

/**
 * The rescue when this version cannot be saved over the file (`cannotOverwrite`): writes the held edited version to a
 * new file beside the notebook; the original is not touched and the edits stay held.
 */
/** `targetPath`: Save As - written there (a file there is replaced: the Save dialog asked). `asKept`: beside the file as a kept version, told to the user by the next "start". */
export async function fastDocViewSaveEditsAsCopy(documentId: string, how: { targetPath?: string; asKept?: boolean } = {}): Promise<FastDocViewSaveCopyResult> {
  return (await serviceCall<FastDocViewSaveCopyResult>('fastDocViewSaveEditsAsCopy', { documentId, ...how }))!
}

/** Spell checking (Windows' own checker, Core SpellCheck): the misspelled words of each text, as UTF-16 offsets. */
export async function spellCheckTexts(texts: string[], language = 'he'): Promise<{ start: number; length: number }[][]> {
  const result = await serviceCall<{ paragraphs: { errors: { start: number; length: number }[] }[] }>('spellCheck', { language, texts })
  return (result?.paragraphs ?? []).map((paragraph) => paragraph.errors ?? [])
}

/** Settles once the service answers; fails when it is not there (ServiceUnavailableError). */
export const serviceIsThere = (): Promise<unknown> => serviceCall('ping')

/** Up to `max` spelling suggestions for the word, best first. */
export async function spellSuggest(word: string, max = 5, language = 'he'): Promise<string[]> {
  return (await serviceCall<string[]>('spellSuggest', { language, word, max })) ?? []
}
