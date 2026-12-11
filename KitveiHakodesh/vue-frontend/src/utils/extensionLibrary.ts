/**
 * Books from an extra library (a database added in Settings > Library) get ids in their
 * library's own band: slot * 50,000,000 + local id (Core: SeforimDbLibraryId.SmallIdBand).
 * The primary library (slot 0) keeps its ids below the band.
 */
export const EXTENSION_LIBRARY_ID_BAND = 50_000_000

/** Excel green: the catalog's "add library" button, and the first library's badge. */
export const EXTENSION_LIBRARY_COLOR = '#107C41'

/**
 * One badge colour per extra library, by its slot (slot 1 = first colour), so books of two
 * libraries are told apart at a glance. Microsoft 365 app colours, like the rest of the app's icons.
 * More libraries than colours wrap around.
 */
export const EXTENSION_LIBRARY_COLORS = [
  EXTENSION_LIBRARY_COLOR, // Excel green
  '#2F7DE1', // Word blue
  '#C239B3', // magenta
  '#E07B24', // orange
  '#038387', // teal
  '#7719AA', // OneNote purple
  '#C50F1F', // red
  '#8B6914', // gold-brown
] as const

/** Whether a book (or category) id belongs to an extra library. */
export function isExtensionLibraryId(id: number | null | undefined): boolean {
  return typeof id === 'number' && id >= EXTENSION_LIBRARY_ID_BAND
}

/** The extra library's slot of an id (0 = the main library). */
export function extensionLibrarySlot(id: number): number {
  return Math.floor(id / EXTENSION_LIBRARY_ID_BAND)
}

/** Index into EXTENSION_LIBRARY_COLORS of a library slot (slot >= 1). */
export function extensionLibraryColorIndex(slot: number): number {
  return (Math.max(1, slot) - 1) % EXTENSION_LIBRARY_COLORS.length
}

/** The badge colour of an extra library, by its slot. */
export function extensionLibraryColor(slot: number): string {
  return EXTENSION_LIBRARY_COLORS[extensionLibraryColorIndex(slot)]!
}
