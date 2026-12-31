/**
 * @vitest-environment jsdom
 */
import { describe, it, expect } from 'vitest'
import { appendUnmarkedNotesMarker, inlineNoteBody, lineNotesSig, markerForNote, notesForMarker, stripInlineNoteBodies } from './lineNotes'
import { applyUserNoteMarkers } from './useBookViewLineRenderer'
import { readAloudTextOfLine } from '@/composables/readAloud/readAloudSkip'
import type { Note } from './useBookViewNotes'
import type { LineNote } from '@/webview-host/queries.types'

const note = (noteIndex: number, hasMarker: boolean, body = `body${noteIndex}`): LineNote => ({
  lineId: 1,
  noteIndex,
  charPos: hasMarker ? 2 : -1,
  hasMarker,
  body,
})

function row(html: string): HTMLElement {
  const element = document.createElement('div')
  element.innerHTML = html
  return element
}

describe('lineNotes', () => {
  it('maps the k-th footnote marker to the k-th note with a marker', () => {
    const line = row('ab<sup class="footnote-marker">1</sup>cd<sup>x</sup>ef<sup class="footnote-marker">2</sup>')
    const notes = [note(0, true), note(1, false), note(2, true)]
    const markers = line.querySelectorAll('sup.footnote-marker')
    expect(notesForMarker(markers[0]!, line, notes).map((n) => n.noteIndex)).toEqual([0])
    expect(notesForMarker(markers[1]!, line, notes).map((n) => n.noteIndex)).toEqual([2])
  })

  it('skips a marker whose body follows inline', () => {
    const line = row('a<sup class="footnote-marker">1</sup> <i class="footnote">inline</i>b<sup class="footnote-marker">2</sup>')
    const markers = line.querySelectorAll('sup.footnote-marker')
    expect(notesForMarker(markers[0]!, line, [note(0, true)])).toEqual([])
    expect(notesForMarker(markers[1]!, line, [note(0, true)]).map((n) => n.noteIndex)).toEqual([0])
  })

  it('gives the text stored after its marker, also when a tag split it', () => {
    const line = row('a<sup class="footnote-marker">1</sup><i class="footnote">one <b>b</b></i>c<mark><sup class="footnote-marker">2</sup><i class="footnote">t</i></mark><i class="footnote">wo</i>d<sup class="footnote-marker">3</sup>')
    const markers = [...line.querySelectorAll('sup.footnote-marker')]
    expect(markers.map((marker) => inlineNoteBody(marker, line))).toEqual(['one <b>b</b>', 'two', null])
  })

  it('a copy leaves out the hidden note texts only', () => {
    const marker = '<sup class="footnote-marker">1</sup>'
    expect(stripInlineNoteBodies(`<div class="line">a${marker}<i class="footnote">n <i>x</i></i>b</div>`)).toBe(`<div class="line">a${marker}b</div>`)
    const shown = `a${marker}<i class="footnote"><mark class="search-match">n</mark></i>b`
    expect(stripInlineNoteBodies(shown)).toBe(shown)
    const other = `<div class="line">a${marker}</div><div class="line"><i class="footnote">n</i></div>`
    expect(stripInlineNoteBodies(other)).toBe(other)
  })

  it('puts a user note that ends on the marker before the hidden text, and reads past it aloud', () => {
    const html = 'ab<sup class="footnote-marker">1</sup><i class="footnote">note</i>cd'
    const userNote = { id: 5, startOffset: 0, endOffset: 3, note: 'x', quote: '' } as unknown as Note
    expect(applyUserNoteMarkers(html, [userNote])).toMatch(/<\/sup><sup class="user-note-marker"[^>]*><\/sup><i class="footnote">/)
    const { full, spoken } = readAloudTextOfLine(html, null)
    expect([full, spoken]).toEqual(['ab1notecd', 'abcd'])
  })

  it('a marker with no note left shows nothing', () => {
    const line = row('<sup class="footnote-marker">1</sup><sup class="footnote-marker">2</sup>')
    expect(notesForMarker(line.querySelectorAll('sup.footnote-marker')[1]!, line, [note(0, true)])).toEqual([])
  })

  it('appends one empty marker for unmarked notes, after all text', () => {
    const html = 'ab<b>cd</b>'
    expect(appendUnmarkedNotesMarker(html, [note(0, true)])).toBe(html)
    const withMarker = appendUnmarkedNotesMarker(html, [note(0, false), note(1, false)])
    expect(withMarker).toBe(`${html}<sup class="line-note-marker"></sup>`)
    const line = row(withMarker)
    expect(line.textContent).toBe('abcd')
    const notes = [note(0, false), note(1, true), note(2, false)]
    expect(notesForMarker(line.querySelector('sup.line-note-marker')!, line, notes).map((n) => n.noteIndex)).toEqual([0, 2])
  })

  it('signature changes when notes arrive', () => {
    expect(lineNotesSig([])).toBe('')
    expect(lineNotesSig([note(0, true)])).not.toBe('')
  })
  it('finds the marker of a note (inverse of notesForMarker)', () => {
    const line = row('ab<sup class="footnote-marker">1</sup>cd<sup class="footnote-marker">2</sup><sup class="line-note-marker"></sup>')
    const notes = [note(0, true), note(1, false), note(2, true)]
    const markers = line.querySelectorAll('sup.footnote-marker')
    expect(markerForNote(line, notes, 0)).toBe(markers[0])
    expect(markerForNote(line, notes, 2)).toBe(markers[1])
    expect(markerForNote(line, notes, 1)).toBe(line.querySelector('sup.line-note-marker'))
    expect(markerForNote(line, notes, 7)).toBeNull()
  })
})
