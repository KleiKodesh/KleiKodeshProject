import type { LinkPassage } from '@/utils/appDeepLink'
import { markPassage, passagePartOnLine, shownRange } from './linkPassage'
import { computed } from 'vue'
import { reanchorNotesByQuote } from './noteReanchor'
import { removeDiacriticsForSearch, stripHtmlForSearch, isSearchIgnoredMark } from '@/utils/hebrewTextProcessing'
import { cleanHebrewText } from '@/utils/hebrewTextCleaning'
import { highlightSearchPhrase, highlightSearchWords } from '@/utils/searchMatchHighlight'
import { censorDivineNames } from '@/utils/censorDivineNames'
import { argbToCssColor, highlightColorToThemeColor } from '../lines/bookViewAnnotationColors'
import { applyWordLinkAnchors, wordLinkAnchorsSig } from './wordLinkAnchors'
import type { LineNote, WordLinkAnchor } from '@/webview-host/queries.types'
import { appendUnmarkedNotesMarker, lineNotesSig } from './lineNotes'
import type { useSettingsStore } from '@/stores/settingsStore'
import type { Highlight } from '../lines/useBookViewHighlights'
import type { Note } from '../lines/useBookViewNotes'
import { markReadAloudWord, type ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'

type SettingsStore = ReturnType<typeof useSettingsStore>

interface LineRenderProps {
  /** The alternate version being rendered, or null/undefined for the merged text. */
  activeVersionId?: number | null
  searchQuery?: string
  /**
   * The lines the in-book search results hold. Only these are marked with `searchQuery`;
   * a row not in it is not searched at all. Undefined = mark every row (no result set).
   */
  searchMatchLines?: { has(lineIndex: number): boolean }
  /** The words a query language matched: marked instead of `searchQuery` (null: `searchQuery` as a substring). */
  searchWords?: readonly string[] | null
  currentMatchLineIndex?: number
  currentMatchOccurrence?: number
  searchHighlightLineIndex?: number
  /** Raw-text position of the clicked result's snippet in searchHighlightLineIndex's line. */
  searchHighlightOffset?: number
  /** The clicked result's snippet marks in that line's raw text, flat (start, length) pairs. */
  searchHighlightMarks?: number[]
  /** The exact text a link opened, marked in its lines. */
  openPassage?: LinkPassage
  getHighlightsForLine?: (lineId: number) => Highlight[]
  getNotesForLine?: (lineId: number) => Note[]
  getWordLinkAnchorsForLine?: (lineId: number) => WordLinkAnchor[]
  getLineNotesForLine?: (lineId: number) => LineNote[]
  /** The word being read aloud: marked on its line only, on top of the cached render. */
  readAloudWord?: ReadAloudWordMark | null
}

// Precompiled diacritic range check — faster than /[\u0591-\u05C7]/.test(ch) in tight loops.
// This is the ANNOTATION reading of the range: user highlights and notes carry
// offsets measured against DOM text stripped of the whole block, maqaf included,
// so their walkers must skip exactly what that strip skipped. Search positions come
// from stripHtmlForSearch, which keeps the maqaf as a space — the search walkers
// below use isSearchIgnoredMark instead.
export function isDiacriticChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 0x0591 && code <= 0x05C7
}

/**
 * Extract the highlighted terms from a C# snippet by pulling text inside <mark>…</mark> tags.
 * Returns a deduplicated list of stripped (no-diacritics) terms in the order they appear.
 */
function extractSnippetTerms(snippet: string): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  const re = /<mark>([\s\S]*?)<\/mark>/g
  let match: RegExpExecArray | null
  while ((match = re.exec(snippet)) !== null) {
    const term = removeDiacriticsForSearch(match[1]!.replace(/<[^>]*>/g, '').trim())
    if (term && !seen.has(term)) {
      seen.add(term)
      terms.push(term)
    }
  }
  return terms
}

/** The empty element a search result's spot is marked with; the view lands on it. */
export const SEARCH_LANDING_CLASS = 'search-landing'

/**
 * The raw line with an empty landing element at `offset` (a raw-character index from
 * the search). Left unmarked when the offset does not fall in text - past the end, or
 * inside a tag or entity: the view then lands on the first mark.
 */
export function withSearchLandingPoint(raw: string, offset: number): string {
  if (offset < 0 || offset >= raw.length || insideTagOrEntity(raw, offset)) return raw
  return `${raw.slice(0, offset)}<span class="${SEARCH_LANDING_CLASS}"></span>${raw.slice(offset)}`
}

/** A raw-text offset that falls inside a tag or an entity: nothing may be inserted there. */
function insideTagOrEntity(raw: string, offset: number): boolean {
  const lastOpen = raw.lastIndexOf('<', offset - 1)
  if (lastOpen !== -1 && raw.lastIndexOf('>', offset - 1) < lastOpen) return true
  const lastAmp = raw.lastIndexOf('&', offset - 1)
  return lastAmp !== -1 && offset - lastAmp <= 12 && !/[\s;<]/.test(raw.slice(lastAmp + 1, offset))
}

/**
 * Marks exactly the clicked result's snippet words — (start, length) pairs in the stored line's
 * raw text — instead of every match of the query in the line. Placed before any rewrite, like
 * the landing point (which it also places, at `landingOffset`): the offsets count raw characters.
 */
export function withSnippetMarks(raw: string, marks: readonly number[], landingOffset: number | undefined): string {
  const inserts: { at: number; html: string; order: number }[] = []
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const start = marks[i]!, end = start + marks[i + 1]!
    if (start < 0 || end > raw.length || end <= start || insideTagOrEntity(raw, start) || insideTagOrEntity(raw, end)) continue
    inserts.push({ at: start, html: '<mark class="search-match">', order: 1 }, { at: end, html: '</mark>', order: 0 })
  }
  if (landingOffset != null && landingOffset >= 0 && landingOffset < raw.length && !insideTagOrEntity(raw, landingOffset))
    inserts.push({ at: landingOffset, html: `<span class="${SEARCH_LANDING_CLASS}"></span>`, order: 0.5 })
  if (!inserts.length) return raw
  inserts.sort((a, b) => a.at - b.at || a.order - b.order)
  let out = '', from = 0
  for (const ins of inserts) { out += raw.slice(from, ins.at) + ins.html; from = ins.at }
  return out + raw.slice(from)
}

/**
 * Highlight all occurrences of the snippet's marked terms anywhere in the full line content.
 * Uses the same diacritic-aware, HTML-aware walk as highlightMatches.
 * NOTE: also used by the full-text-search "הצג עוד" preview (useFullTextSearchPreview.ts) —
 * keep it exported so both can share the same implementation.
 */
export function highlightFromSnippet(
  content: string,
  snippet: string,
): string {
  const terms = extractSnippetTerms(snippet)
  if (!terms.length) return content

  // Build stripped text entity-aware (same logic as highlightMatches).
  const strippedContent = stripHtmlForSearch(content)

  // Collect all match start positions for all terms
  const matchRanges: Array<{ start: number; len: number }> = []
  for (const term of terms) {
    let idx = 0
    while ((idx = strippedContent.indexOf(term, idx)) !== -1) {
      matchRanges.push({ start: idx, len: term.length })
      idx++
    }
  }
  if (!matchRanges.length) return content

  // Sort and merge overlapping ranges
  matchRanges.sort((a, b) => a.start - b.start)
  const merged: Array<{ start: number; end: number }> = []
  for (const r of matchRanges) {
    const last = merged[merged.length - 1]
    if (last && r.start < last.end) {
      last.end = Math.max(last.end, r.start + r.len)
    } else {
      merged.push({ start: r.start, end: r.start + r.len })
    }
  }

  // Walk the content HTML, inserting <mark> tags at the right stripped-text positions.
  // Entities are treated as single atomic characters — never split by a mark boundary.
  const out: string[] = []
  let strippedPos = 0, inTag = false, inMatch = false, matchEndPos = 0, rangeIdx = 0
  let i = 0
  while (i < content.length) {
    const ch = content[i]!
    if (ch === '<') { inTag = true; out.push(ch); i++; continue }
    if (ch === '>') { inTag = false; out.push(ch); i++; continue }
    if (inTag) { out.push(ch); i++; continue }

    if (ch === '&') {
      let entityEnd = -1
      for (let j = i + 1; j < content.length && j <= i + 12; j++) {
        const c = content[j]!
        if (c === ';') { entityEnd = j; break }
        if (c === ' ' || c === '\t' || c === '\n' || c === '<') break
      }
      if (entityEnd !== -1) {
        if (!inMatch) {
          while (rangeIdx < merged.length && merged[rangeIdx]!.start < strippedPos) rangeIdx++
          if (rangeIdx < merged.length && merged[rangeIdx]!.start === strippedPos) {
            out.push('<mark class="search-match">')
            matchEndPos = merged[rangeIdx]!.end
            inMatch = true
            rangeIdx++
          }
        }
        for (let j = i; j <= entityEnd; j++) out.push(content[j]!)
        i = entityEnd + 1
        strippedPos++
        if (inMatch && strippedPos >= matchEndPos) { out.push('</mark>'); inMatch = false }
        continue
      }
    }

    const isDiacritic = isSearchIgnoredMark(ch)

    if (!isDiacritic) {
      if (inMatch && strippedPos >= matchEndPos) { out.push('</mark>'); inMatch = false }
      while (rangeIdx < merged.length && merged[rangeIdx]!.start < strippedPos) rangeIdx++
      if (!inMatch && rangeIdx < merged.length && merged[rangeIdx]!.start === strippedPos) {
        out.push('<mark class="search-match">')
        matchEndPos = merged[rangeIdx]!.end
        inMatch = true
        rangeIdx++
      }
    }

    out.push(ch)
    if (!isDiacritic) strippedPos++
    i++
  }

  if (inMatch) out.push('</mark>')
  return out.join('')
}

// ── User highlight injection ──────────────────────────────────────────────────
// NOTE: applyUserHighlights is also used by useCommentaryRender.ts — keep it
// exported so both renderers can share the same implementation.

/**
 * Injects <mark class="user-highlight"> spans into the HTML content for each
 * user highlight on the line. Offsets are character-based (stripped of diacritics
 * and HTML tags) — same coordinate space used by Zayit.
 *
 * The walk is HTML-aware: tag characters are skipped when counting stripped positions
 * so offsets remain consistent regardless of inline markup.
 *
 * Color translation: Converts the Material Design color stored in the DB to a
 * theme-friendly Fluent variant for rendering. This keeps the DB value unchanged
 * while adapting the visual appearance to match the app's design system.
 *
 * HTML entities: Treated like tags — skipped in character counting so highlight
 * boundaries never split entities (e.g., &thinsp;). If a highlight's start/end
 * falls in the middle of an entity, the entire entity stays outside the mark tag.
 */
/**
 * A line's model content transformed up to — and not past — the point where user
 * annotations are applied, which is the text their offsets are measured against.
 *
 * Annotation offsets address the text as applyUserHighlights sees it, and by then the
 * censor has already rewritten the divine names (the call order in lineContent below
 * is: word-link anchors, diacritics, censor, THEN highlights). The censor changes the
 * character count — the Tetragrammaton expands under the hyphen mode and contracts
 * under the two-yud and he-apostrophe modes — so measuring raw content would produce
 * offsets that are wrong by several characters per occurrence.
 *
 * Word-link anchors are deliberately NOT applied: they splice pure markup, which
 * every walker skips, so they cannot change the count. The diacritics transforms only
 * remove characters that are already uncounted, so they are count-invariant too — but
 * they are applied anyway, so this function stays a true prefix of the render pipeline
 * rather than a lookalike that has to be re-audited whenever that pipeline changes.
 */
export function contentInAnnotationOffsetSpace(
  content: string,
  cleanTextFlags: number,
  censorOptions: Parameters<typeof censorDivineNames>[1],
): string {
  const withDiacritics = cleanHebrewText(content, cleanTextFlags)
  return censorDivineNames(withDiacritics, censorOptions)
}

/**
 * How many annotation offsets a line's HTML content spans — i.e. the offset that
 * addresses its very end, which is what a whole-line highlight or note uses.
 *
 * Counts exactly what applyUserHighlights counts as it walks: tag characters are
 * skipped, each HTML entity is one position, and diacritics (the maqaf included) are
 * skipped. Lives here so it cannot drift from the walk that defines the space.
 *
 * MUST be given content already in the annotation offset space — pass model text
 * through contentInAnnotationOffsetSpace first, or the censor's rewriting of the
 * divine names will throw the count off. This is the model-side counterpart of
 * measuring a RENDERED line's stripped textContent, and is what lets a selection
 * annotate lines the scroller never mounted (see appendUnmountedSelectedLines).
 */
export function annotationOffsetLength(content: string): number {
  let length = 0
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
      if (entityEnd !== -1) {
        length++
        i = entityEnd + 1
        continue
      }
    }

    if (!isDiacriticChar(ch)) length++
    i++
  }
  return length
}

/**
 * The text of an annotation range [start, end) of a line's HTML content, in the offset space
 * annotationOffsetLength counts (tags skipped, an entity one position, diacritics not counted
 * but kept in the text). For lists that show a highlight's words without rendering its line.
 */
export function annotationRangeText(content: string, start: number, end: number): string {
  let offset = 0
  let inTag = false
  let text = ''
  let i = 0
  while (i < content.length && offset <= end) {
    const ch = content[i]!
    if (ch === '<') { inTag = true; i++; continue }
    if (ch === '>') { inTag = false; i++; continue }
    if (inTag) { i++; continue }
    if (ch === '&') {
      const semicolon = content.indexOf(';', i + 1)
      if (semicolon !== -1 && semicolon <= i + 12 && !/[\s<]/.test(content.slice(i + 1, semicolon))) {
        if (offset >= start && offset < end) text += decodeEntity(content.slice(i, semicolon + 1))
        offset++
        i = semicolon + 1
        continue
      }
    }
    if (isDiacriticChar(ch)) { if (offset > start && offset <= end) text += ch }
    else { if (offset >= start && offset < end) text += ch; offset++ }
    i++
  }
  return text.replace(/\s+/g, ' ').trim()
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
function decodeEntity(entity: string): string {
  const name = entity.slice(1, -1)
  if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(parseInt(name.slice(2), 16) || 32)
  if (name.startsWith('#')) return String.fromCodePoint(parseInt(name.slice(1), 10) || 32)
  return NAMED_ENTITIES[name] ?? ' '
}

export function applyUserHighlights(content: string, highlights: Highlight[]): string {
  if (!highlights.length) return content

  interface MarkEvent {
    pos: number
    type: 'open' | 'close'
    color: string
    order: number
  }

  const events: MarkEvent[] = []
  for (const h of highlights) {
    if (h.startOffset >= h.endOffset) continue
    const themeColor = highlightColorToThemeColor(h.colorArgb)
    events.push({ pos: h.startOffset, type: 'open', color: themeColor, order: 1 })
    events.push({ pos: h.endOffset, type: 'close', color: themeColor, order: 0 })
  }
  events.sort((a, b) => a.pos - b.pos || a.order - b.order)
  if (!events.length) return content

  const out: string[] = []
  let strippedPos = 0, inTag = false, eventIndex = 0
  const openStack: string[] = []
  let i = 0

  while (i < content.length) {
    const ch = content[i]!
    if (ch === '<') { inTag = true; out.push(ch); i++; continue }
    if (ch === '>') { inTag = false; out.push(ch); i++; continue }
    if (inTag) { out.push(ch); i++; continue }

    if (ch === '&') {
      let entityEnd = -1
      for (let j = i + 1; j < content.length && j <= i + 12; j++) {
        const c = content[j]!
        if (c === ';') { entityEnd = j; break }
        if (c === ' ' || c === '\t' || c === '\n' || c === '<') break
      }
      if (entityEnd !== -1) {
        // Flush events at this position before emitting the entity atomically.
        while (eventIndex < events.length && events[eventIndex]!.pos === strippedPos) {
          const event = events[eventIndex]!
          if (event.type === 'close') {
            out.push('</mark>')
            openStack.pop()
            if (openStack.length) out.push(`<mark class="user-highlight" style="background:${openStack[openStack.length - 1]}">`)
          } else {
            if (openStack.length) out.push('</mark>')
            out.push(`<mark class="user-highlight" style="background:${event.color}">`)
            openStack.push(event.color)
          }
          eventIndex++
        }
        for (let j = i; j <= entityEnd; j++) out.push(content[j]!)
        i = entityEnd + 1
        strippedPos++
        continue
      }
    }

    const isDiacritic = isDiacriticChar(ch)
    if (!isDiacritic) {
      while (eventIndex < events.length && events[eventIndex]!.pos === strippedPos) {
        const event = events[eventIndex]!
        if (event.type === 'close') {
          out.push('</mark>')
          openStack.pop()
          if (openStack.length) out.push(`<mark class="user-highlight" style="background:${openStack[openStack.length - 1]}">`)
        } else {
          if (openStack.length) out.push('</mark>')
          out.push(`<mark class="user-highlight" style="background:${event.color}">`)
          openStack.push(event.color)
        }
        eventIndex++
      }
    }

    out.push(ch)
    if (!isDiacritic) strippedPos++
    i++
  }

  while (eventIndex < events.length && events[eventIndex]!.type === 'close') eventIndex++
  for (let k = openStack.length - 1; k >= 0; k--) out.push('</mark>')
  return out.join('')
}

// ── User note marker injection ────────────────────────────────────────────────
// NOTE: also used by useCommentaryRender.ts — keep exported.

/**
 * Injects a superscript footnote marker at the endOffset position of each note.
 * Uses the same HTML-aware, diacritic-aware, entity-aware walk as applyUserHighlights.
 *
 * The marker carries NO text content: its mark is drawn by CSS (`content:` on
 * ::before, see the .user-note-marker rules in the reading views), exactly like the
 * word-link markers. Two things follow, both deliberate:
 *   - it adds zero visible characters, so the search-mark walk that runs after this
 *     one — and any text extracted from a selection — is unaffected by it;
 *   - a plain copy carries no trace of a note, which is what makes "copy with notes"
 *     a real choice rather than a formatting variant.
 * The note text rides in `data-note-text` so both the hover tooltip and the export
 * paths can read it straight off the markup, with no DB round-trip and no
 * dependence on the owning line still being virtualized in.
 */
/** A note's marker: the superscript the reader clicks to open the note. */
function noteMarker(event: { noteId: number; noteText: string }): string {
  const escapedText = event.noteText
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
  return `<sup class="user-note-marker" data-note-id="${event.noteId}" data-note-text="${escapedText}"></sup>`
}

export function applyUserNoteMarkers(content: string, notes: Note[]): string {
  if (!notes.length) return content
  // Text changed since the note was made: its quote places it (see noteReanchor.ts).
  notes = reanchorNotesByQuote(content, notes)

  interface NoteEvent {
    pos: number
    noteId: number
    noteText: string
  }

  const events: NoteEvent[] = []
  for (const n of notes) {
    if (n.startOffset >= n.endOffset) continue
    events.push({ pos: n.endOffset, noteId: n.id, noteText: n.note })
  }
  events.sort((a, b) => a.pos - b.pos)
  if (!events.length) return content

  const out: string[] = []
  let strippedPos = 0, inTag = false, eventIndex = 0
  let i = 0

  while (i < content.length) {
    const ch = content[i]!
    // Before a note text stored in the line, never in it: it is hidden (inlineNoteBodies.css), and the marker with it.
    if (ch === '<' && content.startsWith('<i class="footnote"', i)) {
      while (eventIndex < events.length && events[eventIndex]!.pos === strippedPos) out.push(noteMarker(events[eventIndex++]!))
    }
    if (ch === '<') { inTag = true; out.push(ch); i++; continue }
    if (ch === '>') { inTag = false; out.push(ch); i++; continue }
    if (inTag) { out.push(ch); i++; continue }

    if (ch === '&') {
      let entityEnd = -1
      for (let j = i + 1; j < content.length && j <= i + 12; j++) {
        const c = content[j]!
        if (c === ';') { entityEnd = j; break }
        if (c === ' ' || c === '\t' || c === '\n' || c === '<') break
      }
      if (entityEnd !== -1) {
        for (let j = i; j <= entityEnd; j++) out.push(content[j]!)
        i = entityEnd + 1
        strippedPos++
        continue
      }
    }

    const isDiacritic = isDiacriticChar(ch)
    if (!isDiacritic) {
      while (eventIndex < events.length && events[eventIndex]!.pos === strippedPos) {
        out.push(noteMarker(events[eventIndex]!))
        eventIndex++
      }
    }

    out.push(ch)
    if (!isDiacritic) strippedPos++
    i++
  }

  // A note ending at the line's very end: no character comes after it to put its marker before -
  // the marker goes at the end (without this such a note had no marker, and its editor, which
  // opens on the marker, never opened).
  while (eventIndex < events.length && events[eventIndex]!.pos <= strippedPos) {
    out.push(noteMarker(events[eventIndex]!))
    eventIndex++
  }
  return out.join('')
}

// ── Composable ────────────────────────────────────────────────────────────────

export function useBookViewLineRenderer(
  settings: SettingsStore,
  cleanTextFlags: import('vue').ComputedRef<number>,
  getProps: () => LineRenderProps,
) {
  // Two-tier cache. A rendered line is a string of HTML, and building it (clean-text,
  // censor, user highlights, note markers, search marks) is the costly part of a row; the
  // cache keeps each rendered line and a "key" - the inputs it was rendered from - and a
  // row whose inputs did not change is served the same string, untouched.
  //   globalCacheKey — inputs that affect ALL lines (version, clean-text, censor, the
  //                    search RESULT the reader opened the book from). When this changes
  //                    the whole cache is wiped.
  //   perLineSuffix  — per-line Map<lineId, string>: that line's own inputs (its user
  //                    highlights, notes, word-link anchors, inline notes, and the in-book
  //                    search query IF the line is in the result set). When only one line's
  //                    inputs change, only that entry is evicted. So a new in-book search
  //                    re-renders only the result lines in the window - a row with no match
  //                    keeps its key, and its render.
  //   raw            — each entry remembers the text it rendered. A version swap
  //                    replaces a line's text under the same index and id, and the
  //                    old text stays on screen until the new arrives (the windowed
  //                    scroller never blanks a row) — so the entry made under the new
  //                    version id can hold the OLD text, and only the text itself can
  //                    say when the line must be rendered again.
  // currentMatchOccurrence is intentionally excluded — handled by setCurrentMark().
  // Both are bounded by the lines store's text budget: forgetLines drops a line's entries
  // when its text is evicted. `indexOfLineId` maps an evicted id to its render entry.
  const renderCache = new Map<number, { raw: string; html: string }>()
  const perLineAnnotationKey = new Map<number, string>()
  const indexOfLineId = new Map<number, number>()
  let globalCacheKey = ''

  function getGlobalKey(): string {
    const p = getProps()
    // activeVersionId wipes the whole cache on a swap; the per-entry raw text (above)
    // then catches each line whose new text arrives later.
    return `${p.activeVersionId ?? 0}|${cleanTextFlags.value}|${settings.censorCacheKey}|${p.searchHighlightLineIndex ?? -1}|${p.searchHighlightOffset ?? -1}|${p.searchHighlightMarks?.join(',') ?? ''}|${searchWordsKey(p.searchWords)}`
  }

  /** The marked words' identity for the cache key, joined once per word list. */
  let lastWords: readonly string[] | null | undefined
  let lastWordsKey = ''
  function searchWordsKey(words: readonly string[] | null | undefined): string {
    if (words !== lastWords) { lastWords = words; lastWordsKey = words ? `w:${words.join('0001')}` : '' }
    return lastWordsKey
  }

  /** The in-book search query this line is marked with: '' unless the line is in the result set. */
  function searchQueryFor(lineIndex: number): string {
    const p = getProps()
    const query = p.searchQuery?.trim() ? p.searchQuery : ''
    if (!query || (p.searchMatchLines && !p.searchMatchLines.has(lineIndex))) return ''
    return query
  }

  const NONE: readonly never[] = []

  function getAnnotationKey(lineId: number, lineIndex: number): string {
    const p = getProps()
    const lineHighlights = p.getHighlightsForLine?.(lineId) ?? NONE
    const lineNotes = p.getNotesForLine?.(lineId) ?? NONE
    const anchors = p.getWordLinkAnchorsForLine?.(lineId) ?? NONE
    const inlineNotes = p.getLineNotesForLine?.(lineId) ?? NONE
    const query = searchQueryFor(lineIndex)
    // Most rows carry none of these: one constant key, no signature strings built.
    if (!lineHighlights.length && !lineNotes.length && !anchors.length && !inlineNotes.length && !query) return ''
    const highlightsSig = lineHighlights.map((h) => `${h.id}:${h.startOffset}:${h.endOffset}:${h.colorArgb}`).join(',')
    const notesSig = lineNotes.map((n) => `${n.id}:${n.startOffset}:${n.endOffset}:${n.updatedAt}`).join(',')
    return `${highlightsSig}|${notesSig}|${wordLinkAnchorsSig(anchors)}|${lineNotesSig(inlineNotes)}|${query}`
  }

  /** Drops the render entries of lines whose text the lines store released. */
  function forgetLines(lineIds: number[]) {
    for (const lineId of lineIds) {
      const index = indexOfLineId.get(lineId)
      if (index !== undefined) renderCache.delete(index)
      indexOfLineId.delete(lineId)
      perLineAnnotationKey.delete(lineId)
    }
  }

  /**
   * `html` (the rendered line) with the part of a link's text it holds wrapped. Placed by the shown
   * text: a tag inside the raw text could split a name the censor has to recognise.
   */
  function withOpenPassage(html: string, raw: string, lineIndex: number, passage: LinkPassage): string {
    const part = passagePartOnLine(passage, lineIndex)
    if (!part) return html
    const shown = contentInAnnotationOffsetSpace(raw, cleanTextFlags.value, settings.censorOptions)
    const { start, end } = shownRange(raw, shown, part.from, part.to)
    return markPassage(html, start, end)
  }

  function lineContent(raw: string, lineIndex: number, lineId: number): string {
    const globalKey = getGlobalKey()
    if (globalKey !== globalCacheKey) {
      renderCache.clear()
      perLineAnnotationKey.clear()
      indexOfLineId.clear()
      globalCacheKey = globalKey
    }

    const annotationKey = getAnnotationKey(lineId, lineIndex)
    if (perLineAnnotationKey.get(lineId) !== annotationKey) {
      renderCache.delete(lineIndex)
      perLineAnnotationKey.set(lineId, annotationKey)
    }

    const cached = renderCache.get(lineIndex)
    if (cached !== undefined && cached.raw === raw) return withReadAloudWord(cached.html, lineIndex)

    const p = getProps()
    // Word-link splicing runs FIRST, on the raw content — the anchors' offsets are in
    // upstream's visible-char convention, which counts diacritics and pre-censor text.
    // The injected markup is pure tags (zero visible chars), so every later walker
    // (which all skip tags) is unaffected.
    // The clicked search result's spot, placed before ANY rewrite for the same reason:
    // its offset counts the stored line's raw characters. An empty tag, so no later
    // walker sees it. Lands the view there (useBookViewLinesScroll). Only on the merged
    // text the search read: an alternate version's characters differ, so the view
    // lands on the line's first mark instead.
    // The landed line marks the snippet's own words only, not every match of the query in it.
    const isLandedLine = lineIndex === p.searchHighlightLineIndex && p.activeVersionId == null
    const snippetMarked = isLandedLine && !!p.searchHighlightMarks?.length
    const landed = snippetMarked
      ? withSnippetMarks(raw, p.searchHighlightMarks!, p.searchHighlightOffset)
      : isLandedLine && p.searchHighlightOffset != null
        ? withSearchLandingPoint(raw, p.searchHighlightOffset)
        : raw
    const anchors = p.getWordLinkAnchorsForLine?.(lineId) ?? []
    let content = anchors.length ? applyWordLinkAnchors(landed, anchors) : landed
    content = cleanHebrewText(content, cleanTextFlags.value)
    content = censorDivineNames(content, settings.censorOptions)

    // Apply user highlights first (underneath search marks and note markers)
    const lineHighlights = p.getHighlightsForLine?.(lineId) ?? []
    if (lineHighlights.length) {
      content = applyUserHighlights(content, lineHighlights)
    }

    // Apply note markers on top of highlights, underneath search marks
    const lineNotes = p.getNotesForLine?.(lineId) ?? []
    if (lineNotes.length) {
      content = applyUserNoteMarkers(content, lineNotes)
    }

    // A link's positions are the merged text's, so not in an alternate version.
    if (p.openPassage && p.activeVersionId == null) content = withOpenPassage(content, raw, lineIndex, p.openPassage)

    const lineQuery = searchQueryFor(lineIndex)
    if (lineQuery && !snippetMarked) content = p.searchWords ? highlightSearchWords(content, p.searchWords) : highlightSearchPhrase(content, lineQuery)

    // Inline notes without a marker in the text get one empty marker at the line's end,
    // AFTER every offset walk: it holds no text, so no offset before it moves.
    content = appendUnmarkedNotesMarker(content, p.getLineNotesForLine?.(lineId) ?? [])

    renderCache.set(lineIndex, { raw, html: content })
    indexOfLineId.set(lineId, lineIndex)
    return withReadAloudWord(content, lineIndex)
  }

  /**
   * The read-aloud word is applied after the cache, never stored in it: each word only
   * re-marks the one line being read; every other row is served its cached string unchanged.
   */
  function withReadAloudWord(html: string, lineIndex: number): string {
    const word = getProps().readAloudWord
    return word && word.lineIndex === lineIndex ? markReadAloudWord(html, word) : html
  }

  return { lineContent, forgetLines, withOpenPassage }
}

export { setCurrentMark } from '@/utils/searchMatchHighlight'
