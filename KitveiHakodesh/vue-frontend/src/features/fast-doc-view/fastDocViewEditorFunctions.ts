import type { FastDocViewEditingSession, FastDocViewBeforeEdit } from './fastDocViewEditing'
import type { EditorDocument, WaitingRange, TakeBack, DrawnFormat, TypedTextFields, CapturedSelection, EditorOptions, FastDocViewReplayedInput } from './fastDocViewEditorParts'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import type { Place, CaretState, VirtualSelection, TypingKind, CaretFormat } from './fastDocViewCaretState'
import type { FastDocViewEditAction, FastDocViewEditResult, FastDocViewEditPlaces, FastDocViewPastedParagraph } from '@/webview-host/notebooksApi'
import type { Ref, ShallowRef } from 'vue'
import type { FastDocViewInputReplay } from './fastDocViewInputReplay'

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
  typing: () => { block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; opens: number; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number; pointIsStart?: true; }; sides?: FastDocViewEditPlaces; } | null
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
  selectionActs: () => number
  captureFormatTarget: (keepsDrawing?: boolean) => CapturedSelection | null
  selectPlaces: (start: Place, end: Place) => boolean
  movesPressed: () => number
  placeCaret: (root: HTMLElement, offset: number, places?: number) => number
  placesNow: (keepsDrawing?: boolean) => [Place, Place] | null
  inputs: () => Promise<void>
  readInTurn: (work: (asked: () => void) => Promise<void>, at?: WaitingRange, over?: () => void) => void
  rangeInTurn: () => [Place, Place] | null
}
