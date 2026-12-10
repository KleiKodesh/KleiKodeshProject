import { onScopeDispose, ref, shallowRef, triggerRef, watch } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { getBookById, getBookLineWindow, getBookVersions, getHebrewBooksEditions, getLineCharCounts, getLineIds, getLinesPaged } from '@/webview-host/seforimApi'
import type { UserHighlightRow, UserNoteRow } from '@/webview-host/userSettingsDb'
import type { BookProtection, BookVersionRow, HebrewBooksEdition, LineNote, WordLinkAnchor } from '@/webview-host/queries.types'
import { applyWordLinkTreatments, type WordLinkTreatmentsFor } from './useWordLinkAnchors'
import { LinesTable } from './linesTable'
import type { LineItem } from './linesTable'
import { logged } from '@/utils/errorLog'

export { LinesTable }
export type { LineItem }

// Text is fetched ON DEMAND and kept only near the reader: the windowed scroller asks
// for the range it is about to mount (ensureLines); the text of the lines around that
// window, plus the retained ranges (mounted rows, pinned rows, the selection), stays and
// everything else is released (ids kept). Copy and export read the ranges they need
// through readLines, which holds nothing once they are done.

// The most lines one request asks for.
const MAX_FETCH_LINES = 2000
// Text kept on each side of the reader's latest window.
const KEEP_MARGIN_LINES = 1000
// The fewest lines one request asks for: a short run grows into the missing lines on
// either side, so scrolling costs one request per this many lines, not one per extension.
const MIN_FETCH_LINES = 200
// Opening window the restored position prefetches, before the scroller asks.
const PREFETCH_LINES = 200
// Lines read ahead of each ensureLines, in the reader's direction (within KEEP_MARGIN_LINES, so eviction keeps them).
const PREFETCH_AHEAD_LINES = 600
// Pages readLines has in flight at once.
const CONCURRENT_READS = 3

export interface UseLinesOptions {
  /** [start, end) ranges whose text must stay: the mounted window, pinned rows, the selection. */
  retainedRanges?: () => ReadonlyArray<readonly [number, number]>
  /** The ids of lines whose text was just released — for per-line stores keyed by line id. */
  onTextEvicted?: (lineIds: number[]) => void
  /**
   * The book's word-link marker treatments. Given, each fetched window brings its word-link
   * anchors and inline notes WITH its text: one write, so a row is first drawn at its final
   * height and the scroller never corrects for markers landing later.
   */
  wordLinkTreatments?: WordLinkTreatmentsFor
}

const NO_ANCHORS: WordLinkAnchor[] = []
const NO_NOTES: LineNote[] = []
const NO_USER_NOTES: UserNoteRow[] = []
const NO_USER_HIGHLIGHTS: UserHighlightRow[] = []

function groupByLine<T extends { lineId: number }>(rows: T[], into: Map<number, T[]>, lineIds: number[]) {
  for (const id of lineIds) into.delete(id)
  for (const row of rows) {
    let list = into.get(row.lineId)
    if (!list) into.set(row.lineId, (list = []))
    list.push(row)
  }
}

/** Read side of what arrives with each window's text: the library's anchors and inline notes,
 *  and the user's own notes and highlights. All released with the text. */
export interface LineDecorations {
  anchorsFor(lineId: number): WordLinkAnchor[]
  notesFor(lineId: number): LineNote[]
  /** True once the line's text (and with it the user's notes and highlights) has landed. */
  hasUserAnnotations(lineId: number): boolean
  userNotesFor(lineId: number): UserNoteRow[]
  userHighlightsFor(lineId: number): UserHighlightRow[]
  /** A user note of a loaded line, by its id. */
  userNoteById(noteId: number): UserNoteRow | undefined
}

export function useLines(bookId: () => number | undefined, options: UseLinesOptions = {}) {
  // Shallow: written here only, each write triggers once (triggerRef).
  const lines = shallowRef<LinesTable>(new LinesTable())
  // Bumped with every write: the row slot reads it, so rows re-render when their text
  // changes under the same index (a version swap), which a shallow ref cannot tell.
  const linesRevision = shallowRef(0)
  function linesWritten() {
    linesRevision.value++
    triggerRef(lines)
  }
  // Start OPEN: starting false would pop the toolbar controls in once metadata
  // arrives and shift every icon. False only when the book has no connections.
  const hasCommentaries = ref(true)
  const hasRelatedBooks = ref(true)
  // Every line's character count: the scrollbar's per-row height estimate. null until
  // it arrives, or on a library without the column (the bar then uses measured heights).
  const lineCharacterCounts = ref<Uint16Array | Int32Array | null>(null)
  const hasTeamim = ref(false)
  /** The book's title, its publisher's limits and credit line, from its own metadata call. */
  const title = ref('')
  const categoryPath = ref<string[]>([])
  const protection = ref<BookProtection | null>(null)
  const publisherBanner = ref<string | null>(null)
  const isCommentary = ref(false)

  // Alternate versions: an OVERLAY over the same line ids (only the text changes), so
  // ids, the TOC, links and highlights stay valid. Starts EMPTY and fails CLOSED: few
  // books have versions, so the control must not flash onto every toolbar.
  const versions = ref<BookVersionRow[]>([])
  // null = the book's own merged text. Otherwise a book_version.id.
  const activeVersionId = ref<number | null>(null)

  // The book's scanned editions on HebrewBooks: same rules as versions.
  const hebrewBooksEditions = ref<HebrewBooksEdition[]>([])
  /** Otzaria's own tractate PDF for this book (Talmud Bavli), or null. */
  const hebrewBooksTalmudPdfPath = ref<string | null>(null)
  const hebrewBooksTalmudPdfDownloadable = ref(false)

  let currentBookId: number | undefined
  // The reader's latest window: eviction keeps the text around it.
  let focusStart = 0
  let focusEnd = 0
  // Fetches in flight, so overlapping ensureLines ride on one request. Replaced (not
  // cleared) on a version swap: a fetch under the old version must not be ridden on.
  let inFlight: { start: number; end: number; done: Promise<void> }[] = []
  // Ranges an ensureLines is working on: never evicted before its final check.
  const activeEnsures = new Set<readonly [number, number]>()
  // The word-link anchors and inline notes of the lines whose text is loaded, by line id:
  // written and released with the text (rows re-render on linesRevision).
  const anchorsByLine = new Map<number, WordLinkAnchor[]>()
  const notesByLine = new Map<number, LineNote[]>()
  // The user's notes and highlights of the same lines, by line id (an entry per line with text,
  // empty list = none): written and released with the text.
  const userNotesByLine = new Map<number, UserNoteRow[]>()
  const userHighlightsByLine = new Map<number, UserHighlightRow[]>()

  /** The text's rows plus, when the view wants them, their anchors and notes, and the user's
   *  notes and highlights - one call, all landed except the anchors' colors (`colored`). */
  async function fetchWindow(id: number, start: number, end: number, version: number | null) {
    const treatmentsFor = options.wordLinkTreatments
    // The book's marker treatments are asked at once, beside the window, but the text never waits
    // for them: the query reads every link of the book, and on a cold disk took 18 s on בראשית and
    // 5.5 s on משנה ברורה, whose text was there after 0.5 s. The anchors land when colored.
    void treatmentsFor?.(id)
    const window = await getBookLineWindow(id, end - start, start, version ?? 0, !!treatmentsFor)
    const lineIds = window.rows.map((row) => row.id).filter((lineId) => lineId > 0)
    const user = { notes: window.userNotes, highlights: window.userHighlights }
    if (!treatmentsFor) return { rows: window.rows, anchors: null, notes: null, lineIds, user, colored: null }
    // Notes that failed reject the window: written without them, its rows would grow later.
    if (window.notes instanceof Error) throw window.notes
    const colored = applyWordLinkTreatments(window.anchors, treatmentsFor)
    return { rows: window.rows, anchors: window.anchors, notes: window.notes, lineIds, user, colored }
  }

  function fetchRun(id: number, start: number, end: number): Promise<void> {
    // Captured with the book id: a version swap keeps the book, so the book guard alone
    // would let text fetched under the OLD version land in the new one.
    const version = activeVersionId.value
    const runs = inFlight
    const entry = { start, end, done: Promise.resolve() }
    entry.done = fetchWindow(id, start, end, version)
      .then(({ rows, anchors, notes, lineIds, user, colored }) => {
        if (currentBookId !== id || activeVersionId.value !== version) return
        if (notes) groupByLine(notes, notesByLine, lineIds)
        if (anchors && !anchors.length) groupByLine(anchors, anchorsByLine, lineIds)
        else if (anchors && colored) {
          // Drawn with their colors only (never recolored), on the lines still holding this text.
          void colored.then(() => {
            if (currentBookId !== id || activeVersionId.value !== version) return
            const table = lines.value
            const held = new Set(rows.filter((row) => table.hasText(row.lineIndex) && table.idAt(row.lineIndex) === row.id).map((row) => row.id))
            groupByLine(anchors.filter((anchor) => held.has(anchor.lineId)), anchorsByLine, [...held])
            linesWritten()
          }).catch(logged('useBookViewLinesTable: anchor colors'))
        }
        groupByLine(user.notes, userNotesByLine, lineIds)
        groupByLine(user.highlights, userHighlightsByLine, lineIds)
        for (const lineId of lineIds) {
          if (!userNotesByLine.has(lineId)) userNotesByLine.set(lineId, NO_USER_NOTES)
          if (!userHighlightsByLine.has(lineId)) userHighlightsByLine.set(lineId, NO_USER_HIGHLIGHTS)
        }
        const table = lines.value
        let maxIndex = -1
        for (const row of rows) if (row.lineIndex > maxIndex) maxIndex = row.lineIndex
        // The prefetch can land before load() sizes the table.
        table.growTo(maxIndex + 1)
        for (const row of rows) table.setText(row.lineIndex, row.id, row.content ?? '')
        // A library whose lines lost their text (damaged or half-written seforim.db) draws only
        // the headings and fails nowhere else: say so in the console instead of failing silently.
        if (rows.length === 0) {
          console.error(`[book-view] book ${id}: lines ${start}-${end} came back with no rows - the seforim database may be damaged`)
        } else if (rows.every((row) => !row.content)) {
          console.error(`[book-view] book ${id}: lines ${start}-${end} came back with empty text (${rows.length} rows) - the seforim database may be damaged`)
        }
        linesWritten()
        evictFarText()
      })
      .catch((error) => {
        // The ensure's final check rejects; a later ask retries. Logged so a failing service or
        // database is visible rather than an empty pane.
        console.error(`[book-view] book ${id}: reading lines ${start}-${end} failed`, error)
      })
      .finally(() => { runs.splice(runs.indexOf(entry), 1) })
    runs.push(entry)
    return entry.done
  }

  // The data exists for THIS mounted view: in-flight fetches of an unmounted view are dropped.
  onScopeDispose(() => {
    currentBookId = undefined
  })

  /** Releases all text outside the reader's window + margin and the retained ranges. */
  function evictFarText() {
    const low = focusStart - KEEP_MARGIN_LINES
    const high = focusEnd + KEEP_MARGIN_LINES
    const retained = [...(options.retainedRanges?.() ?? []), ...activeEnsures]
    const released = lines.value.releaseTextsExcept(
      (index) => (index >= low && index < high) || retained.some(([start, end]) => index >= start && index < end),
    )
    if (!released.length) return
    for (const lineId of released) {
      anchorsByLine.delete(lineId)
      notesByLine.delete(lineId)
      userNotesByLine.delete(lineId)
      userHighlightsByLine.delete(lineId)
    }
    options.onTextEvicted?.(released)
    linesWritten()
  }

  /** Fires the fetch for a known opening position before the view mounts and asks. */
  function prefetch(lineIndex: number) {
    focusStart = Math.max(0, lineIndex - PREFETCH_LINES / 2)
    focusEnd = focusStart + PREFETCH_LINES
    void ensureRange(focusStart, focusEnd).catch(logged('useBookViewLinesTable: ensureRange'))
  }

  /**
   * Resolves once every line in [start, end) has its text. The windowed scroller calls
   * this BEFORE it mounts a range, so a row is never on screen without its text. REJECTS
   * when a line is still without text afterwards (a failed query), so the scroller mounts
   * nothing rather than empty rows.
   */
  async function ensureLines(start: number, end: number): Promise<void> {
    if (end <= start) return
    const isGoingBack = start < focusStart
    focusStart = start
    focusEnd = end
    evictFarText()
    await ensureRange(start, end)
    // Read AHEAD, in the direction the reader is going: the text for the next extensions is
    // already here when the scroller asks, so a fast scroll never waits on a round trip.
    const total = lines.value.length
    const aheadStart = isGoingBack ? Math.max(0, start - PREFETCH_AHEAD_LINES) : end
    const aheadEnd = isGoingBack ? start : Math.min(total, end + PREFETCH_AHEAD_LINES)
    if (aheadEnd > aheadStart) void ensureRange(aheadStart, aheadEnd).catch(logged('useBookViewLinesTable: read-ahead'))
  }

  async function ensureRange(start: number, end: number): Promise<void> {
    const id = currentBookId
    if (id == null || end <= start) return
    const active = [start, end] as const
    activeEnsures.add(active)
    try {
      const table = lines.value
      const ridingOn = (index: number) => inFlight.find((run) => index >= run.start && index < run.end)
      const isMissing = (index: number) =>
        index >= 0 && index < Math.max(table.length, end) && !table.hasText(index) && !ridingOn(index)
      const waits: Promise<void>[] = []
      let index = start
      while (index < end) {
        if (table.hasText(index)) { index++; continue }
        const run = ridingOn(index)
        if (run) { waits.push(run.done); index = run.end; continue }
        let runStart = index
        let runEnd = index + 1
        while (runEnd < end && runEnd - runStart < MAX_FETCH_LINES && isMissing(runEnd)) runEnd++
        index = runEnd
        while (runEnd - runStart < MIN_FETCH_LINES && isMissing(runEnd)) runEnd++
        while (runEnd - runStart < MIN_FETCH_LINES && isMissing(runStart - 1)) runStart--
        waits.push(fetchRun(id, runStart, runEnd))
      }
      await Promise.all(waits)
      if (currentBookId !== id) return
      for (let i = start; i < Math.min(end, lines.value.length); i++) {
        if (!lines.value.hasText(i)) throw new Error(`lines ${start}-${end} unavailable`)
      }
    } finally {
      activeEnsures.delete(active)
    }
  }

  /**
   * Resolves once every line in [start, end) has its ID — fetching ids alone (no text)
   * for whatever is not loaded. A TOC section's commentary and a shift-click range
   * need the ids only; a section can be tens of thousands of lines, and reading its
   * text for the ids was a whole section downloaded per TOC click. Lines that get an
   * id this way stay unfetched for the scroller (content null) and are fetched with
   * their text later as usual. Rejects when ids are still missing afterwards.
   */
  async function ensureLineIds(start: number, end: number): Promise<void> {
    const id = currentBookId
    if (id == null) return
    end = Math.min(end, lines.value.length)
    if (end <= start) return
    let first = start
    while (first < end && lines.value.hasId(first)) first++
    let last = end
    while (last > first && lines.value.hasId(last - 1)) last--
    if (first >= last) return
    const ids = await getLineIds(id, first, last)
    if (currentBookId !== id) return
    for (let i = 0; i < ids.length && first + i < lines.value.length; i++) lines.value.setId(first + i, ids[i]!)
    linesWritten()
    for (let index = start; index < end; index++) {
      if (!lines.value.hasId(index)) throw new Error(`line ids ${start}-${end} unavailable`)
    }
  }

  /**
   * The lines of [start, end) for a copy or an export: the loaded text where it is
   * current, the rest fetched page by page. Nothing is written to the table, so the
   * caller holds the text only as long as it needs it. Rejects when the book or the
   * version changes under it.
   */
  async function readLines(start: number, end: number): Promise<LineItem[]> {
    const id = currentBookId
    const version = activeVersionId.value
    const table = lines.value
    end = Math.min(end, table.length)
    start = Math.max(0, start)
    if (id == null || end <= start) return []
    const out: LineItem[] = new Array(end - start)
    const missing: [number, number][] = []
    for (let i = start; i < end; i++) {
      if (table.hasText(i)) { out[i - start] = table.at(i)!; continue }
      const last = missing[missing.length - 1]
      if (last && last[1] === i && i - last[0] < MAX_FETCH_LINES) last[1]++
      else missing.push([i, i + 1])
    }
    let next = 0
    const worker = async () => {
      while (next < missing.length) {
        const [runStart, runEnd] = missing[next++]!
        const rows = await getLinesPaged(id, runEnd - runStart, runStart, version ?? 0)
        if (currentBookId !== id || activeVersionId.value !== version) throw new Error('book or version changed')
        for (const row of rows) {
          if (row.lineIndex >= start && row.lineIndex < end) out[row.lineIndex - start] = { id: row.id, lineIndex: row.lineIndex, content: row.content ?? '' }
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENT_READS }, worker))
    return out.filter(Boolean)
  }

  /**
   * Switch the text to an alternate version (or back to the merged text with null).
   * Ids, lineIndex and the table's length stay, so the reader stays put. The old text
   * stays SHOWN until the new text replaces it (a blank row would collapse and lose the
   * position), but no longer counts as loaded: the scroller re-asking its window (its
   * `rowSourceVersion`) fetches the new text.
   */
  function setVersion(versionId: number | null) {
    if (activeVersionId.value === versionId) return
    // Set first: in-flight fetches fence on it and are discarded when they land.
    activeVersionId.value = versionId
    inFlight = []
    lines.value.markAllStale()
  }

  async function load(id: number) {
    currentBookId = id
    lines.value = new LinesTable()
    inFlight = []
    anchorsByLine.clear()
    notesByLine.clear()
    userNotesByLine.clear()
    userHighlightsByLine.clear()
    // The marker treatments scan the whole book's links: ask now, alongside the first text.
    void options.wordLinkTreatments?.(id)
    versions.value = []
    activeVersionId.value = null
    hebrewBooksEditions.value = []
    hebrewBooksTalmudPdfPath.value = null
    hebrewBooksTalmudPdfDownloadable.value = false
    lineCharacterCounts.value = null
    void getLineCharCounts(id)
      .then((counts) => { if (currentBookId === id) lineCharacterCounts.value = counts?.length ? counts : null })
      .catch(() => { /* the bar's measured fallback stands */ })

    let metadataFailed = false
    const metadataPromise = getBookById(id).catch(() => {
      metadataFailed = true
      return undefined
    })

    // No text here: the view asks for the window it opens on (ensureLines / prefetch).
    const book = await metadataPromise
    if (currentBookId !== id) return

    const totalLines = book?.totalLines ?? 0
    hasTeamim.value = !!(book?.hasTeamim)
    isCommentary.value = !!(book?.isCommentary)
    title.value = book?.title ?? ''
    categoryPath.value = book?.categoryPath ?? []
    protection.value = book?.protection ?? null
    publisherBanner.value = book?.publisherBanner ?? null
    // Fail OPEN on a metadata error: false would silently hide the controls.
    hasCommentaries.value = metadataFailed || !!(
      book?.hasTargumConnection ||
      book?.hasReferenceConnection ||
      book?.hasSourceConnection ||
      book?.hasCommentaryConnection ||
      book?.hasOtherConnection
    )
    hasRelatedBooks.value = metadataFailed || !!(
      book?.hasSourceConnection ||
      book?.hasTargumConnection ||
      book?.hasCommentaryConnection
    )

    lines.value.growTo(totalLines)
    linesWritten()

    // Toolbar-only extras: trail the text; a failure just hides the control.
    void getHebrewBooksEditions(id, useSettingsStore().hebrewBooksLocalFolder || null).then((result) => {
      if (currentBookId !== id) return
      hebrewBooksEditions.value = result.editions
      hebrewBooksTalmudPdfPath.value = result.talmudPdfPath
      hebrewBooksTalmudPdfDownloadable.value = result.talmudPdfDownloadable
    }, (error) => console.error(`[book-view] book ${id}: reading the HebrewBooks editions failed`, error))
    try {
      const rows = await getBookVersions(id)
      if (currentBookId === id) versions.value = rows
    } catch {
      if (currentBookId === id) versions.value = []
    }
  }

  watch(
    () => bookId(),
    (id) => {
      if (id != null) load(id)
    },
    { immediate: true },
  )

  const lineDecorations: LineDecorations = {
    anchorsFor: (lineId) => anchorsByLine.get(lineId) ?? NO_ANCHORS,
    notesFor: (lineId) => notesByLine.get(lineId) ?? NO_NOTES,
    hasUserAnnotations: (lineId) => userNotesByLine.has(lineId),
    userNotesFor: (lineId) => userNotesByLine.get(lineId) ?? NO_USER_NOTES,
    userHighlightsFor: (lineId) => userHighlightsByLine.get(lineId) ?? NO_USER_HIGHLIGHTS,
    userNoteById: (noteId) => {
      for (const list of userNotesByLine.values()) for (const note of list) if (note.id === noteId) return note
      return undefined
    },
  }

  return {
    lineDecorations,
    lines, linesRevision, prefetch, ensureLines, ensureLineIds, readLines,
    hasCommentaries, hasRelatedBooks, hasTeamim, isCommentary, title, categoryPath, protection, publisherBanner, lineCharacterCounts,
    versions, activeVersionId, setVersion,
    hebrewBooksEditions,
    hebrewBooksTalmudPdfPath,
    hebrewBooksTalmudPdfDownloadable,
  }
}
