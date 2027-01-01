import type { FastDocViewEditingSession, FastDocViewBeforeEdit } from './fastDocViewEditing'
import type { EditorDocument, TakeBack, DrawnFormat, WaitingRange, EditorOptions, CapturedSelection, TypedTextFields, SentEdit } from './fastDocViewEditorParts'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import type { FastDocViewEditAction, FastDocViewEditResult } from '@/webview-host/notebooksApi'
import type { Place, CaretState, VirtualSelection, Edge } from './fastDocViewCaretState'
import type { Ref, ShallowRef } from 'vue'
import type { CellMove, CellStep, DrawnPosition } from './useFastDocViewCellSelection'
import type { FastDocViewCaretFormatFunctions } from './useFastDocViewCaretFormat'
import type { FastDocViewCaretLandingFunctions } from './useFastDocViewCaretLanding'
import type { FastDocViewCaretOffMarkupFunctions } from './useFastDocViewCaretOffMarkup'
import type { FastDocViewCaretStepsFunctions } from './useFastDocViewCaretSteps'
import type { FastDocViewClosingKeysFunctions } from './useFastDocViewClosingKeys'
import type { FastDocViewComposedWordFunctions } from './useFastDocViewComposedWord'
import type { FastDocViewCompositionFunctions } from './useFastDocViewComposition'
import type { FastDocViewCopyAndCutFunctions } from './useFastDocViewCopyAndCut'
import type { FastDocViewDeletesFunctions } from './useFastDocViewDeletes'
import type { FastDocViewDraggingFunctions } from './useFastDocViewDragging'
import type { FastDocViewEditsInPageFunctions } from './useFastDocViewEditsInPage'
import type { FastDocViewFormatEditsFunctions } from './useFastDocViewFormatEdits'
import type { FastDocViewFoundSelectionFunctions } from './useFastDocViewFoundSelection'
import type { FastDocViewInputQueueFunctions } from './useFastDocViewInputQueue'
import type { FastDocViewInputReplayFunctions } from './useFastDocViewInputReplay'
import type { FastDocViewKeptCaretFunctions } from './useFastDocViewKeptCaret'
import type { FastDocViewLeftCaretsFunctions } from './useFastDocViewLeftCarets'
import type { FastDocViewLineMovesFunctions } from './useFastDocViewLineMoves'
import type { FastDocViewListsFunctions } from './useFastDocViewLists'
import type { FastDocViewMovesInTurnFunctions } from './useFastDocViewMovesInTurn'
import type { FastDocViewPlacesInFileFunctions } from './useFastDocViewPlacesInFile'
import type { FastDocViewPlacesThroughEditsFunctions } from './useFastDocViewPlacesThroughEdits'
import type { FastDocViewRedrawWatchFunctions } from './useFastDocViewRedrawWatch'
import type { FastDocViewRefusedKeysFunctions } from './useFastDocViewRefusedKeys'
import type { FastDocViewSelectionBackFunctions } from './useFastDocViewSelectionBack'
import type { FastDocViewSelectionReadFunctions } from './useFastDocViewSelectionRead'
import type { FastDocViewStartBlockFunctions } from './useFastDocViewStartBlock'
import type { FastDocViewTableCommandsFunctions } from './useFastDocViewTableCommands'
import type { FastDocViewTypingFunctions } from './useFastDocViewTyping'
import type { FastDocViewUndoFunctions } from './useFastDocViewUndo'
import type { FastDocViewUndrawnRowsFunctions } from './useFastDocViewUndrawnRows'
import type { FastDocViewVirtualSelectionFunctions } from './useFastDocViewVirtualSelection'
import type { FastDocViewWordDeletesFunctions } from './useFastDocViewWordDeletes'

/**
 * What the editor's parts take of it and of each other (useFastDocViewEditor.ts makes them and hands each what it names): by the names they have where they are made, where they are described
 * too. What a part gives stands with that part, here what the editor itself does. A variable is given as a function that reads it now.
 */
export interface EditorFunctions extends FastDocViewCaretFormatFunctions, FastDocViewCaretLandingFunctions, FastDocViewCaretOffMarkupFunctions, FastDocViewCaretStepsFunctions,
  FastDocViewClosingKeysFunctions, FastDocViewComposedWordFunctions, FastDocViewCompositionFunctions, FastDocViewCopyAndCutFunctions,
  FastDocViewDeletesFunctions, FastDocViewDraggingFunctions, FastDocViewEditsInPageFunctions, FastDocViewFormatEditsFunctions, FastDocViewFoundSelectionFunctions,
  FastDocViewInputQueueFunctions, FastDocViewInputReplayFunctions, FastDocViewKeptCaretFunctions, FastDocViewLeftCaretsFunctions, FastDocViewLineMovesFunctions,
  FastDocViewListsFunctions, FastDocViewMovesInTurnFunctions, FastDocViewPlacesInFileFunctions, FastDocViewPlacesThroughEditsFunctions,
  FastDocViewRedrawWatchFunctions, FastDocViewRefusedKeysFunctions, FastDocViewSelectionBackFunctions, FastDocViewSelectionReadFunctions,
  FastDocViewStartBlockFunctions, FastDocViewTableCommandsFunctions, FastDocViewTypingFunctions, FastDocViewUndoFunctions, FastDocViewUndrawnRowsFunctions,
  FastDocViewVirtualSelectionFunctions, FastDocViewWordDeletesFunctions {
  session: FastDocViewEditingSession
  fastDocument: EditorDocument
  hostWindow: HostWindow
  nextFrame: () => Promise<unknown>
  kindAt: (index: number) => string | undefined
  count: () => number
  blockElement: (index: number) => HTMLElement | null
  isBlockHeld: (index: number) => boolean
  editHere: (action: FastDocViewEditAction, drawn?: { text?: string; origin?: unknown; takeBack?: TakeBack }, given?: { isToldLost?: boolean; beforeEdit?: FastDocViewBeforeEdit; format?: DrawnFormat; ownTyping?: boolean; isInRow?: boolean; moves?: number; joinedAt?: Place; opens?: number; isChanged?: () => boolean }) => Promise<FastDocViewEditResult>
  waiting: Set<WaitingRange>
  caretState: CaretState
  opensNow: () => number
  opensOf: (selected: VirtualSelection | null) => number
  rangeOf: (snapshot: VirtualSelection | null) => Promise<[Place, Place] | null>
  commandRangeOf: (places: [Place, Place] | null) => [Place, Place] | null
  options: EditorOptions
  host: Ref<HTMLElement | null>
  elementShowing: (place: Place) => HTMLElement | null
  selectionPlaces: (keepsDrawing?: boolean) => [Place, Place] | null
  caretPlace: ShallowRef<Place | null, Place | null>
  selectionMade: ShallowRef<[Place, Place] | null, [Place, Place] | null>
  commandRange: (places: [Place, Place]) => [Place, Place]
  isWholeDocument: (selected: VirtualSelection) => boolean
  cells: { isOverCells: Ref<boolean, boolean>; isOver: () => boolean; isOneCell: () => boolean; putBack: (isCell: boolean) => void; keepEnds: () => boolean; step: (move: CellMove, forward: boolean, x: number | null) => CellStep; textEdge: (end: boolean) => DrawnPosition | null; allStep: () => [DrawnPosition, DrawnPosition] | null; draw: () => void; rowsDrawn: () => number; }
  windowPresses: () => number
  placeOf: (node: Node, offset: number, keepsDrawing?: boolean) => Place | null
  isOverCells: Ref<boolean, boolean>
  opensOfRow: (block: number) => number
  endOfDrawn: (block: number, root: Element) => Place
  isSelectedBackward: () => boolean
  isOfThisFile: (target: CapturedSelection) => boolean
  opensOfPlaces: (places: readonly Edge[]) => number
  continuingTyping: (start: Place, text: string) => TypedTextFields
  typedInModel: (end: Place, text: string) => void
  canUndo: Ref<boolean | null, boolean | null>
  canRedo: Ref<boolean | null, boolean | null>
  undoUnknown: () => void
  viaModel: { keysViaModel: number; refusedBecause: string }
  caretAway: () => void
  isKeptOutOfWindow: (element: Element, offset?: number) => boolean
  caretOutOfWindow: () => Place | null
  rangeNow: () => Range | null
  sentEdits: Set<SentEdit>
  seenRange: () => Range | null
  textRange: ShallowRef<[Place, Place] | null, [Place, Place] | null>
  making: () => SentEdit | null
  isKeyRepeat: () => boolean
  movingInputs: Set<{ moves: number; }>
  framesReleased: () => Promise<void>
  isDrawingStopped: () => boolean
  leaveCaretUndrawn: (place: Place) => void
}
