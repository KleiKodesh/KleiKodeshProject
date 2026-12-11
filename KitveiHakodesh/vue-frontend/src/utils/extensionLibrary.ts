/**
 * Books from an extra library (a database added in Settings > Library) get ids in their
 * library's own band: slot * 50,000,000 + local id (Core: SeforimDbLibraryId.SmallIdBand).
 * The primary library (slot 0) keeps its ids below the band.
 */
export const EXTENSION_LIBRARY_ID_BAND = 50_000_000

/** Excel green: the database badge on an extra-library book. */
export const EXTENSION_LIBRARY_COLOR = '#107C41'

/** Whether a book (or category) id belongs to an extra library. */
export function isExtensionLibraryId(id: number | null | undefined): boolean {
  return typeof id === 'number' && id >= EXTENSION_LIBRARY_ID_BAND
}
