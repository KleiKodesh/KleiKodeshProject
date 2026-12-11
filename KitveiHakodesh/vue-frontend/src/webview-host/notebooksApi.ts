/**
 * Notebooks: the book's notebook file, and editing an open .docx through FastDocView (Core
 * FastDocViewOpenDocuments.Editing + NotebookFiles; one Dispatcher case per op).
 */
import { serviceCall } from './serviceClient'
import type { FastDocViewSummary } from './fastDocViewApi'

export interface NotebookFile {
  path: string
  exists: boolean
}

/** The document after an edit: lay it out again from `blockCount`; the caret goes in `caretBlock` (-1: nothing changed). */
export interface FastDocViewEditResult {
  blockCount: number
  caretBlock: number
  hasEdits: boolean
  canUndo: boolean
  canRedo: boolean
  /** `start`: unsaved edits of an earlier session were recovered. */
  recovered: boolean
}

export type FastDocViewEditAction =
  | { action: 'start' | 'undo' | 'redo' | 'flush' }
  /** continuesUndoStep: the typing goes on, one undo step takes this edit back with the ones before it */
  | { action: 'text'; block: number; offset: number; length: number; text: string; continuesUndoStep?: boolean }
  | { action: 'split'; block: number; offset: number }
  | { action: 'join'; block: number }
  /** paste / typing over a selection: [block offset, endBlock endOffset) becomes `lines`, one paragraph each, one undo step */
  | { action: 'replace'; block: number; offset: number; endBlock: number; endOffset: number; lines: string[] }

/** The book's notebook under `folder` (the catalog's folders, the book's title); `create` makes it (folders + empty notebook). */
export async function notebookFile(folder: string, categoryPath: string[], title: string, create: boolean): Promise<NotebookFile> {
  return (await serviceCall<NotebookFile>('notebookFile', { folder, categoryPath, title, create }))!
}

export async function fastDocViewEdit(documentId: string, edit: FastDocViewEditAction): Promise<FastDocViewEditResult> {
  return (await serviceCall<FastDocViewEditResult>('fastDocViewEdit', { documentId, block: 0, offset: 0, length: 0, ...edit }))!
}

/** The paragraph's text as edit offsets count it (its runs' texts; a tab '\t', a line break '\n'). */
export async function fastDocViewParagraphText(documentId: string, block: number): Promise<string> {
  return (await serviceCall<string>('fastDocViewParagraphText', { documentId, block })) ?? ''
}

/** Writes the edits into the file; the reply is the saved file opened again (a new document id). */
export async function fastDocViewSaveEdits(documentId: string): Promise<FastDocViewSummary> {
  return (await serviceCall<FastDocViewSummary>('fastDocViewSaveEdits', { documentId }))!
}
