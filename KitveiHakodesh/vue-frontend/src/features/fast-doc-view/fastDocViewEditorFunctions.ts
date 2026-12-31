import type { FastDocViewEditingSession, FastDocViewBeforeEdit } from './fastDocViewEditing'
import type { EditorDocument, WaitingRange, TakeBack, DrawnFormat, TypedTextFields, CapturedSelection, EditorOptions, FastDocViewReplayedInput, EditTurn, LeftRange, ModelComposition, RunningInput, UndrawnRow, CapturedCut, SentEdit } from './fastDocViewEditorParts'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import type { Place, CaretState, VirtualSelection, CaretFormat, Edge, TypingKind, CaretSides, UntoldChange } from './fastDocViewCaretState'
import type { FastDocViewEditAction, FastDocViewEditResult, FastDocViewPastedParagraph, FastDocViewEditPlaces, FastDocViewSelectionSides, FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import type { Ref, ShallowRef } from 'vue'
import type { FastDocViewInputReplay } from './fastDocViewInputReplay'
import type { CellMove, CellStep, DrawnPosition } from './useFastDocViewCellSelection'
import type { SentFormat, SentPlace, PendingFormat } from './sentFormats'
import type { ClipboardWriting } from './fastDocViewClipboardWriting'
import type { FastDocViewTextChange, FastDocViewSplice } from './fastDocViewTextChange'
import type { FastDocViewTypingInFlight } from './fastDocViewTypingInFlight'
import type { TextWithThings } from './fastDocViewTextWithThings'

/**
 * What the editor's parts take of it and of each other (useFastDocViewEditor.ts makes them and hands each what it names): by the names they have where they are made, where they are described
 * too. A variable is given as a function that reads it now.
 */
export interface EditorFunctions {
  session: FastDocViewEditingSession
  fastDocument: EditorDocument
  hostWindow: HostWindow
  nextFrame: () => Promise<unknown>
  kindAt: (index: number) => string | undefined
  count: () => number
  blockElement: (index: number) => HTMLElement | null
  othersEdits: () => number
  isBlockHeld: (index: number) => boolean
  isNothing: (start: Place, end: Place) => boolean
  ofSelected: (start: Place, end: Place) => {}
  nextParagraph: (block: number) => number
  previousParagraph: (block: number) => number
  checkEditable: (place: Place, isRangeEnd?: boolean) => Promise<number>
  checkRange: (start: Place, end: Place, waited?: WaitingRange) => Promise<[Place, Place]>
  textAt: (place: Place, keepsCodes?: boolean) => Promise<string>
  isListItem: (block: number) => Promise<boolean>
  leaveList: (block: number) => Promise<Place>
  editHere: (action: FastDocViewEditAction, drawn?: { text?: string; origin?: unknown; takeBack?: TakeBack }, given?: { beforeEdit?: FastDocViewBeforeEdit; format?: DrawnFormat; ownTyping?: boolean; isInRow?: boolean; moves?: number; joinedAt?: Place; opens?: number; isChanged?: () => boolean }) => Promise<FastDocViewEditResult>
  waiting: Set<WaitingRange>
  follow: (start: Place, end?: Place) => readonly [Place, Place]
  caretState: CaretState
  opensNow: () => number
  opensOf: (selected: VirtualSelection | null) => number
  formatRefusal: (error: unknown, message?: "refused" | "refusedTable" | "refusedInsertTable") => string | null
  rangeOf: (snapshot: VirtualSelection | null) => Promise<[Place, Place] | null>
  textKnownHere: (block: number) => string | undefined
  viewSent: () => number
  bringIn: (index: number, offset?: number) => void
  replace: (start: Place, end: Place, text: string, typed?: TypedTextFields) => Promise<Place>
  replaceLines: (start: Place, end: Place, lines: string[], paragraphs?: FastDocViewPastedParagraph[], { ofSelection, isPasted, ...typed }?: TypedTextFields) => Promise<Place>
  commandRangeOf: (places: [Place, Place] | null) => [Place, Place] | null
  modelRangeFor: (moves: number) => [Place, Place] | null
  caretMoves: () => number
  leftPlaces: (moves?: number) => [Place, Place] | null
  run: (work: () => Promise<Place | null>, keepsTyping?: boolean, at?: WaitingRange, opens?: number, sent?: number, moves?: number, made?: { isUndo?: boolean; isStanding?: boolean; over?: () => void }) => void
  stepCell: (given: readonly [Place, Place], back: boolean, fromModel: boolean) => Promise<Place | null>
  captureSelection: (isCut?: boolean) => CapturedSelection | null
  inTurn: (action: () => void, isForSelection?: boolean, onTaken?: () => void, at?: WaitingRange) => void
  drawingsOf: (blocks: number[]) => (string | null)[]
  restoreSelection: (target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number, sent: number) => Promise<void>
  formatPlaces: (start: Place, end: Place) => FastDocViewEditPlaces & { block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean }
  caretFormatAt: (at: Place | null | undefined) => CaretFormat | null
  caretFormatFields: (pending: CaretFormat) => TypedTextFields
  options: EditorOptions
  host: Ref<HTMLElement | null>
  elementShowing: (place: Place) => HTMLElement | null
  selectionPlaces: (keepsDrawing?: boolean) => [Place, Place] | null
  placeInFile: (place: Place, takesLook?: boolean) => Promise<Place>
  isDrawnAsFetched: (block: number, drawn: string) => boolean
  pendingInputs: () => number
  replay: FastDocViewInputReplay<FastDocViewReplayedInput>
  revealCaretLine: () => void
  caretPlace: ShallowRef<Place | null, Place | null>
  selectionMade: ShallowRef<[Place, Place] | null, [Place, Place] | null>
  commandRange: (places: [Place, Place]) => [Place, Place]
  modelCaretFor: (moves: number) => Place | null
  captureFormatTarget: (keepsDrawing?: boolean) => CapturedSelection | null
  selectPlaces: (start: Place, end: Place) => boolean
  movesPressed: () => number
  placeCaret: (root: HTMLElement, offset: number, places?: number) => number
  placesNow: (keepsDrawing?: boolean) => [Place, Place] | null
  inputs: () => Promise<void>
  readInTurn: (work: (asked: () => void) => Promise<void>, at?: WaitingRange, over?: () => void) => void
  rangeInTurn: () => [Place, Place] | null
  isWholeDocument: (selected: VirtualSelection) => boolean
  refusals: () => number
  unlessRefused: (work: () => Promise<Place | null>) => () => Promise<Place | null>
  isEmptyRange: (start: Place, end: Place) => boolean
  copyEnds: (start: Place, end: Place) => Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides; }>
  splices: () => number
  sendTyping: (redraw?: boolean, turn?: EditTurn) => void
  takeBackTyping: (was: string) => TakeBack
  takeBackDelete: (from: string, to: string) => TakeBack
  drawnTextKnown: (block: number) => string | null
  isSelectionOverRows: () => boolean
  typeInPage: (type: string, text: string, start: Place | null, end: Place | null) => boolean
  startPending: () => boolean
  queue: (input: FastDocViewReplayedInput, at?: WaitingRange | null) => void
  structureInPage: (type: string, start: Place | null, end: Place | null, sent?: number, text?: string, turn?: EditTurn) => boolean
  deleteLookInPage: (start: Place, end: Place) => boolean
  cells: { isOverCells: Ref<boolean, boolean>; isOver: () => boolean; isOneCell: () => boolean; putBack: (isCell: boolean) => void; keepEnds: () => boolean; step: (move: CellMove, forward: boolean, x: number | null) => CellStep; textEdge: (end: boolean) => DrawnPosition | null; allStep: () => [DrawnPosition, DrawnPosition] | null; draw: () => void; rowsDrawn: () => number; }
  isEmptiedAt: (place: Place) => boolean
  caretOf: (place: Place) => Place
  leftAt: Map<number, LeftRange>
  readFromDrawing: (given: WaitingRange) => void
  editsOver: (start: Place, end: Place) => void
  isFollowed: () => boolean
  isLostRange: (given: WaitingRange) => boolean
  isSelectionToCome: () => boolean
  isLeftLost: () => boolean
  replacingAction: (start: Place, end: Place, text: string, given?: TypedTextFields) => FastDocViewEditAction
  windowPresses: () => number
  givesFocusBack: (active: Element) => boolean
  selectTarget: (target: CapturedSelection, range: [Place, Place] | null) => void
  placeOf: (node: Node, offset: number, keepsDrawing?: boolean) => Place | null
  insertLines: (start: Place, end: Place, text: string) => Promise<Place>
  isOverCells: Ref<boolean, boolean>
  clipboardEnds: (from: Place, to: Place) => ReturnType<(start: Place, end: Place) => Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides; }>>
  cutOffsets: (start: Place, end: Place) => { cutOffset: number; cutEndOffset: number; }
  opensOfRow: (block: number) => number
  noteKeyLost: (isRepeat: boolean, count?: number) => void
  virtualToTake: () => VirtualSelection | null
  endOfDrawn: (block: number, root: Element) => Place
  landWhenDrawn: (land: () => Place | null, reveal: (frame: number) => void, extend: boolean) => 'moved' | 'waiting'
  cellMoveHere: (move: CellMove, x?: number) => 'moved' | false
  wordStep: (from: Place, forward: boolean, textOf: (block: number) => string | undefined) => Place | null
  shownCaretBox: (node: Node, offset: number) => DOMRect | null
  selectionRests: () => void
  selectionIsDrawn: () => void
  kindDrawn: (block: number) => string | undefined
  shownRoot: ({ block, offset, places }: Place, from?: HTMLElement | null) => HTMLElement | null
  isRtlAt: (root: Element, node: Node) => boolean
  caretRoot: () => HTMLElement | null
  placeCaretFrom: (root: HTMLElement, { offset, places }: Place, extend: boolean) => void
  stepTo: (place: () => Place | null, extend: boolean) => true
  documentEnd: () => Promise<Place>
  placeOfEdge: (edge: Edge) => Promise<Place>
  elementOfHtml: (html: string) => Element
  textOfCaretBlock: (block: number) => Promise<string | undefined>
  placeCaretWhenDrawn: (place: Place, text?: string, fromText?: string, sent?: number) => Promise<boolean>
  caretSoon: (place: Place, sent?: number) => void
  caretOutOfBodyMarkup: (at: Place) => Place | null
  caretOutOfLabel: (before?: boolean) => boolean
  modelSelectionFor: (moves: number) => { from: Place; caret: Place } | null
  inOrder: (from: Place, caret: Place) => [Place, Place]
  isBefore: (a: Place, b: Place) => boolean
  leaveAt: (moves: number, places: readonly [Place, Place] | null, isBackward?: boolean) => LeftRange
  isSelectedBackward: () => boolean
  lockedAtCaret: () => Element | null
  caretStepHere: (direction: "left" | "right", extend: boolean) => boolean
  wordMoveHere: (direction: "left" | "right", extend: boolean) => boolean
  lineMoveHere: (down: boolean, extend: boolean) => "moved" | "waiting" | false
  pageMoveHere: (down: boolean, extend: boolean, lines: number, left?: { top: number; x: number; place: number; }) => boolean
  pageLines: () => number
  isSavedWord: (waited: WaitingRange) => waited is ModelComposition & { places: [Place, Place]; saved: string }
  isOfThisFile: (target: CapturedSelection) => boolean
  selectVirtual: (start: Edge, end: Edge, draw: (selection: Selection, root: HTMLElement) => void, opens?: number, isBackward?: boolean) => void
  drawVirtual: (given: Pick<VirtualSelection, 'start' | 'end' | 'isBackward'>, selection: Selection, root: HTMLElement) => void
  selectDocument: () => void
  sameRange: (a: readonly [Place, Place], b: readonly [Place, Place]) => boolean
  asInput: (work: () => void, over: () => void) => void
  opensOfPlaces: (places: readonly Edge[]) => number
  placeToFormat: (place: Place) => Promise<Place>
  untilDrawn: (sent: SentFormat) => (isChanged: boolean) => void
  putSelectionBack: (target: CapturedSelection, range: [Place, Place], actsBefore: number) => void
  keepSelected: (range: readonly [Place, Place]) => void
  focusBackSoon: (target: CapturedSelection) => void
  reselect: (target: CapturedSelection, range: [Place, Place], before: (string | null)[] | null, actsBefore: number, sent: number) => void
  caretFormatVersion: Ref<number, number>
  setCaretFormat: (target: CapturedSelection | null, format: FastDocViewRunFormat, clear: boolean, isSet?: () => void) => boolean
  caretFormatHere: () => { format: FastDocViewRunFormat; clear: boolean; } | null
  running: () => RunningInput | null
  undrawnIn: (node: Node) => UndrawnRow | undefined
  continuingTyping: (start: Place, text: string) => TypedTextFields
  sentFormats: { add(start: SentPlace, end: SentPlace, format: FastDocViewRunFormat, clear?: boolean, seen?: number): SentFormat; spliced(first: number, oldLast: number, newLast: number): void; forget(): void; at(start: SentPlace, end: SentPlace): PendingFormat | null; }
  queuedWritings: Set<ClipboardWriting>
  letInputGo: (given: FastDocViewReplayedInput) => void
  selectedNow: () => [Place, Place] | null
  typedInModel: (end: Place, text: string) => void
  holdWord: (word: ModelComposition) => () => void
  putWord: (word: ModelComposition, text: string, isEnded: boolean, typedAt: Place | null, put: (start: Place, end: Place, fields: TypedTextFields) => Promise<Place>) => Promise<Place | null>
  cutRange: (cut: CapturedCut, check: (start: Place, end: Place) => Promise<[Place, Place]>, written?: () => void) => Promise<Place | null>
  compositionDropped: () => void
  noteRefused: () => void
  redrawnRoots: WeakSet<Element>
  readsToAsk: () => number
  canUndo: Ref<boolean | null, boolean | null>
  canRedo: Ref<boolean | null, boolean | null>
  undoUnknown: () => void
  typedInRow: (block: number, shown: string, change: FastDocViewTextChange) => void
  viaModel: { keysViaModel: number; refusedBecause: string }
  takeBackSplit: TakeBack
  takeBackJoin: ({ offset, places }: Place, next: string, between: number) => TakeBack
  drawnEditFailed: (error: unknown, count?: number) => void
  drawnParagraphText: (block: number) => string | null
  caretAway: () => void
  isKeptOutOfWindow: (element: Element) => boolean
  caretOutOfWindow: () => Place | null
  landingPlace: () => Place | null
  caretRect: () => DOMRect | null
  caretAfterDrawnEdit: (place: Place, sent?: number) => void
  rowOf: (node: Node) => HTMLElement | null
  lostTypingCaret: () => Place | null
  browserTypesIn: (root: Element | null) => void
  rangeNow: () => Range | null
  wordEnded: (started: ModelComposition, text: string, wasAway?: boolean) => void
  settleWord: (word: ModelComposition) => Promise<void>
  endedUnknown: (text: string) => void
  sentEdits: Set<SentEdit>
  sentHolds: Set<{ block: number; }>
  holdSent: (block: number, by: number) => void
  releaseSent: (held: { block: number; }) => void
  settleLost: (given: WaitingRange) => Promise<void>
  caretToEdge: (edgeNow: Edge | (() => Promise<Edge>), moves: number, ends?: readonly Edge[]) => void
  userMovedCaret: (was?: [Place, Place] | null) => void
  isEmptySectionEnd: (root: Element) => boolean
  isInText: (node: Node) => boolean
  placeNow: (place: Place) => Promise<Place | null>
  noCaret: () => void
  blockShownIn: (row: HTMLElement) => number
  wordAtCaret: () => ModelComposition | undefined
  seenRange: () => Range | null
  textRange: ShallowRef<[Place, Place] | null, [Place, Place] | null>
  caretBeforeMark: () => boolean
  notRenumbered: () => FastDocViewSplice[]
  usersSelection: () => [Place, Place] | null
  virtualShown: () => boolean
  virtualEnds: ShallowRef<Place[], Place[]>
  hasVirtualFallen: ({ shown }: VirtualSelection) => boolean
  keepVirtual: (kept: VirtualSelection) => void
  drawnSelection: () => { range: StaticRange; inside: Node[]; } | null
  selectFromUndrawn: (from: Place, caret: Place) => void
  dropCaretFormatAwayFrom: (places: [Place, Place] | null) => void
  htmlText: (html: string) => string
  typedChange: ({ sentText, text, caret, over, sides }: NonNullable<{ block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; opens: number; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number; pointIsStart?: true; }; sides?: FastDocViewEditPlaces; } | null>) => FastDocViewTextChange & { ofSelection?: true; pointIsStart?: true; }
  composedEdits: () => { action: FastDocViewEditAction; moves: number; row?: Element; }[]
  pressedAt: () => number | null
  readIn: Map<number, Element>
  sentInFlight: FastDocViewTypingInFlight
  isInputWaiting: () => boolean
  inRows: (told: FastDocViewSplice, full: FastDocViewSplice) => (row: Element | null) => FastDocViewSplice
  rowsNotDrawnYet: (splice: FastDocViewSplice, comes: (row: Element | null) => FastDocViewSplice | null, isDrawn: boolean) => void
  making: () => SentEdit | null
  sidesOf: ({ block, offset, places }: Place) => CaretSides
  sentTyping: Map<number, number>
  handOverTyping: () => { waited: WaitingRange; action: FastDocViewEditAction; }
  typedRootDirty: () => void
  keepRenumberedCaret: (splice: FastDocViewSplice) => void
  keepCaretBehind: (splice: FastDocViewSplice) => void
  keepUsersSelection: (splice: FastDocViewSplice) => void
  isReadWith: (row: Element | undefined, moves: number | undefined) => boolean
  savedWordAfter: (word: ModelComposition & { places: [Place, Place]; }, splice: FastDocViewSplice) => () => void
  landedSelection: () => [Place, Place] | null
  formatsAhead: Set<DrawnFormat>
  untoldChange: (made: RunningInput, splice: FastDocViewSplice) => UntoldChange
  isEmptyListItem: (block: number) => Promise<boolean>
  listFromMarker: (at: Place) => Promise<Place>
  deleteCharacter: (at: Place, backward: boolean, atEdge?: () => Promise<Place>) => Promise<Place>
  wordEdge: (text: string, offset: number, backward: boolean) => number
  deleteBeside: <T>(caret: Place, side: keyof CaretSides, work: (at: Place) => Promise<T>) => Promise<T | Place>
  deleteBefore: (at: Place) => Promise<Place>
  deleteAfter: (at: Place) => Promise<Place>
  textWithThingsOf: (block: number, text: string, offset: number) => TextWithThings
  isKeyRepeat: () => boolean
  tellKeysDropped: (count: number) => void
  movingInputs: Set<{ moves: number; }>
  tellInputsWait: () => void | undefined
  enterAt: (at: Place, look?: CaretFormat | null) => Promise<Place>
  isListItemKey: (type: string, at: Place) => boolean
  deleteBackward: (caret: Place) => Promise<Place>
  deleteForward: (caret: Place) => Promise<Place>
  noteUntoldMove: () => void
  keptSelected: (selected: VirtualSelection | null, keyWork: () => Promise<Place | null>) => () => Promise<Place | null>
  undoOrRedo: (redo: boolean, steps?: number, sent?: number, word?: ModelComposition | null) => void
  deleteWordAt: (caret: Place, backward: boolean) => Promise<Place | null>
  deselect: () => void
  forgetKept: () => void
  isClosing: () => boolean
  whenCaretsLetGo: () => Promise<void>
  forgetDropped: () => void
  settleChanges: ({ changes, caret }: RunningInput) => Promise<void>
  readBesideLater: (made: RunningInput) => Promise<void>
  framesReleased: () => Promise<void>
  isDrawingStopped: () => boolean
  leaveCaretUndrawn: (place: Place) => void
  drawnOffset: (place: Place, element: HTMLElement, text: string | undefined, tries: number) => number | null
  caretChanges: () => number
  readUntoldSelection: () => void
}
