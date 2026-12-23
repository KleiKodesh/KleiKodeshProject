/**
 * Places in a document being edited, and which text their offset counts: the drawing's or the file's. The two differ where a link holds
 * a field's code (notebookNestedPlaces).
 */
import type { DrawnText } from '@/features/notebooks/notebookDomText'

/** Not exported: no other file can write a FilePlace by hand, so none is stamped on an offset without {@link filePlace}. */
declare const countsFile: unique symbol

/**
 * A place in the drawing. `fields`: its fieldPartsBefore (a page number counts no text in the drawing, its saved result does in the file).
 * `drawn`: an end of a selection, the drawing its offset was read from: its row may be out of the page by the time the
 * selection is used (VS Code turns a view position into the model's when the cursor is set and edits by that, oneCursor.ts Cursor._setState ->
 * convertViewPositionToModelPosition; here the file's text is the service's, so what the conversion needs is kept instead).
 */
export interface ShownPlace { block: number; offset: number; isInFile: false; fields?: number; drawn?: DrawnText; nested?: undefined; isDocumentEdge?: undefined }
/**
 * A place in the file's text. `nested`: how many of the links and fields without a length in that text at `offset` are before the place
 * (notebookNestedPlaces); not told: none is there, or the first.
 * `isDocumentEdge`: the document's own start or end: all that stands there goes with a deletion, what the offsets do not count too.
 */
export interface FilePlace { block: number; offset: number; isInFile: true; readonly [countsFile]: true; nested?: number; isDocumentEdge?: true; fields?: undefined; drawn?: undefined }
/** A caret or a selection's end: whichever made it says which text its offset counts, so that a file's offset is never converted as a drawing's again. */
export type Place = ShownPlace | FilePlace
/** As `nested`: past all that stand there, how many is not known (their row is not drawn, or not of this text yet); told to the service as such. */
export const PAST_ALL = Infinity

/** The place `offset` characters into the file's text of `block`: that text's own offset, never one read from the drawing (the editor's placeInKnown converts those). */
export const filePlace = (block: number, offset: number, nested?: number): FilePlace =>
  ({ block, offset, isInFile: true, ...(nested === undefined ? {} : { nested }) }) as FilePlace
/** A place whose offset counts the same text as `like`'s. */
export const placeLike = (like: Place, block: number, offset: number, nested?: number): Place =>
  like.isInFile ? filePlace(block, offset, nested) : { block, offset, isInFile: false }
