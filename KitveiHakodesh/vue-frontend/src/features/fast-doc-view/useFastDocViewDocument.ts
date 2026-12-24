import { editTrail } from './editTrail'
import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import {
  FastDocViewOpenCancelledError,
  isFastDocViewSourceChangedError,
  type FastDocViewApi,
  type FastDocViewBlock,
  type FastDocViewHeading,
  type FastDocViewNote,
  type FastDocViewSection,
  type FastDocViewSummary,
} from '@/webview-host/fastDocViewApi'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'
import { logged } from '@/utils/errorLog'
import { withDraws, type FastDocViewDraw, type FastDocViewNotesTold } from './fastDocViewLists'
import { acquireSharedOpen, cancelSharedOpen, summaryWithScanState, type FastDocViewContentChange, type SharedOpenHandle } from './fastDocViewSharedOpens'

/** Whether ascending [first, last] pairs hold the block. */
function isInPairs(pairs: readonly number[], block: number): boolean {
  let low = 0, high = pairs.length / 2 - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (block < pairs[2 * middle]!) high = middle - 1
    else if (block > pairs[2 * middle + 1]!) low = middle + 1
    else return true
  }
  return false
}

/** Blocks kept near the window. A window is a few dozen blocks; this is several windows. */
export const FAST_DOC_VIEW_BLOCK_CACHE_CAPACITY = 800
/** Ended asks of the scroller kept at most beside a running one (see windowAsks): a landing makes a few. */
const ENDED_ASKS_KEPT = 4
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
export class FastDocViewStaleFetchError extends Error {
  /** Read by the Pages view (paged-view isSupersededFetchError): a fetch a later edit or a replaced document made pointless. */
  readonly staleFetch = true
}

/** A note with the block whose text references it - for jumping between reference and note. */
export type FastDocViewPlacedNote = FastDocViewNote & { blockIndex: number }

export interface FastDocViewDocumentOptions {
  api: FastDocViewApi
  /** The ranges that must stay cached whatever the budget (mounted window, pinned rows). */
  retainedRanges?: () => ReadonlyArray<readonly [number, number]>
  cacheCapacity?: number
  /**
   * Editing mode (fastDocViewEditing): the owner of the copy brings it back when it is gone or changed on disk (it
   * reopens it, or asks the user when Word changed it while edits are held); this view never retires or reopens it on
   * its own - it follows the copy the owner then holds.
   */
  recoverCopy?: (documentId: string) => Promise<void>
  /** Editing mode: a block the editor holds (typing drawn and not sent yet) keeps its drawing when fetched again. */
  isBlockHeld?: (index: number) => boolean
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

  /**
   * The scroller's own asks (ensureBlocks), kept in the cache like the mounted window: a landing asks for its rows BEFORE
   * it mounts them, and until then no mounted range covers them. Another reader's store in between (the Pages view still
   * laying out a long document, a copy) would trim them, and the rows would mount without their blocks - blank for good,
   * since a mounted row is not asked for again. An ask is kept while it runs, answered or not; one that ended (its rows
   * had, refused or superseded) until the scroller has mounted them: it does so in the turn the ask resolves in, or asks
   * for the rows just before them first (blockAlignedStart) - so until none runs and that turn is over (a timer comes
   * after it, however late). An ask that never ends keeps only its own rows and the last few beside it; an ask
   * somewhere else (a jump) lets go of those that ended.
   */
  let windowAsks: { start: number; end: number; isRunning: boolean }[] = []
  const retainedRanges = () => [...(options.retainedRanges?.() ?? []), ...windowAsks.map(({ start, end }) => [start, end] as const)]
  function beginWindowAsk(start: number, end: number) {
    const ask = { start, end, isRunning: true }
    const ended = windowAsks.filter((one) => !one.isRunning && one.start <= end && one.end >= start).slice(-ENDED_ASKS_KEPT)
    windowAsks = [...windowAsks.filter((one) => one.isRunning), ...ended, ask]
    return ask
  }
  function endWindowAsk(ask: { isRunning: boolean }) {
    ask.isRunning = false
    setTimeout(() => { if (!windowAsks.some((one) => one.isRunning)) windowAsks = [] })
  }

  const summary = shallowRef<FastDocViewSummary | null>(null)
  const blockCount = ref(0)
  /** False while a first open is still building its index; the count only grows meanwhile. */
  const isIndexComplete = ref(true)
  /** The background index build gave up after its retries: the count stops at what is known. */
  const indexBuildFailed = ref(false)
  const headings = shallowRef<readonly FastDocViewHeading[]>([])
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
  type InFlightSpan = { start: number; end: number; documentId: string; epoch: number; blocks: Promise<FastDocViewBlock[]> }
  /** Bumped by every content change under the same id (an edit): a fetch begun before it numbers blocks the old way. */
  let contentEpoch = 0
  /** This view's own edits, as their content changes name them: already drawn here, never fetched again for that. */
  const origin = Symbol('fastDocViewDocument')
  const inFlight = new Set<InFlightSpan>()

  let openedPath: string | null = null
  /** This view's hold on the shared service copy shown (fastDocViewSharedOpens); null while none is shown. */
  let copy: SharedOpenHandle | null = null
  let stopFollowingCopy: (() => void) | null = null
  let openGeneration = 0
  /** Counts the documents opened or reopened; a save the view follows (a new id for the same blocks) is not one: what is drawn stays. */
  const openedTimes = ref(0)
  let followedId: string | undefined
  watch(() => summary.value?.documentId, (id) => { if (id !== followedId) openedTimes.value++ }, { flush: 'sync' })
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
    // held until shown: every way out before that (a newer open, a failed scan) lets it go
    let acquired: SharedOpenHandle | null = null
    /** The id the last pre-show scan ran under: a failure there after the handle moved on (a save) is no news about the copy. */
    let scannedId: string | null = null
    try {
      acquired = await openInService(path)
      if (generation !== openGeneration) return
      // the handle's summary, which these scans feed: a save by another holder meanwhile (a new id) is followed too
      const reachIndex = openOptions.reachIndex ?? 0
      while (!acquired.summary.isIndexComplete && acquired.summary.knownBlockCount <= reachIndex) {
        scannedId = acquired.documentId
        let state
        try {
          state = await api.scan(scannedId, FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN, acquired.summary.sectionsVersion)
        } catch (caught) {
          // the copy was saved under a new id while this scan ran: the old id's error is stale, scan the new one
          if (generation === openGeneration && acquired.documentId !== scannedId) continue
          throw caught
        }
        if (generation !== openGeneration) return
        if (acquired.documentId === scannedId) acquired.noteScanState(state)
      }
      showCopy(acquired, acquired.summary, generation)
      acquired = null
    } catch (caught) {
      // changed on disk while the first open scanned to the restored block: that copy is stale (the retry must not
      // attach to it again); open it again, once
      if (acquired && isFastDocViewSourceChangedError(caught) && (scannedId == null || acquired.documentId === scannedId)) {
        // editing mode: the owner brings its copy back (the retry below attaches to it); else this view retires it
        if (options.recoverCopy) await options.recoverCopy(acquired.documentId).catch(logged('useFastDocViewDocument: recoverCopy'))
        else acquired.retire()
      }
      void acquired?.release().catch(logged('useFastDocViewDocument: api.close'))
      acquired = null
      if (generation === openGeneration && !isRetry && isFastDocViewSourceChangedError(caught)) return await open(path, openOptions, true)
      if (generation === openGeneration) error.value = caught
    } finally {
      void acquired?.release().catch(logged('useFastDocViewDocument: api.close'))
      if (generation === openGeneration) isLoading.value = false
    }
  }

  /** `held` becomes the copy shown, with `shown` (its summary, maybe scanned further); the outline loads, the index keeps building. */
  function showCopy(held: SharedOpenHandle, shown: FastDocViewSummary, generation: number) {
    stopFollowingCopy?.()
    copy = held
    const stops = [
      held.onReplaced((saved) => followSavedCopy(held, saved)),
      held.onContentChanged((change) => followContentChange(held, change)),
      held.lists.onRead(() => { if (copy === held) takeLists() }),
      // after the retiring holder's own open began (it opens right after retiring): this view attaches to that copy
      held.onRetired(() => { void Promise.resolve().then(() => { if (copy === held) void reopenOrShowFailure(reopenCopy) }) }),
    ]
    stopFollowingCopy = () => { for (const stop of stops) stop() }
    applySummary(shown)
    void loadOutline(shown.documentId, generation)
    if (!shown.isIndexComplete) void buildIndexInBackground(shown.documentId, generation)
  }

  /**
   * Another holder saved the shared copy: the saved file is the copy now, under a new id. This view goes on with it -
   * the same blocks, nothing redrawn, no reopen; fetches still out under the old id are asked again.
   */
  function followSavedCopy(held: SharedOpenHandle, saved: FastDocViewSummary) {
    if (copy !== held) return
    // a read that failed under the old id is no news about the saved copy
    readError.value = null
    readErrorNeedsReopen = false
    const generation = openGeneration
    // the save ran in the edit queue: the blocks this view drew since and the file has not acknowledged yet (an Enter
    // drawn while the save was out) are not in its count - kept, not dropped (a lost row otherwise)
    const count = saved.blockCount + localDelta
    followedId = saved.documentId
    editTrail('saved copy followed', () => ({ saved: saved.blockCount, localDelta, shown: blockCount.value }))
    summary.value = count === saved.blockCount ? saved : { ...saved, blockCount: count, knownBlockCount: Math.max(saved.knownBlockCount, count) }
    if (count > blockCount.value || saved.isIndexComplete) blockCount.value = count
    const completed = saved.isIndexComplete && !isIndexComplete.value
    isIndexComplete.value = saved.isIndexComplete
    // the saved copy's index is final: blocks drawn provisionally are fetched again, as the index build does
    if (completed) refetchProvisionalBlocks()
    if (saved.sections?.length && !sameSections(saved.sections, sections.value)) sections.value = saved.sections
    void loadOutline(saved.documentId, generation)
    if (!saved.isIndexComplete) void buildIndexInBackground(saved.documentId, generation)
  }

  /** The lists read whole a moment after changes stop: only after a change that did not tell its part of them. */
  const loadOutlineSoon = useDebounceFn(() => {
    if (summary.value) void loadOutline(summary.value.documentId, openGeneration)
  }, 500)

  /**
   * Blocks this view drew (Enters, joins, deletes over paragraphs) that the file does not hold yet: the view's count is
   * the copy's plus this, so a change from another holder meanwhile keeps the view's own blocks.
   */
  let localDelta = 0
  /** Structural edits this view drew (an Enter, a join) whose change has not come back, in order: the file numbers blocks the old way. */
  let pendingDraws: FastDocViewDraw[] = []
  /** Own drawn edits whose change came back as the whole content (the live test reads it). */
  let ownEditsCameBackWhole = 0
  /** Told when another holder's change renumbered the blocks (the editor moves its places with them). */
  const spliceListeners = new Set<(first: number, oldLast: number, newLast: number, own: boolean) => void>()
  /** Told when the whole content changed (the 'all' change: reopened, replaced) - not a splice. */
  const wholeChangeListeners = new Set<() => void>()
  /** Told when another holder's edit changed the notes (FastDocViewContentChange.notesChanged): the notes are listed again. */
  const notesChangedListeners = new Set<(kind: 'list' | 'text', told?: FastDocViewNotesTold) => void>()
  /**
   * Told whenever blocks change, for a view that lays them out itself (the Pages view): blocks [first, oldLast] are
   * [first, newLast] now. `typedHere`: this view's own typing in one paragraph, already drawn by the browser.
   */
  /** refetchOnly: blocks [first, last] only to be read again, the count unchanged (refetchRange): nothing moved. */
  /** changedBlocks: an edit in place (count kept) tells the blocks it really changed, [first, last] pairs inside [first, oldLast]. */
  const changeListeners = new Set<(first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks?: readonly number[]) => void>()
  function blocksChanged(first: number, oldLast: number, newLast: number, typedHere = false, refetchOnly = false, changedBlocks?: readonly number[]) {
    for (const listener of [...changeListeners]) listener(first, oldLast, newLast, typedHere, refetchOnly, changedBlocks)
  }

  /** Marks the cached blocks from `first` on stale (an edit may change their list numbers): fetched when the scroller asks. */
  function markStaleFrom(first: number) {
    return cache.markStaleWhere((block) => block.index >= first)
  }

  /** The blocks of [first, last] pairs: the later items of a list an edit changed, told one by one (LibreOffice SwNumberTree.cxx NotifyInvalidChildren). */
  function markStalePairs(pairs?: readonly number[] | null) {
    if (pairs?.length) cache.markStaleWhere((block) => isInPairs(pairs, block.index))
  }
  function pairsRenumbered(pairs?: readonly number[] | null) {
    if (pairs?.length) blocksChanged(pairs[0]!, pairs[pairs.length - 1]!, pairs[pairs.length - 1]!, false, true, pairs)
  }

  /**
   * Another holder (a notebook's editing) changed the copy under the same id. Fetches begun before are stale (the epoch).
   * The changed blocks still numbered are marked stale (fetched again on screen; their drawing stays meanwhile), the
   * blocks after move by what was added or removed - the cache is never emptied, the window never blanks - and are
   * marked stale too when the count or a list item changed (list numbers). This view's own drawn edits (`origin`) are drawn here
   * already: typing is only marked to be fetched when next asked (the caret stays); an Enter or a join has its blocks
   * and those after fetched again (notes, list numbers).
   */
  function followContentChange(held: SharedOpenHandle, change: FastDocViewContentChange) {
    if (copy !== held || !summary.value) return
    if (change.kind === 'numbers') { numbersChanged(change.pairs); return }
    contentEpoch++
    // first: the note list starts its refresh before the blocks are fetched again (the Pages view waits for it)
    if (change.notesChanged) {
      const lists = held.lists.isCurrent ? held.lists.held : null
      const told = lists ? { blocks: lists.noteBlocks, changed: change.kind === 'blocks' && !change.isOneOfMany ? { first: change.first, oldLast: change.oldLast } : null } : undefined
      for (const listener of [...notesChangedListeners]) listener(change.notesChanged === 'text' ? 'text' : 'list', told)
    }
    const countBefore = blockCount.value
    if (change.kind === 'all') {
      cache.markStaleWhere(() => true)
      for (const listener of [...wholeChangeListeners]) listener()
      // this view's own drawn edit came back as the whole content: that one draw is acknowledged (as in the 'blocks'
      // branch below), so it is counted once - followSavedCopy and the summary check below would add it again. Draws
      // still queued after it stay counted (the notebook marks the view stale and draws it whole once they are in).
      if (change.origin !== undefined && change.origin === origin) {
        ownEditsCameBackWhole++
        editTrail('own edit came back whole', () => ({ localDelta, pendingDraws: pendingDraws.length, shift: change.drawnShift, count: change.blockCount }))
        if (pendingDraws.length > 0) {
          pendingDraws.shift()
          localDelta -= change.drawnShift ?? 0
          if (pendingDraws.length === 0) localDelta = 0
        }
      }
      const count = change.blockCount + localDelta
      // blocks past the new end go; the rest stay shown until fetched again
      if (count < blockCount.value) cache.splice(count, blockCount.value - 1, count - 1, withIndex)
      blockCount.value = count
      refetchVersion.value++
      blocksChanged(0, countBefore - 1, count - 1)
    } else if (change.origin === origin) {
      // only an edit drawn since the last redraw from the file is counted back (a redraw already dropped the others)
      const structural = !(change.newLast === change.oldLast && change.first === change.oldLast)
      if (structural && pendingDraws.length > 0) {
        pendingDraws.shift()
        localDelta -= change.newLast - change.oldLast
        if (pendingDraws.length === 0) localDelta = 0
      }
      if (change.newLast === change.oldLast && change.first === change.oldLast) {
        cache.markStale([change.first])
        blocksChanged(change.first, change.first, change.first, true)
      } else {
        // the later blocks only where the file says their numbers differ (not told: any may)
        const isTold = change.renumbersFrom !== undefined
        if (isTold) cache.markStaleRange(change.first, change.newLast)
        else markStaleFrom(change.first)
        // told by the file's numbering: the draws still out may have moved those blocks
        const renumbersFrom = change.renumbersFrom == null ? undefined : pendingDraws.length ? change.newLast + 1 : change.renumbersFrom
        const renumbered = pendingDraws.length ? null : change.renumbered
        if (renumbersFrom !== undefined || (pendingDraws.length && change.renumbered?.length)) markStaleFrom(renumbersFrom ?? change.newLast + 1)
        markStalePairs(renumbered)
        refetchVersion.value++
        // drawn here already (drawLocally told its splice): the blocks as the file has them now
        blocksChanged(change.first, change.newLast, change.newLast, false, false, change.oldLast === change.newLast ? change.changedBlocks : undefined)
        pairsRenumbered(renumbered)
        if (renumbersFrom !== undefined && renumbersFrom < blockCount.value) blocksChanged(renumbersFrom, blockCount.value - 1, blockCount.value - 1, false, true)
      }
    } else {
      cache.splice(change.first, change.oldLast, change.newLast, withIndex)
      // not told: any later number may differ after a changed count or a list item's change
      const isTold = change.renumbersFrom !== undefined, isMoved = change.newLast !== change.oldLast
      const renumbersFrom = change.renumbersFrom ?? (!isTold && change.renumbersLists && !isMoved ? change.newLast + 1 : undefined)
      if (renumbersFrom !== undefined || (isMoved && !isTold)) markStaleFrom(renumbersFrom ?? change.newLast + 1)
      markStalePairs(change.renumbered)
      storeDrawn(change)
      blockCount.value = held.summary.blockCount + localDelta
      for (const listener of [...spliceListeners]) listener(change.first, change.oldLast, change.newLast, change.madeBy === origin)
      refetchVersion.value++
      blocksChanged(change.first, change.oldLast, change.newLast, false, false, change.oldLast === change.newLast ? change.changedBlocks : undefined)
      pairsRenumbered(change.renumbered)
      // nothing after moved: only read again
      if (renumbersFrom !== undefined && renumbersFrom < blockCount.value) blocksChanged(renumbersFrom, blockCount.value - 1, blockCount.value - 1, false, true)
    }
    if (summary.value.blockCount !== blockCount.value)
      summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    takeLists()
    // the change told its part of the lists (VS Code reads nothing whole: textModel.ts _doApplyEdits tells the changed lines)
    if (held.lists.isCurrent) return
    loadOutlineSoon().catch((error) => console.error('[FastDocView] loading the outline after an edit failed', error))
  }

  /**
   * The blocks that came with an edit's reply, as a fetch would store them (fetchRequest): not while an Enter or a join drawn here
   * is not in the file yet (numbered otherwise), nor over a block the editor holds. Those stay stale, fetched when asked.
   */
  function storeDrawn(change: Extract<FastDocViewContentChange, { kind: 'blocks' }>) {
    const drawn = change.drawnBlocks
    if (!drawn || pendingDraws.length > 0 || drawn.length !== change.newLast - change.first + 1 || drawn.some((block, i) => block.index !== change.first + i)) return
    const held = options.isBlockHeld
    cache.store(held ? drawn.filter((block) => !(held(block.index) && cache.has(block.index))) : drawn, [change.first, change.newLast + 1], retainedRanges())
  }

  /**
   * List items in `pairs` have other numbers (counted on after an edit, in many short steps): the cached ones are fetched again,
   * and a fetch of them under way is asked again. A step over blocks neither cached nor asked for has the scroller ask nothing.
   */
  function numbersChanged(pairs: readonly number[]) {
    // blocks this view drew and the file does not have yet (an Enter meanwhile) moved the cache against the file's numbering by this at most
    const slack = pendingDraws.reduce((sum, one) => sum + Math.abs(one.newLast - one.oldLast), 0)
    let marked = 0, asked = false
    const ranges: [number, number][] = []
    for (let k = 0; k < pairs.length; k += 2) {
      const first = Math.max(0, pairs[k]! - slack), last = Math.min(blockCount.value - 1, pairs[k + 1]! + slack)
      if (last < first) continue
      marked += cache.markStaleRange(first, last)
      asked ||= [...inFlight].some((span) => span.start <= last && span.end > first)
      ranges.push([first, last])
    }
    if (asked) contentEpoch++
    if (asked || marked) refetchVersion.value++
    for (const [first, last] of ranges) blocksChanged(first, last, last, false, true)
  }

  /** Editing mode: every block shown is fetched from the file again (a drawn edit failed); the rows keep their drawing meanwhile. */
  function redrawFromFile() {
    if (!summary.value) return
    contentEpoch++
    localDelta = 0
    pendingDraws = []
    const countBefore = blockCount.value
    if (copy && copy.summary.blockCount !== blockCount.value) {
      if (copy.summary.blockCount < blockCount.value) cache.splice(copy.summary.blockCount, blockCount.value - 1, copy.summary.blockCount - 1, withIndex)
      blockCount.value = copy.summary.blockCount
      summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    }
    cache.markStaleWhere(() => true)      // walks the cache (bounded), not the document
    refetchVersion.value++
    // the count unchanged: only read again (the Pages view lays out a page when it is shown); else renumbered from 0
    if (countBefore === blockCount.value) blocksChanged(0, countBefore - 1, countBefore - 1, false, true)
    else blocksChanged(0, countBefore - 1, blockCount.value - 1)
    takeLists()
  }

  /** Editing mode: these blocks fetched from the file again now (a drawing found to differ from the file's text). */
  function refetchBlocks(indexes: Iterable<number>) {
    let first = Infinity, last = -Infinity
    const stale: number[] = []
    for (const index of indexes) {
      stale.push(index)
      if (index < first) first = index
      if (index > last) last = index
    }
    cache.markStale(stale)
    refetchVersion.value++
    if (stale.length) blocksChanged(first, last, last)
  }

  /**
   * Editing mode: blocks [first, last] fetched from the file again - only those cached (the ones shown or near) are marked;
   * no list of the range is made, so a range over the whole document costs what the cache holds.
   */
  function refetchRange(first: number, last: number) {
    if (last < first) return
    cache.markStaleRange(first, last)
    refetchVersion.value++
    blocksChanged(first, last, last, false, true)
  }

  const withIndex = (block: FastDocViewBlock, index: number): FastDocViewBlock => ({ ...block, index })

  /**
   * The editor drew an edit itself (an Enter, a join): blocks [first, oldLast] are `drawn` now. The cache follows at
   * once (the blocks after renumbered, the drawn ones stored, to be fetched from the file once it holds the edit), so
   * the rows show it without a round trip; the edit, sent with `origin`, is not fetched again when its change comes.
   */
  function drawLocally(first: number, oldLast: number, drawn: readonly { kind: string; html: string }[]) {
    if (!summary.value) return
    contentEpoch++
    const newLast = first + drawn.length - 1
    cache.splice(first, oldLast, newLast, withIndex)
    // fresh until the file holds the edit (its change then marks them stale): a fetch before that would bring the old blocks
    cache.store(drawn.map((one, i) => ({ index: first + i, kind: one.kind, html: one.html, notes: [] })), [first, newLast + 1], retainedRanges())
    blockCount.value += newLast - oldLast
    localDelta += newLast - oldLast
    pendingDraws.push({ first, oldLast, newLast })
    summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    // the editor's places move with the blocks (its own Enter renumbers what it holds, as another holder's would)
    for (const listener of [...spliceListeners]) listener(first, oldLast, newLast, true)
    takeLists()
    blocksChanged(first, oldLast, newLast)
  }

  function applySummary(opened: FastDocViewSummary) {
    localDelta = 0
    pendingDraws = []
    summary.value = opened
    blockCount.value = opened.blockCount
    isIndexComplete.value = opened.isIndexComplete
    // The margins come with the open reply, so the first paint already has them (no jump).
    if (opened.sections?.length) sections.value = opened.sections
    cache.clear()
  }

  /** The copy's lists as this view numbers its blocks: what it drew and the file does not hold yet is put on top. */
  function takeLists() {
    const held = copy, lists = held?.lists.held
    if (!held || !lists) return        // not read yet: what is shown stays
    const shown = withDraws(lists.lengths, lists.headings, pendingDraws)
    headings.value = shown.headings
    weights.value = shown.lengths
    // the complete index's heading count (the open reply's counted only the part indexed then): for this view and
    // for every view that attaches later
    if (summary.value?.isIndexComplete && held.lists.isCurrent && summary.value.headingCount !== lists.headings.length) {
      summary.value = { ...summary.value, headingCount: lists.headings.length }
      held.noteHeadingCount(lists.headings.length)
    }
  }

  /** The lists read whole, unless the copy's are current (another view read them, or a save's went over): then only taken. */
  async function loadOutline(documentId: string, generation: number) {
    const held = copy
    if (!held || generation !== openGeneration) return
    try {
      // Sections (the margins) are not fetched here: they arrive with the open and scan replies.
      if (held.lists.isCurrent) takeLists()
      else await held.lists.load()       // (onRead takes them)
    } catch (caught) {
      // The outline is a convenience: the text reads without it. A changed file reopens (which loads it again).
      // The lists stay not current: the next change, whatever it is, has them read again.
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
        state = await api.scan(documentId, FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN, summary.value?.sectionsVersion)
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
      // kept in the shared copy's summary too, so a view attaching later starts from these facts
      if (copy?.documentId === documentId) copy.noteScanState(state)
      if (summary.value) {
        const next = summaryWithScanState(summary.value, state)
        if (next !== summary.value) summary.value = next
      }
      // the service sends sections only when newer than the version this view holds (else an empty list)
      if (state.sections?.length && !sameSections(state.sections, sections.value)) sections.value = state.sections
      if (state.isIndexComplete) {
        isIndexComplete.value = true
        // Blocks drawn with what only the final index knows: marked stale, so the scroller asks for
        // the ones on screen again (only those - the rest are fetched when scrolled to).
        refetchProvisionalBlocks()
        await loadOutline(documentId, generation)
      }
    }
  }

  /**
   * The file changed on disk (or the service forgot the id): open it again, once for all waiters. In editing mode the
   * copy's owner brings it back (recoverCopy) and this view follows the copy it then holds.
   */
  function reopen(): Promise<void> {
    const recoverCopy = options.recoverCopy
    const documentId = summary.value?.documentId
    if (!recoverCopy || !documentId) return reopenCopy()
    return (async () => {
      await recoverCopy(documentId)
      if (reopening) await reopening
    })()
  }

  /** Opens the file again (attaching to the copy another holder opened meanwhile), once for all waiters. */
  function reopenCopy(): Promise<void> {
    if (reopening) return reopening
    const path = openedPath
    const generation = openGeneration
    reopening = (async () => {
      try {
        if (!path) return
        const stale = copy
        stale?.retire()
        const opened = await openInService(path)
        if (generation !== openGeneration) {
          void opened.release().catch(logged('useFastDocViewDocument: api.close'))
          return
        }
        if (copy === stale) {
          stopFollowingCopy?.()
          stopFollowingCopy = null
          copy = null
          void stale?.release().catch(logged('useFastDocViewDocument: api.close'))
        }
        showCopy(opened, opened.summary, generation)
        readError.value = null
        readErrorNeedsReopen = false
        contentVersion.value++
      } finally {
        reopening = null
      }
    })()
    return reopening
  }

  /** Opens the file again; a failed reopen (moved, deleted) shows the read error with its retry. */
  async function reopenOrShowFailure(run: () => Promise<void> = reopen): Promise<void> {
    const generation = openGeneration
    try {
      await run()
    } catch (reopenFailure) {
      // editing mode: the owner told the user what went wrong (Word's changes, a failed save); no banner here
      if (options.recoverCopy) {
        // a newer open cancelled this one: nothing went wrong
        if (reopenFailure instanceof FastDocViewOpenCancelledError) return
        console.error('[FastDocView] the editing copy could not be brought back', reopenFailure)
        return
      }
      if (generation === openGeneration && !(reopenFailure instanceof FastDocViewStaleFetchError) && readError.value == null) {
        console.error('[FastDocView] reopening after a change on disk failed', reopenFailure)
        readError.value = reopenFailure
        readErrorNeedsReopen = true
      }
    }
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
    await reopenOrShowFailure()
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
      const span: InFlightSpan = { start, end: start + count, documentId, epoch: contentEpoch, blocks: request }
      inFlight.add(span)
      void request.then(() => inFlight.delete(span), () => inFlight.delete(span))
      requests.push(request)
    }
    return Promise.all(requests).then((parts) => parts.flat())
  }

  /**
   * A fetch made under an id no longer shown. A save that renamed the copy kept the cache and bumped nothing: the
   * scroller is told to ask for its window again (refetchVersion) - only the blocks still missing are fetched.
   */
  function staleFetch(): FastDocViewStaleFetchError {
    if (summary.value) refetchVersion.value++
    return new FastDocViewStaleFetchError('FastDocView: document replaced')
  }

  async function fetchRequest(documentId: string, start: number, count: number, focus: readonly [number, number]): Promise<FastDocViewBlock[]> {
    beginFetch()
    const epoch = contentEpoch
    // asked while this view's own Enter / join is not in the file: the file's numbering is not the cache's - asked again
    // once the change comes back (it bumps the refetch), not at once (no loop of asks meanwhile)
    const numberedOld = pendingDraws.length > 0
    let fetched
    try {
      fetched = await api.blocks(documentId, start, count)
    } catch (caught) {
      // asked under an id no longer shown (a save gave the copy a new one, a reopen, a close): its "source changed" is
      // not news about the copy shown - never a reopen; the scroller asks again
      if (summary.value?.documentId !== documentId) throw staleFetch()
      throw caught
    } finally {
      endFetch()
    }
    // Reopened or closed meanwhile: these blocks belong to the old document. The
    // reopen bumps contentVersion, so the scroller asks for its window again.
    // an edit changed the blocks meanwhile: these may be numbered or drawn the old way - the scroller asks again
    if (summary.value?.documentId !== documentId || epoch !== contentEpoch) throw staleFetch()
    if (numberedOld) throw new FastDocViewStaleFetchError('FastDocView: numbered before an edit drawn here')
    // a block the editor holds keeps its drawing (typing drawn ahead of the file): it stays stale, fetched once let go
    const held = options.isBlockHeld
    cache.store(held ? fetched.filter((block) => !(held(block.index) && cache.has(block.index))) : fetched, focus, retainedRanges())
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
        const covering = [...inFlight].filter((span) => span.documentId === documentId && span.epoch === contentEpoch && span.start < spanEnd && span.end > spanStart)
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
      // the copy replaced meanwhile: staleFetch bumps refetchVersion, so the scroller asks its window again of the new copy
      if (summary.value?.documentId !== documentId) throw staleFetch()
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
    })().catch((error: unknown) => {
      // best effort: a copy replaced under it (a save reopened it) is no failure - the scroller asks the new copy itself
      if (isFastDocViewSourceChangedError(error) || error instanceof FastDocViewStaleFetchError)
        console.warn(`[useFastDocViewDocument: read-ahead] ${error instanceof Error ? error.message : String(error)}`)
      else logged('useFastDocViewDocument: read-ahead')(error)
    })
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
    const ask = beginWindowAsk(start, clampedEnd)
    try {
      try {
        await fetchMissing()
        readAhead(start, clampedEnd, isGoingBack, focus, generation)
      } catch (first) {
        let caught = first
        // asked under an id a save just replaced (another holder's): asked again once, under the copy's new id;
        // a retry that finds the file changed on disk falls through to the reopen below
        if (caught instanceof FastDocViewStaleFetchError && generation === openGeneration && summary.value) {
          try {
            await fetchMissing()
            readAhead(start, clampedEnd, isGoingBack, focus, generation)
            return
          } catch (again) {
            caught = again
          }
        }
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
    } finally {
      endWindowAsk(ask)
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

  /** Block `index` cached and not marked to be fetched again (its kind is the file's now, not a stale drawing's). */
  function isBlockFresh(index: number): boolean {
    return cache.isFresh(index)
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
    const { documentId } = summary.value      // (a save may give it another one while the blocks are on their way)
    try {
      await acquire(start, end, [start, end], found)
    } catch (caught) {
      if (isFastDocViewSourceChangedError(caught)) void reopenIfSourceChanged(caught, documentId)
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
    const held = copy
    copy = null
    stopFollowingCopy?.()
    stopFollowingCopy = null
    summary.value = null
    headings.value = []
    weights.value = null
    sections.value = []
    blockCount.value = 0
    isIndexComplete.value = true
    indexBuildFailed.value = false
    cache.clear()
    windowAsks = []
    if (held) await held.release().catch(logged('useFastDocViewDocument: api.close'))
  }

  onScopeDispose(() => {
    openGeneration++
    cancelPendingOpen()
    void closeCurrent()
  })

  return {
    summary,
    openedTimes,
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
    isBlockFresh,
    readBlocks,
    /** Opens the same file again (as after a change on disk) - diagnostics. */
    reopen,
    /** Editing mode: an Enter or a join the editor drew, into the cache at once. */
    drawLocally,
    redrawFromFile,
    /** Own drawn edits whose change came back as the whole content (the live test). */
    ownEditsCameBackWhole: () => ownEditsCameBackWhole,
    /** Enters / joins drawn here whose change has not come back: fetches are refused meanwhile (the live test reads it). */
    unacknowledgedDraws: () => pendingDraws.length,
    refetchBlocks,
    refetchRange,
    /** Editing mode: told when another holder's edit changed the notes (the note list is read again). Returns the unsubscribe. */
    onNotesChanged: (listener: (kind: 'list' | 'text', told?: FastDocViewNotesTold) => void) => {
      notesChangedListeners.add(listener)
      return () => notesChangedListeners.delete(listener)
    },
    /** Editing mode: told when another holder's change renumbered blocks [first, oldLast] to [first, newLast]. Returns the unsubscribe. */
    onSpliced: (listener: (first: number, oldLast: number, newLast: number, own: boolean) => void) => {
      spliceListeners.add(listener)
      return () => spliceListeners.delete(listener)
    },
    /** Told when the whole content changed (the 'all' change: the copy reopened or replaced) - not a splice. Returns the unsubscribe. */
    onWholeChange: (listener: () => void) => {
      wholeChangeListeners.add(listener)
      return () => { wholeChangeListeners.delete(listener) }
    },
    /** Told whenever blocks change (a view that lays them out itself: the Pages view). Returns the unsubscribe. */
    onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks?: readonly number[]) => void) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    /** Names this view's own drawn edits in their content changes (the editor sends it with them). */
    origin,
    reopenIfSourceChanged,
    /** For tests and diagnostics: how many blocks are held. */
    cachedBlockCount: () => cache.size,
  }
}
