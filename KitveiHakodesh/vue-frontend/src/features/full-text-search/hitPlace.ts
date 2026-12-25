/**
 * Where a hit opens: the marked words' places in its stored line, or the footnote holding them.
 * On this app's index a footnote is a hit of its own (its id says so, noteIds.ts) and any other hit's marks
 * count in its line. Otzaria's index reads the line and its footnotes as one text, so the service places them.
 */
import { ftsHitPlace } from '@/webview-host/seforimApi'
import { logged } from '@/utils/errorLog'
import { snippetMarkRanges, type FullTextSearchResult } from './fullTextSearchTypes'
import { noteIndexOf } from './noteIds'

export interface HitPlace {
  /** The footnote (its noteIndex) holding a marked word; null = none. */
  noteIndex: number | null
  /** The marked words in the line's raw text, as (start, length) pairs; undefined = none there. */
  marks: number[] | undefined
}

export async function hitPlaceOf(hit: FullTextSearchResult): Promise<HitPlace> {
  const noteIndex = noteIndexOf(hit.lineId)
  // A footnote hit's offsets count in the note, not the line it opens.
  if (noteIndex != null || !hit.snippetMarks?.length) return { noteIndex, marks: undefined }
  const place = await ftsHitPlace(hit.lineId, Array.from(hit.snippetMarks))
    .catch(logged('hitPlace: ftsHitPlace', { noteIndex: -1, marks: [] as number[] }))
  return { noteIndex: place.noteIndex >= 0 ? place.noteIndex : null, marks: snippetMarkRanges(place.marks) }
}
