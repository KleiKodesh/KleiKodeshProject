import type { FastDocViewNoteEdit, FastDocViewPastedParagraph, FastDocViewRunFormat } from '@/webview-host/notebooksApi'

/** A place in a note: its paragraph (from 0) and the offset in that paragraph's text. */
export interface NotePlace { paragraph: number; offset: number }

/** Between two paragraphs while two texts are compared (never in a paragraph's own text). */
const MARK = '\r'
type NoteReplace = Extract<FastDocViewNoteEdit, { action: 'replace' }>
/** Where the text a replace puts in ends. */
export function changeCaret({ block, offset, lines }: Pick<NoteReplace, 'block' | 'offset' | 'lines'>): NotePlace {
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
  const shorter = Math.min(old.length, now.length)
  let start = 0
  while (start < shorter && old[start] === now[start]) start++
  let end = 0
  while (end < shorter - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end++
  // a pair is never cut
  if (start > 0 && (isLowSurrogate(old.charCodeAt(start)) || isLowSurrogate(now.charCodeAt(start)))) start--
  if (end > 0 && isLowSurrogate(old.charCodeAt(old.length - end))) end--
  const from = placeIn(old, start), to = placeIn(old, old.length - end)
  return { action: 'replace', block: from.paragraph, offset: from.offset, endBlock: to.paragraph, endOffset: to.offset, lines: now.slice(start, now.length - end).split(MARK) }
}

function placeIn(text: string, at: number): NotePlace {
  const before = text.slice(0, at).split(MARK)
  return { paragraph: before.length - 1, offset: before[before.length - 1]!.length }
}

/** A paste over [start, end): its lines, then each run's own formatting, as one step; `caret`: where it ends. */
export function notePasteEdits(start: NotePlace, end: NotePlace, lines: readonly string[], paragraphs?: readonly FastDocViewPastedParagraph[]): { edits: FastDocViewNoteEdit[]; caret: NotePlace } {
  const edits: FastDocViewNoteEdit[] = [{ action: 'replace', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, lines: [...lines] }]
  paragraphs?.forEach((paragraph, index) => {
    let at = index === 0 ? start.offset : 0
    for (const { text, ...look } of paragraph.runs) {
      const format = Object.fromEntries(Object.entries(look).filter(([, value]) => value !== undefined)) as FastDocViewRunFormat & { clearFormat?: boolean }
      if (text.length > 0 && Object.keys(format).length > 0)
        edits.push({ action: 'format', block: start.paragraph + index, offset: at, endBlock: start.paragraph + index, endOffset: at + text.length, ...format })
      at += text.length
    }
  })
  return { edits, caret: changeCaret(edits[0] as NoteReplace) }
}
