import { onScopeDispose, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { isFastDocViewSourceChangedError, type FastDocViewApi, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'
import { firstAtOrAfter, type FastDocViewNotesTold } from './fastDocViewLists'
import type { FastDocViewPlacedNote } from './useFastDocViewDocument'
import { logged } from '@/utils/errorLog'

/** Notes kept near the notes pane's window (each a note's HTML). Several windows; never all notes. */
export const FAST_DOC_VIEW_NOTE_CACHE_CAPACITY = 800
/** Largest single notes request (the service clamps to 100); a longer missing span goes in pieces. */
export const FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST = 100
/** Notes fetched beyond each ask, in the reader's direction (inside the cache capacity). */
const NOTES_READ_AHEAD = 60
/** While a first open builds its index, the note -> block list is refreshed at most this often (ms). */
const NOTE_BLOCKS_REFRESH_MS = 500

/** A note row of the notes pane: its index among all the document's notes (body order). */
export type FastDocViewIndexedNote = FastDocViewPlacedNote & { index: number }

export interface FastDocViewNotesOptions {
  api: FastDocViewApi
  summary: Ref<FastDocViewSummary | null>
  /** The notes pane's mounted rows: never evicted. */
  retainedRanges?: () => ReadonlyArray<readonly [number, number]>
  /** A failed call: reopens on a "source changed" error (true), else false - useFastDocViewDocument's reopenIfSourceChanged. */
  reopenIfSourceChanged?: (caught: unknown, documentId: string) => Promise<boolean>
}

/**
 * The notes pane's own row source: every note of the document in body order, as rows of
 * a WindowedScroller (the same concept as the text pane's blocks). Holds only an Int32 per
 * note (the block holding its reference - index data, no text) and a bounded cache of the
 * notes' HTML near the pane's window. While a first open builds its index, the rows are the
 * notes known so far (the count only grows; never an estimate).
 */
export function useFastDocViewNotes(options: FastDocViewNotesOptions) {
  const { api } = options
  // reactive per note (the text's block cache does the same): a stored note wakes only its own row
  const cache = new FastDocViewBlockCache<FastDocViewIndexedNote>(FAST_DOC_VIEW_NOTE_CACHE_CAPACITY, shallowReactive(new Map()), 0.9)
  /** Per known note (body order): the block holding its reference. Non-decreasing. */
  const noteBlocks = shallowRef<Int32Array>(new Int32Array(0))
  const noteCount = ref(0)
  /** Cached notes fetched before the note -> block list reached them (their blockIndex is not known yet). */
  const unplacedNotes = new Set<number>()
  /** Note fetches under way: an overlapping ask waits for them instead of asking again. */
  type InFlightNotes = { start: number; end: number; documentId: string; notes: Promise<FastDocViewIndexedNote[]> }
  const inFlight = new Set<InFlightNotes>()
  /** Bumped when the notes are replaced under the same indexes (a reopen) - the scroller's rowSourceVersion. */
  const contentVersion = ref(0)
  /** Bumped when provisional notes are marked stale (the text's refetchVersion): with contentVersion, the scroller's rowSourceVersion. */
  const refetchVersion = ref(0)
  /** Once the index is final: notes drawn provisionally stay shown but are fetched again (the blocks' refresh, same signal). */
  function refetchProvisionalNotes() {
    if (cache.markStaleWhere((note) => note.provisional === true) > 0) refetchVersion.value++
  }

  /** The document the list is of, and the one it was last asked for. */
  const loadedFor = shallowRef<string | null>(null)
  let requestedFor: string | null = null
  /** The list is of before an edit or a save: it stays shown until the whole new one is there. */
  const isListStale = ref(false)
  let listRequest = 0
  let refreshTimer: ReturnType<typeof setTimeout> | null = null
  let refreshing: Promise<void> | null = null
  /** Reference lookups waiting for their block's notes (whenBlockNotesKnown): released when the page closes. */
  const pendingWaits = new Set<() => void>()

  async function refreshNoteBlocks(documentId: string) {
    const request = ++listRequest
    const isWhole = isListStale.value || loadedFor.value !== documentId
    const isCurrent = () => request === listRequest && options.summary.value?.documentId === documentId
    try {
      // only the notes not known yet (the list grows at its end while the index builds)
      const known = isWhole ? new Int32Array(0) : noteBlocks.value
      const added = await api.noteBlocks(documentId, known.length)
      if (!isCurrent()) return
      if (isWhole) {
        // the notes cached under the old indexes stay drawn until they are fetched again
        isListStale.value = false
        loadedFor.value = documentId
        unplacedNotes.clear()
        cache.markStaleWhere(() => true)
        contentVersion.value++
      } else if (added.length === 0) return
      const blocks = new Int32Array(known.length + added.length)
      blocks.set(known)
      blocks.set(added, known.length)
      noteBlocks.value = blocks
      noteCount.value = blocks.length
      // notes fetched before the list reached them carry no block yet: fetched again now that it is known (shown meanwhile)
      const placed = [...unplacedNotes].filter((index) => index < blocks.length)
      for (const index of placed) unplacedNotes.delete(index)
      if (placed.length && cache.markStale(placed) > 0) refetchVersion.value++
    } catch (caught) {
      // The notes pane is a convenience: the text reads without it. A changed file reopens (the new summary reloads the list).
      if (isWhole && isCurrent()) {
        clearList()
        loadedFor.value = documentId
      }
      void options.reopenIfSourceChanged?.(caught, documentId)
    }
  }

  /** A note-list refresh is under way: the known notes may still grow. */
  const isRefreshing = ref(false)
  function startRefresh(documentId: string) {
    isRefreshing.value = true
    const started = refreshNoteBlocks(documentId).finally(() => {
      // a refresh a reload started since is still under way: it ends the refreshing state itself
      if (refreshing !== started) return
      refreshing = null
      isRefreshing.value = false
    })
    refreshing = started
  }

  function scheduleRefresh(documentId: string) {
    if (refreshTimer) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      startRefresh(documentId)
    }, NOTE_BLOCKS_REFRESH_MS)
  }

  // A new document (or a reopen): start over. Grown note counts (index building): refresh the list.
  watch(
    () => {
      const summary = options.summary.value
      return summary ? [summary.documentId, summary.footnoteCount + summary.endnoteCount, summary.isIndexComplete] as const : null
    },
    (state, previous) => {
      // a new summary object with the same three facts (a heading count corrected, a save's new copy elsewhere): nothing to do
      if (state && previous && state.every((fact, i) => fact === previous[i])) return
      if (!state) {
        reset()
        return
      }
      const [documentId, total, isComplete] = state
      if (documentId !== requestedFor) {
        // the copy a save opened, its index not built to the end yet: the list stays as it is until then (a pane closed for that
        // moment grew the text's viewport: what a find had just centred was no longer in the middle)
        if (!isComplete && noteCount.value > 0) {
          isListStale.value = true
          requestedFor = documentId
          return
        }
        if (total > 0 && noteCount.value > 0) isListStale.value = true
        else {
          reset()
          loadedFor.value = documentId
          contentVersion.value++
        }
        requestedFor = documentId
        if (total > 0) startRefresh(documentId)
        return
      }
      if (isComplete) {
        refetchProvisionalNotes()
        if (refreshTimer) clearTimeout(refreshTimer)
        refreshTimer = null
        startRefresh(documentId)
      } else if (total > noteCount.value) scheduleRefresh(documentId)
    },
    { immediate: true },
  )

  // The pane's page closed: no refresh may fire after it.
  onScopeDispose(() => {
    for (const done of [...pendingWaits]) done()   // a reference waiting for its note gives up with the page
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
  })

  /** Bumped by `reload`: answers to note fetches begun before an edit of the notes are not stored. */
  let notesGeneration = 0

  /**
   * The notes were edited (a note made, deleted, renumbered or its text changed: the editing copy's note version moved):
   * the note -> block list (index data, an Int32 per note) is taken as the edit told it, or read again; what is drawn stays until then.
   */
  function reload(told?: FastDocViewNotesTold) {
    const documentId = options.summary.value?.documentId
    if (!documentId) return
    notesGeneration++
    for (const span of [...inFlight]) inFlight.delete(span)
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    if (told) {
      takeTold(documentId, told)
      return
    }
    isListStale.value = true
    requestedFor = documentId
    startRefresh(documentId)
  }

  /** The list an edit told, in place of the one held: the notes before the edit's blocks are untouched, those after move with their texts. */
  function takeTold(documentId: string, { blocks, changed }: FastDocViewNotesTold) {
    // a list being read is of before this one
    listRequest++
    refreshing = null
    isRefreshing.value = false
    requestedFor = documentId
    const before = noteBlocks.value
    let isRedrawn = true
    const from = changed ? firstAtOrAfter(before.length, (place) => before[place]!, changed.first) : 0
    const to = changed ? firstAtOrAfter(before.length, (place) => before[place]!, changed.oldLast + 1) : 0
    const end = blocks.length - (before.length - to)      // where the later notes start now
    if (changed && loadedFor.value === documentId && !isListStale.value && end >= from) {
      cache.splice(from, to - 1, end - 1, (note, index) => ({ ...note, index }))
      // a note more or less: the later ones show other numbers, so they are fetched again when shown
      const marked = end !== to ? cache.markStaleWhere((note) => note.index >= from) : cache.markStaleRange(from, end - 1)
      isRedrawn = end !== to || marked > 0
    } else cache.markStaleWhere(() => true)
    isListStale.value = false
    loadedFor.value = documentId
    unplacedNotes.clear()
    noteBlocks.value = blocks
    noteCount.value = blocks.length
    if (isRedrawn) refetchVersion.value++
  }

  /** A note's text was edited, the list the same: the cached notes stay shown and are fetched again when asked. */
  function refetchTexts() {
    notesGeneration++
    for (const span of [...inFlight]) inFlight.delete(span)
    if (cache.markStaleWhere(() => true) > 0) refetchVersion.value++
  }

  function reset() {
    if (refreshTimer) clearTimeout(refreshTimer)
    refreshTimer = null
    loadedFor.value = null
    requestedFor = null
    listRequest++
    clearList()
  }
  function clearList() {
    isListStale.value = false
    noteBlocks.value = new Int32Array(0)
    noteCount.value = 0
    cache.clear()
    unplacedNotes.clear()
  }

  /** Fetches notes [first, end) in requests of at most 100, each registered as in flight; resolves to the fetched notes. */
  function fetchSpan(first: number, end: number, focus: readonly [number, number]): Promise<FastDocViewIndexedNote[]> {
    const documentId = options.summary.value?.documentId
    if (!documentId) return Promise.reject(new Error('FastDocView: document closed'))
    const requests: Promise<FastDocViewIndexedNote[]>[] = []
    let previous: Promise<FastDocViewIndexedNote[] | null> = Promise.resolve(null)
    for (let start = first; start < end; start += FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST) {
      const count = Math.min(FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST, end - start)
      // the previous piece came back short (clamped to the notes known so far): nothing more to ask
      const request = previous.then((before) => (before && before.length === 0 && start > first) ? [] : fetchRequest(documentId, start, count, focus))
      previous = request.then((notes) => (notes.length < count ? [] : notes))
      previous.catch(() => {})      // (the request itself tells of its failure, below)
      const span: InFlightNotes = { start, end: start + count, documentId, notes: request }
      inFlight.add(span)
      void request.then(() => inFlight.delete(span), () => inFlight.delete(span))
      requests.push(request)
    }
    return Promise.all(requests).then((parts) => parts.flat())
  }

  async function fetchRequest(documentId: string, start: number, count: number, focus: readonly [number, number]): Promise<FastDocViewIndexedNote[]> {
    const generation = notesGeneration
    const fetched = await api.notes(documentId, start, count)
    if (options.summary.value?.documentId !== documentId) throw new Error('FastDocView: document replaced')
    // the notes were edited meanwhile (reload): this answer describes the notes before the edit - asked again
    if (generation !== notesGeneration) return fetchRequest(documentId, start, count, focus)
    const blocks = noteBlocks.value
    const notes = fetched.map((note, offset) => ({ ...note, index: start + offset, blockIndex: blocks[start + offset] ?? 0 }))
    for (const note of notes) {
      if (blocks[note.index] === undefined) unplacedNotes.add(note.index)
      else unplacedNotes.delete(note.index)
    }
    cache.store(notes, focus, options.retainedRanges?.() ?? [])
    // a fetch begun before the index completed may still bring provisional notes: those (only) are fetched again
    if (options.summary.value?.isIndexComplete) {
      const provisional = notes.filter((note) => note.provisional === true).map((note) => note.index)
      if (provisional.length && cache.markStale(provisional) > 0) refetchVersion.value++
    }
    return notes
  }

  /** Notes [start, end) from the cache, the fetches under way (waited for) and new fetches for the rest; `found` gets each. */
  async function acquire(start: number, end: number, focus: readonly [number, number], found?: Map<number, FastDocViewIndexedNote>) {
    const documentId = options.summary.value?.documentId
    const take = (notes: readonly FastDocViewIndexedNote[]) => {
      if (found) for (const note of notes) if (note.index >= start && note.index < end) found.set(note.index, note)
    }
    for (let round = 0; round < 2; round++) {
      const waits: Promise<FastDocViewIndexedNote[]>[] = []
      const own: [number, number][] = []
      for (const [spanStart, spanEnd] of cache.missingSpans(start, end)) {
        let at = spanStart
        const covering = [...inFlight].filter((span) => span.documentId === documentId && span.start < spanEnd && span.end > spanStart)
          .sort((first, second) => first.start - second.start)
        for (const span of covering) {
          if (span.start > at) own.push([at, span.start])
          waits.push(span.notes)
          at = Math.max(at, span.end)
        }
        if (at < spanEnd) own.push([at, spanEnd])
      }
      if (found) for (let index = start; index < end; index++) if (cache.isFresh(index)) found.set(index, cache.get(index)!)
      if (!waits.length && !own.length) return
      await Promise.all([
        ...own.map(([spanStart, spanEnd]) => fetchSpan(spanStart, spanEnd, focus).then(take)),
        ...waits.map((wait) => wait.then(take, () => {})),
      ])
      if (!waits.length) return
    }
  }

  /** Notes [first, first + count) (body order) for a reader other than the pane (the Pages view): the same cache and fetches. */
  async function readNotes(first: number, count: number): Promise<FastDocViewIndexedNote[]> {
    const end = first + count
    if (end <= first) return []
    const found = new Map<number, FastDocViewIndexedNote>()
    const documentId = options.summary.value?.documentId
    try {
      await acquire(first, end, [first, end], found)
    } catch (caught) {
      if (documentId) void options.reopenIfSourceChanged?.(caught, documentId)
      throw caught
    }
    const notes: FastDocViewIndexedNote[] = []
    for (let index = first; index < end; index++) { const note = found.get(index); if (note) notes.push(note) }
    return notes
  }

  /**
   * The notes of blocks [firstBlock, endBlock), grouped by block (body order). `noteCounts` (block -> how many note
   * references the block's HTML holds, from its note keys): waits only for blocks that have notes, until the note list
   * lists that many for each (or is final).
   */
  async function notesOfBlocks(firstBlock: number, endBlock: number, noteCounts: ReadonlyMap<number, number>): Promise<Map<number, FastDocViewIndexedNote[]>> {
    const grouped = new Map<number, FastDocViewIndexedNote[]>()
    if (noteCounts.size === 0) return grouped
    const documentId = options.summary.value?.documentId
    const isSettled = () => {
      const summary = options.summary.value
      if (summary?.documentId !== documentId) return true
      if (isListStale.value || (documentId && loadedFor.value !== documentId)) return false      // the list is still the one before
      if (summary?.isIndexComplete && !isRefreshing.value && refreshTimer == null) return true
      for (const [block, count] of noteCounts) {
        const [first, end] = notesOfBlock(block)
        if (end - first < count) return false
      }
      return true
    }
    if (!isSettled()) {
      await new Promise<void>((resolve) => {
        const done = () => { stop(); pendingWaits.delete(done); resolve() }
        const stop = watch(isSettled, (settled) => { if (settled) done() }, { flush: 'post' })
        pendingWaits.add(done)
      })
    }
    // a save gave the blocks a new document id meanwhile: the list waited for is gone, the new one is asked
    const isReplaced = () => !!options.summary.value && options.summary.value.documentId !== documentId
    if (isReplaced()) return notesOfBlocks(firstBlock, endBlock, noteCounts)
    const first = firstNoteAtOrAfter(firstBlock)
    const end = firstNoteAtOrAfter(endBlock)
    const notes = await readNotes(first, end - first)
    if (isReplaced()) return notesOfBlocks(firstBlock, endBlock, noteCounts)
    for (const note of notes) {
      // the list as known now (a note cached before the list reached it carries no block of its own)
      const block = noteBlocks.value[note.index] ?? note.blockIndex
      let list = grouped.get(block)
      if (!list) grouped.set(block, (list = []))
      list.push(note)
    }
    return grouped
  }

  /**
   * Resolves once note `index` is known (the note list still being built has reached it), or
   * once it is known it never will be: the index is complete and no refresh is pending, or the
   * document went away. Post-flush, so the scroller's count has caught up when a landing reads it.
   */
  function whenNoteKnown(index: number): Promise<void> {
    const documentId = options.summary.value?.documentId
    const isSettled = () => {
      const summary = options.summary.value
      if ((noteCount.value > index && !isListStale.value) || summary?.documentId !== documentId) return true
      return !!summary?.isIndexComplete && !isRefreshing.value && refreshTimer == null
    }
    if (isSettled()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const stop = watch(isSettled, (settled) => {
        if (!settled) return
        stop()
        resolve()
      }, { flush: 'post' })
    })
  }

  /**
   * Resolves once every note of block `blockIndex` is in the note list: a known note lies past the
   * block (the list is in body order), or the list is final (index complete, no refresh pending),
   * or the document went away. A reference clicked on a first open - its block rendered before the
   * note list caught up (a Word 2003 XML file is translated, then indexed) - waits for its note
   * instead of finding none.
   */
  function whenBlockNotesKnown(blockIndex: number): Promise<void> {
    const documentId = options.summary.value?.documentId
    const isSettled = () => {
      const summary = options.summary.value
      const blocks = noteBlocks.value
      if (summary?.documentId !== documentId || (!isListStale.value && blocks.length > 0 && blocks[blocks.length - 1]! > blockIndex)) return true
      return !!summary?.isIndexComplete && !isRefreshing.value && refreshTimer == null
    }
    if (isSettled()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const done = () => { stop(); pendingWaits.delete(done); resolve() }
      const stop = watch(isSettled, (settled) => { if (settled) done() }, { flush: 'post' })
      pendingWaits.add(done)
    })
  }

  let lastEnsureStart = 0

  /** The notes scroller's row source: resolves once notes [start, end) are cached. */
  async function ensureNotes(start: number, end: number): Promise<void> {
    await whenNoteKnown(start)
    const clampedEnd = Math.min(end, noteCount.value)
    const focus = [start, clampedEnd] as const
    const documentId = options.summary.value?.documentId
    const isGoingBack = start < lastEnsureStart
    lastEnsureStart = start
    try {
      await acquire(start, clampedEnd, focus)
      // Read ahead in the reader's direction, without waiting: the next extension finds the notes cached.
      const aheadStart = isGoingBack ? Math.max(0, start - NOTES_READ_AHEAD) : clampedEnd
      const aheadEnd = isGoingBack ? start : Math.min(noteCount.value, clampedEnd + NOTES_READ_AHEAD)
      if (aheadEnd > aheadStart && options.summary.value?.documentId === documentId) {
        void acquire(aheadStart, aheadEnd, focus).catch(logged('useFastDocViewNotes: read-ahead'))
      }
    } catch (caught) {
      // A changed file reopens; the new summary resets these rows.
      if (!isFastDocViewSourceChangedError(caught)) throw caught
      if (documentId) void options.reopenIfSourceChanged?.(caught, documentId)
    }
  }

  function noteAt(index: number): FastDocViewIndexedNote | undefined {
    const note = cache.get(index), block = noteBlocks.value[index]
    // the list says where a note is: an edit before it moves it, its text unread
    return !note || block === undefined || block === note.blockIndex ? note : { ...note, blockIndex: block }
  }

  /** The first note whose reference is at or after block `blockIndex` (noteCount when none). */
  function firstNoteAtOrAfter(blockIndex: number): number {
    const blocks = noteBlocks.value
    let low = 0
    let high = blocks.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (blocks[middle]! < blockIndex) low = middle + 1
      else high = middle
    }
    return low
  }

  /** The notes whose references sit in block `blockIndex`: [first, end). */
  function notesOfBlock(blockIndex: number): [number, number] {
    return [firstNoteAtOrAfter(blockIndex), firstNoteAtOrAfter(blockIndex + 1)]
  }

  /**
   * The index of the note a reference in block `blockIndex` points at: the notes of that block
   * are fetched (a handful) and matched by kind / number / label; `occurrence` (the reference's
   * place among the block's references) is the fallback. Null when the note is not known yet.
   */
  async function findNote(blockIndex: number, occurrence: number, matches: (note: FastDocViewIndexedNote) => boolean): Promise<number | null> {
    await whenBlockNotesKnown(blockIndex)
    const [first, end] = notesOfBlock(blockIndex)
    if (first >= end) return null
    await ensureNotes(first, end).catch(logged('useFastDocViewNotes: ensureNotes'))
    for (let index = first; index < end; index++) {
      const note = cache.get(index)
      if (note && matches(note)) return index
    }
    return Math.min(first + occurrence, end - 1)
  }

  return {
    reload,
    refetchTexts,
    /** The note list is being read again. */
    isRefreshing,
    noteCount,
    contentVersion,
    refetchVersion,
    ensureNotes,
    noteAt,
    noteBlockAt: (index: number) => noteBlocks.value[index],
    firstNoteAtOrAfter,
    findNote,
    readNotes,
    notesOfBlocks,
    /** For tests and diagnostics: how many notes' HTML are held. */
    cachedNoteCount: () => cache.size,
  }
}
