import { describe, it, expect } from 'vitest'
import { reanchorNotesByQuote } from './noteReanchor'
import { applyUserNoteMarkers } from './useBookViewLineRenderer'
import type { Note } from './useBookViewNotes'

function note(startOffset: number, endOffset: number, quote: string): Note {
  return { id: 1, bookId: 1, lineId: 1, startOffset, endOffset, note: 'n', quote, createdAt: 0, updatedAt: 0 }
}

describe('reanchorNotesByQuote', () => {
  it('keeps a note whose offsets still hold its quote', () => {
    const notes = [note(7, 11, 'שלום')]
    expect(reanchorNotesByQuote('אמר לו שלום עליך', notes)).toBe(notes)
  })
  it('moves a note to its quote after text was added before it', () => {
    const [moved] = reanchorNotesByQuote('ויאמר אליו <b>הוא</b> שָׁלוֹם עליך', [note(6, 10, 'שלום')])
    expect([moved!.startOffset, moved!.endOffset]).toEqual([15, 19])
  })
  it('picks the occurrence nearest the stored place', () => {
    const [moved] = reanchorNotesByQuote('אב גד אב גד אב', [note(10, 12, 'אב')].map((n) => ({ ...n, startOffset: 11, endOffset: 13 })))
    expect(moved!.startOffset).toBe(12)
  })
  it('leaves a note whose quote is gone, or that has none', () => {
    const notes = [note(0, 3, 'אין'), note(0, 2, '')]
    expect(reanchorNotesByQuote('טקסט אחר', notes)).toBe(notes)
  })
  it('uses only the first line of a multi-line quote', () => {
    const [moved] = reanchorNotesByQuote('xx סוף שורה', [note(0, 3, 'סוף שורה\nהשורה הבאה')])
    expect(moved!.startOffset).toBe(3)
  })
  it('draws the marker at the re-anchored end', () => {
    expect(applyUserNoteMarkers('חדש שלום עליך', [note(0, 4, 'שלום')])).toContain('שלום<sup')
  })
})

describe('reanchorNotesByQuote - whitespace and entities', () => {
  it('keeps a note on a double space whose quote has one', () => {
    const notes = [note(0, 8, 'על הארץ')]
    expect(reanchorNotesByQuote('על  הארץ ועל הארץ', notes)).toBe(notes)
  })
  it('keeps a note on an entity', () => {
    const notes = [note(0, 4, 'א ב')]
    expect(reanchorNotesByQuote('א&nbsp;ב x א ב', notes.map((n) => ({ ...n, endOffset: 3 })))[0]!.startOffset).toBe(0)
  })
})

describe('reanchorNotesByQuote - notes with no stored place (Otzaria)', () => {
  it('places a 0..0 note on its words', () => {
    const [placed] = reanchorNotesByQuote('אמר לו שלום עליך', [note(0, 0, 'שלום')])
    expect([placed!.startOffset, placed!.endOffset]).toEqual([7, 11])
  })
  it('places a 0..0 note at the line start when its words begin the line', () => {
    const [placed] = reanchorNotesByQuote('שלום עליך', [note(0, 0, 'שלום')])
    expect([placed!.startOffset, placed!.endOffset]).toEqual([0, 4])
  })
  it('puts a 0..0 note whose words are not found on the whole line', () => {
    const [placed] = reanchorNotesByQuote('<b>אב</b> גד', [note(0, 0, 'אין כזה')])
    expect([placed!.startOffset, placed!.endOffset]).toEqual([0, 5])
  })
  it('draws the marker of a 0..0 note', () => {
    expect(applyUserNoteMarkers('אב גד', [note(0, 0, '')])).toContain('גד<sup')
  })
})
