import type { FastDocViewEditingSession, FastDocViewBeforeEdit } from './fastDocViewEditing'
import type { EditorDocument, WaitingRange, TakeBack, DrawnFormat } from './fastDocViewEditorParts'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import type { Place } from './fastDocViewCaretState'
import type { FastDocViewEditAction, FastDocViewEditResult } from '@/webview-host/notebooksApi'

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
}
