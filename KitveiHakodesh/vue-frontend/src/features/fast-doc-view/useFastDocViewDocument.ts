import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import {
  isFastDocViewSourceChangedError,
  type FastDocViewApi,
  type FastDocViewBlock,
  type FastDocViewHeading,
  type FastDocViewNote,
  type FastDocViewScanState,
  type FastDocViewSection,
  type FastDocViewSummary,
} from '@/webview-host/fastDocViewApi'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'
import { logged } from '@/utils/errorLog'
import { acquireSharedOpen, cancelSharedOpen, releaseSharedOpen, retireSharedOpen } from './fastDocViewSharedOpens'

/** Blocks kept near the window. A window is a few dozen blocks; this is several windows. */
export const FAST_DOC_VIEW_BLOCK_CACHE_CAPACITY = 800
/** Largest single blocks request; a longer missing span is asked for in pieces. */
export const FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST = 100
/** Blocks fetched beyond each ask, in the reader's direction (well inside the cache capacity). */
export const FAST_DOC_VIEW_READ_AHEAD_BLOCKS = 100
/** Index-building step on a first open: the most blocks one fastDocViewScan call may index.
 * The service also stops each call after a few ms, so a block fetch never waits long behind it. */
export const FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN = 5000
/** A failed scan call is retried after these delays (ms); after the last one the index stops
 * growing and `indexBuildFailed` is set. A changed file is not retried here (it reopens). */
export const FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS: readonly number[] = [500, 1000, 2000, 4000, 8000]

/** A fetch that lost its document (closed, replaced, reopened meanwhile): the scroller just asks again - never shown. */
export class FastDocViewStaleFetchError extends Error {}

/** A note with the block whose text references it - for jumping between reference and note. */
export type FastDocViewPlacedNote = FastDocViewNote & { blockIndex: number }

export interface FastDocViewDocumentOptions {
  api: FastDocViewApi
  /** The ranges that must stay cached whatever the budget (mounted window, pinned rows). */
  retainedRanges?: () => ReadonlyArray<readonly [number, number]>
  cacheCapacity?: number
}

/**
 * One open FastDocView document: open/close, the bounded block cache behind the
 * scroller's `ensureRows`, and the outline (headings), row weights and notes.
 * Holds blocks near the window only - never the document's whole text.
 */
export function useFastDocViewDocument(options: FastDocViewDocumentOptions) {
  const { api } = options
  // A reactive Map: a row reading block i (blockAt) wakes only when block i is stored, replaced or dropped - a read-ahead
  // store of blocks off screen redraws nothing. Trimmed to 90 % of the capacity, so a full cache sorts once per many stores.
  const cache = new FastDocViewBlockCache(
    options.cacheCapacity ?? FAST_DOC_VIEW_BLOCK_CACHE_CAPACITY,
    shallowReactive(new Map<number, FastDocViewBlock>()),
    0.9,
  )

  const summary = shallowRef<FastDocViewSummary | null>(null)
  const blockCount = ref(0)
  /** False while a first open is still building its index; the count only grows meanwhile. */
  const isIndexComplete = ref(true)
  /** The background index build gave up after its retries: the count stops at what is known. */
  const indexBuildFailed = ref(false)
  const headings = shallowRef<FastDocViewHeading[]>([])
  const weights = shallowRef<Int32Array | null>(null)
  /** Page text width per section (block order); empty until loaded. */
  const sections = shallowRef<FastDocViewSection[]>([])
  const isLoading = ref(false)
  const error = ref<unknown>(null)
  /** A block fetch (or the reopen after a change on disk) failed after the document was shown: the page shows
   * a banner over the text with a retry. Cleared by `retryRead` and by every open. */
  const readError = ref<unknown>(null)
  /** The failure came from reopening the file (moved, deleted, now unreadable): a retry opens it again. */
  let readErrorNeedsReopen = false
  /** Bumped when cached content is replaced under the same indexes (a reopen) - the scroller's rowSourceVersion. */
  const contentVersion = ref(0)
  /** Bumped when provisional blocks (drawn before the index was final) are marked stale - the scroller asks
   * for its window again and fetches only them; with contentVersion, the scroller's rowSourceVersion. */
  const refetchVersion = ref(0)
  /** Marks provisional blocks stale once the index is final, so they are fetched again; they stay shown
   * until the new copy arrives (the scroller holds the reader's row through the height change). */
  function refetchProvisionalBlocks() {
    if (cache.markStaleWhere((block) => block.provisional === true) > 0) refetchVersion.value++
  }
  /** Block fetches under way: a later ask for an overlapping range waits for them instead of asking again. */
  type InFlightSpan = { start: number; end: number; documentId: string; blocks: Promise<FastDocViewBlock[]> }
  const inFlight = new Set<InFlightSpan>()

  let openedPath: string | null = null
  /** This view attached to a copy another view opened (fastDocViewSharedOpens). */
  let attachedCopy = false
  let openGeneration = 0
  let reopening: Promise<void> | null = null
  /** Block fetches in flight: the index scan waits while any is pending, so the screen comes first. */
  let pendingFetches = 0
  let fetchesIdle: Promise<void> | null = null
  let resolveFetchesIdle: (() => void) | null = null

  function beginFetch() {
    if (pendingFetches++ === 0) fetchesIdle = new Promise((resolve) => (resolveFetchesIdle = resolve))
  }
  function endFetch() {
    if (--pendingFetches === 0) {
      resolveFetchesIdle?.()
      fetchesIdle = null
      resolveFetchesIdle = null
    }
  }

  /**
   * Opens `path`. `reachIndex` (a restored position): while the index is incomplete, scan
   * until that block is known BEFORE the document is shown, or the reader lands elsewhere.
   */
  // The open still running in the service, if any: a new open or the page going away cancels it there,
  // so a big file's first index work stops instead of finishing for nobody.
  let pendingOpenId: string | null = null
  let openCounter = 0
  async function openInService(path: string) {
    const openId = `${Date.now().toString(36)}-${++openCounter}-${Math.random().toString(36).slice(2)}`
    pendingOpenId = openId
    try {
      try {
        return await acquireSharedOpen(api, path, openId)
      } catch (caught) {
        // the file changed again while the open read it (a first lookup, e.g. its stylesheet): open it once more
        if (!isFastDocViewSourceChangedError(caught) || pendingOpenId !== openId) throw caught
        return await acquireSharedOpen(api, path, openId)
      }
    } finally {
      if (pendingOpenId === openId) pendingOpenId = null
    }
  }
  function cancelPendingOpen() {
    const openId = pendingOpenId
    if (!openId) return
    pendingOpenId = null
    cancelSharedOpen(api, openId)
  }

  async function open(path: string, openOptions: { reachIndex?: number } = {}, isRetry = false): Promise<void> {
    const generation = ++openGeneration
    cancelPendingOpen()
    await closeCurrent()
    if (generation !== openGeneration) return
    openedPath = path
    isLoading.value = true
    error.value = null
    readError.value = null
    readErrorNeedsReopen = false
    try {
      const opened = await openInService(path)
      if (generation !== openGeneration) {
        void releaseSharedOpen(api, opened.documentId).catch(logged('useFastDocViewDocument: api.close'))
        return
      }
      let summaryToShow: FastDocViewSummary = opened
      const reachIndex = openOptions.reachIndex ?? 0
      let complete = opened.isIndexComplete
      let known = opened.blockCount
      while (!complete && known <= reachIndex) {
        const state = await api.scan(opened.documentId, FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN)
        if (generation !== openGeneration) {
          void releaseSharedOpen(api, opened.documentId).catch(logged('useFastDocViewDocument: api.close'))
          return
        }
        complete = state.isIndexComplete
        known = Math.max(known, state.knownBlockCount)
        summaryToShow = withScanState(summaryToShow, state)
      }
      applySummary(summaryToShow)
      attachedCopy = opened.attached
      if (attachedCopy) void loadSharedSections(opened.documentId, generation)
      void loadOutline(opened.documentId, generation)
      if (!summaryToShow.isIndexComplete) void buildIndexInBackground(opened.documentId, generation)
    } catch (caught) {
      // changed on disk while the first open scanned to the restored block: open it again, once
      if (generation === openGeneration && !isRetry && isFastDocViewSourceChangedError(caught)) return await open(path, openOptions, true)
      if (generation === openGeneration) error.value = caught
    } finally {
      if (generation === openGeneration) isLoading.value = false
    }
  }

  function applySummary(opened: FastDocViewSummary) {
    summary.value = opened
    blockCount.value = opened.blockCount
    isIndexComplete.value = opened.isIndexComplete
    // The margins come with the open reply, so the first paint already has them (no jump).
    if (opened.sections?.length) sections.value = opened.sections
    cache.clear()
  }

  /** A shared copy: a scan tells new sections once per copy (to whichever view scanned), so each view asks for them. */
  async function loadSharedSections(documentId: string, generation: number) {
    try {
      const loaded = await api.sections(documentId)
      if (generation !== openGeneration || summary.value?.documentId !== documentId) return
      if (loaded.length && !sameSections(loaded, sections.value)) sections.value = loaded
    } catch (caught) {
      void reopenIfSourceChanged(caught, documentId)
    }
  }

  async function loadOutline(documentId: string, generation: number) {
    try {
      // Sections (the margins) are not fetched here: they arrive with the open and scan replies.
      // Weights only once the index is complete: rowWeights takes them only when they cover every block.
      const withWeights = summary.value?.documentId === documentId && summary.value.isIndexComplete
      const [loadedHeadings, loadedWeights] = await Promise.all([api.headings(documentId), withWeights ? api.weights(documentId) : Promise.resolve(null)])
      if (generation !== openGeneration || summary.value?.documentId !== documentId) return
      headings.value = loadedHeadings
      weights.value = loadedWeights
    } catch (caught) {
      // The outline is a convenience: the text reads without it. A changed file reopens (which loads it again).
      void reopenIfSourceChanged(caught, documentId)
    }
  }

  /**
   * A first open returns after its first blocks: keep building the index, one scan call at a
   * time, until it is complete. Stops when the document is replaced, closed or a call fails
   * (a changed file reopens). On completion the outline and
   * weights are fetched again in full.
   */
  function sameSections(first: readonly FastDocViewSection[], second: readonly FastDocViewSection[] | undefined): boolean {
    if (!second || first.length !== second.length) return false
    return first.every((section, i) => {
      const other = second[i]!
      return section.firstBlockIndex === other.firstBlockIndex && section.textWidthTwips === other.textWidthTwips &&
        section.topMarginTwips === other.topMarginTwips && section.bottomMarginTwips === other.bottomMarginTwips
    })
  }

  function withScanState(current: FastDocViewSummary, state: FastDocViewScanState): FastDocViewSummary {
    // nothing new (most scan steps of a big file add blocks only below the known count's next change): the same object,
    // so nothing that reads the summary runs again
    const sectionsChanged = !!state.sections?.length && !sameSections(state.sections, current.sections)
    if (!sectionsChanged && state.knownBlockCount <= current.knownBlockCount && state.isIndexComplete === current.isIndexComplete &&
        state.footnoteCount === current.footnoteCount && state.endnoteCount === current.endnoteCount) return current
    return {
      ...current,
      blockCount: Math.max(current.blockCount, state.knownBlockCount),
      knownBlockCount: Math.max(current.knownBlockCount, state.knownBlockCount),
      isIndexComplete: state.isIndexComplete,
      footnoteCount: state.footnoteCount,
      endnoteCount: state.endnoteCount,
      sections: state.sections?.length ? state.sections : current.sections,
    }
  }

  async function buildIndexInBackground(documentId: string, generation: number) {
    const isCurrent = () => generation === openGeneration && summary.value?.documentId === documentId
    indexBuildFailed.value = false
    let failures = 0
    while (isCurrent() && !isIndexComplete.value) {
      // The screen first: never queue a scan call while a block fetch is waiting.
      while (fetchesIdle) await fetchesIdle
      if (!isCurrent()) return
      let state
      try {
        state = await api.scan(documentId, FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN)
        failures = 0
      } catch (caught) {
        // A changed file (or a forgotten id) reopens, which starts a new build; anything
        // else is retried with backoff, then reported.
        if (!isCurrent()) return
        if (isFastDocViewSourceChangedError(caught)) {
          void reopenIfSourceChanged(caught, documentId)
          return
        }
        if (failures >= FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS.length) {
          console.error('[FastDocView] index build stopped after retries', caught)
          indexBuildFailed.value = true
          return
        }
        await new Promise((resolve) => setTimeout(resolve, FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS[failures++]))
        continue
      }
      if (!isCurrent()) return
      // The count only grows: never move it back for a stale answer. Note counts grow too.
      if (state.knownBlockCount > blockCount.value) blockCount.value = state.knownBlockCount
      if (summary.value) {
        const next = withScanState(summary.value, state)
        if (next !== summary.value) summary.value = next
      }
      // the service sends sections only when they changed since its last reply (else an empty list)
      if (state.sections?.length && !sameSections(state.sections, sections.value)) sections.value = state.sections
      if (state.isIndexComplete) {
        isIndexComplete.value = true
        // Blocks drawn with what only the final index knows: marked stale, so the scroller asks for
        // the ones on screen again (only those - the rest are fetched when scrolled to).
        refetchProvisionalBlocks()
        // the copy may be shared: another view's scans can have taken its section news, so every view asks for the final sections
        void loadSharedSections(documentId, generation)
        await loadOutline(documentId, generation)
      }
    }
  }

  /** The file changed on disk (or the service forgot the id): open it again, once for all waiters. */
  function reopen(): Promise<void> {
    if (reopening) return reopening
    const path = openedPath
    const generation = openGeneration
    reopening = (async () => {
      try {
        if (!path) return
        const staleDocumentId = summary.value?.documentId
        if (staleDocumentId) retireSharedOpen(api, staleDocumentId)
        const opened = await openInService(path)
        if (generation !== openGeneration) {
          void releaseSharedOpen(api, opened.documentId).catch(logged('useFastDocViewDocument: api.close'))
          return
        }
        if (staleDocumentId) void releaseSharedOpen(api, staleDocumentId).catch(logged('useFastDocViewDocument: api.close'))
        applySummary(opened)
        attachedCopy = opened.attached
        if (attachedCopy) void loadSharedSections(opened.documentId, generation)
        contentVersion.value++
        void loadOutline(opened.documentId, generation)
        if (!opened.isIndexComplete) void buildIndexInBackground(opened.documentId, generation)
      } finally {
        reopening = null
      }
    })()
    return reopening
  }

  /**
   * Any call on the open document (notes, search, outline, bookmark, details, scan) that failed: a "source changed"
   * error for the document still shown reopens it (once for all waiters) and resolves true - the caller's rows and
   * results follow the new summary. A failed reopen (moved, deleted) shows the read error with its retry, as a block
   * fetch does. Other errors resolve false (the caller handles them).
   */
  async function reopenIfSourceChanged(caught: unknown, documentId: string | null | undefined): Promise<boolean> {
    if (!isFastDocViewSourceChangedError(caught)) return false
    // a reopen still finishing would hand back its own promise: wait for it, then decide on the document it left
    if (reopening) await reopening.catch(() => {})
    if (!documentId || summary.value?.documentId !== documentId) return true   // already reopened or replaced
    const generation = openGeneration
    try {
      await reopen()
    } catch (reopenFailure) {
      if (generation === openGeneration && !(reopenFailure instanceof FastDocViewStaleFetchError) && readError.value == null) {
        console.error('[FastDocView] reopening after a change on disk failed', reopenFailure)
        readError.value = reopenFailure
        readErrorNeedsReopen = true
      }
    }
    return true
  }

  /** Fetches [first, end) in requests of at most 100 blocks, all asked at once, each registered as in flight until it lands. Resolves to the fetched blocks. */
  function fetchSpan(first: number, end: number, focus: readonly [number, number]): Promise<FastDocViewBlock[]> {
    const documentId = summary.value?.documentId
    if (!documentId) return Promise.reject(new FastDocViewStaleFetchError('FastDocView: document closed'))
    const requests: Promise<FastDocViewBlock[]>[] = []
    for (let start = first; start < end; start += FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST) {
      const count = Math.min(FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST, end - start)
      // every piece asked at once (a long span - the Pages view's - does not wait a round trip per piece), each in flight until it lands
      const request = fetchRequest(documentId, start, count, focus)
      const span: InFlightSpan = { start, end: start + count, documentId, blocks: request }
      inFlight.add(span)
      void request.then(() => inFlight.delete(span), () => inFlight.delete(span))
      requests.push(request)
    }
    return Promise.all(requests).then((parts) => parts.flat())
  }

  async function fetchRequest(documentId: string, start: number, count: number, focus: readonly [number, number]): Promise<FastDocViewBlock[]> {
    beginFetch()
    let fetched
    try {
      fetched = await api.blocks(documentId, start, count)
    } finally {
      endFetch()
    }
    // Reopened or closed meanwhile: these blocks belong to the old document. The
    // reopen bumps contentVersion, so the scroller asks for its window again.
    if (summary.value?.documentId !== documentId) throw new FastDocViewStaleFetchError('FastDocView: document replaced')
    cache.store(fetched, focus, options.retainedRanges?.() ?? [])
    // a fetch begun before the index completed may still bring provisional blocks: those (only) are fetched again
    if (isIndexComplete.value) {
      const provisional = fetched.filter((block) => block.provisional === true).map((block) => block.index)
      if (provisional.length && cache.markStale(provisional) > 0) refetchVersion.value++
    }
    return fetched
  }

  /**
   * The blocks [start, end) from the cache, the fetches already under way (waited for, never asked again) and new
   * fetches for the rest. `found` receives every block (also one the cache trims before the caller reads it).
   */
  async function acquire(start: number, end: number, focus: readonly [number, number], found?: Map<number, FastDocViewBlock>) {
    const documentId = summary.value?.documentId
    const take = (blocks: readonly FastDocViewBlock[]) => {
      if (found) for (const block of blocks) if (block.index >= start && block.index < end) found.set(block.index, block)
    }
    // A waited fetch that failed (a read-ahead) leaves its blocks missing: the next round fetches them itself.
    for (let round = 0; round < 3; round++) {
      const waits: Promise<FastDocViewBlock[]>[] = []
      const own: [number, number][] = []
      for (const [spanStart, spanEnd] of cache.missingSpans(start, end)) {
        let at = spanStart
        // the in-flight fetches overlapping this span, in order; the gaps between them are fetched here
        const covering = [...inFlight].filter((span) => span.documentId === documentId && span.start < spanEnd && span.end > spanStart)
          .sort((first, second) => first.start - second.start)
        for (const span of covering) {
          if (span.start > at) own.push([at, span.start])
          waits.push(span.blocks)
          at = Math.max(at, span.end)
        }
        if (at < spanEnd) own.push([at, spanEnd])
      }
      if (!waits.length && !own.length) {
        if (found) for (let index = start; index < end; index++) if (!found.has(index)) { const block = cache.get(index); if (block) found.set(index, block) }
        return
      }
      const fetches = own.map(([spanStart, spanEnd]) => fetchSpan(spanStart, spanEnd, focus).then(take))
      // another ask's fetch failing is that ask's error; here it only means "fetch it yourself" on the next round
      await Promise.all([...fetches, ...waits.map((wait) => wait.then(take, () => {}))])
      if (summary.value?.documentId !== documentId) throw new FastDocViewStaleFetchError('FastDocView: document replaced')
      if (found && found.size === end - start) return
      // only another ask's fetch can have failed: with none waited for, what came is all there is (the service clamps to the
      // blocks it knows) - no extra rounds
      if (waits.length === 0) return
    }
    // still missing after three rounds (each fetch failed or was trimmed at once): one plain fetch, its error the caller's
    take(await fetchSpan(start, end, focus))
  }

  /**
   * Resolves once block `index` is known (the index still being built has reached it), or once
   * it is known it never will be: the index completed or stopped short of it, or the document
   * went away. Post-flush, so the scroller's count has caught up when a landing reads it.
   */
  function whenBlockKnown(index: number): Promise<void> {
    const documentId = summary.value?.documentId
    const isSettled = () =>
      blockCount.value > index || isIndexComplete.value || indexBuildFailed.value || summary.value?.documentId !== documentId
    if (isSettled()) return Promise.resolve()
    return new Promise<void>((resolve) => {
      const stop = watch(isSettled, (settled) => {
        if (!settled) return
        stop()
        resolve()
      }, { flush: 'post' })
    })
  }

  let lastEnsureStart = 0

  /**
   * Fetches the blocks beyond the asked range, in the reader's direction, without waiting: the next
   * extension of the window finds them cached, so a fast scroll never waits on a round trip.
   * Best effort - a failure is logged and the scroller's own ask retries.
   */
  function readAhead(start: number, end: number, isGoingBack: boolean, focus: readonly [number, number], generation: number) {
    const aheadStart = isGoingBack ? Math.max(0, start - FAST_DOC_VIEW_READ_AHEAD_BLOCKS) : end
    const aheadEnd = isGoingBack ? start : Math.min(blockCount.value, end + FAST_DOC_VIEW_READ_AHEAD_BLOCKS)
    if (aheadEnd <= aheadStart) return
    void (async () => {
      if (generation !== openGeneration) return
      await acquire(aheadStart, aheadEnd, focus)
    })().catch(logged('useFastDocViewDocument: read-ahead'))
  }

  /**
   * The scroller's row source: resolves once [start, end) is cached, rejects when it
   * cannot be had. A "source changed" error reopens the document and tries once more.
   */
  async function ensureBlocks(start: number, end: number): Promise<void> {
    if (!summary.value) throw new FastDocViewStaleFetchError('FastDocView: no document open')
    await whenBlockKnown(start)
    if (!summary.value) throw new FastDocViewStaleFetchError('FastDocView: no document open')
    const clampedEnd = Math.min(end, blockCount.value)
    const focus = [start, clampedEnd] as const
    const fetchMissing = () => acquire(start, Math.min(end, blockCount.value), focus)
    const generation = openGeneration
    const isGoingBack = start < lastEnsureStart
    lastEnsureStart = start
    try {
      try {
        await fetchMissing()
        readAhead(start, clampedEnd, isGoingBack, focus, generation)
      } catch (caught) {
        if (!isFastDocViewSourceChangedError(caught)) throw caught
        try {
          await reopen()
        } catch (reopenFailure) {
          if (generation === openGeneration && !(reopenFailure instanceof FastDocViewStaleFetchError)) readErrorNeedsReopen = true
          throw reopenFailure
        }
        await fetchMissing()
      }
    } catch (caught) {
      // the scroller only learns "not available"; the reader is told here (a stale fetch is just asked again)
      if (generation === openGeneration && !(caught instanceof FastDocViewStaleFetchError) && readError.value == null) {
        console.error('[FastDocView] reading blocks failed', caught)
        readError.value = caught
      }
      throw caught
    }
  }

  /** The reader's "try again" after a read failure: reopens when the reopen failed, else asks for the window again. */
  async function retryRead(): Promise<void> {
    if (readError.value == null) return
    const generation = openGeneration
    const needsReopen = readErrorNeedsReopen
    readError.value = null
    readErrorNeedsReopen = false
    if (!needsReopen) {
      refetchVersion.value++
      return
    }
    try {
      await reopen()
    } catch (caught) {
      if (generation !== openGeneration || caught instanceof FastDocViewStaleFetchError) return
      readError.value = caught
      readErrorNeedsReopen = true
    }
  }

  /** Block `index` when cached; reactive per block (the cache's Map is), so a row wakes only when its own block changes. */
  function blockAt(index: number): FastDocViewBlock | undefined {
    return cache.get(index)
  }

  /**
   * Blocks [first, first + count) for a reader other than the scroller (the Pages view, copy, read aloud): the SAME cache
   * and in-flight fetches as the rows, so a block is fetched once whoever shows it. Clamped to the known blocks.
   */
  async function readBlocks(first: number, count: number): Promise<FastDocViewBlock[]> {
    if (!summary.value) throw new FastDocViewStaleFetchError('FastDocView: no document open')
    const start = Math.max(0, first)
    const end = Math.min(first + count, blockCount.value)
    if (end <= start) return []
    const found = new Map<number, FastDocViewBlock>()
    try {
      await acquire(start, end, [start, end], found)
    } catch (caught) {
      if (isFastDocViewSourceChangedError(caught)) void reopenIfSourceChanged(caught, summary.value?.documentId)
      throw caught
    }
    const blocks: FastDocViewBlock[] = []
    for (let index = start; index < end; index++) { const block = found.get(index); if (block) blocks.push(block) }
    return blocks
  }

  /** Heading starts by level, coarse first - the scrollbar's landmark tiers. */
  const landmarkTiers = computed<number[][]>(() => {
    const byLevel = new Map<number, number[]>()
    for (const heading of headings.value) {
      let tier = byLevel.get(heading.level)
      if (!tier) byLevel.set(heading.level, (tier = []))
      tier.push(heading.blockIndex)
    }
    return [...byLevel.entries()]
      .sort(([first], [second]) => first - second)
      .map(([, tier]) => tier.sort((first, second) => first - second))
  })

  /** The page text width (twips) of the section holding block `index`, or undefined before sections load. */
  function textWidthTwipsAt(index: number): number | undefined {
    const list = sections.value
    if (list.length === 0) return undefined
    let low = 0
    let high = list.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (list[middle]!.firstBlockIndex <= index) low = middle
      else high = middle - 1
    }
    return list[low]!.textWidthTwips
  }

  /** The first section's page top margin (twips), or undefined before sections load / when the document does not say. */
  const topMarginTwips = computed(() => {
    const margin = sections.value[0]?.topMarginTwips
    return margin != null && margin >= 0 ? margin : undefined
  })
  /** The last section's page bottom margin (twips), or undefined before sections load / when the document does not say. */
  const bottomMarginTwips = computed(() => {
    const margin = sections.value[sections.value.length - 1]?.bottomMarginTwips
    return margin != null && margin >= 0 ? margin : undefined
  })

  /** Row weights, only while they describe exactly the scroller's rows. */
  const rowWeights = computed(() =>
    weights.value && weights.value.length === blockCount.value ? weights.value : undefined,
  )

  async function closeCurrent() {
    const documentId = summary.value?.documentId
    summary.value = null
    headings.value = []
    weights.value = null
    sections.value = []
    blockCount.value = 0
    isIndexComplete.value = true
    indexBuildFailed.value = false
    cache.clear()
    if (documentId) await releaseSharedOpen(api, documentId).catch(logged('useFastDocViewDocument: api.close'))
  }

  onScopeDispose(() => {
    openGeneration++
    cancelPendingOpen()
    void closeCurrent()
  })

  return {
    summary,
    blockCount,
    isIndexComplete,
    indexBuildFailed,
    headings,
    sections,
    textWidthTwipsAt,
    topMarginTwips,
    bottomMarginTwips,
    isLoading,
    error,
    readError,
    retryRead,
    contentVersion,
    refetchVersion,
    landmarkTiers,
    rowWeights,
    open,
    ensureBlocks,
    blockAt,
    readBlocks,
    /** Opens the same file again (as after a change on disk) - diagnostics. */
    reopen,
    reopenIfSourceChanged,
    /** For tests and diagnostics: how many blocks are held. */
    cachedBlockCount: () => cache.size,
  }
}
