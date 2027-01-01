/** A picture read and decoded before the page shows it, so that it takes another's place with no frame between them: the file was read again, and each picture has a new source. */

/** The pictures just read: let go of before they are drawn, the browser may read them anew. */
const held = new Set<HTMLImageElement>()
const HELD_MS = 3000

/** Settles once `source` can be drawn at once; one that cannot be read is no failure here (its box stays empty, as ever). */
export async function pictureReady(source: string): Promise<void> {
  const picture = typeof Image === 'function' ? new Image() : null
  if (typeof picture?.decode !== 'function') return      // (no browser: the unit tests)
  held.add(picture)
  setTimeout(() => held.delete(picture), HELD_MS)
  picture.src = source
  await picture.decode().catch(() => {})
}
