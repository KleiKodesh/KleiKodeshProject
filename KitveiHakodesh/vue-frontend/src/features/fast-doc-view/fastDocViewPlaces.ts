/** Places in the text (Place, fastDocViewCaretState.ts): what is asked of them alone, without the document. */
import type { Place } from './fastDocViewCaretState'
import { drawnTextBeside } from '@/features/notebooks/notebookDomText'
import { type FastDocViewEditPlaces, type FastDocViewEditResult, FAST_DOC_VIEW_DOCUMENT_EDGE } from '@/webview-host/notebooksApi'
import { ALL_PLACES, type ModelComposition, type WaitingRange } from './fastDocViewEditorParts'

/** A block whose text is typed in: a paragraph, or a table (its cells' paragraphs, notebookDomText). */
export const isTextKind = (kind: string | undefined) => kind === 'paragraph' || kind === 'table'

/** A selection moved with the text: one cell selected as a cell is that still. */
export const withCell = ([start, end]: readonly [Place, Place], was: readonly [Place, Place]): [Place, Place] => was.some(({ isCell }) => isCell) ? [{ ...start, isCell: true }, end] : [start, end]
/** `place` still counts by the drawing it was read from (`drawn`): no other view changed its paragraph since (`shown` is moved then). */
export const isDrawnNow = ({ drawn, shown }: Place) => !drawn || shown === undefined || drawnTextBeside(drawn, shown) === shown
/** What is selected from `start` to `end`, as the text at its ends shows it (undefined: not read from the drawing). */
export const shownBetween = (start: Place, end: Place) => start.block === end.block ? start.shown?.slice(start.offset, end.offset)
  : [start.shown?.slice(start.offset), end.shown?.slice(0, end.offset)].join('\n')

/** The counts of a range's ends as an edit or a copy tells them (FastDocViewEditPlaces). */
export function sidesOfRange(start: Place, end: Place): FastDocViewEditPlaces {
  const isAtOne = start.block === end.block && start.offset === end.offset
  const from = start.places ?? (isAtOne && end.places !== undefined ? 0 : undefined)
  return { ...(from !== undefined && { placesBefore: from }), ...(end.places !== undefined && { endPlacesBefore: end.places }) }
}
/** The same of a caret. */
export const sideOf = ({ places }: Place): { placesBefore?: number } => places === undefined ? {} : { placesBefore: places }

/** Where an edit over cells of a table left the caret: only the service knows which of them took the text (LibreOffice wrtsh1.cxx SwWrtShell::Insert, NormalizePam). */
export const caretOverCells = (made: FastDocViewEditResult | null): Place | null => made?.isOfCells && made.caretBlock >= 0 ? { block: made.caretBlock, offset: made.caretOffset ?? 0, inModel: true } : null

/** A place in a "replace": the document's own edge is told as such (its offset does not tell what stands there without a length, a contents link). */
export const replacedOffset = (place: Place) => place.isDocumentEdge ? FAST_DOC_VIEW_DOCUMENT_EDGE : place.offset
/** `place` alone (which text it counts, and that the selection it starts is a cell), not how it was come by. */
export const placeOnly = ({ block, offset, places, within, fields, inModel, isCell, opens }: Place): Place =>
  ({ block, offset, fields, ...(opens !== undefined && { opens }), ...(places !== undefined && { places }), ...(within !== undefined && { within }), ...(inModel && { inModel }), ...(isCell && { isCell }) })

/** What `read` tells of the paragraph `place` is in: read again when another view's Enter or join gave that paragraph another number meanwhile. */
export async function whereItIs<T>(place: Place, read: (block: number) => Promise<T>): Promise<T> {
  for (;;) {
    const block = place.block
    try {
      const told = await read(block)
      if (place.block === block) return told
    } catch (error) {
      if (place.block === block) throw error
    }
  }
}

/** The two sides of a page number (no text in the drawing) are two places, when both are known. */
export const samePlace = (a: Place, b: Place) => a.block === b.block && a.offset === b.offset && a.within === b.within
  && ((a.places ?? 0) === (b.places ?? 0) || a.places === ALL_PLACES || b.places === ALL_PLACES) && (a.fields === undefined || b.fields === undefined || a.fields === b.fields)
export const isWord = (waited: WaitingRange): waited is ModelComposition => 'behind' in waited
/** A save has put a part of the word in the file: `places` is where. */
export const isSavedWord = (waited: WaitingRange): waited is ModelComposition & { places: [Place, Place]; saved: string } => isWord(waited) && waited.saved !== undefined && !!waited.places
export const isLostRange = ({ places, selected }: WaitingRange) =>
  [...places ?? [], ...(selected ? [selected.start, selected.end] : [])].some((edge) => typeof edge !== 'string' && edge.isLost)
export const sameRange = (a: readonly [Place, Place], b: readonly [Place, Place]) => samePlace(a[0], b[0]) && samePlace(a[1], b[1])
export const isEmptiedAt = (place: Place) => !!place.isEmptied && !place.isLost
/** An emptied selection's place, for the next key: a caret like any other. */
export const caretOf = (place: Place): Place => ({ ...placeOnly(place), inModel: true })
/** (selected backward: its caret is its start) */
export const inOrder = (from: Place, caret: Place): [Place, Place] => isBefore(caret, from) ? [caret, from] : [from, caret]
export const isBefore = (a: Place, b: Place) => !a.isLost && !b.isLost && (a.block < b.block || (a.block === b.block && (a.offset < b.offset || (a.offset === b.offset && (a.places ?? 0) < (b.places ?? 0)))))
