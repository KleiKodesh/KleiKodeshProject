/**
 * Books from an extra library (a database added in Settings > Library) get ids in their
 * library's own band: slot * 50,000,000 + local id (Core: SeforimDbLibraryId.SmallIdBand).
 * The primary library (slot 0) keeps its ids below the band.
 */
export const EXTENSION_LIBRARY_ID_BAND = 50_000_000

/** Side rail green: the catalog's "add library" button, and the first library's badge. */
export const EXTENSION_LIBRARY_COLOR = '#2e7d32'

/**
 * One badge colour per extra library, by its slot (slot 1 = first colour), so books of two
 * libraries are told apart at a glance. Taken from the side rail's own icon colours
 * (documentIcons.ts), skipping the book brown so the badge never blends into the book.
 * More libraries than colours wrap around.
 */
export const EXTENSION_LIBRARY_COLORS = [
  EXTENSION_LIBRARY_COLOR, // calendar green
  '#2F7DE1', // Word blue
  '#7719AA', // notebooks purple
  '#E07B24', // file search orange
  '#038387', // user space teal
  '#5B5FC7', // globe indigo
  '#D35230', // HebrewBooks red-orange
  '#8b6914', // ruler gold-brown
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
