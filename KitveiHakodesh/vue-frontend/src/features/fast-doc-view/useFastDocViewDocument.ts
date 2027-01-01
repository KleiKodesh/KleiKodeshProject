import { editTrail } from './editTrail'
import { computed, nextTick, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { isReached, type PagedEditReach } from '@fast-doc-view-paged'
import {
  FastDocViewOpenCancelledError,
  isFastDocViewSourceChangedError,
  type FastDocViewApi,
  type FastDocViewBlock,
  type FastDocViewBlocks,
  type FastDocViewHeading,
  type FastDocViewNote,
  type FastDocViewSection,
  type FastDocViewSummary,
} from '@/webview-host/fastDocViewApi'
import type { FastDocViewReplacedRange, FastDocViewTextChanges } from './fastDocViewTextChange'
import { spliceOfReread, type RereadSplice } from './fastDocViewReread'
import { FastDocViewBlockCache } from './fastDocViewBlockCache'
import { isNoReach, movedPairs, movedReach, splicedAfter, type Splice } from './fastDocViewEditReach'
import { isSameDrawing } from './fastDocViewFormatDrawing'
import { isDrawnAsFile } from '@/features/notebooks/notebookDomText'
import { logged } from '@/utils/errorLog'
import { shownByPage } from '@/webview-host/serviceReplyBuffer'
import { acquireSharedOpen, cancelSharedOpen, summaryWithScanState, type FastDocViewCellsMoved, type FastDocViewContentChange, type SharedOpenHandle } from './fastDocViewSharedOpens'

/** A change that brings and takes no table cell. */
const NO_CELLS_MOVED: FastDocViewCellsMoved = { added: 0, removed: 0 }

/** Blocks kept near the window. A window is a few dozen blocks; this is several windows. */
export const FAST_DOC_VIEW_BLOCK_CACHE_CAPACITY = 800
/** Ended asks of the scroller kept at most beside a running one (see windowAsks): a landing makes a few. */
const ENDED_ASKS_KEPT = 4
/** Largest single blocks request; a longer missing span is asked for in pieces. */
export const FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST = 100
/** Blocks fetched beyond each ask, in the reader's direction (well inside the cache capacity). */
export const FAST_DOC_VIEW_READ_AHEAD_BLOCKS = 100
/** After an edit the blocks beyond the window are read once no other came for this long (viewportSemanticTokens.ts: `_tokenizeViewport`, 100 ms and up). */
const READ_AHEAD_AFTER_EDIT_MS = 100
/** How many rows on each side of the reader tell what was put in or taken out when a file is read again (whatWasPutIn). */
const REREAD_ROWS = 40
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

/** A promise with what resolves it. */
function signal() {
  let resolve = () => {}
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

/** A note with the block whose text references it - for jumping between reference and note. */
export type FastDocViewPlacedNote = FastDocViewNote & { blockIndex: number }

export interface FastDocViewDocumentOptions {
  api: FastDocViewApi
  /** The ranges that must stay cached whatever the budget (mounted window, pinned rows). */
  retainedRanges?: () => ReadonlyArray<readonly [number, number]>
  /** The rows [first, end) drawn now (editing: an edit's reply brings those of them it changed). */
  shownRange?: () => readonly [number, number] | null
  cacheCapacity?: number
  /**
   * Editing mode (fastDocViewEditing): the owner of the copy brings it back when it is gone or changed on disk (it
   * reopens it, or asks the user when Word changed it while edits are held); this view never retires or reopens it on
   * its own - it follows the copy the owner then holds.
   */
  recoverCopy?: (documentId: string) => Promise<void>
  /** The last block the reader sees or needs: a file opened again is shown once it is known that far. */
  readerBlock?: () => number
  /** The Pages view is shown: a file read again is shown once its whole index is there (the pages are laid out by it; till then they stay as they were). */
  needsWholeIndex?: () => boolean
  /** Editing mode: a block the editor holds (typing drawn and not sent yet) keeps its drawing when fetched again. */
  isBlockHeld?: (index: number) => boolean
  /** The window the view is in (its timers run on that window's clock). */
  hostWindow?: () => Window
}

/**
 * Told when a holder's change renumbered blocks [first, oldLast] to [first, newLast]. `textChangeIn`: what it did to the text of a
 * block in that range: 'none', the changes it made, or null (not known); `replaced`: the one change over paragraphs it was, where told.
 * `inFile`: the blocks by the file's numbers, which those two count by: the view's differ while edits it drew are not in the file yet.
 */
export type FastDocViewSpliceListener = (first: number, oldLast: number, newLast: number, own: boolean,
  textChangeIn?: (block: number) => FastDocViewTextChanges | 'none' | null, replaced?: FastDocViewReplacedRange, inFile?: { first: number; oldLast: number; newLast: number; isTextUnknown?: boolean }) => void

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
  type WindowAsk = {
    start: number; end: number; isRunning: boolean; generation: number; isGoingBack: boolean
    /** Asked because blocks changed, or with edits drawn here on their way to the file: the rows beyond it are keepRowsBeyondDrawn's, then the rest timer's. */
    isAfterChange: boolean
    /** A later ask has its rows too: it stops at its next step. */
    isSuperseded: boolean
    /** Every row has a drawing (it may be an old one, being read again): the rows can be mounted. */
    isDrawn: boolean
    drawn: Promise<void>
    tellDrawn: () => void
    tellFailed: (error: unknown) => void
  }
  let windowAsks: WindowAsk[] = []
  const retainedRanges = () => [...(options.retainedRanges?.() ?? []), ...windowAsks.map(({ start, end }) => [start, end] as const)]
  function beginWindowAsk(start: number, end: number, isGoingBack: boolean, isAfterChange: boolean): WindowAsk {
    let tellDrawn = () => {}, tellFailed: (error: unknown) => void = () => {}
    const drawn = new Promise<void>((resolve, reject) => { tellDrawn = resolve; tellFailed = reject })
    const ask: WindowAsk = { start, end, isRunning: true, generation: openGeneration, isGoingBack, isAfterChange, isSuperseded: false, isDrawn: false, drawn, tellDrawn, tellFailed }
    const ended = windowAsks.filter((one) => !one.isRunning && one.start <= end && one.end >= start).slice(-ENDED_ASKS_KEPT)
    windowAsks = [...windowAsks.filter((one) => one.isRunning), ...ended, ask]
    return ask
  }
  function endWindowAsk(ask: WindowAsk) {
    ask.isRunning = false
    setTimeout(() => { if (!windowAsks.some((one) => one.isRunning)) windowAsks = [] })
  }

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
  /** What a retry runs instead (drawingAgainFailed): drawing the view from the file again. */
  let readErrorRetry: (() => void) | null = null
  function clearReadError() {
    readError.value = null
    readErrorNeedsReopen = false
    readErrorRetry = null
  }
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
  /**
   * The version the file was last told to be of (VS Code: ITextModel.getVersionId): the service counts the changes made to its open
   * copy, a blocks reply says how many it holds, and every content change says which one it is.
   */
  let toldVersion = 0
  let versionTold = signal()
  function tellVersion(version: number) {
    toldVersion = version
    versionTold.resolve()
    versionTold = signal()
  }
  /** Block fetches under way, by the file's numbers as last told: an ask for blocks one of them covers waits for it instead of asking again. */
  type InFlightSpan = { start: number; end: number; reply: Promise<void> }
  const inFlight = new Set<InFlightSpan>()
  /**
   * The changes told while fetches run (VS Code: documentSemanticTokens.ts _fetchDocumentSemanticTokensNow, `pendingChanges`), by the
   * file's numbers: blocks [first, oldLast] became [first, newLast], those `reach` names read otherwise.
   */
  type FileChange = { version: number; first: number; oldLast: number; newLast: number; reach: PagedEditReach }
  let fileChanges: FileChange[] = []
  function fileChanged(change: FileChange) {
    const { oldLast, newLast } = change
    if (inFlight.size > 0) fileChanges.push(change)
    if (newLast !== oldLast) for (const span of inFlight) {
      if (span.start > oldLast) span.start += newLast - oldLast
      if (span.end > oldLast) span.end += newLast - oldLast
    }
    tellVersion(change.version)
  }
  /** The file holds no block from `count` on, as of `version`: a reply had fewer than asked for. */
  let fileEnd: { version: number; count: number } | null = null
  /** Another reader's ask (readBlocks) under way: the blocks it has, and how it is told that its place changed. */
  type Reader = { start: number; end: number; found: Map<number, FastDocViewBlock>; isOvertaken: boolean; overtaken: Promise<void>; overtake: () => void }
  const readers = new Set<Reader>()
  /** Blocks [first, last] have other content; `renumbered`: and every block from `first` on is counted otherwise: who reads them is told. */
  function noteChanged(first: number, last: number, renumbered: boolean) {
    for (const reader of readers) if (first < reader.end && (renumbered || last >= reader.start)) {
      reader.isOvertaken = true
      reader.overtake()
    }
  }

  /** This view's own edits, as their content changes name them: already drawn here, never fetched again for that. */
  const origin = Symbol('fastDocViewDocument')

  let openedPath: string | null = null
  /** This view's hold on the shared service copy shown (fastDocViewSharedOpens); null while none is shown. */
  let copy: SharedOpenHandle | null = null
  let stopFollowingCopy: (() => void) | null = null
  let openGeneration = 0
  /** Counts the copies shown; a save the view follows is not one (the same blocks under a new id). */
  let copiesShown = 0
  /** Counts the documents opened or reopened; a save the view follows (a new id for the same blocks) is not one: what is drawn stays. */
  const openedTimes = ref(0)
  /** Counts the documents opened anew: what is drawn goes only then. A file read again, or saved, is the same one: its drawing stays and changes in place. */
  const documentsOpened = ref(0)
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
    clearReadError()
    // held until shown: every way out before that (a newer open, a failed scan) lets it go
    let acquired: SharedOpenHandle | null = null
    /** The id the last pre-show scan ran under: a failure there after the handle moved on (a save) is no news about the copy. */
    let scannedId: string | null = null
    try {
      acquired = await openInService(path)
      if (generation !== openGeneration) return
      // the handle's summary, which these scans feed: a save by another holder meanwhile (a new id) is followed too
      if (!await scanTo(acquired, openOptions.reachIndex ?? 0, generation, (id) => { scannedId = id })) return
      documentsOpened.value++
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

  /** Scans `held` until block `reachIndex` is known. False: another open replaced this one. */
  async function scanTo(held: SharedOpenHandle, reachIndex: number, generation: number, scans?: (documentId: string) => void): Promise<boolean> {
    while (!held.summary.isIndexComplete && held.summary.knownBlockCount <= reachIndex) {
      const scannedId = held.documentId
      scans?.(scannedId)
      let state
      try {
        state = await api.scan(scannedId, FAST_DOC_VIEW_INDEX_BLOCKS_PER_SCAN, held.summary.sectionsVersion)
      } catch (caught) {
        // the copy was saved under a new id while this scan ran: the old id's error is stale, scan the new one
        if (generation === openGeneration && held.documentId !== scannedId) continue
        throw caught
      }
      if (generation !== openGeneration) return false
      if (held.documentId === scannedId) held.noteScanState(state)
    }
    return true
  }

  /** `held` becomes the copy shown, with `shown` (its summary, maybe scanned further); the outline loads, the index keeps building. */
  function showCopy(held: SharedOpenHandle, shown: FastDocViewSummary, generation: number) {
    stopFollowingCopy?.()
    copy = held
    const stops = [
      held.onReplaced((saved) => followSavedCopy(held, saved)),
      held.onContentChanged((change) => followContentChange(held, change)),
      // after the retiring holder's own open began (it opens right after retiring): this view attaches to that copy
      held.onRetired((isByEditor) => { void Promise.resolve().then(async () => {
        if (copy !== held) return
        // a view that only reads found it: the one who edits it is asked, and this view follows when that one leaves it (VS Code: one model for all the views of a file)
        if (!isByEditor && options.recoverCopy) {
          await options.recoverCopy(held.documentId).catch(logged('useFastDocViewDocument: recoverCopy'))
          return
        }
        await reopenOrShowFailure(reopenCopy)
        // not opened again: the edits drawn here went with the copy, nothing waits for them
        if (copy === held) allDrawsSettled()
      }) }),
    ]
    stopFollowingCopy = () => { for (const stop of stops) stop() }
    applySummary(shown)
    void loadOutline(shown.documentId, generation)
    if (!shown.isIndexComplete) void buildIndexInBackground(shown.documentId, generation)
  }

  /**
   * Another holder saved the shared copy: the saved file is the copy now, under a new id. This view goes on with it -
   * the same blocks at the same version, nothing redrawn, no reopen; a fetch still out under the old id is as good as before.
   */
  function followSavedCopy(held: SharedOpenHandle, saved: FastDocViewSummary) {
    if (copy !== held) return
    // a read that failed under the old id is no news about the saved copy
    clearReadError()
    tellVersion(saved.version)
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
    // the same blocks: the whole outline read for them stays (the saved file's index, still building, would give a part of it)
    if (isOutlineWhole) {
      summary.value = { ...summary.value, headingCount: headings.value.length }
      held.noteHeadingCount(headings.value.length)
    } else void loadOutline(saved.documentId, generation)
    if (!saved.isIndexComplete) void buildIndexInBackground(saved.documentId, generation)
  }

  /** Outline loads: only the latest one's answer is taken. */
  let outlineToken = 0
  /** The headings and weights shown are the whole document's, read since the last change that may have changed them. */
  let isOutlineWhole = false
  /** Counts those changes. */
  let outlineEpoch = 0
  /** The outline asked again a moment after content changes stop (typing changes headings' text, not each key's worth). */
  let isOutlineDue = false
  /** Reads of the outline that failed one after another. */
  let outlineFailures = 0
  const loadOutlineSoon = useDebounceFn(() => {
    isOutlineDue = false
    if (summary.value) void loadOutline(summary.value.documentId, openGeneration)
  }, 500)

  /**
   * Blocks this view drew (Enters, joins, deletes over paragraphs) that the file does not hold yet: the view's count is
   * the copy's plus this, so a change from another holder meanwhile keeps the view's own blocks.
   */
  let localDelta = 0
  /**
   * Structural edits this view drew (an Enter, a join) whose change has not come back, in their order, each numbered as the
   * view was when it was drawn: the file numbers blocks the old way until it has them.
   */
  let draws: { first: number; oldLast: number; newLast: number; isWhole: boolean }[] = []
  /** While there are draws: another holder's change moved blocks from here on, so the draws no longer tell the file's numbers from it. */
  let unmappedFrom = Infinity
  /** The first block the draws renumbered: from it on, the file's numbers are not the view's. */
  let drawnFrom = Infinity
  /** Resolves once the file holds them all (or they were dropped); null while there are none. */
  let drawsInFile: ReturnType<typeof signal> | null = null
  const findDrawnFrom = () => { drawnFrom = draws.reduce((least, draw) => Math.min(least, draw.first), unmappedFrom) }
  /** The oldest of those edits is in the file (edits go one at a time, in their order); it had drawn `shift` blocks more. */
  function drawIsInFile(shift: number) {
    draws.shift()
    localDelta -= shift
    if (draws.length === 0) allDrawsSettled()
    else findDrawnFrom()
  }
  /** None is left: all in the file, or dropped (the view drawn from the file, another document). */
  function allDrawsSettled() {
    localDelta = 0
    draws = []
    unmappedFrom = drawnFrom = Infinity
    drawsInFile?.resolve()
    drawsInFile = null
  }
  /** Another holder's `change` of the block count, by the view's numbers; the draws are numbered from here on as if made after it. */
  function takenThroughDraws(change: Splice): Splice {
    draws = draws.map((draw) => {
      const moved = { ...splicedAfter(draw, change), isWhole: draw.isWhole }
      change = splicedAfter(change, draw)
      return moved
    })
    return change
  }
  /** Another holder's change moved blocks from `first` on (the file's number, or the view's when that is less), told while draws are outstanding. */
  function drawsUnmapped(first: number) {
    if (draws.length === 0) return
    unmappedFrom = Math.min(unmappedFrom, first)
    findDrawnFrom()
  }
  /** Block `index` of the view as the file numbers it while the draws are not in it; -1: one the draws made, not in the file. */
  function inFile(index: number): number {
    for (let i = draws.length - 1; i >= 0; i--) {
      const { first, oldLast, newLast } = draws[i]!
      if (index > newLast) index -= newLast - oldLast
      else if (index >= first) return -1
    }
    return index
  }
  /** The other way; -1: a block the draws replaced. */
  function inView(index: number): number {
    for (const { first, oldLast, newLast } of draws) {
      if (index > oldLast) index += newLast - oldLast
      else if (index >= first) return -1
    }
    return index
  }
  /** Own drawn edits whose change came back as the whole content (the live test reads it). */
  let ownEditsCameBackWhole = 0
  /** Told when another holder's change renumbered the blocks (the editor moves its places with them). */
  const spliceListeners = new Set<FastDocViewSpliceListener>()
  /** Told when the whole content changed (the 'all' change: reopened, replaced) - not a splice. `own`: by this view's own edit. */
  const wholeChangeListeners = new Set<(own: boolean) => void>()
  /**
   * Told when an edit changed the notes (FastDocViewContentChange.notesChanged): the notes are listed again. 'fields': the notes are as they were,
   * but what a field in one shows of the body may be another now (the rule for a block that reads others, isReached).
   */
  const notesChangedListeners = new Set<(kind: 'list' | 'text' | 'fields') => void>()
  /** Told when headers and footers changed (the Pages view draws them). */
  const headersChangedListeners = new Set<(stories: readonly number[] | null, othersShown: boolean) => void>()
  /**
   * Told whenever blocks change, for a view that lays them out itself (the Pages view): blocks [first, oldLast] are
   * [first, newLast] now. `typedHere`: this view's own typing in one paragraph, already drawn by the browser.
   */
  /** isDrawnHere: an Enter or a join this view drew itself, all of it, is in the file now: nothing moved and its blocks show it; they are read again when the input rests. */
  /** refetchOnly: blocks [first, last] only to be read again, the count unchanged (refetchRange): nothing moved. */
  /** changedBlocks: an edit in place (count kept) tells the blocks it really changed, [first, last] pairs inside [first, oldLast]. */
  /** reach: what else reads otherwise now, by the view's numbers after the change; every other block is kept. */
  /** cells: the table cells that came and went by a change of the file; undefined: not known. */
  type BlocksListener = (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks: readonly number[] | undefined, reach: PagedEditReach, isDrawnHere: boolean, cells: FastDocViewCellsMoved | undefined) => void
  const changeListeners = new Set<BlocksListener>()
  function blocksChanged(first: number, oldLast: number, newLast: number, { typedHere = false, refetchOnly = false, changedBlocks, reach = {}, isDrawnHere = false, cells }: { typedHere?: boolean; refetchOnly?: boolean; changedBlocks?: readonly number[]; reach?: PagedEditReach; isDrawnHere?: boolean; cells?: FastDocViewCellsMoved } = {}) {
    for (const listener of [...changeListeners]) listener(first, oldLast, newLast, typedHere, refetchOnly, changedBlocks, reach, isDrawnHere, cells)
  }

  /**
   * The blocks elsewhere an edit reaches (`added` blocks more): the drawings had of them are old, every other one is kept - VS Code keeps the lines
   * after an added one and moves only their number (viewLayer.ts RenderedLinesCollection.onLinesInserted). Walks the cache, never the document. Returns how many were had.
   */
  function reachBlocks(reach: PagedEditReach, added: number): number {
    if (added === 0 && isNoReach(reach)) return 0
    const isOld = (block: FastDocViewBlock) => isReached(block, block.index, added, reach)
    for (const reader of readers) for (const [index, block] of [...reader.found]) if (isOld(block)) reader.found.delete(index)
    return cache.markStaleWhere(isOld)
  }
  /**
   * Whether the edits drawn here and not in the file tell the view's numbers from the file's: not once another holder's edit moved blocks
   * meanwhile. Then what each of those edits tells is taken as everything from there on, until they are all in the file.
   */
  const isMapped = () => unmappedFrom === Infinity

  /**
   * Another holder (a notebook's editing) changed the copy under the same id. What a fetch out brings is moved through the
   * change (whereNow); what the change reached is asked for again once it is back.
   * The changed blocks still numbered are marked stale (fetched again on screen; their drawing stays meanwhile), the
   * blocks after move by what was added or removed - the cache is never emptied, the window never blanks - and only those the
   * edit reaches (`reach`: list numbers, notes, fields) are marked stale too. This view's own drawn edits (`origin`) are drawn here
   * already: typing is only marked to be fetched when next asked (the caret stays); an Enter or a join has its own blocks fetched.
   */
  function followContentChange(held: SharedOpenHandle, change: FastDocViewContentChange) {
    if (copy !== held || !summary.value) return
    if (change.kind === 'headers') {
      fileChanged({ version: change.version, first: 0, oldLast: -1, newLast: -1, reach: {} })
      for (const listener of [...headersChangedListeners]) listener(change.stories, change.othersShown)
      return
    }
    const isOutlineKept = change.kind === 'blocks' && !!change.outlineKept
    if (!isOutlineKept) {
      outlineEpoch++
      isOutlineWhole = false
    }
    // first: the note list starts its refresh before the blocks are fetched again (the Pages view waits for it)
    const notesKind = change.notesChanged ? change.notesChanged === 'text' ? 'text' : 'list'
      : change.kind === 'all' || change.newLast !== change.oldLast || !isNoReach(change.reach ?? {}) ? 'fields' : null
    if (notesKind) for (const listener of [...notesChangedListeners]) listener(notesKind)
    const countBefore = blockCount.value
    if (change.kind === 'all') {
      fileChanged({ version: change.version, first: 0, oldLast: Infinity, newLast: -1, reach: {} })
      noteChanged(0, Infinity, true)
      cache.markStaleWhere(() => true)
      for (const listener of [...wholeChangeListeners]) listener(change.madeBy === origin)
      // this view's own drawn edit came back as the whole content: that one draw is acknowledged (as in the 'blocks'
      // branch below), so it is counted once - followSavedCopy and the summary check below would add it again. Draws
      // still queued after it stay counted (the notebook marks the view stale and draws it whole once they are in).
      if (change.origin !== undefined && change.origin === origin) {
        ownEditsCameBackWhole++
        editTrail('own edit came back whole', () => ({ localDelta, unacknowledgedDraws: draws.length, shift: change.drawnShift, count: change.blockCount }))
        if (draws.length > 0) drawIsInFile(change.drawnShift ?? 0)
      } else drawsUnmapped(0)
      const count = change.blockCount + localDelta
      // blocks past the new end go; the rest stay shown until fetched again
      if (count < blockCount.value) cache.splice(count, blockCount.value - 1, count - 1)
      blockCount.value = count
      refetchVersion.value++
      blocksChanged(0, countBefore - 1, count - 1, { cells: change.cells })
    } else if (change.origin === origin) {
      // only an edit drawn since the last redraw from the file is counted back (a redraw already dropped the others)
      const { first, newLast } = change, added = newLast - change.oldLast
      const structural = added !== 0 || first !== newLast
      const everythingFrom = Math.min(first, unmappedFrom), wasMapped = isMapped(), isDrawnHere = draws[0]?.isWhole ?? false
      if (structural && draws.length > 0) drawIsInFile(added)
      const told = change.reach ?? {}, reach = wasMapped ? draws.reduce(movedReach, told) : structural || !isNoReach(told) ? { renumbersFrom: everythingFrom } : told
      fileChanged({ ...change, reach: told })
      if (!structural) {
        // typed in before edits drawn since: the block is numbered otherwise here now, or was replaced (-1)
        const typed = wasMapped ? inView(first) : first
        if (typed >= 0) {
          noteChanged(typed, typed, false)
          cache.markStale([typed])
        }
        // what the letter drawn here changed elsewhere (the numbers after a list item it made): those from the file, the typed one as the browser drew it
        if (reachBlocks(reach, 0) > 0) refetchVersion.value++
        if (typed >= 0) blocksChanged(typed, typed, typed, { typedHere: true, reach, cells: change.cells })
        else if (!isNoReach(reach)) blocksChanged(0, -1, -1, { changedBlocks: [], reach, cells: change.cells })
      } else {
        // the view's numbers stay (its readers were told when it was drawn): the blocks drawn here as the file has them now, and what they reach
        const [from, to] = wasMapped ? draws.reduce(movedPairs, [first, newLast]) : [first, newLast]
        reachBlocks({ ...reach, beside: [...(from === undefined ? [] : [from, to!]), ...(reach.beside ?? [])] }, added)
        refetchVersion.value++
        if (from !== undefined) blocksChanged(from, to!, to!, { reach, isDrawnHere, cells: change.cells })
        else blocksChanged(0, -1, -1, { changedBlocks: [], reach, cells: change.cells, isDrawnHere })
      }
    } else {
      const added = change.newLast - change.oldLast, told = change.reach ?? {}
      let { first, oldLast, newLast } = change, changedBlocks = added === 0 ? change.changedBlocks : undefined
      let reach = told
      if (draws.length > 0 && added !== 0) {
        ;({ first, oldLast, newLast } = takenThroughDraws({ first, oldLast, newLast }))
        reach = { renumbersFrom: Math.min(first, change.first) }
      }
      else if (draws.length > 0 && isMapped()) {
        // in place, in a view with edits of its own not in the file: its numbers for these blocks (none: they are replaced there)
        const [from = 0, to = -1] = draws.reduce(movedPairs, [first, newLast])
        first = from
        oldLast = newLast = to
        changedBlocks &&= draws.reduce(movedPairs, changedBlocks)
        reach = draws.reduce(movedReach, told)
      } else if (draws.length > 0 && !isNoReach(told)) reach = { renumbersFrom: Math.min(first, unmappedFrom) }
      cache.splice(first, oldLast, newLast)
      reachBlocks(reach, added)
      fileChanged({ ...change, reach: told })
      noteChanged(first, oldLast, added !== 0)
      if (added !== 0) drawsUnmapped(Math.min(first, change.first))
      blockCount.value = held.summary.blockCount + localDelta
      // (by the file's numbers, as `change`)
      const changed = change.oldLast === change.newLast ? change.changedBlocks : undefined
      const textChangeIn = (block: number) => {
        if (changed && !changed.some((from, k) => k % 2 === 0 && block >= from && block <= changed[k + 1]!)) return 'none'
        if (change.textChanges === 'none' && change.oldLast === change.newLast) return change.changeIn?.block === block ? change.changeIn.changes : 'none'
        return change.first === change.oldLast && change.first === change.newLast ? change.textChanges ?? null : null
      }
      for (const listener of [...spliceListeners]) listener(first, oldLast, newLast, change.madeBy === origin, textChangeIn, change.replaced, change)
      // before anybody asks: what the edit's reply brought drawn is had
      if (change.drawn) keepReply(change.drawn, [first, newLast + 1])
      refetchVersion.value++
      blocksChanged(first, oldLast, newLast, { changedBlocks, reach, cells: change.cells })
    }
    if (summary.value.blockCount !== blockCount.value)
      summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    // typing in a paragraph that is no heading: the headings hold, and one length a letter off moves no scroll bar - both lists were read again
    // after each pause in typing (VS Code reads nothing whole: textModel.ts _doApplyEdits tells the changed lines). One due already waits on, as before.
    if (isOutlineKept && !isOutlineDue) return
    isOutlineDue = true
    loadOutlineSoon().catch((error) => console.error('[FastDocView] loading the outline after an edit failed', error))
  }

  /**
   * Editing mode: an edit drawn here (blocks [first, oldLast] of the file became [first, newLast]) is not made after all, and it is the oldest edit drawn here
   * that the file does not have. Told as made, and as taken back by somebody else since (`back`, on the text it left; none: what stands in those paragraphs has no known place, the rest does): what was drawn, typed and chosen after it
   * stands where that leaves it (onSpliced), after text put back at that place. The file, and so its version, is as it was.
   */
  function takeBackDrawn(first: number, oldLast: number, newLast: number, back: { textChanges: FastDocViewTextChanges } | { replaced?: FastDocViewReplacedRange }): void {
    if (!copy || !summary.value) return
    const { version } = copy.summary
    followContentChange(copy, { kind: 'blocks', version, first, oldLast, newLast, origin, cells: NO_CELLS_MOVED })
    followContentChange(copy, { kind: 'blocks', version, first, oldLast: newLast, newLast: oldLast, ...back, cells: NO_CELLS_MOVED })
  }

  /** Editing mode: every block shown is fetched from the file again (a drawn edit failed); the rows keep their drawing meanwhile. */
  function redrawFromFile() {
    if (!summary.value) return
    if (readErrorRetry) clearReadError()      // what failed was this drawing
    noteChanged(0, Infinity, true)
    outlineEpoch++
    const countBefore = blockCount.value
    // drawn here and never in the file: taken back, the last one first, told as when they were drawn - what stands below them goes back to its number
    const undrawn = draws.reverse()
    allDrawsSettled()
    for (const { first, oldLast, newLast } of undrawn) {
      cache.splice(first, newLast, oldLast)
      blockCount.value += oldLast - newLast
      for (const listener of [...spliceListeners]) listener(first, newLast, oldLast, true)
    }
    if (copy && copy.summary.blockCount !== blockCount.value) {
      if (copy.summary.blockCount < blockCount.value) cache.splice(copy.summary.blockCount, blockCount.value - 1, copy.summary.blockCount - 1)
      blockCount.value = copy.summary.blockCount
    }
    if (countBefore !== blockCount.value) summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    cache.markStaleWhere(() => true)      // walks the cache (bounded), not the document
    refetchVersion.value++
    if (reopening) return      // (the file is being read again: the pages are told once it is there, with what was put in or taken out)
    // the count unchanged: only read again (the Pages view lays out a page when it is shown); else renumbered from 0
    if (countBefore === blockCount.value) blocksChanged(0, countBefore - 1, countBefore - 1, { refetchOnly: true })
    else blocksChanged(0, countBefore - 1, blockCount.value - 1)
  }

  /**
   * Editing mode: the owner could not draw the view from the file again (`error`) after a drawn edit failed. No such edit gets
   * to the file any more, so nothing waits for one: the view follows the file as last told, and the reader sees the error,
   * whose retry is `retry`.
   */
  function drawingAgainFailed(error: unknown, retry: () => void) {
    if (!summary.value) return
    redrawFromFile()
    readError.value = error
    readErrorRetry = retry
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
    for (const index of stale) noteChanged(index, index, false)
    refetchVersion.value++
    if (stale.length) blocksChanged(first, last, last, { cells: NO_CELLS_MOVED })      // (the file is as it was)
  }

  /**
   * Editing mode: blocks [first, last] fetched from the file again - only those cached (the ones shown or near) are marked;
   * no list of the range is made, so a range over the whole document costs what the cache holds.
   */
  function refetchRange(first: number, last: number) {
    if (last < first) return
    cache.markStaleRange(first, last)
    noteChanged(first, last, false)
    refetchVersion.value++
    blocksChanged(first, last, last, { refetchOnly: true })
  }

  /** A copy of its own: the cache numbers its blocks anew in place. */
  const withIndex = (block: FastDocViewBlock, index: number): FastDocViewBlock => ({ ...block, index })

  /**
   * The editor drew an edit itself (an Enter, a join): blocks [first, oldLast] are `drawn` now. The cache follows at
   * once (the blocks after renumbered, the drawn ones stored, to be fetched from the file once it holds the edit), so
   * the rows show it without a round trip; the edit, sent with `origin`, is not fetched again when its change comes.
   */
  function drawLocally(first: number, oldLast: number, drawn: readonly { kind: string; html: string }[]) {
    if (!summary.value) return
    shownByPage()
    noteChanged(first, oldLast, true)
    outlineEpoch++
    const newLast = first + drawn.length - 1
    cache.splice(first, oldLast, newLast)
    // fresh until the file holds the edit (its change then marks them stale): a fetch before that would bring the old blocks
    cache.store(drawn.map((one, i) => ({ index: first + i, kind: one.kind, html: one.html, notes: [] })), [first, newLast + 1], retainedRanges())
    blockCount.value += newLast - oldLast
    localDelta += newLast - oldLast
    if (draws.length === 0) drawsInFile = signal()
    draws.push({ first, oldLast, newLast, isWhole: drawn.every(({ html }) => isDrawnAsFile(html)) })
    findDrawnFrom()
    summary.value = { ...summary.value, blockCount: blockCount.value, knownBlockCount: blockCount.value }
    // the editor's places move with the blocks (its own Enter renumbers what it holds, as another holder's would)
    for (const listener of [...spliceListeners]) listener(first, oldLast, newLast, true)
    blocksChanged(first, oldLast, newLast, { cells: NO_CELLS_MOVED })
  }

  /**
   * The editor drew a character or paragraph format itself: `drawn` are those blocks' looks now, [block, html]. The blocks keep their numbers and their text, so
   * nothing moves and nobody else is told; the edit's reply brings them as the file has them (keepReply), and a refused one reads them again (refetchBlocks).
   */
  function drawFormatLocally(drawn: readonly (readonly [number, string])[]) {
    shownByPage()
    for (const [index, html] of drawn) {
      const block = cache.get(index)
      if (block) cache.store([{ ...block, html, isDrawnHere: true }], [index, index + 1], retainedRanges())
    }
  }

  /** What was read of the copy shown before is nobody's any more: its fetches still out, their waiting included. */
  function forgetReplies(version: number) {
    copiesShown++
    inFlight.clear()
    fileChanges = []
    fileEnd = null
    tellVersion(version)
  }

  function applySummary(opened: FastDocViewSummary) {
    forgetReplies(opened.version)
    allDrawsSettled()
    isOutlineWhole = false
    outlineFailures = 0
    summary.value = opened
    blockCount.value = opened.blockCount
    isIndexComplete.value = opened.isIndexComplete
    // The margins come with the open reply, so the first paint already has them (no jump).
    if (opened.sections?.length) sections.value = opened.sections
    // Opened again: what is drawn stays until its new text comes, so the rows keep their heights and the reader the place.
    cache.splice(opened.blockCount, Number.MAX_SAFE_INTEGER, opened.blockCount - 1)
    cache.markStaleWhere(() => true)
  }

  async function loadOutline(documentId: string, generation: number) {
    const token = ++outlineToken
    const epoch = outlineEpoch
    try {
      // Sections (the margins) are not fetched here: they arrive with the open and scan replies.
      // Weights only once the index is complete: rowWeights takes them only when they cover every block.
      const withWeights = summary.value?.documentId === documentId && summary.value.isIndexComplete
      const [loadedHeadings, loadedWeights] = await Promise.all([api.headings(documentId), withWeights ? api.weights(documentId) : Promise.resolve(null)])
      if (generation !== openGeneration || summary.value?.documentId !== documentId || token !== outlineToken) return
      headings.value = loadedHeadings
      weights.value = loadedWeights
      isOutlineWhole = !!withWeights && epoch === outlineEpoch
      outlineFailures = 0
      // the complete index's heading count (the open reply's counted only the part indexed then): for this view and
      // for every view that attaches later
      if (summary.value.isIndexComplete && summary.value.headingCount !== loadedHeadings.length) {
        summary.value = { ...summary.value, headingCount: loadedHeadings.length }
        if (copy?.documentId === documentId) copy.noteHeadingCount(loadedHeadings.length)
      }
    } catch (caught) {
      // The outline is a convenience: the text reads without it. A changed file reopens (which loads it again).
      // the change it was read for is still not in it: read again in a while (as the index build's calls), or with the next change
      if (token === outlineToken && generation === openGeneration) {
        isOutlineDue = true
        const wait = FAST_DOC_VIEW_SCAN_RETRY_DELAYS_MS[outlineFailures++]
        if (wait !== undefined) setTimeout(() => {
          if (token !== outlineToken || generation !== openGeneration || summary.value?.documentId !== documentId) return
          isOutlineDue = false
          void loadOutline(documentId, generation)
        }, wait)
      }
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
      fileEnd = null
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
        if (!isOutlineWhole) await loadOutline(documentId, generation)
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

  /** What `opened`, the file read again, has more or less than the blocks drawn: told by the rows near the reader, against the same numbers there (spliceOfReread). Counted when asked: the view may draw an edit meanwhile. */
  async function whatWasPutIn(opened: SharedOpenHandle): Promise<() => RereadSplice | null> {
    const rows = () => {
      const near = new Map<number, string>(), reader = Math.min(options.readerBlock?.() ?? 0, blockCount.value - 1)
      for (const step of [-1, 1]) for (let at = step < 0 ? reader : reader + 1; Math.abs(at - reader) <= REREAD_ROWS; at += step) {
        const block = cache.get(at)
        if (!block) break
        near.set(at, block.html)
      }
      return near
    }
    const { blockCount: count, documentId } = opened.summary, added = count - blockCount.value, now = new Map<number, string>()
    const numbers = [...rows().keys()]
    if (added !== 0 && numbers.length > 0) await Promise.all([0, added].map(async (by) => {
      const first = Math.max(0, Math.min(...numbers) + by), end = Math.min(count, Math.max(...numbers) + by + 1)
      if (end > first) for (const { index, html } of (await api.blocks(documentId, first, end - first)).blocks) now.set(index, html)
    })).catch(logged('useFastDocViewDocument: the rows of a file read again'))      // (not known: all of it is another)
    return () => spliceOfReread(rows(), (block) => now.get(block), blockCount.value, count)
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
        let isKnown = false
        try {
          isKnown = generation === openGeneration && await scanTo(opened, options.needsWholeIndex?.() ? Infinity : options.readerBlock?.() ?? 0, generation)
        } finally {
          if (!isKnown) void opened.release().catch(logged('useFastDocViewDocument: api.close'))
        }
        if (!isKnown) return
        const spliceNow = await whatWasPutIn(opened)
        if (generation !== openGeneration) { void opened.release().catch(logged('useFastDocViewDocument: api.close')); return }
        if (copy === stale) {
          stopFollowingCopy?.()
          stopFollowingCopy = null
          copy = null
          void stale?.release().catch(logged('useFastDocViewDocument: api.close'))
        }
        // what stays moves with what was put in or taken out (another number, the same drawing), and everything is read again in place
        const splice = spliceNow()
        if (splice) cache.splice(splice.first, splice.oldLast, splice.newLast)
        showCopy(opened, opened.summary, generation)
        clearReadError()
        contentVersion.value++
        if (splice) blocksChanged(splice.first, splice.oldLast, splice.newLast)
        blocksChanged(0, blockCount.value - 1, blockCount.value - 1, { refetchOnly: true })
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

  /** The file of `documentId` was changed by another program (useFastDocViewFileWatch): opened again. A notebook's own save changes the
   * file too, before its new id is told here: whoever edits the copy finishes first, and an id no longer shown is no news. */
  async function fileChangedOnDisk(documentId: string): Promise<void> {
    await copy?.changesTold()
    if (reopening) await reopening.catch(() => {})
    if (summary.value?.documentId === documentId) await reopenOrShowFailure()
  }

  /**
   * Where a block of a reply of `version` is in the view now, and whether its drawing is old: moved through the changes made
   * after it was read (VS Code: _setDocumentSemanticTokens moves the tokens through `pendingChanges`), then through the edits drawn
   * here that the file does not hold. -1: replaced since.
   */
  function whereNow(block: FastDocViewBlock, version: number): { index: number; isOld: boolean } {
    let { index } = block, isOld = false
    for (const change of fileChanges) {
      if (change.version <= version) continue
      const isChanged = index >= change.first && index <= change.oldLast, added = change.newLast - change.oldLast
      if (isChanged && added !== 0) return { index: -1, isOld }
      if (index > change.oldLast) index += added
      isOld ||= isChanged || isReached(block, index, added, change.reach)
    }
    return { index: index < unmappedFrom ? inView(index) : -1, isOld }
  }

  /**
   * Resolves once the file was told to be of the reply's version. Its notice is on the way, unless the edit failed after it was made and
   * its owner could not learn what it left, or somebody else made it. So once the owner has told all it will tell, the reply is the
   * notice: the file is another one from here on, as many blocks long as it says, for every view of the copy.
   */
  async function whenTold({ version, blockCount }: FastDocViewBlocks): Promise<void> {
    const held = copy, shown = copiesShown
    if (!held || toldVersion >= version) return
    let isAllTold = false
    const allTold = held.changesTold().then(() => { isAllTold = true })
    while (shown === copiesShown && toldVersion < version && !isAllTold) await Promise.race([versionTold.promise, allTold])
    if (shown !== copiesShown || toldVersion >= version) return
    const change = { kind: 'all', version, blockCount } as const
    held.noteContentChanged(change)
    followContentChange(held, change)
  }

  /**
   * One request, by the file's numbers. Every block it brings that is still there is kept: one a change reached meanwhile only where
   * nothing is drawn, to be read again. A reply that holds an edit not told yet waits for it (whenTold): until then nobody knows where
   * that edit put the blocks (`_requestRange` drops such a reply; here the edit is already made).
   */
  async function fetchBlocks(start: number, count: number, focus: readonly [number, number]): Promise<void> {
    const { documentId } = summary.value!, shown = copiesShown, wasIndexComplete = isIndexComplete.value
    let reply: FastDocViewBlocks
    beginFetch()
    try {
      reply = await api.blocks(documentId, start, count)
    } catch (caught) {
      // asked under an id no longer shown (a save gave the copy a new one, a reopen, a close): its "source changed" is
      // not news about the copy shown - never a reopen
      if (summary.value?.documentId !== documentId) return
      throw caught
    } finally {
      endFetch()
    }
    if (shown === copiesShown) await whenTold(reply)
    if (shown !== copiesShown) return
    if (reply.blocks.length < count) fileEnd = { version: reply.version, count: start + reply.blocks.length }
    keepReply(reply, focus, wasIndexComplete)
  }

  /**
   * A block as the file has it, over the page's own drawing of it: one that looks the same keeps the page's HTML, so its row is not written again
   * (VS Code viewLine.ts ViewLine.renderLine: a line whose render input is the one it was drawn from is left as it stands).
   */
  function asDrawnHere(block: FastDocViewBlock): FastDocViewBlock {
    const had = cache.get(block.index)
    return had?.isDrawnHere && isSameDrawing(had.html, block.html) ? { ...block, html: had.html, isDrawnHere: true } : block
  }

  /** The blocks of a reply into the cache, each where it is in the view now. */
  function keepReply(reply: FastDocViewBlocks, focus: readonly [number, number], wasIndexComplete = isIndexComplete.value) {
    const kept: FastDocViewBlock[] = [], old: number[] = []
    for (const block of reply.blocks) {
      const { index, isOld } = whereNow(block, reply.version)
      if (index < 0 || index >= blockCount.value) continue
      // read before the index was complete, with something only the final index knows: read again
      if (isOld || (block.provisional && !wasIndexComplete && isIndexComplete.value)) {
        if (cache.has(index)) continue
        old.push(index)
      } else for (const reader of readers) if (!reader.isOvertaken && index >= reader.start && index < reader.end) reader.found.set(index, withIndex(block, index))
      // a block the editor holds keeps its drawing (typing drawn ahead of the file): it stays stale, fetched once let go
      if (!isDrawingHeld(index)) kept.push(asDrawnHere(withIndex(block, index)))
    }
    cache.store(kept, focus, retainedRanges())
    cache.markStale(old)
  }

  /** Blocks [start, end) of the file, in requests of at most 100, all asked at once (a long span - the Pages view's - does not wait a round trip per piece). */
  function fetchSpan(start: number, end: number, focus: readonly [number, number]): Promise<void>[] {
    const replies: Promise<void>[] = []
    for (let first = start; first < end; first += FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST) {
      const count = Math.min(FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST, end - first)
      const span: InFlightSpan = { start: first, end: first + count, reply: null! }
      span.reply = fetchBlocks(first, count, focus).finally(() => {
        if (inFlight.delete(span) && inFlight.size === 0) fileChanges = []
      })
      inFlight.add(span)
      replies.push(span.reply)
    }
    return replies
  }

  const isDrawingHeld = (index: number) => cache.has(index) && (options.isBlockHeld?.(index) ?? false)

  /**
   * Block `index` by the file's numbers, -1 when it is not to be read now: the file has no such block, or an edit drawn here is not in
   * it. While such edits are on their way a block with nothing to show (a jump, a scroll) is read all the same; one still shown waits
   * for them (`drawsInFile`), since each makes it old again.
   */
  function numberToRead(index: number): number {
    let number = index
    if (index >= drawnFrom) {
      if (cache.has(index) || unmappedFrom !== Infinity) return -1
      number = inFile(index)
    }
    return fileEnd?.version === toldVersion && number >= fileEnd.count ? -1 : number
  }

  /**
   * One round of an ask for the blocks of [start, end) not had: the fetches already under way for some of them (waited for, never
   * asked again - "there is already a request running, let it finish", documentSemanticTokens.ts) and new ones for the rest.
   * `isDrawn`: every row has an old drawing, no reader waits for the rest: nothing is asked beside a fetch that has some of them.
   * Blocks not had with others between them (the items of a list an edit renumbered; the rows left over by a reply read after the next edit, whose numbers are
   * the later file's) are one request, as far as one request goes: asked for apart, each would be a round trip, and every edit would split the rows into one more
   * piece. VS Code asks for the whole of what it shows after a change (viewportSemanticTokens.ts onDidChangeModelContent: `_cancelAll()`, then
   * `scheduleTokenizeViewport()`, 100-500 ms after the last one). It cancels, ours waits for the fetch under way: a block call cannot be called back from the
   * service, and its reply is used. The rows read again in vain are at most the request's.
   */
  function askFor(start: number, end: number, isHad: (index: number) => boolean, focus: readonly [number, number], isDrawn = false): Promise<void>[] {
    const spans: [number, number][] = []
    for (let index = start; index < end; index++) {
      const number = isHad(index) ? -1 : numberToRead(index), last = spans.at(-1)
      if (number < 0) continue
      if (last && (number <= last[1] || number < last[0] + FAST_DOC_VIEW_MAX_BLOCKS_PER_REQUEST)) last[1] = Math.max(last[1], number + 1)
      else spans.push([number, number + 1])
    }
    if (isDrawn) {
      const running = [...inFlight].filter((one) => spans.some(([first, spanEnd]) => one.start < spanEnd && one.end > first))
      if (running.length > 0) return running.map((one) => one.reply.catch(() => {}))      // failed: that ask's error; fetched here in the next round
    }
    const asks: Promise<void>[] = []
    for (const [first, spanEnd] of spans) {
      let at = first
      for (const span of [...inFlight].filter((one) => one.start < spanEnd && one.end > first).sort((one, other) => one.start - other.start)) {
        if (span.start > at) asks.push(...fetchSpan(at, span.start, focus))
        asks.push(span.reply.catch(() => {}))      // failed: that ask's error; fetched here in the next round
        at = Math.max(at, span.end)
      }
      if (at < spanEnd) asks.push(...fetchSpan(at, spanEnd, focus))
    }
    return asks
  }

  const staleFetch = () => new FastDocViewStaleFetchError('FastDocView: document replaced or edited')

  const isEach = (start: number, end: number, is: (index: number) => boolean) => {
    for (let index = start; index < end; index++) if (!is(index)) return false
    return true
  }
  /** Whether a row of [start, end) has no drawing at all, not even an old one. */
  const isAnyMissing = (start: number, end: number) => !isEach(start, end, (index) => cache.has(index))

  /**
   * The scroller's ask: goes on until its blocks are had as they are now, whatever is edited or saved meanwhile; what an edit
   * overtook is asked for again once its fetch is back. Tells `drawn` as soon as every row has a drawing, an old one too.
   */
  async function bringWindow(ask: WindowAsk) {
    // a block the editor holds would not be stored: read once let go (the editor tells: refetchBlocks)
    const isHad = (index: number) => cache.isFresh(index) || isDrawingHeld(index)
    while (true) {
      if (!summary.value || ask.generation !== openGeneration) throw staleFetch()
      const { start } = ask, end = Math.min(ask.end, blockCount.value)
      const hasDrawings = !isAnyMissing(start, end)
      if (!ask.isDrawn && hasDrawings) {
        ask.isDrawn = true
        ask.tellDrawn()
      }
      if (ask.isDrawn && ask.isSuperseded) return
      const asks = askFor(start, end, isHad, [start, end], hasDrawings)
      if (asks.length > 0) await Promise.all(asks)
      else if (drawsInFile && !isEach(start, end, isHad)) {
        await drawsInFile.promise
        // told with a change: the scroller asks in this tick for all it shows now (refetchVersion), and that goes on with this ask or stops
        // it - asked for before that, the rows of a window that moved since would be read beside the new one's
        await nextTick()
      } else return
    }
  }

  /**
   * Another reader's ask: blocks [start, end) as they are now, each kept for it even when the cache trims it. Its caller counts
   * blocks as they were when it asked: an edit that reached them meanwhile throws FastDocViewStaleFetchError at once. A block
   * the editor holds is the file's (the typing not sent yet is not in it); an old drawing is never returned.
   */
  async function readFresh(start: number, end: number): Promise<Map<number, FastDocViewBlock>> {
    const shown = copiesShown, found = new Map<number, FastDocViewBlock>()
    const { promise: overtaken, resolve: overtake } = signal()
    const reader: Reader = { start, end, found, isOvertaken: false, overtaken, overtake }
    readers.add(reader)
    try {
      while (true) {
        if (reader.isOvertaken || shown !== copiesShown) throw staleFetch()
        for (let index = start; index < end; index++) if (!found.has(index) && cache.isFresh(index)) found.set(index, withIndex(cache.get(index)!, index))
        if (found.size === end - start) return found
        const asks = askFor(start, end, (index) => found.has(index), [start, end])
        if (asks.length === 0 && !drawsInFile) return found
        await Promise.race([asks.length > 0 ? Promise.all(asks) : drawsInFile!.promise, overtaken])
      }
    } finally {
      readers.delete(reader)
    }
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
  let lastEnsureEnd = 0
  /** The versions (rowSourceVersion) as of the last ask: another one now - the scroller asks because blocks changed. */
  let ensuredVersion = 0

  /**
   * Fetches the blocks of [start, end) not had, without waiting: the asks under way for them. Best effort - a failure is logged and the
   * scroller's own ask retries.
   */
  function readAheadOver(start: number, end: number, focus: readonly [number, number], isHad = (index: number) => cache.isFresh(index)): Promise<void>[] {
    if (!summary.value) return []
    const asks = askFor(Math.max(0, start), Math.min(end, blockCount.value), isHad, focus)
    for (const ask of asks)
      ask.catch((error: unknown) => {
        // best effort: a file changed on disk is no failure here - the scroller's own ask reopens it
        if (isFastDocViewSourceChangedError(error)) console.warn(`[useFastDocViewDocument: read-ahead] ${error instanceof Error ? error.message : String(error)}`)
        else logged('useFastDocViewDocument: read-ahead')(error)
      })
    return asks
  }

  /**
   * An ask ended: the blocks beyond it, in the reader's direction, so the next extension of the window finds them cached and a
   * fast scroll never waits on a round trip. After an edit, or with one drawn here not in the file yet, both sides of the last window (it made blocks there old too), once
   * the edits rest, not on each: viewportSemanticTokens.ts, onDidChangeModelContent schedules `_tokenizeViewportNow`, which
   * asks for getVisibleRangesPlusViewportAboveBelow.
   */
  function readAhead(ask: WindowAsk) {
    if (ask.isAfterChange) readAheadOnceEditsRest()
    else if (ask.isGoingBack) readAheadOver(ask.start - FAST_DOC_VIEW_READ_AHEAD_BLOCKS, ask.start, [ask.start, ask.end])
    else readAheadOver(ask.end, ask.end + FAST_DOC_VIEW_READ_AHEAD_BLOCKS, [ask.start, ask.end])
  }
  function readAheadBothSides() {
    const start = lastEnsureStart, end = lastEnsureEnd
    readAheadOver(start - FAST_DOC_VIEW_READ_AHEAD_BLOCKS, start, [start, end])
    readAheadOver(end, end + FAST_DOC_VIEW_READ_AHEAD_BLOCKS, [start, end])
  }
  let stopRestTimer = () => {}
  function readAheadOnceEditsRest() {
    stopRestTimer()
    const clock = options.hostWindow?.() ?? window, version = ensuredVersion
    // changed again by then: the ask that change made comes here once it ended
    const timer = clock.setTimeout(() => { if (version === contentVersion.value + refetchVersion.value) readAheadBothSides() }, READ_AHEAD_AFTER_EDIT_MS)
    stopRestTimer = () => clock.clearTimeout(timer)
  }
  /** The copy (copiesShown) whose rows beyond the window keepRowsBeyondDrawn is reading; -1: none. `isBeyondDue`: it was called again meanwhile. */
  let readingBeyondOf = -1, isBeyondDue = false
  /**
   * While edits go on (a held key) that rest does not come, and each one brings a row into the window: once fewer than half of the
   * rows beyond the last window on a side have a drawing, those with none there are read, before the window reaches them (an old drawing
   * is the rest timer's: the next edit would make it old again; a side with enough of them costs nothing).
   * After an edit made between the ask and its reading the reply's rows are the later version's, so one asked for may not be in it:
   * it is read the next time. One such read at a time, as for the window ("there is already a request running,
   * let it finish", documentSemanticTokens.ts); once it is back, looked at again if an ask came meanwhile (there: `rescheduleIfNeeded`).
   */
  function keepRowsBeyondDrawn() {
    if (!summary.value) return
    if (readingBeyondOf === copiesShown) {
      isBeyondDue = true
      return
    }
    const start = lastEnsureStart, end = lastEnsureEnd, half = FAST_DOC_VIEW_READ_AHEAD_BLOCKS / 2
    const isDrawn = (index: number) => cache.has(index), asks: Promise<void>[] = []
    if (isAnyMissing(Math.max(0, start - half), start)) asks.push(...readAheadOver(start - FAST_DOC_VIEW_READ_AHEAD_BLOCKS, start, [start, end], isDrawn))
    if (isAnyMissing(end, Math.min(end + half, blockCount.value))) asks.push(...readAheadOver(end, end + FAST_DOC_VIEW_READ_AHEAD_BLOCKS, [start, end], isDrawn))
    if (asks.length === 0) return          // enough on both sides, or none can be read now (numberToRead)
    const shown = readingBeyondOf = copiesShown
    isBeyondDue = false
    void Promise.all(asks).then(() => true, () => false).then((isRead) => {
      if (readingBeyondOf !== shown) return
      readingBeyondOf = -1
      if (isRead && isBeyondDue) keepRowsBeyondDrawn()          // failed: the next ask looks again
    })
  }

  /**
   * The scroller's row source: resolves once every row of [start, end) has a drawing, rejects when it cannot be had. A row
   * whose drawing is old (a change reached it) is shown with it at once and read again meanwhile, as a mounted one is; VS Code
   * draws a line with the tokens it has and colors it again when others come. A "source changed" error reopens the document
   * and tries once more.
   */
  async function ensureBlocks(start: number, end: number): Promise<void> {
    if (!summary.value) throw new FastDocViewStaleFetchError('FastDocView: no document open')
    await whenBlockKnown(start)
    if (!summary.value) throw new FastDocViewStaleFetchError('FastDocView: no document open')
    const version = contentVersion.value + refetchVersion.value
    const isAfterChange = version !== ensuredVersion, isGoingBack = start < lastEnsureStart
    ensuredVersion = version
    lastEnsureStart = start
    lastEnsureEnd = end
    // One ask of a place runs: the same rows asked for again share it. After a change the scroller asks for all it shows
    // (refreshRows), so the one still reading old drawings again goes on with those rows, and the others stop.
    const hasDrawings = !isAnyMissing(start, Math.min(end, blockCount.value))
    const running = windowAsks.filter((one) => one.isRunning && !one.isSuperseded && one.generation === openGeneration && (hasDrawings || !one.isDrawn))
    let ask = running.find((one) => one.start === start && one.end === end)
    if (isAfterChange) {
      ask ??= hasDrawings ? running.find((one) => one.isDrawn) : undefined
      for (const one of windowAsks) if (one !== ask && one.isDrawn) one.isSuperseded = true
    }
    if (!ask) {
      ask = beginWindowAsk(start, end, isGoingBack, isAfterChange || draws.length > 0)
      void runWindowAsk(ask)
    }
    ask.start = start
    ask.end = end
    ask.isAfterChange ||= isAfterChange
    if (draws.length > 0 || (isAfterChange && hasDrawings)) keepRowsBeyondDrawn()
    return ask.drawn
  }

  async function runWindowAsk(ask: WindowAsk): Promise<void> {
    const { generation } = ask
    try {
      try {
        await bringWindow(ask)
        if (!ask.isSuperseded) readAhead(ask)
      } catch (caught) {
        if (!isFastDocViewSourceChangedError(caught)) throw caught
        try {
          await reopen()
        } catch (reopenFailure) {
          if (generation === openGeneration && !(reopenFailure instanceof FastDocViewStaleFetchError)) readErrorNeedsReopen = true
          throw reopenFailure
        }
        await bringWindow(ask)
      }
      ask.tellDrawn()
    } catch (caught) {
      // the scroller only learns "not available"; the reader is told here (a stale fetch is just asked again)
      if (generation === openGeneration && !(caught instanceof FastDocViewStaleFetchError) && readError.value == null) {
        console.error('[FastDocView] reading blocks failed', caught)
        readError.value = caught
      }
      ask.tellFailed(caught)
    } finally {
      endWindowAsk(ask)
    }
  }

  /** The reader's "try again" after a read failure: reopens when the reopen failed, else asks for the window again. */
  async function retryRead(): Promise<void> {
    if (readError.value == null) return
    const generation = openGeneration
    const needsReopen = readErrorNeedsReopen, drawAgain = readErrorRetry
    clearReadError()
    if (drawAgain) {
      drawAgain()
      return
    }
    if (!needsReopen) {
      fileEnd = null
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
    let found: Map<number, FastDocViewBlock>
    const { documentId } = summary.value      // (a save may give it another one while the blocks are on their way)
    try {
      found = await readFresh(start, end)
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
    stopRestTimer()
    forgetReplies(0)
    allDrawsSettled()      // an ask waiting for them ends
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
    documentsOpened,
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
    /** Editing mode: a format the editor drew, into the cache at once. */
    drawFormatLocally,
    redrawFromFile,
    takeBackDrawn,
    drawingAgainFailed,
    /** Own drawn edits whose change came back as the whole content (the live test). */
    ownEditsCameBackWhole: () => ownEditsCameBackWhole,
    /** Enters / joins drawn here whose change has not come back (the live test reads it). */
    unacknowledgedDraws: () => draws.length,
    /** Resolves once the file holds every edit drawn here; null while it does. */
    whenDrawsInFile: () => drawsInFile?.promise ?? null,
    /**
     * Test builds: the file is of `version` now, changed behind the page's back. Told that it changed, not what: untold, the next read
     * (whenTold) or edit (useNotebookDocument.ts applyEdit) would find a change missed and draw everything again.
     */
    noteUntoldChange: (version: number) => {
      copy?.noteContentChanged({ kind: 'blocks', version, first: 0, oldLast: -1, newLast: -1 })
      fileChanged({ version, first: 0, oldLast: -1, newLast: -1, reach: { renumbersFrom: 0 } })
    },
    /** For tests and diagnostics: the asks not ended and the fetches under way. */
    asksUnderWay: () => windowAsks.filter((ask) => ask.isRunning).length + readers.size + inFlight.size,
    refetchBlocks,
    refetchRange,
    /** The rows [first, end) drawn now; null: not known (the Pages view asks for its own). */
    shownRange: () => options.shownRange?.() ?? null,
    /** Editing mode: told when an edit changed the notes, or what their fields read ('fields'). Returns the unsubscribe. */
    onNotesChanged: (listener: (kind: 'list' | 'text' | 'fields') => void) => {
      notesChangedListeners.add(listener)
      return () => notesChangedListeners.delete(listener)
    },
    /** Told when headers and footers changed, no block did: those whose text did (null: any may have), and whether the sections may show others. Returns the unsubscribe. */
    onHeadersChanged: (listener: (stories: readonly number[] | null, othersShown: boolean) => void) => {
      headersChangedListeners.add(listener)
      return () => { headersChangedListeners.delete(listener) }
    },
    /** Editing mode: told when another holder's change renumbered blocks [first, oldLast] to [first, newLast]. Returns the unsubscribe. */
    onSpliced: (listener: FastDocViewSpliceListener) => {
      spliceListeners.add(listener)
      return () => spliceListeners.delete(listener)
    },
    /** Told when the whole content changed (the 'all' change: the copy reopened or replaced) - not a splice. Returns the unsubscribe. */
    onWholeChange: (listener: (own: boolean) => void) => {
      wholeChangeListeners.add(listener)
      return () => { wholeChangeListeners.delete(listener) }
    },
    /** Told whenever blocks change (a view that lays them out itself: the Pages view). Returns the unsubscribe. */
    onBlocksChanged: (listener: BlocksListener) => {
      changeListeners.add(listener)
      return () => changeListeners.delete(listener)
    },
    /** Names this view's own drawn edits in their content changes (the editor sends it with them). */
    origin,
    reopenIfSourceChanged,
    fileChangedOnDisk,
    /** For tests and diagnostics: how many blocks are held. */
    cachedBlockCount: () => cache.size,
  }
}
