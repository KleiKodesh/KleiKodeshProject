/**
 * Quote fallback for user notes: a note is stored by line id + offsets, which break when the
 * line's text changes (a library update, a fixed typo). Each note also keeps its quote - the
 * selected text, nikud removed. At render time, when the text at the stored offsets is not the
 * quote, the quote is looked for in the line and the note is drawn at the occurrence nearest its
 * old place. Not found: the note stays where it was stored (never moved on a guess).
 *
 * Render-time only: the database is not changed, so a wrong re-anchor cannot become permanent.
 * Known gap: the notes list still scrolls to the stored offsets (scrollToNoteRange), so for a
 * re-anchored note it lands on the line, at the old span.
 */
import type { Note } from './useBookViewNotes'
import { isDiacriticChar } from './useBookViewLineRenderer'

/** Stands for an HTML entity: one offset position (as the annotation walkers count it). */
const ENTITY_PLACEHOLDER = '￼'

/** The line's text in the annotation offset space: tags skipped, an entity is one position,
 *  diacritics skipped - the same walk as applyUserHighlights / applyUserNoteMarkers. */
export function annotationOffsetText(content: string): string {
  const out: string[] = []
  let inTag = false
  let i = 0
  while (i < content.length) {
    const ch = content[i]!
    if (ch === '<') { inTag = true; i++; continue }
    if (ch === '>') { inTag = false; i++; continue }
    if (inTag) { i++; continue }
    if (ch === '&') {
      let entityEnd = -1
      for (let j = i + 1; j < content.length && j <= i + 12; j++) {
        const c = content[j]!
        if (c === ';') { entityEnd = j; break }
        if (c === ' ' || c === '\t' || c === '\n' || c === '<') break
      }
      if (entityEnd !== -1) { out.push(ENTITY_PLACEHOLDER); i = entityEnd + 1; continue }
    }
    if (!isDiacriticChar(ch)) out.push(ch)
    i++
  }
  return out.join('')
}

/** The quote's part on the note's own (first) line: a selection over several lines is saved
 *  as one quote, but the note's offsets cover its first line only. */
function quoteOnFirstLine(quote: string): string {
  return (quote.split(/\r?\n/)[0] ?? '').trim()
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ')
}

/** Notes with offsets fixed by their quote where the stored offsets no longer hold it.
 *  A note with no stored place (offsets 0..0 - a note read from Otzaria's notes file, which
 *  keeps no offsets of ours) goes on its quote, and on its whole line when the quote is not
 *  found there. */
export function reanchorNotesByQuote(content: string, notes: Note[]): Note[] {
  let text: string | null = null
  let changed: Note[] | null = null
  const place = (index: number, startOffset: number, endOffset: number) => {
    changed ??= notes.slice()
    changed[index] = { ...notes[index]!, startOffset, endOffset }
  }
  notes.forEach((note, index) => {
    const unplaced = note.startOffset === 0 && note.endOffset === 0
    const quote = quoteOnFirstLine(note.quote ?? '')
    if (!quote && !unplaced) return
    text ??= annotationOffsetText(content)
    if (!quote) { place(index, 0, text.length); return }
    if (!unplaced) {
      const stored = text.slice(note.startOffset, note.endOffset)
      // The quote is rendered text: whitespace runs come out as one space.
      if (collapseSpaces(stored).trim() === collapseSpaces(quote)) return
      if (text.slice(note.startOffset, note.startOffset + quote.length) === quote) return
      // An entity or a whitespace run at the stored place cannot be compared with the quote:
      // the note may be right, so it is never moved on that.
      if (stored.includes(ENTITY_PLACEHOLDER) || /\s\s|[^\S ]/.test(stored)) return
    }
    let best = -1
    for (let at = text.indexOf(quote); at !== -1; at = text.indexOf(quote, at + 1)) {
      if (best === -1 || Math.abs(at - note.startOffset) < Math.abs(best - note.startOffset)) best = at
    }
    if (best !== -1) place(index, best, best + quote.length)
    else if (unplaced) place(index, 0, text.length)
  })
  return changed ?? notes
}
