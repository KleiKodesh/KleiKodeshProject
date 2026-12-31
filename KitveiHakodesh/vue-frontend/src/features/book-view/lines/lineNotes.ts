/**
 * Inline notes (footnotes) of a line - Otzaria's `line_note` table (schema 7+).
 *
 * The stored line keeps each note's marker, `<sup class="footnote-marker">1</sup>`, and the
 * note bodies live in line_note. Otzaria matches them in order: the k-th note with
 * `hasMarker` belongs to the k-th footnote marker of the line (a marker directly followed by
 * an inline `<i class="footnote">` body is not a stripped marker). Notes without a marker are
 * placed at the line's end. Otzaria shows the bodies in its notes pane for the line; here a
 * marker previews its note on hover, in the book view's link-preview panel. An inline body is
 * hidden in the line (inlineNoteBodies.css) and previewed the same way.
 *
 * Nothing here touches the line's text: the markers are already in it, and the one marker
 * added for unmarked notes is an EMPTY element (its glyph comes from CSS) appended after the
 * last character, so every offset (search marks, highlights, user notes, links) is unchanged.
 */
import type { LineNote } from '@/webview-host/queries.types'

export const FOOTNOTE_MARKER_SELECTOR = 'sup.footnote-marker'
export const INLINE_NOTE_BODY_SELECTOR = 'i.footnote'
export const UNMARKED_NOTES_MARKER_CLASS = 'line-note-marker'
export const LINE_NOTE_SELECTOR = `${FOOTNOTE_MARKER_SELECTOR}, sup.${UNMARKED_NOTES_MARKER_CLASS}`

/** Render-cache signature of a line's notes. */
export function lineNotesSig(notes: readonly LineNote[]): string {
  return notes.length ? notes.map((note) => `${note.noteIndex}:${note.hasMarker ? 1 : 0}:${note.body.length}`).join(',') : ''
}

/** Appends one empty marker for the line's notes that have no marker in the text. */
export function appendUnmarkedNotesMarker(html: string, notes: LineNote[]): string {
  return notes.some((note) => !note.hasMarker) ? `${html}<sup class="${UNMARKED_NOTES_MARKER_CLASS}"></sup>` : html
}

/**
 * The notes a hovered marker stands for: a footnote marker -> the note with a marker at the
 * same ordinal; the end-of-line marker -> every note without one. `row` is the rendered line.
 */
export function notesForMarker(marker: Element, row: Element, notes: LineNote[]): LineNote[] {
  if (!notes.length) return []
  if (marker.classList.contains(UNMARKED_NOTES_MARKER_CLASS)) return notes.filter((note) => !note.hasMarker)
  const markers = [...row.querySelectorAll(FOOTNOTE_MARKER_SELECTOR)].filter((element) => !isInlineBodyMarker(element, row))
  const ordinal = markers.indexOf(marker)
  if (ordinal < 0) return []
  const note = notes.filter((candidate) => candidate.hasMarker)[ordinal]
  return note ? [note] : []
}

/**
 * The marker that stands for note `noteIndex` of a rendered line - the inverse of
 * notesForMarker, used to pop a note open when a search hit on it opens the book (issue #13):
 * a note with a marker -> the footnote marker at its ordinal; a note without one -> the
 * end-of-line marker. Null when the line has no such note or the marker is not rendered.
 */
export function markerForNote(row: Element, notes: LineNote[], noteIndex: number): Element | null {
  const target = notes.find((note) => note.noteIndex === noteIndex)
  if (!target) return null
  if (!target.hasMarker) return row.querySelector(`sup.${UNMARKED_NOTES_MARKER_CLASS}`)
  const ordinal = notes.filter((note) => note.hasMarker).indexOf(target)
  const markers = [...row.querySelectorAll(FOOTNOTE_MARKER_SELECTOR)].filter((element) => !isInlineBodyMarker(element, row))
  return markers[ordinal] ?? null
}

/** A marker whose text is stored in the line itself: not one of line_note's markers. */
function isInlineBodyMarker(marker: Element, row: Element): boolean {
  return inlineNoteBody(marker, row) !== null
}

/**
 * The text of a note stored inside the line, `<sup class="footnote-marker">1</sup><i class="footnote">text</i>` (Otzaria's
 * form in libraries without line_note, and in the files its importers convert): every `<i class="footnote">` between the
 * marker and the next one - a highlight's or a search mark's tag may have split it. Null when the marker has none.
 */
export function inlineNoteBody(marker: Element, row: Element): string | null {
  const parts = [...row.querySelectorAll(`${FOOTNOTE_MARKER_SELECTOR}, ${INLINE_NOTE_BODY_SELECTOR}`)]
  let html = ''
  for (let i = parts.indexOf(marker) + 1; i > 0 && i < parts.length && !parts[i]!.matches(FOOTNOTE_MARKER_SELECTOR); i++) {
    html += parts[i]!.innerHTML
  }
  return html.trim() ? html : null
}

/** The marker a note text stored in the line belongs to: the last one before it in its line. Null: the text is shown. */
export function markerBeforeBody(body: Element, line: ParentNode): Element | null {
  let marker: Element | null = null
  for (const element of line.querySelectorAll(`${FOOTNOTE_MARKER_SELECTOR}, ${INLINE_NOTE_BODY_SELECTOR}`)) {
    if (element === body) return marker
    if (element.matches(FOOTNOTE_MARKER_SELECTOR)) marker = element
  }
  return null
}

/**
 * One line's HTML, or several `.line` blocks', for a copy without the note texts that are hidden
 * on the screen (inlineNoteBodies.css): one with a marker before it, unless a search match shows it. As Otzaria's copy (selected_text_copy.dart).
 */
export function stripInlineNoteBodies(html: string): string {
  if (!html.includes('footnote-marker')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  for (const body of template.content.querySelectorAll(INLINE_NOTE_BODY_SELECTOR)) {
    if (body.querySelector('mark.search-match, .search-landing, .user-note-marker')) continue
    if (markerBeforeBody(body, body.closest('.line') ?? template.content)) body.remove()
  }
  return template.innerHTML
}
