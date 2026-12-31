import { THING } from '@/features/notebooks/notebookDomText'
import type { FastDocViewEditPlaces, FastDocViewNoteEdit, FastDocViewPastedParagraph, FastDocViewRunFormat, FastDocViewSetsApart } from '@/webview-host/notebooksApi'

/**
 * A place in a note: its paragraph (from 0) and the offset in that paragraph's text. `places`: how many of the things standing there that have no letter (a picture,
 * a symbol) are before it; not told: none. `within`: between the letters one of them shows, nothing is typed there (notebookDomText.ts placesBefore).
 */
export interface NotePlace { paragraph: number; offset: number; places?: number; within?: number }
/** `places` of a place behind all that stands there. */
export const ALL_PLACES = 0x7fffffff
export const samePlace = (a: NotePlace, b: NotePlace) => a.paragraph === b.paragraph && a.offset === b.offset && a.within === b.within
  && ((a.places ?? 0) === (b.places ?? 0) || a.places === ALL_PLACES || b.places === ALL_PLACES)
/** The counts of a range's ends as an edit tells them. */
export function sidesOfRange(start: NotePlace, end: NotePlace): FastDocViewEditPlaces {
  const from = start.places ?? (end.places !== undefined && start.paragraph === end.paragraph && start.offset === end.offset ? 0 : undefined)
  return { ...(from !== undefined && { placesBefore: from }), ...(end.places !== undefined && { endPlacesBefore: end.places }) }
}

/** A note's text read with a letter for each thing without one (THING), so that what was typed among them is told on its side: as the file has it. */
export const withoutThings = (text: string) => text.split(THING).join('')

/** Between two paragraphs while two texts are compared (never in a paragraph's own text). */
const MARK = '\r'
type NoteReplace = Extract<FastDocViewNoteEdit, { action: 'replace' }>
/** Where the text a replace puts in ends. */
export function changeCaret({ block, offset, lines, placesBefore }: Pick<NoteReplace, 'block' | 'offset' | 'lines' | 'placesBefore'>): NotePlace {
  if (lines.length === 1 && !lines[0]) return { paragraph: block, offset, ...(placesBefore && { places: placesBefore }) }
  return { paragraph: block + lines.length - 1, offset: (lines.length === 1 ? offset : 0) + (lines[lines.length - 1] ?? '').length }
}
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/**
 * What typing changed between two texts of a note, as one edit of the smallest range (VS Code's textChange of an edit: the
 * common start and end are left alone, so their formatting is never touched); null when nothing changed.
 */
export function noteTextChange(before: readonly string[], after: readonly string[]): NoteReplace | null {
  const old = before.join(MARK), now = after.join(MARK)
  if (old === now) return null
  const { start, end } = keptBeside(old, now), from = placeIn(old, start), to = placeIn(old, old.length - end)
  return { action: 'replace', block: from.paragraph, offset: from.offset, endBlock: to.paragraph, endOffset: to.offset, ...sidesOfRange(from, to), lines: withoutThings(now.slice(start, now.length - end)).split(MARK) }
}
/** Where what changed between two texts of a note ends in the second: behind what it brought back, a picture too; null when nothing changed. */
export function placeAfterChange(before: readonly string[], after: readonly string[]): NotePlace | null {
  const old = before.join(MARK), now = after.join(MARK)
  return old === now ? null : placeIn(now, now.length - keptBeside(old, now).end)
}
/** How much two different texts have in common at their start and at their end. */
function keptBeside(old: string, now: string): { start: number; end: number } {
  const shorter = Math.min(old.length, now.length)
  let start = 0
  while (start < shorter && old[start] === now[start]) start++
  let end = 0
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++
  // a pair is never cut
  if (start > 0 && (isLowSurrogate(old.charCodeAt(start)) || isLowSurrogate(now.charCodeAt(start)))) start--
  if (end > 0 && isLowSurrogate(old.charCodeAt(old.length - end))) end--
  return { start, end }
}

function placeIn(text: string, at: number): NotePlace {
  const before = text.slice(0, at).split(MARK), own = before[before.length - 1]!
  let places = 0
  while (own[own.length - 1 - places] === THING) places++
  return { paragraph: before.length - 1, offset: withoutThings(own).length, ...((places > 0 || text[at] === THING) && { places }) }
}

/** A paste over [start, end): its lines, then each run's own formatting, as one step; `caret`: where it ends. */
export function notePasteEdits(start: NotePlace, end: NotePlace, lines: readonly string[], paragraphs?: readonly FastDocViewPastedParagraph[]): { edits: FastDocViewNoteEdit[]; caret: NotePlace } {
  const edits: FastDocViewNoteEdit[] = [{ action: 'replace', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, ...sidesOfRange(start, end), lines: [...lines] }]
  paragraphs?.forEach((paragraph, index) => {
    let at = index === 0 ? start.offset : 0
    for (const { text, ...look } of paragraph.runs) {
      const format = Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined)) as FastDocViewRunFormat & FastDocViewSetsApart & { clearFormat?: boolean }
      if (text.length > 0 && Object.keys(format).length > 0)
        edits.push({ action: 'format', block: start.paragraph + index, offset: at, endBlock: start.paragraph + index, endOffset: at + text.length, ...format })
      at += text.length
    }
  })
  return { edits, caret: changeCaret(edits[0] as NoteReplace) }
}
