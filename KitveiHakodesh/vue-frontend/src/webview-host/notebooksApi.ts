/**
 * Notebooks: the book's notebook file, and editing an open .docx through FastDocView (Core
 * FastDocViewOpenDocuments.Editing + NotebookFiles; one Dispatcher case per op).
 */
import { serviceCall } from './serviceClient'
import type { FastDocViewSearchStep, FastDocViewSummary } from './fastDocViewApi'

export interface NotebookFile {
  path: string
  exists: boolean
}

/** The document after an edit: lay it out again from `blockCount`; the caret goes in `caretBlock` (-1: nothing changed). */
export interface FastDocViewEditResult {
  blockCount: number
  caretBlock: number
  /** 'insertTable' / 'table' / 'splitCell': the caret's place in `caretBlock` */
  caretOffset?: number
  hasEdits: boolean
  canUndo: boolean
  canRedo: boolean
  /** `start`: unsaved edits of an earlier session were recovered. */
  recovered: boolean
  /** `start`: unsaved edits of an earlier session were dropped (the file was changed outside since). */
  droppedEdits: boolean
  /** `start`: unsaved edits of an earlier session were saved as this separate file (the file was changed outside since). */
  rescuedPath?: string | null
  /** 'format': runs left unformatted (inside links, content controls, ...: not formatted yet); tell the user when > 0 */
  unformattedRuns: number
  /** 'format': tables in the range, left unformatted (not formatted yet); tell the user when > 0 */
  skippedTables: number
  /** 'replaceMatches': how many matches were replaced (0: nothing changed, no undo step) */
  replaced?: number
  /** 'replaceEach' / 'replacePlain' that kept the block count: the blocks really changed, [first, last] pairs (bounded); null: the whole range */
  changedBlocks?: number[] | null
  /** A section's page setup changed (the edit, or an undo / redo of it): the sections are read again. */
  pageSetupChanged?: boolean
  /** A header or footer changed, its text or which one a section shows (the edit, or an undo / redo of it): no block is drawn otherwise. */
  headersChanged?: boolean
  /** 'undo' / 'redo': the block ranges the steps changed, in the order they were made (empty: nothing to undo) */
  blocksChanged?: FastDocViewBlocksChange[] | null
  /** 'paragraph' with indentSteps: the range holds a list item (changed, or at its first / last level already) */
  hasListItem?: boolean
  /** Counts up when the notes may have changed (a note made, deleted, renumbered, its text edited): the notes are listed again. */
  noteVersion?: number
  /** 'insertNote': the new reference's place among the paragraph's note references (typed there) */
  noteOrdinal?: number
}

/** Blocks [first, oldLast] are [first, newLast] now, each change by the numbering the ones before it left. */
export interface FastDocViewBlocksChange {
  first: number
  oldLast: number
  newLast: number
  /** the blocks from this one on show other numbers (a list, a note, a counted field); null: none */
  renumbersFrom?: number | null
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
 * The service's error when a format / style edit was refused: `FastDocViewEditRefused:<reason>: detail`, reason one of
 * Field (a field's code), TrackedChange (a tracked deletion), Style (a style the document lacks), ChangedOutside (a big
 * file changed on disk during edits), Other.
 */
export const FAST_DOC_VIEW_EDIT_REFUSED = 'FastDocViewEditRefused'
/** The service's error when an edit's place is past the paragraph's text or runs (the page and the file disagree). */
export const FAST_DOC_VIEW_PLACE_OUTSIDE_PARAGRAPH = 'FastDocViewPlaceOutsideParagraph'
/** The service's error when a save could not write the file: Word holds it without sharing (try again later). */
export const FAST_DOC_VIEW_FILE_BUSY = 'FastDocViewFileBusy'

export type FastDocViewEditAction =
  /** revert: the unsaved edits are dropped and the document closed (the user took the file's version); open it again */
  | { action: 'start' | 'flush' | 'revert' }
  /** steps: how many at once (a step picked in the undo list), one without it */
  | { action: 'undo' | 'redo'; steps?: number }
  /** continuesUndoStep: the typing goes on, one undo step takes this edit back with the ones before it */
  /** clearFormat: the new text has no direct run formatting (typed after "Clear character formatting" at a caret) */
  /** a run format's fields: the new text gets them in the same edit (Word's caret formatting: Bold pressed at a caret) */
  | ({ action: 'text'; block: number; offset: number; length: number; text: string; continuesUndoStep?: boolean; clearFormat?: boolean } & FastDocViewRunFormat)
  | { action: 'split'; block: number; offset: number }
  | { action: 'join'; block: number }
  /** paste / typing over a selection: [block offset, endBlock endOffset) becomes `lines`, one paragraph each, one undo step */
  /** paragraphs: a rich paste (Keep Source / Merge Formatting) - `lines` with each run's formatting and each pasted mark's style */
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[]; paragraphs?: FastDocViewPastedParagraph[] }
  /** run formatting over [block offset, endBlock endOffset), one undo step; a field left out is not touched */
  /**
   * clearFormat: Word's "Clear character formatting" (every direct run property removed first); resetParagraphs: "Clear All
   * Formatting" (the paragraphs the range touches reset to Normal too)
   */
  | ({ action: 'format'; block: number; offset: number; endBlock: number; endOffset: number; clearFormat?: boolean; resetParagraphs?: boolean } & FastDocViewRunFormat)
  /** paragraph style on paragraphs block..endBlock (in a table: its cell paragraphs from offset to endOffset); styleId null = Normal */
  /** styleId: a notebook style id (Normal, Heading1-6: added when missing) or a document style's Word name (Home > Styles' gallery) */
  | { action: 'style'; block: number; offset: number; endBlock: number; endOffset: number; styleId: FastDocViewParagraphStyleId | string | null }
  /** Home > Styles > Create a Style: a paragraph style `styleName` with the look of the text at `offset`, put on paragraphs block..endBlock, one undo step */
  /** the run format fields: a format pending at the caret, part of the look */
  | ({ action: 'createStyle'; block: number; offset: number; endBlock: number; endOffset: number; styleName: string; clearFormat?: boolean } & FastDocViewRunFormat)
  /** a style's right-click menu > Update to Match Selection: the style gets the look of the text at `offset` (and goes on block..endBlock); styleId as in 'style' */
  | ({ action: 'updateStyle'; block: number; offset: number; endBlock: number; endOffset: number; styleId: string; clearFormat?: boolean } & FastDocViewRunFormat)
  /** the user's own style (by its id) renamed / deleted, its paragraphs then in the default style; `block`: where the caret is */
  | { action: 'renameStyle'; block: number; styleId: string; styleName: string }
  | { action: 'deleteStyle'; block: number; styleId: string }
  /** Home > Paragraph / the Paragraph dialog: paragraph properties on paragraphs block..endBlock (a field left out is not touched), one undo step */
  | ({ action: 'paragraph'; block: number; offset: number; endBlock: number; endOffset: number } & FastDocViewParagraphFormat)
  /** Home > Sort: paragraphs block..endBlock in order of their text, one undo step */
  | { action: 'sortParagraphs'; block: number; endBlock: number; descending?: boolean }
  /**
   * find / replace: every match (FastDocViewFindOptions) in paragraphs block..endBlock that can be replaced (words standing
   * together in the typed order; one word always) becomes `text`, or with `occurrence` >= 0 only that match of paragraph `block`; one undo step
   */
  | ({ action: 'replaceMatches'; block: number; endBlock: number; text: string; occurrence: number } & FastDocViewFindOptions)
  /**
   * the editor's own find / replace (useVsCodeFind): `places` holds four numbers a change - block, offset, end block, end offset -
   * ascending, as the text was before any of them; `replacements` a text each, or one for all ('\n': a new paragraph); one undo step
   */
  | { action: 'replaceEach'; block: number; endBlock: number; places: number[]; replacements: string[] }
  /**
   * the editor's own Replace All of a plain text (`query` as fastDocViewFindPlain reads it), found and replaced in one step: every match from
   * `offset` of paragraph `block` to `endOffset` of `endBlock` becomes `text` (no line end in it); one undo step
   */
  | ({ action: 'replacePlain'; block: number; offset: number; endBlock: number; endOffset: number; text: string } & FastDocViewPlainFind)
  /** a footnote (Ctrl+Alt+F) or an endnote (Ctrl+Alt+D) at `offset` of paragraph `block`: its reference and a new empty note, one undo step */
  | { action: 'insertNote'; block: number; offset: number; noteKind?: FastDocViewNoteKind }
  /** Word's "Footnote and Endnote" dialog, whole document: every section's notes of `noteKind` get these properties, one undo step */
  | ({ action: 'noteProperties'; noteKind: FastDocViewNoteKind } & FastDocViewNoteKindPropertiesFields)
  /** Layout > Margins / Orientation / Size: the sections of blocks block..endBlock get this paper and these margins (twips), one undo step */
  | { action: 'pageSetup'; block: number; endBlock: number; pageSetup: FastDocViewPageSetup }
  /** Layout > Columns (and its dialog): the section of block `block` gets these text columns (twips), one undo step */
  | { action: 'columns'; block: number; endBlock: number; sectionColumns: FastDocViewColumns }
  /** the note referenced `ordinal`-th in paragraph `block` (body order, both kinds) edited where it is drawn: `noteEdits` in order, one undo step */
  | { action: 'note'; block: number; ordinal: number; noteId: number; noteEdits: FastDocViewNoteEdit[] }
  /** a header, a footer, a different first page, or different odd and even pages put on or off in the section of block `block` (`wholeDocument`: in all), one undo step */
  | { action: 'headerFooter'; block: number; headerFooter: FastDocViewHeaderFooterSwitch; isOn: boolean; wholeDocument?: boolean }
  /** Word's Link to Previous: that section shows the header or footer of the section before, or gets a copy of its own */
  | { action: 'linkHeaderFooter'; block: number; headerFooter: 'header' | 'footer'; headerFooterKind: FastDocViewHeaderFooterKind; isOn: boolean }
  /** a header or footer edited where it is drawn: `noteEdits` in order, one undo step (`story`: its id, for the views: the service goes by `partName`) */
  | { action: 'headerFooterText'; block: number; partName: string; story: number; noteEdits: FastDocViewNoteEdit[] }
  /** that reference deleted, and its note with it */
  | { action: 'deleteNote'; block: number; ordinal: number }
  /** Insert > Table: rows x columns empty cells at `offset` (a paragraph is split there; in a cell: a table in it); caretBlock / caretOffset: its first cell */
  | { action: 'insertTable'; block: number; offset: number; rows: number; columns: number }
  /** a command on the innermost table at [offset, endOffset) of table `block`, one undo step */
  | { action: 'table'; block: number; offset: number; endOffset: number; command: FastDocViewTableCommand }
  /** the cell at [offset, endOffset) of table `block` made rows x columns cells, its text in the first; several cells are merged first (one undo step) */
  | { action: 'splitCell'; block: number; offset: number; endOffset: number; rows: number; columns: number }

/** An edit inside a note, a header or a footer: the body's own, its blocks counting its paragraphs from 0 (no lists, styles or tables). */
export type FastDocViewNoteEdit =
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[] }
  /** a field in place of [offset, endOffset): one character of the text after it; `fieldResult`: what it shows until it is counted */
  | { action: 'insertField'; block: number; offset: number; endBlock: number; endOffset: number; fieldCode: string; fieldResult: string }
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

/** A section's paper and margins in twips (Word's Page Setup dialog): the turned size for a landscape page, as Word writes it. */
export interface FastDocViewPageSetup {
  pageWidth: number
  pageHeight: number
  isLandscape: boolean
  top: number
  right: number
  bottom: number
  left: number
  header: number
  footer: number
  gutter: number
  /** Read only (the document's settings): the gutter is at the top of the page, not beside the text. */
  isGutterAtTop?: boolean
}

/** Word's new document (a section without w:pgSz / w:pgMar reads as this, FastDocView DocxPageSetup.Default): Letter, 1 in margins. */
export const DEFAULT_PAGE_SETUP: FastDocViewPageSetup = { pageWidth: 12240, pageHeight: 15840, isLandscape: false, top: 1440, right: 1440, bottom: 1440, left: 1440, header: 720, footer: 720, gutter: 0 }

/** The page setup of the section holding block `block`. */
export async function fastDocViewPageSetup(documentId: string, block: number): Promise<FastDocViewPageSetup> {
  return (await serviceCall<FastDocViewPageSetup>('fastDocViewPageSetup', { documentId, block }))!
}

/**
 * A section's text columns in twips (Word's Columns dialog; FastDocView DocxColumns): `widths` / `spaces` empty = `count` equal columns
 * `space` apart; otherwise each column's width and the space after it (the last one's is not written).
 */
export interface FastDocViewColumns {
  count: number
  space: number
  hasSeparator: boolean
  widths: number[]
  spaces: number[]
}

/** A section without w:cols (FastDocView DocxColumns.Default): one column, Word's 0.5 in spacing. */
export const DEFAULT_COLUMNS: FastDocViewColumns = { count: 1, space: 720, hasSeparator: false, widths: [], spaces: [] }

/** The columns of the section holding block `block`. */
export async function fastDocViewColumns(documentId: string, block: number): Promise<FastDocViewColumns> {
  return (await serviceCall<FastDocViewColumns>('fastDocViewColumns', { documentId, block }))!
}

export async function fastDocViewNoteProperties(documentId: string): Promise<FastDocViewNoteProperties> {
  return (await serviceCall<FastDocViewNoteProperties>('fastDocViewNoteProperties', { documentId }))!
}

/** A rich paste's run: its text and formatting (clearFormat: the formatting of the text it joins dropped first). */
export interface FastDocViewPastedRun extends FastDocViewRunFormat {
  text: string
  clearFormat?: boolean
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

/** A paragraph style a paste brings: its Word name and what of its look differs from Normal's (twips, half-points, RRGGBB; alignment as w:jc). */
export interface FastDocViewPastedStyle {
  name: string
  /** Shown in Home > Styles. */
  gallery: boolean
  bold?: boolean
  italic?: boolean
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
  alignment?: 'left' | 'center' | 'right' | 'both' | ''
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
export async function fastDocViewParagraphLooks(documentId: string, block: number, offset = 0, noteOrdinal = -1): Promise<FastDocViewParagraphLooks | null> {
  return (await serviceCall<FastDocViewParagraphLooks>('fastDocViewParagraphLooks', { documentId, block, offset, noteOrdinal })) ?? null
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
  | 'List' | 'Sort' | 'InsertNote' | 'Note' | 'DeleteNote' | 'InsertTable' | 'Table' | 'PageSetup' | 'Columns' | 'HeaderFooter'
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

/** The notebooks folder changed: every notebook moves to the same place under `to`; `skipped` stayed in `from` (already there, or open). */
export async function moveNotebooks(from: string, to: string): Promise<{ moved: number; skipped: number }> {
  return (await serviceCall<{ moved: number; skipped: number }>('notebooksMoveTo', { from, to }))!
}

export async function fastDocViewEdit(documentId: string, edit: FastDocViewEditAction): Promise<FastDocViewEditResult> {
  return (await serviceCall<FastDocViewEditResult>('fastDocViewEdit', { documentId, block: 0, offset: 0, length: 0, ...edit }))!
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
  nextBlock: number
  reachedEnd: boolean
}

/** One bounded step of the page's own find: the texts of up to `maxBlocks` blocks (the service caps it at 2000) from `fromBlock`; with `containing` only those that have it (case aside). */
export async function fastDocViewFindTexts(documentId: string, fromBlock: number, maxBlocks: number, containing?: string): Promise<FastDocViewFindTexts> {
  return (await serviceCall<FastDocViewFindTexts>('fastDocViewFindTexts', { documentId, fromBlock, maxBlocks, containing })) ?? { texts: [], marks: [], nextBlock: -1, reachedEnd: true }
}

/** A plain text to find, inside one line; with the case aside only ASCII letters and texts of one case (vsCodeFind.ts `plain`). */
export interface FastDocViewPlainFind { query: string; matchCase: boolean; wholeWord: boolean }

/** The matches of one step: block and start for each, ascending; `nextBlock` -1: the end reached. */
export interface FastDocViewPlainMatches { places: number[]; nextBlock: number }

/** One short step of the page's own find for a plain text, from `fromOffset` of `fromBlock` to `endOffset` of `endBlock`, at most `limit` matches (the last block's all). */
export async function fastDocViewFindPlain(documentId: string, find: FastDocViewPlainFind, fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number): Promise<FastDocViewPlainMatches> {
  return (await serviceCall<FastDocViewPlainMatches>('fastDocViewFindPlain', { documentId, ...find, fromBlock, fromOffset, endBlock, endOffset, limit })) ?? { places: [], nextBlock: -1 }
}

/** Where a find's matches are in the paragraphs `blocks` (the shown rows, 500 at most): the matches fastDocViewFind counts. */
export async function fastDocViewFindPlaces(documentId: string, options: FastDocViewFindOptions, blocks: readonly number[]): Promise<FastDocViewFoundPlaces[]> {
  return (await serviceCall<FastDocViewFoundPlaces[]>('fastDocViewFindPlaces', { documentId, ...options, blocks: [...blocks] })) ?? []
}

/** The note referenced `ordinal`-th in paragraph `block`, for typing in it where it is drawn. */
export interface FastDocViewNoteText {
  /** The note's id: sent back with its edits (refused when the reference points at another note by then). */
  noteId: number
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

/** The paragraph's text as edit offsets count it (its runs' texts; a tab '\t', a line break '\n'). */
export async function fastDocViewParagraphText(documentId: string, block: number, keepsCodes = false): Promise<string> {
  return (await serviceCall<string>('fastDocViewParagraphText', { documentId, block, keepsCodes })) ?? ''
}

/**
 * Writes the edits into the file; the reply holds the saved file opened again (a new document id), or `changedOutside`
 * when the file changed on disk since it was opened (`overwrite` writes over it anyway: the user chose their version).
 */
export async function fastDocViewSaveEdits(documentId: string, overwrite = false): Promise<FastDocViewSaveResult> {
  return (await serviceCall<FastDocViewSaveResult>('fastDocViewSaveEdits', { documentId, overwrite }))!
}

/**
 * The plain text from `offset` of `block` to `endOffset` of `endBlock` (copy / cut, select-all included), shaped as the
 * page copy: one line per paragraph, counted as edit offsets count them, hyperlink / content control text where it sits,
 * a text box's paragraphs after their paragraph; no trailing line end, out-of-range blocks clamped. A table, or a
 * paragraph the editor does not model (a field, a tracked deletion), gives all its paragraphs whole: offsets are not
 * applied inside it (a selection starting or ending there takes all of that block).
 */
/** The range [block offset, endBlock endOffset) as clipboard HTML (Word-like paragraphs, headings, lists, run formatting inline). */
export async function fastDocViewSelectionHtml(documentId: string, block: number, offset: number, endBlock: number, endOffset: number): Promise<string> {
  return (await serviceCall<string>('fastDocViewSelectionHtml', { documentId, block, offset, endBlock, endOffset })) ?? ''
}

export async function fastDocViewSelectionText(documentId: string, block: number, offset: number, endBlock: number, endOffset: number): Promise<string> {
  return (await serviceCall<string>('fastDocViewSelectionText', { documentId, block, offset, endBlock, endOffset })) ?? ''
}

export interface FastDocViewSaveCopyResult {
  /** the new file, beside the notebook: "<name> (my version).docx" (a number added when taken) */
  path: string
  /** the file changed outside so this version no longer fits its other parts: only the text was kept */
  textOnly: boolean
}

/**
 * The rescue when this version cannot be saved over the file (`cannotOverwrite`): writes the held edited version to a
 * new file beside the notebook; the original is not touched and the edits stay held.
 */
export async function fastDocViewSaveEditsAsCopy(documentId: string, targetPath?: string): Promise<FastDocViewSaveCopyResult> {
  // targetPath: Save As - written there (a file there is replaced: the Save dialog asked)
  return (await serviceCall<FastDocViewSaveCopyResult>('fastDocViewSaveEditsAsCopy', { documentId, ...(targetPath ? { targetPath } : {}) }))!
}

/** Spell checking (Windows' own checker, Core SpellCheck): the misspelled words of each text, as UTF-16 offsets. */
export async function spellCheckTexts(texts: string[], language = 'he'): Promise<{ start: number; length: number }[][]> {
  const result = await serviceCall<{ paragraphs: { errors: { start: number; length: number }[] }[] }>('spellCheck', { language, texts })
  return (result?.paragraphs ?? []).map((paragraph) => paragraph.errors ?? [])
}

/** Up to `max` spelling suggestions for the word, best first. */
export async function spellSuggest(word: string, max = 5, language = 'he'): Promise<string[]> {
  return (await serviceCall<string[]>('spellSuggest', { language, word, max })) ?? []
}
