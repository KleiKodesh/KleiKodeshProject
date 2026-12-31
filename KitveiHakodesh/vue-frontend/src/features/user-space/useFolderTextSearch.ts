import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import {
  folderChangeMarker, folderChangeScan, folderIndexSearchStream, hebrewBooksDtSearchHitPage, hebrewBooksDtSearchStream, folderIndexSnippets, folderIndexStamp, folderIndexUpdateFile, folderTextSearchCancel, folderTextSearchPoll, folderTextSearchStart,
  type FolderChangeMarker, type FolderTextSearchChunk, type FolderTextSearchScope, type HebrewBooksDtSearchRequest,
} from '@/webview-host/bridge'
import { folderIndexesSettled, splitByIndex } from './useFolderIndexes'
import { logError, logged } from '@/utils/errorLog'
import { t } from '@/i18n'
import { scopeCoveredBy, scopeIncludes, scopeMatcher } from './folderSearchScope'
import { isStricterQuery } from './folderQueryNarrowing'
import { FolderSearchResults, chunkFromWire, type FolderSearchOrder, type FolderSnippetSource } from './folderSearchResults'
import { useSettingsStore } from '@/stores/settingsStore'
import {
  activeFolderRun, claimFolderRun, releaseFolderRun, type ActiveFolderRun, type FolderRunListener,
} from './folderSearchRuns'
import {
  adoptFolderSearchCache, appendFolderSearchChunk, appendFolderSearchSnippets, beginFolderSearchCache, findFolderFocusSource, saveFolderSearchFiles, folderSearchKey, loadFolderSearchCache, loadFolderSearchCacheFor, loadFolderSearchSnippets,
  removeFolderSearchCache, resumeFolderSearchCache, updateFolderSearchState, type FolderFocusSource, type FolderSearchCacheMeta, type FolderSearchDescription,
} from './folderSearchCacheStore'
import type { FolderSearchChunk } from './folderSearchResults'
import { ftsIndexStamp } from '@/webview-host/seforimApi'
import { registerSnippetHits, snippetSearchChanged, type SnippetSearch } from '@/features/full-text-search/fullTextSearchSnippets'
import { matchedTermIdsOf, type FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'
import { searchCatalogFolder } from './catalogFolderSearch'
import { isCatalogPath } from './catalogPaths'
import { chunkByStep, searchSteps, stepOfPath, type SearchStep } from './folderSearchSteps'
import { isIndexSearchable, whenFullTextSearchIndex } from '@/features/full-text-search/useFullTextSearchIndexingStatus'

/**
 * How often the page asks for the hits found so far. Also the flush cadence, as on the library
 * search (useFullTextSearch FLUSH_INTERVAL_MS): one poll appends everything found since the last.
 */
const POLL_MS = 150

/** An indexed search's stream gives the page a turn (drawing, the rows' snippets) at most this often while its frames pour in. */
const YIELD_MS = 50

/** What the service searches for: the query with the options panel's choices written onto its words (applyWordOptions), and the
 *  distance / order a multi-word query is matched under. The shown query stays as typed. */
export interface FolderWordSearch {
  query: string
  maxWordDistance: number
  requireOrdered: boolean
  /** Also match common Hebrew OCR misreadings (HebrewBooks search). */
  ocrVariants?: boolean
  /** Search through the user's DT search (hbsearch.exe) instead of our index (HebrewBooks search): the query is in hbsearch's language (dtSearchQuery). */
  dt?: HebrewBooksDtSearchRequest
}

/** What one run of the service reads. */
interface RunOptions {
  /** Continue an earlier run of the same listing: its first files are not read again. */
  skipFiles?: number
  /** Read just these files (the ones a change scan found) instead of the folders. */
  onlyFiles?: string[]
  /** The listing's file the earlier run's prefix ended on: when it is not there now, nothing is skipped. */
  skipAfterPath?: string
  /** One folder of a search that goes on with others (its place among them): the search is not finished when it is. */
  group?: number
}

/**
 * Full-text search of computer folders without an index (Core UserSpaceFolderTextSearch): the service
 * searches the files in the background; this polls for the hits found so far.
 *
 * The library search's model: the hits arrive as PACKED CHUNKS (numbers + one block of UTF-8 text each) and are held,
 * and cached in IndexedDB as they stream (folderSearchCacheStore), exactly as they came; only the chunks the rows on
 * screen touch are decoded (folderSearchResults.ts). The service forgets a hit once the page has it. `version` is what
 * the list reacts to when hits are added in place, `generation` a rebuilt result list (a new search, a restore).
 * A new search or `cancel` stops the running one.
 *
 * The same search again (same query and options) is not searched again: its stored results - finished or stopped half way - are shown at
 * once, a stopped one is continued from where it got, and the files changed since (the change journal, or file times) are read again and
 * replace their old hits. A widened filter's search (`extend`: only the newly added files, the scopes already searched left out) adds its
 * hits after the ones held, never re-reading them.
 *
 * ONE search runs at a time for the whole app (folderSearchRuns.ts): the same search asked for in another tab attaches to the running one
 * (the hits found so far, then every new one); a different one waits for the user's answer (`conflict`: stop the running search or keep it).
 * Only the tab that runs a search writes its stored entry.
 *
 * INDEXED AND CATALOG FOLDERS: when a built index covers one of the folders (useFolderIndexes), or one is a catalog folder
 * (catalogPaths.ts), the folders are searched one after another in the order given - UserSpace's own - so the results stand in it
 * (`runSteps`): an indexed one through its index (`folderIndexSearchStream`: the service is asked once for all of them, the page
 * divides the hits), a catalog one through the library's
 * (catalogFolderSearch.ts), the rest file by file. Such a search is never continued from a stored one (an index answers at once); a
 * widened filter searches afresh the same way.
 * A RESTORED tab shows the kept hits, with the kept texts of the rows that were shown, and searches again only when the indexes no longer
 * hold what they held then (`folderIndexStamp`), or when that search was cut short (see `updateRestoredIndexed`).
 */
export function useFolderTextSearch(tabId: string) {
  const results = new FolderSearchResults()
  // an indexed search sends its hits without their text; the rows on screen ask for their snippets (Core SnippetsAsync)
  results.snippetLoader = (source, hitIndexes, lineIdHighs, lineIdLows) =>
    folderIndexSnippets({ searchId: source.searchId, options: source.options, folders: source.folders, hitIndexes, lineIdHighs, lineIdLows })
  results.onSnippets = (answer) => {
    if (rowsAreStored && !attachedTo) appendFolderSearchSnippets(tabId, keyOf(query.value, wordSearch), answer)
  }
  results.pageLoader = async (path, signal) => (wordSearch?.dt ? hebrewBooksDtSearchHitPage(wordSearch.dt, wordOptions(), path, signal) : { page: 0, positions: [] })
  /** What the catalog folders' rows are marked with, as on the library search (useFullTextSearch): updated in place. */
  const terms: string[] = []
  const bookRows: SnippetSearch = {
    contextWords: 8, matcher: null,
    mapTerms: (names) => names.map((name) => (terms.includes(name) ? terms.indexOf(name) : terms.push(name) - 1)),
    // kept by another version of the engine: one search brings a new one
    matcherRefused: () => {
      const meta = currentMeta
      // (a search just run brought its own)
      if (!meta || meta.key !== keyOf(query.value, wordSearch)) return
      byItself(runToken, () => searchKeptAgain(meta.search, runToken), () => !bookRows.matcher)
    },
  }
  /** Runs `body` once no search runs, here or in another tab, as long as the results are still those of `mine` and `isWanted`. */
  function byItself(mine: number, body: () => Promise<void>, isWanted: () => boolean = () => true) {
    const go = async () => {
      if (disposed || mine !== runToken || !isWanted()) return
      const other = activeFolderRun()
      if (!other) { await asRunningSearch(body, true); return }
      const again = () => { void go().catch((e) => logError('folder search: a search by itself', e)) }
      other.listeners.add({ batch() {}, restart() {}, progress() {}, end: () => setTimeout(again, 0) })
    }
    void go().catch((e) => logError('folder search: a search by itself', e))
  }
  results.onBookHit = (hit) => registerSnippetHits([hit], bookRows)
  function setMatcher(matcher: Uint8Array | null) {
    // the same one again (each catalog folder's search brings it): the rows being marked with it stay so
    const held = bookRows.matcher
    const isSame = !!matcher && held?.length === matcher.length && held.every((byte, i) => byte === matcher[i])
    if (!isSame) bookRows.matcher = matcher
    bookRows.contextWords = settings.searchContextMarginWords
    snippetSearchChanged()
  }
  /** The words of the search that a catalog hit holds (known once its row was marked). */
  const matchedTermsOf = (hit: FullTextSearchResult) => matchedTermIdsOf(hit).flatMap((id) => terms[id] ?? [])
  /** The rows are the hits of the tab's stored entry, in its order. False while kept hits are being replaced: the entry is the new search's then. */
  let rowsAreStored = true
  /** The page's scope ended (the tab closed or left the page). */
  let disposed = false
  const settings = useSettingsStore()
  watch(() => settings.searchContextMarginWords, () => setMatcher(bookRows.matcher))
  /** Bumped when `results` grows or its scope changes; `generation` when it is rebuilt (new search, clear, restore). */
  const version = ref(0)
  const generation = ref(0)
  /** The generation whose rows replaced the shown ones in place (a restored search brought up to date): the list stays where the reader is. */
  const placeKeptIn = ref(-1)
  const running = ref(false)
  const filesSearched = ref(0)
  const filesTotal = ref(-1)
  const filesFailed = ref(0)
  const error = ref<string | null>(null)
  /** The query of the shown results. */
  const query = ref('')
  /** The results were restored from the cache and their search had not finished: they may be incomplete. */
  const interrupted = ref(false)
  /** Results restored from the cache (the page shows them whole until the filter is touched). */
  const restored = ref(false)
  /** The indexed search's notices (the engine's words about the query) and hits whose text could not be read back. */
  const notices = ref<string[]>([])
  const unreadableHits = ref(0)
  /** The running indexed search's stream; aborted to stop it. */
  let indexAbort: AbortController | null = null
  /** `searchAgain` waits for an index to take in a changed file; aborted by a stop or any new search. */
  let updateAbort: AbortController | null = null

  /** Another search is running and this tab asked for a different one: the page asks the user (see `admit`, `answerConflict`). */
  const conflict = ref<{ running: string } | null>(null)
  let conflictAnswer: ((stopRunning: boolean) => void) | null = null

  /** The search this tab runs (the app's one running search), and the one it is attached to when it asked for the same. */
  let myRun: ActiveFolderRun | null = null
  let attachedTo: ActiveFolderRun | null = null
  let attachedListener: FolderRunListener | null = null

  let searchId: string | null = null
  /** The running search's token: a newer run, a reset or a clear makes the older one stop. */
  let runToken = 0
  /** Scopes this query has read in full (a cut-short one is not: its files are read again). */
  const searched: FolderTextSearchScope[] = []
  /** The last search ran to its end. */
  let lastComplete = true
  /** This search's word options (the options panel's, already written onto `query`); the distance and order apply to a multi-word query. */
  let wordSearch: FolderWordSearch | null = null
  /** When the files were read (the change scan's starting point); null when unknown. */
  let marker: FolderChangeMarker | null = null

  /** The shared array of results is held outside Vue's reactivity; this shallow ref only announces changes. */
  const resultsRef = shallowRef(results)

  function reset() {
    runToken++
    detach()
    results.clear()
    generation.value++
    version.value++
    filesSearched.value = 0
    filesTotal.value = -1
    filesFailed.value = 0
    error.value = null
    interrupted.value = false
    restored.value = false
    notices.value = []
    unreadableHits.value = 0
    lastComplete = true
    entryFailed = false
    rowsAreStored = true
    marker = null
    terms.length = 0
    setMatcher(null)
  }

  function copyScopes(): FolderTextSearchScope[] {
    return searched.map((s) => ({ folders: [...s.folders], skipped: [...s.skipped] }))
  }

  function description(folders: string[], skipped: string[], together = false): FolderSearchDescription {
    return {
      typed: query.value,
      sent: wordSearch?.query ?? query.value,
      maxWordDistance: wordSearch?.maxWordDistance ?? 10,
      requireOrdered: wordSearch?.requireOrdered ?? false,
      ocrVariants: wordSearch?.ocrVariants ?? false,
      dt: wordSearch?.dt ? { ...wordSearch.dt } : undefined,
      folders: [...folders],
      skipped: [...skipped],
      ...(together ? { together } : {}),
      searched: copyScopes(),
    }
  }

  /** What the shown results were searched with: the query as sent (the options written onto its words), distance and order. Null before a search. */
  function searchedWith(): FolderWordSearch | null {
    const text = wordSearch?.query ?? query.value
    return text ? { query: text, maxWordDistance: wordSearch?.maxWordDistance ?? 10, requireOrdered: wordSearch?.requireOrdered ?? false, ocrVariants: wordSearch?.ocrVariants ?? false, dt: wordSearch?.dt } : null
  }

  /** The identity of the search `text` with `options` is: the same query read the same way finds the same hits. */
  function keyOf(text: string, options?: FolderWordSearch | null): string {
    return folderSearchKey(options?.query ?? text.trim(), options?.maxWordDistance ?? 10, options?.requireOrdered ?? false, options?.ocrVariants ?? false, options?.dt)
  }

  /**
   * Asks whether a search of `text` may start now. Another tab's DIFFERENT search is running: the user chooses (`conflict`, answered by
   * `answerConflict`) - stop it and go on, or keep it and drop this one. The same search running elsewhere, or none, passes at once.
   * The page calls this before it touches its own state for the new search.
   */
  async function admit(text: string, options?: FolderWordSearch): Promise<boolean> {
    stopUpdate()
    const running = activeFolderRun()
    if (!running || running.ownerTab === tabId || running.key === keyOf(text, options)) return true
    // an automatic update nobody asked for gives way without a question
    if (running.background) {
      await running.abort()
      return true
    }
    conflictAnswer?.(false)   // an earlier question still open: the newer request replaces it
    conflict.value = { running: running.query }
    let mine: ((stop: boolean) => void) | null = null
    const stop = await new Promise<boolean>((resolve) => { mine = resolve; conflictAnswer = resolve })
    // only the question still on screen is cleared: a newer one has replaced this one's fields
    if (conflictAnswer === mine) {
      conflict.value = null
      conflictAnswer = null
    }
    if (!stop) return false
    await running.abort()
    return true
  }
  function answerConflict(stopRunning: boolean) {
    conflictAnswer?.(stopRunning)
  }

  /**
   * Runs `body` as the app's running search. When another tab already runs the SAME search this tab attaches to it instead (no second
   * run); when it runs a different one, nothing happens and false comes back. `background`: an automatic update of a restored tab.
   */
  async function asRunningSearch(body: () => Promise<void>, background = false): Promise<boolean> {
    const key = keyOf(query.value, wordSearch)
    const running = activeFolderRun()
    if (running && running.ownerTab !== tabId) {
      if (running.key !== key) return false
      attach(running)
      return true
    }
    const run: ActiveFolderRun = {
      key, query: query.value, ownerTab: tabId, background, results, matcher: () => bookRows.matcher, listeners: new Set(),
      // The slot is free at once: what the old run still does (a scan the service cannot interrupt) is ignored, its token is stale.
      abort: async () => {
        runToken++
        await stopOwn()
        releaseFolderRun(run)
        if (myRun === run) myRun = null
      },
    }
    if (!claimFolderRun(run)) return false
    myRun = run
    try { await body() } finally {
      releaseFolderRun(run)
      if (myRun === run) myRun = null
    }
    return true
  }

  /** This tab shows the search another tab runs: the hits found so far, then each new one as it comes. */
  function attach(target: ActiveFolderRun) {
    detach()
    const takeHeld = () => {
      results.clear()
      setMatcher(target.matcher())
      for (const chunk of target.results.chunks) results.append(chunk)
      results.restoreSuperseded(target.results.supersededState())
      results.flush()
      generation.value++
      version.value++
    }
    takeHeld()
    running.value = true
    error.value = null
    attachedTo = target
    attachedListener = {
      batch(chunks, superseded) {
        if (bookRows.matcher !== target.matcher()) setMatcher(target.matcher())
        for (const chunk of chunks) results.append(chunk)
        if (superseded) results.restoreSuperseded(superseded)
        results.flush()
        version.value++
      },
      restart: takeHeld,
      progress(p) {
        filesSearched.value = p.filesSearched
        filesTotal.value = p.filesTotal
        filesFailed.value = p.filesFailed
      },
      end() { void finishAttached(target.key) },
    }
    target.listeners.add(attachedListener)
  }

  function detach() {
    if (attachedTo && attachedListener) attachedTo.listeners.delete(attachedListener)
    attachedTo = null
    attachedListener = null
  }

  /** The search this tab was attached to ended: the tab takes over the stored entry's state (the chunks it already holds). */
  async function finishAttached(key: string) {
    attachedTo = null
    attachedListener = null
    const meta = await adoptFolderSearchCache(tabId, key)
    if (meta) {
      // files read again at the end of the run (their old hits replaced) after the last batch this tab heard
      results.restoreSuperseded(meta.superseded)
      results.flush()
      version.value++
      currentMeta = meta
      searched.length = 0
      searched.push(...meta.search.searched)
      marker = meta.marker
      lastComplete = meta.complete
      interrupted.value = !meta.complete
    }
    running.value = false
  }

  /** `together`: `folders` are files picked by name, searched together (not folders searched one by one). */
  async function start(text: string, folders: string[], skipped: string[], options?: FolderWordSearch, together = false) {
    // the token moves BEFORE the awaits: a poll loop waking during the cancel must already see it is stale
    runToken++
    await endOwnRun()   // this tab's earlier search stops at the new token and gives its place up
    reset()
    searched.length = 0
    query.value = text.trim()
    wordSearch = options ?? null
    const mine = runToken
    const described = description(folders, skipped, together)
    const key = keyOf(text, options)
    // The DT search (hbsearch.exe) answers at once, as an index does: never continued from a stored one.
    if (options?.dt) {
      needsRestart = false
      await asRunningSearch(async () => {
        await beginFolderSearchCache(tabId, described, null)
        await runDt(options.dt!, mine)
      })
      return
    }
    // Folders an index covers and catalog folders: folder by folder, in order (see the top).
    const steps = await stepsOf(described)
    if (mine !== runToken) return
    if (steps) {
      needsRestart = false
      await asRunningSearch(async () => {
        const beginAgain = await beginnerOf(described, steps)
        if (mine !== runToken) return
        await beginAgain()
        rowsAreStored = true
        await runSteps(steps, described, mine, beginAgain, false)
      })
      return
    }
    // The same search again: what is stored of it is the start, not a new search. (Not when another tab runs it: this tab attaches.)
    const running = activeFolderRun()
    let stored = running?.key === key ? null : await loadFolderSearchCacheFor(tabId, key)
    // no recorded moment of reading (an older entry, or the marker could not be taken): changes since cannot be known - searched afresh
    if (stored && !stored.meta.marker) stored = null
    // an index's hits are read through it, and none covers these folders now: searched afresh
    if (stored?.meta.indexed) stored = null
    // a focused search stopped half way has no file prefix to continue from: searched afresh
    if (stored && stored.meta.focused && !stored.meta.complete) stored = null
    // A stricter query than a stored, finished one only matches in the files that had that one's hits: it starts from them.
    const focus = stored || running ? null : await findFolderFocusSource((old) => !old.dt && isStricterQuery(
      { query: described.sent, maxWordDistance: described.maxWordDistance, requireOrdered: described.requireOrdered, ocrVariants: described.ocrVariants },
      { query: old.sent, maxWordDistance: old.maxWordDistance, requireOrdered: old.requireOrdered, ocrVariants: old.ocrVariants }))
    if (mine !== runToken) return
    needsRestart = false
    await asRunningSearch(async () => {
      if (stored) {
        currentMeta = stored.meta
        applyStored(stored.meta, stored.chunks)
        await continueStored(folders, skipped)
        return
      }
      if (focus) {
        await startFocused(focus, folders, skipped, described, mine)
        return
      }
      marker = await folderChangeMarker(folders).catch((e) => { logged('folder search: change marker')(e); return null })
      if (mine !== runToken) return
      await beginFolderSearchCache(tabId, described, marker)
      await run(folders, skipped)
    })
    // the stored search was out of date (another tab extended it meanwhile): once more, from the stored one as it is now
    if (needsRestart && mine === runToken) {
      needsRestart = false
      await start(query.value, folders, skipped, wordSearch ?? undefined, together)
    }
  }

  /** A stored search this tab held was extended by another tab meanwhile: the sequence ends and starts again from the stored one. */
  let needsRestart = false

  /** The same query over a widened scope: only files outside the scopes already searched; results kept. */
  async function extend(folders: string[], skipped: string[], together = false) {
    if (!query.value) return
    const options = wordSearch ?? undefined
    if (!(await admit(query.value, options))) return
    // an indexed or a catalog folder in the scope: an index answers at once - a fresh search
    if (await stepsOf(description(folders, skipped, together))) {
      await start(query.value, folders, skipped, options, together)
      return
    }
    runToken++
    detach()
    await endOwnRun()
    // a cut-short earlier search would be read again in full and its hits found twice: a fresh search of the wider scope instead
    if (!lastComplete || restored.value) {
      await start(query.value, folders, skipped, options, together)
      return
    }
    let stale = false
    await asRunningSearch(async () => {
      filesSearched.value = 0
      filesTotal.value = -1
      error.value = null
      // another tab extended the stored search since this one loaded it: this copy is out of date, so the stored one is read afresh
      if (!(await resumeFolderSearchCache(tabId, description(folders, skipped)))) { stale = true; return }
      await run(folders, skipped)
    })
    if (stale) await start(query.value, folders, skipped, options, together)
  }

  /** Puts a stored search's chunks and state in place of the results. */
  function applyStored(meta: FolderSearchCacheMeta, chunks: FolderSearchChunk[]) {
    results.clear()
    for (const chunk of chunks) results.append(chunk)
    results.restoreSuperseded(meta.superseded)
    results.flush()
    const search = meta.search
    query.value = search.typed
    wordSearch = { query: search.sent, maxWordDistance: search.maxWordDistance, requireOrdered: search.requireOrdered, ocrVariants: search.ocrVariants ?? false, dt: search.dt }
    searched.length = 0
    searched.push(...search.searched)
    marker = meta.marker
    entryFailed = meta.filesFailed
    lastComplete = meta.complete
    interrupted.value = !meta.complete
    generation.value++
    version.value++
  }

  /**
   * From a stored search to up to date: a stopped one is continued from the file it got to (its own scope), the scopes the caller
   * wants beyond the ones read are searched, and the files changed since the stored ones were read are read again.
   */
  async function continueStored(folders: string[], skipped: string[]) {
    const meta = currentMeta
    if (!meta) return
    // one token for the whole sequence: the runs inside it continue each other (a new search or a clear ends them all)
    const mine = runToken
    running.value = true
    try {
      if (!meta.complete) {
        error.value = null
        results.beginPass()
        await run(meta.search.folders, meta.search.skipped, { skipFiles: meta.donePrefix, skipAfterPath: meta.donePrefixPath }, true)
        if (mine !== runToken) return   // the new sequence has its own pass
        results.endPass()
        results.flush()
        version.value++
        if (!lastComplete) return
      }
      if (folders.length && !scopeCoveredBy({ folders, skipped }, searched)) {
        if (!(await resumeFolderSearchCache(tabId, description(folders, skipped)))) {
          needsRestart = true
          return
        }
        await run(folders, skipped, {}, true)
        if (mine !== runToken || !lastComplete) return
      }
      await refresh(mine)
    } finally {
      if (mine === runToken) running.value = false
    }
  }

  /** Some file of the stored search could not be read (kept with the entry: a stricter query cannot start from it). */
  let entryFailed = false

  /** The stored search being continued (kept from the last load). */
  let currentMeta: FolderSearchCacheMeta | null = null

  /** The files changed (or gone) under the scopes since `since`, and the moment to scan from next time. Null when the search was replaced meanwhile. */
  async function scanChanges(scopes: FolderTextSearchScope[], since: FolderChangeMarker, known: string[], mine: number) {
    const changed = new Set<string>()
    const deleted = new Set<string>()
    const next: FolderChangeMarker = { cursors: [], utcMs: Number.MAX_SAFE_INTEGER }
    for (const scope of scopes) {
      const scan = await folderChangeScan(scope.folders, scope.skipped, since, known)
      if (mine !== runToken) return null
      scan.changed.forEach((p) => changed.add(p))
      scan.deleted.forEach((p) => deleted.add(p))
      next.utcMs = Math.min(next.utcMs, scan.marker.utcMs)
      next.textVersion = scan.marker.textVersion
      for (const cursor of scan.marker.cursors) {
        const held = next.cursors.find((c) => c.drive === cursor.drive)
        if (!held) next.cursors.push(cursor)
        else if (BigInt(cursor.nextUsn) < BigInt(held.nextUsn)) held.nextUsn = cursor.nextUsn
      }
    }
    for (const path of deleted) changed.delete(path)
    return { changed, deleted, next }
  }

  /**
   * A stricter query over the files a finished, broader search found hits in: those files (less the ones gone, plus the ones changed
   * or created since that search read them - they may hold the words now) are read, and the rest of the scope - what the broader search
   * never covered - is read as in any search. The result is the whole scope searched.
   */
  async function startFocused(source: FolderFocusSource, folders: string[], skipped: string[], described: FolderSearchDescription, mine: number) {
    try {
      const sourceScopes = source.meta.search.searched.map((s) => ({ folders: [...s.folders], skipped: [...s.skipped] }))
      marker = await folderChangeMarker(folders).catch((e) => { logged('folder search: change marker')(e); return null })
      if (mine !== runToken) return
      running.value = true
      const scan = await scanChanges(sourceScopes, source.meta.marker!, source.files, mine)
      if (!scan) return
      const candidates = new Set(source.files)
      scan.changed.forEach((p) => candidates.add(p))
      scan.deleted.forEach((p) => candidates.delete(p))
      const inScope = scopeMatcher({ folders, skipped })
      const files = [...candidates].filter(inScope)
      await beginFolderSearchCache(tabId, described, marker)
      updateFolderSearchState(tabId, { focused: true })
      lastComplete = false
      if (files.length && !(await run([], [], { onlyFiles: files }, true))) return
      if (mine !== runToken) return
      // the folders: what the broader search never covered (its scopes are left out of the listing)
      searched.length = 0
      searched.push(...sourceScopes)
      await run(folders, skipped, {}, true)
      if (mine !== runToken || !lastComplete) return
      // the candidates stood for the broader search's scopes: the whole requested scope is read now, and that is all the entry says
      searched.length = 0
      searched.push({ folders: [...folders], skipped: [...skipped] })
      updateFolderSearchState(tabId, { searched: copyScopes(), complete: true, focused: false })
    } finally {
      if (mine === runToken) running.value = false
    }
  }

  /**
   * Reads again the files that changed since the results were read - and drops the hits of the ones that are gone. The change journal
   * says which files, or, where it cannot be read, the files' times (Core UserSpaceFolderChangeScan). `scopes`: the ones read file by file;
   * `groupOf`: the place of a file's folder in the search.
   */
  async function refresh(mine: number, scopes = copyScopes(), groupOf: (path: string) => number | undefined = () => undefined) {
    const since = marker
    if (!since || scopes.length === 0) {
      // no baseline to compare with: take one now, so the next time has it
      if (scopes.length) {
        marker = await folderChangeMarker(scopes.flatMap((s) => s.folders)).catch(() => null)
        updateFolderSearchState(tabId, { marker })
      }
      return
    }
    running.value = true
    try {
      const scanned = await scanChanges(scopes, since, results.allPaths().filter((path) => scopes.some((s) => scopeIncludes(s, path))), mine)
      if (!scanned) return
      const { changed, deleted, next } = scanned
      results.supersede(deleted)
      results.flush()
      if (deleted.size) version.value++
      let finished = true
      if (changed.size) {
        results.beginPass()
        const byGroup = new Map<number | undefined, string[]>()
        for (const path of changed) {
          const group = groupOf(path)
          const files = byGroup.get(group)
          if (files) files.push(path)
          else byGroup.set(group, [path])
        }
        for (const [group, files] of byGroup) {
          finished = (await run([], [], { onlyFiles: files, group }, true)) && finished
          if (mine !== runToken) return
        }
        // a stopped read must not drop the old hits of the files it did not reach, and the moment of reading stays where it was:
        // the next scan finds those files again
        results.endPass(finished ? changed : [])
        results.flush()
        version.value++
      }
      if (finished) marker = next
      // the file list first: a reader that sees the new moment of reading must find the list that goes with it
      saveFolderSearchFiles(tabId, results.allPaths())
      updateFolderSearchState(tabId, { ...(finished ? { marker: next } : {}), superseded: results.supersededState() })
      broadcastSuperseded()
    } catch (e) {
      logError('folder search: change scan', e)
    } finally {
      if (mine === runToken) running.value = false
    }
  }

  /**
   * One run of the service. `continuing`: the hits are added to a stored search (a stopped one, a change scan's files) - it does not
   * start the cache entry over and does not end the pass its caller opened.
   */
  async function run(folders: string[], skipped: string[], options: RunOptions = {}, continuing = false): Promise<boolean> {
    const mine = continuing ? runToken : ++runToken
    if (!query.value || (!folders.length && !options.onlyFiles)) return false
    const isOneOfMany = options.group !== undefined
    const already = options.onlyFiles || isOneOfMany ? [] : diskScopes(copyScopes())
    const wholeListing = !options.onlyFiles
    running.value = true
    if (wholeListing) lastComplete = false
    /** The service read everything it was given (not stopped, not failed). */
    let finished = false
    try {
      const id = await folderTextSearchStart(
        wordSearch?.query ?? query.value, folders, skipped, false, already, wordSearch?.maxWordDistance, wordSearch?.requireOrdered ?? false,
        options.skipFiles ?? 0, options.onlyFiles, options.skipAfterPath)
      if (mine !== runToken) {
        void folderTextSearchCancel(id)
        return false
      }
      searchId = id
      /** The file the next poll asks from: the service holds the files from here on, and forgets the ones before. */
      let nextFile = 0
      let sentRevision = results.supersedeRevision
      for (;;) {
        // Files the service could not read: counted here; their full errors arrive with the replies
        // (Core HandledErrorLog) and the page prints them.
        const progress = await folderTextSearchPoll(id, nextFile)
        if (mine !== runToken) return false
        nextFile = progress.nextFile
        if (progress.chunks.length) sentRevision = deliver(chunksOf(progress.chunks, undefined, options.group), sentRevision)
        filesSearched.value = progress.filesSearched
        filesTotal.value = progress.filesTotal
        filesFailed.value = progress.filesFailed
        if (progress.filesFailed > 0 && !entryFailed) {
          entryFailed = true
          updateFolderSearchState(tabId, { filesFailed: true })
        }
        if (myRun) for (const listener of myRun.listeners) listener.progress({ filesSearched: progress.filesSearched, filesTotal: progress.filesTotal, filesFailed: progress.filesFailed })
        // what the stored search records about itself moves with the hits it holds
        if (wholeListing && !isOneOfMany) updateFolderSearchState(tabId, { donePrefix: progress.donePrefix, donePrefixPath: progress.prefixPath, superseded: results.supersededState() })
        else if (progress.chunks.length) updateFolderSearchState(tabId, { superseded: results.supersededState() })
        if (progress.done) {
          // an unknown id (cancelled / forgotten) reports done without having read the scope: not searched
          finished = progress.found !== false
          if (finished && wholeListing && !isOneOfMany) {
            searched.push({ folders: [...folders], skipped: [...skipped] })
            lastComplete = true
            interrupted.value = false
            saveFolderSearchFiles(tabId, results.allPaths())
            updateFolderSearchState(tabId, { complete: true, searched: copyScopes(), superseded: results.supersededState() })
          }
          break
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        if (mine !== runToken) return false
      }
    } catch (e) {
      logError('folder search', e)
      if (mine === runToken) error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (mine === runToken) {
        // a continuing caller goes on (its next run or its scan) - it ends `running`
        if (!continuing) running.value = false
        searchId = null
      }
    }
    return finished
  }

  /**
   * Adds a batch of streamed chunks to the results and the stored entry, and hands them to the tabs attached to this search (the
   * chunks themselves, not copies). Returns the supersede revision the listeners now know.
   */
  function deliver(batch: FolderSearchChunk[], sentRevision: number): number {
    for (const chunk of batch) {
      results.append(chunk)
      appendFolderSearchChunk(tabId, chunk)
    }
    results.flush()
    version.value++
    if (!myRun?.listeners.size) return sentRevision
    const revision = results.supersedeRevision
    const superseded = revision !== sentRevision ? results.supersededState() : null
    for (const listener of myRun.listeners) listener.batch(batch, superseded)
    return revision
  }

  /** The service's chunks as the page holds them. `group`: the place of their folder in the search. */
  function chunksOf(wires: FolderTextSearchChunk[], indexed?: { source: FolderSnippetSource; next: number }, group?: number): FolderSearchChunk[] {
    return wires.map((wire) => {
      const chunk = chunkFromWire(wire)
      if (group !== undefined) chunk.group = group
      if (indexed) {
        // the search its pending hits ask their snippets from, and where the chunk starts in that search's hit order
        chunk.snippetSource = indexed.source
        chunk.hitBase = indexed.next
        indexed.next += chunk.count
      }
      return chunk
    })
  }

  const diskScopes = (scopes: FolderTextSearchScope[]): FolderTextSearchScope[] => scopes
    .map((s) => ({ folders: s.folders.filter((f) => !isCatalogPath(f)), skipped: s.skipped.filter((f) => !isCatalogPath(f)) }))
    .filter((s) => s.folders.length)

  /** Now, as the moment the search reads its folders on the disk; null when it has none, or it is not known. */
  async function markerOf(folders: string[]): Promise<FolderChangeMarker | null> {
    const onDisk = folders.filter((f) => !isCatalogPath(f))
    if (!onDisk.length) return null
    return folderChangeMarker(onDisk).catch((e) => { logged('folder search: change marker')(e); return null })
  }

  /** The search folder by folder; null when no index takes part (the files are read in one listing then). */
  async function stepsOf(search: FolderSearchDescription): Promise<SearchStep[] | null> {
    const { indexed } = await splitByIndex(search.folders.filter((f) => !isCatalogPath(f)))
    const steps = searchSteps(search, indexed)
    return steps.some((step) => step.kind !== 'files') ? steps : null
  }
  const indexedFoldersOf = (steps: SearchStep[]) => steps.flatMap((step) => (step.kind === 'index' ? step.folders : []))

  /** Makes the tab's stored entry a new one of this search, as of now; called when its first hits take their place. */
  async function beginnerOf(search: FolderSearchDescription, steps: SearchStep[] | null): Promise<() => Promise<void>> {
    const from = await markerOf(search.folders)
    const mine = runToken
    return async () => {
      rowsAreStored = false
      await beginFolderSearchCache(tabId, { ...description(search.folders, search.skipped, search.together), searched: [] }, from, steps && indexedFoldersOf(steps))
      if (mine === runToken) marker = from
    }
  }

  /**
   * A search one step after another, into the same results. The stored entry is complete once all are done; a step that fails says so and
   * the others go on. `isKeeping` (a restored search brought up to date): the hits shown stay until the indexes' new ones are in, then
   * `beginAgain` makes room for them.
   */
  async function runSteps(steps: SearchStep[], search: FolderSearchDescription, mine: number, beginAgain: () => Promise<void>, isKeeping: boolean): Promise<void> {
    running.value = true
    if (!isKeeping) lastComplete = false
    error.value = null
    unreadableHits.value = 0
    const isByItself = isKeeping
    const abort = new AbortController()
    indexAbort = abort
    const waiting: FolderSearchChunk[] = []
    let matcher: Uint8Array | null = null
    let catalogStamp: string | undefined
    let isLibraryReady = true
    let isWhole = true
    let isReplaced = false
    let sentRevision = results.supersedeRevision
    let lastYield = performance.now()
    const isOver = () => abort.signal.aborted || mine !== runToken
    const keepState = (stamp = '', library = '') => updateFolderSearchState(tabId, {
      indexed: { folders: indexedFoldersOf(steps), stamp, ...(catalogStamp === undefined ? {} : { catalogStamp: library }), matcher },
    })
    const give = async (chunks: FolderSearchChunk[]) => {
      if (isOver() || !chunks.length) return
      if (isKeeping) { waiting.push(...chunks); return }
      const isFirst = results.totalHits === 0
      sentRevision = deliver(chunks, sentRevision)
      // a large search sends many frames back to back: after the first rows, and then every YIELD_MS, the page draws and takes
      // the rows' snippets in between (not after every frame: each draw costs, and the frames would wait behind them)
      if (!isFirst && performance.now() - lastYield <= YIELD_MS) return
      await new Promise((resolve) => setTimeout(resolve, 0))
      lastYield = performance.now()
    }
    /** The new hits so far take the kept ones' place; from here on they come as they are found. */
    const showNew = async () => {
      if (!isKeeping) return
      await beginAgain()
      if (isOver()) return
      isKeeping = false
      notices.value = notices.value.filter((notice) => notice !== t('userSpace.folderSearchLibraryNotReady'))
      // in one go, so the list never sees the rows gone and stays where the reader is
      swapKept(() => { setMatcher(matcher); sentRevision = deliver(waiting, results.supersedeRevision) })
      keepState()
    }
    const failed = (e: unknown) => {
      isWhole = false
      logError('folder search: folder by folder', e)
      error.value = e instanceof Error ? e.message : String(e)
    }
    /** The folder indexes' answer, asked for at the first step that needs it. */
    let fromIndexes: Awaited<ReturnType<typeof runIndexes>> | null = null
    const catalogStep = async (step: SearchStep, group: number) => {
      const end = await searchCatalogFolder({
        paths: step.folders, skipped: step.skipped, query: wordSearch?.query ?? query.value, maxWordDistance: wordSearch?.maxWordDistance ?? 10,
        requireOrdered: wordSearch?.requireOrdered ?? false, contextWords: settings.searchContextMarginWords, byItself: isByItself,
      }, abort.signal, {
        matcher: (fresh) => {
          if (isOver()) return
          matcher = fresh
          catalogStamp ??= ''
          if (!isKeeping) { setMatcher(fresh); keepState() }
        },
        chunk: async (chunk) => { chunk.group = group; await give([chunk]) },
      })
      if (end.state === 'notReady') isLibraryReady = isWhole = false
      // replaced, or the catalog folders before this one are of the old index
      else if (end.state === 'restarted' || (catalogStamp && catalogStamp !== end.stamp)) isReplaced = true
      else catalogStamp = end.stamp
      unreadableHits.value += end.unreadable
    }
    try {
      for (const [group, step] of steps.entries()) {
        const toScan = step.kind === 'files' ? [...step.folders] : []
        try {
          if (step.kind === 'index') {
            fromIndexes ??= await runIndexes(steps, group, abort.signal, give)
            if (isOver()) return
            toScan.push(...step.folders.filter((folder) => fromIndexes!.notIndexed.includes(folder)))
            await give(fromIndexes.held.get(group) ?? [])
            fromIndexes.held.delete(group)
          } else if (step.kind === 'catalog' && isLibraryReady) await catalogStep(step, group)
        } catch (e) {
          if (isOver()) return
          failed(e)
          if (step.kind === 'index') fromIndexes ??= { stamp: '', notIndexed: [], held: new Map() }   // the other indexed folders failed with it
        }
        if (isOver()) return
        if (isReplaced) break
        if (isKeeping && !isWhole) break   // the kept hits are better than a part of the new ones
        if (!toScan.length) continue
        await showNew()
        if (isOver()) return
        // (what it failed on is said by `run`)
        if (!(await run(toScan, step.skipped, { group }, true))) isWhole = false
        if (isOver()) return
        sentRevision = results.supersedeRevision
      }
      if (!isReplaced && (isWhole || !isKeeping)) await showNew()
      if (isOver()) return
    } catch (e) {
      if (isOver()) return
      failed(e)
    } finally {
      if (indexAbort === abort) indexAbort = null
      if (mine === runToken) running.value = false
    }
    // the library's index was replaced meanwhile: the search once more, its hits taking the place of these in one go
    if (isReplaced) return runSteps(steps, search, mine, beginAgain, true)
    if (!isLibraryReady) continueWithLibrary(search, mine)
    if (isKeeping) return
    searched.length = 0
    for (const step of steps) searched.push({ folders: [...step.folders], skipped: [...search.skipped] })
    saveFolderSearchFiles(tabId, results.allPaths())
    if (isWhole) keepState(fromIndexes?.stamp, catalogStamp)
    // a part of the search only: searched again when it is asked for next
    lastComplete = isWhole
    interrupted.value = !isWhole
    updateFolderSearchState(tabId, { complete: isWhole, searched: copyScopes(), superseded: results.supersededState() })
  }

  /** The library's index is not ready: the page says so, and the search goes on by itself, with the catalog folders, once it is. */
  function continueWithLibrary(search: FolderSearchDescription, mine: number) {
    const notice = t('userSpace.folderSearchLibraryNotReady')
    if (!notices.value.includes(notice)) notices.value = [...notices.value, notice]
    whenFullTextSearchIndex(isIndexSearchable, () => !disposed && mine === runToken)
      .then((isReady) => { if (isReady) byItself(mine, () => updateKept(search, mine)) })
      .catch(logged('folder search: waiting for the library index'))
  }
  /** Searched again with the library's index, now ready. */
  async function updateKept(search: FolderSearchDescription, mine: number) {
    await searchKeptAgain(search, mine)
    if (mine === runToken && lastComplete) {
      const notice = t('userSpace.folderSearchLibraryNotReady')
      notices.value = notices.value.filter((n) => n !== notice)
    }
  }

  /**
   * The folder indexes' part of a search: ONE search of the service over all the indexed folders (it keeps only a few open), its hits
   * divided by the step whose folder holds them. The hits of step `first` are given as they come, the others held for their steps.
   * `notIndexed`: what the service says no index covers.
   */
  async function runIndexes(steps: SearchStep[], first: number, signal: AbortSignal, give: (chunks: FolderSearchChunk[]) => Promise<void>) {
    const folders = indexedFoldersOf(steps)
    const options = {
      query: wordSearch?.query ?? query.value, maxWordDistance: wordSearch?.maxWordDistance, requireOrdered: wordSearch?.requireOrdered ?? false,
      ocrVariants: wordSearch?.ocrVariants ?? false, contextWords: settings.searchContextMarginWords,
    }
    const snippets = { source: { searchId: 0, options, folders } as FolderSnippetSource, next: 0 }
    const groupOf = stepOfPath(steps, 'index')
    const found = { stamp: '', notIndexed: [] as string[], held: new Map<number, FolderSearchChunk[]>() }
    for await (const frame of folderIndexSearchStream(options, folders, signal)) {
      if (signal.aborted) return found
      if (frame.searchId) snippets.source.searchId = frame.searchId
      if (frame.indexStamp) found.stamp = frame.indexStamp
      for (const folder of frame.notIndexedFolders ?? []) if (!found.notIndexed.includes(folder)) found.notIndexed.push(folder)
      const fresh = (frame.notices ?? []).filter((notice) => !notices.value.includes(notice))
      if (fresh.length) notices.value = [...notices.value, ...fresh]
      if (frame.unreadableHits) unreadableHits.value += frame.unreadableHits
      for (const chunk of chunksOf(frame.chunks ?? [], snippets)) {
        for (const part of chunkByStep(chunk, (path) => groupOf(path) ?? first)) {
          if (part.group === first) { await give([part]); continue }
          const held = found.held.get(part.group!)
          if (held) held.push(part)
          else found.held.set(part.group!, [part])
        }
      }
      if (frame.done) return found
    }
    if (!signal.aborted) throw new Error('the folder index search ended without saying it was done')
    return found
  }

  /** Puts what `fill` brings in place of the kept hits; the stored entry is the new search's already (`beginAgain`). */
  function swapKept(fill: () => void) {
    results.clear()
    searched.length = 0
    lastComplete = false
    entryFailed = false
    fill()
    results.applyOrder()
    rowsAreStored = true
    placeKeptIn.value = ++generation.value
    version.value++
    if (myRun) for (const listener of myRun.listeners) listener.restart()
  }

  /**
   * A restored search an index took part in, after its kept hits are shown: they stay as they are while the indexes hold what they held
   * when it ran (the folder indexes are asked once the pass over the changed files, which every start of the app queues, has ended); else,
   * or when the search was cut short, it is searched again in the background and its hits take the kept ones' place at once. The folders
   * without an index are brought up to date as in any stored search.
   */
  async function updateRestoredIndexed(search: FolderSearchDescription, indexed: NonNullable<FolderSearchCacheMeta['indexed']>) {
    const mine = runToken
    const isOver = () => disposed || mine !== runToken
    try {
      const hasCatalog = search.folders.some(isCatalogPath)
      const library = hasCatalog ? await ftsIndexStamp() : null
      if (isOver()) return
      let isSame = lastComplete && (!indexed.folders.length || !!indexed.stamp)
      if (isSame && indexed.folders.length) {
        await folderIndexesSettled(indexed.folders)
        if (isOver()) return
        isSame = (await folderIndexStamp(indexed.folders)) === indexed.stamp
        if (isOver()) return
      }
      if (isSame && (!library || indexed.catalogStamp === library)) {
        const scanned = diskScopes(copyScopes()).filter((s) => !s.folders.every((folder) => indexed.folders.includes(folder)))
        if (scanned.length) await asRunningSearch(() => refresh(mine, scanned, stepOfPath(searchSteps(search, indexed.folders))), true)
        if (isOver()) return
      }
      // the library's index is not ready: a search now would lose the catalog folders' hits, so it waits
      if (hasCatalog && !library) {
        await whenFullTextSearchIndex(isIndexSearchable, () => !isOver())
        if (isOver()) return
        isSame = isSame && indexed.catalogStamp === (await ftsIndexStamp())
        if (isOver()) return
        if (!isSame) byItself(mine, () => searchKeptAgain(search, mine))
        return
      }
      if (isSame && (!hasCatalog || indexed.catalogStamp === library)) return
      await asRunningSearch(() => searchKeptAgain(search, mine), true)
    } catch (e) {
      logError('folder search: a restored search brought up to date', e)
    }
  }

  async function searchKeptAgain(search: FolderSearchDescription, mine: number) {
    running.value = true
    try {
      const steps = await stepsOf(search)
      const beginAgain = await beginnerOf(search, steps)
      if (mine !== runToken) return
      if (steps) {
        await runSteps(steps, search, mine, beginAgain, true)
        return
      }
      // the index was removed: its hits cannot be read any more, the folders are searched file by file
      await beginAgain()
      if (mine !== runToken) return
      swapKept(() => {})
      await run(search.folders, search.skipped, {}, true)
    } finally {
      if (mine === runToken) running.value = false
    }
  }

  /** What the shown results were searched with, as the service takes it. */
  function wordOptions() {
    return {
      query: wordSearch?.query ?? query.value, maxWordDistance: wordSearch?.maxWordDistance, requireOrdered: wordSearch?.requireOrdered ?? false,
      ocrVariants: wordSearch?.ocrVariants ?? false,
    }
  }

  /** A search through the user's DT search (hbsearch.exe): a PDF hit per book, its page asked for when its row shows (`pageLoader`). */
  async function runDt(dt: HebrewBooksDtSearchRequest, mine: number) {
    running.value = true
    lastComplete = false
    error.value = null
    const abort = new AbortController()
    indexAbort = abort
    let finished = false
    try {
      let sentRevision = results.supersedeRevision
      let lastYield = performance.now()
      for await (const frame of hebrewBooksDtSearchStream(dt, wordOptions(), abort.signal)) {
        if (mine !== runToken) return
        if (frame.notices?.length) notices.value = [...notices.value, ...frame.notices]
        if (frame.unreadableHits) unreadableHits.value += frame.unreadableHits
        const first = !frame.done && results.totalHits === 0
        if (frame.chunks?.length) sentRevision = deliver(chunksOf(frame.chunks), sentRevision)
        if (frame.done) { finished = true; break }
        if (first || performance.now() - lastYield > YIELD_MS) {
          await new Promise((resolve) => setTimeout(resolve, 0))
          lastYield = performance.now()
          if (mine !== runToken) return
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        logError('folder search: DT search (hbsearch)', e)
        if (mine === runToken) error.value = e instanceof Error ? e.message : String(e)
      }
    } finally {
      if (indexAbort === abort) indexAbort = null
      if (!finished && mine === runToken) running.value = false
    }
    if (!finished || mine !== runToken) return
    lastComplete = true
    interrupted.value = false
    saveFolderSearchFiles(tabId, results.allPaths())
    updateFolderSearchState(tabId, { complete: true, searched: copyScopes(), superseded: results.supersededState() })
    running.value = false
  }

  /** Tells the tabs attached to this search which files' hits were replaced at the end of its run. */
  function broadcastSuperseded() {
    if (!myRun) return
    const state = results.supersededState()
    for (const listener of myRun.listeners) listener.batch([], state)
  }

  /**
   * "Search again" of a row whose file changed: its index takes the file in first (the page shows it is searching, the rows stay), then
   * `search` runs, once - also when the file could not be read, so that its row says so again instead of trying on. A stop, or any
   * other search asked for meanwhile, ends the wait and `search` does not run.
   */
  async function searchAgain(path: string, search: () => Promise<void>): Promise<void> {
    const mine = ++runToken
    detach()
    await endOwnRun()
    if (disposed || mine !== runToken) return
    const abort = new AbortController()
    updateAbort = abort
    running.value = true
    error.value = null
    try {
      await folderIndexUpdateFile(path, abort.signal)
    } catch (e) {
      if (abort.signal.aborted) return
      logError('folder search: a changed file taken into its index', e)
      error.value = e instanceof Error ? e.message : String(e)
      return
    } finally {
      if (updateAbort === abort) {
        updateAbort = null
        running.value = false
      }
    }
    if (!abort.signal.aborted && mine === runToken) await search()
  }

  function stopUpdate() {
    if (!updateAbort) return
    updateAbort.abort()
    updateAbort = null
    running.value = false
  }

  /** The user's stop: the search this tab shows, whoever runs it. */
  async function cancel() {
    if (attachedTo) {
      await attachedTo.abort()
      return
    }
    await stopOwn()
  }

  /** This tab's own search ends and gives up its place at once (what it still waits for - a scan the service cannot interrupt - is ignored). */
  async function endOwnRun() {
    await stopOwn()
    if (myRun) {
      const own = myRun
      myRun = null
      releaseFolderRun(own)
    }
  }

  /** Stops what this tab itself runs (and nothing it is only attached to). */
  async function stopOwn() {
    stopUpdate()
    running.value = false
    indexAbort?.abort()
    indexAbort = null
    const id = searchId
    searchId = null
    if (id) await folderTextSearchCancel(id).catch(logged('folder search: cancel'))
  }

  /** Every file of this scope was already read for the current query (nothing to add). */
  function covers(folders: string[], skipped: string[]): boolean {
    return restored.value ? false : scopeCoveredBy({ folders, skipped }, searched)
  }

  function clear() {
    detach()
    void stopOwn()
    reset()
    removeFolderSearchCache(tabId)
  }

  /**
   * The tab's stored results (a tab switched back to, a reload, a restart): shown at once, finished or not; a stopped search goes on and
   * the changed files are read again, in the background (one an index answered: `updateRestoredIndexed`). Resolves to what the search was (to fill the field and the options), or null
   * when the tab has none.
   */
  async function restore(engine?: { dt: boolean }): Promise<FolderSearchDescription | null> {
    const cached = await loadFolderSearchCache(tabId)
    if (!cached) return null
    // searched with the other engine (the HebrewBooks page's DT search vs our index): not this page's results now
    if (engine && !!cached.meta.search.dt !== engine.dt) return null
    // a DT search stored before its hits' pages were asked for: every hit says page 1
    if (cached.meta.search.dt && !cached.meta.search.dt.switches) return null
    const indexed = cached.meta.indexed
    const snippets = indexed ? await loadFolderSearchSnippets(tabId) : []
    reset()
    currentMeta = cached.meta
    setMatcher(indexed?.matcher ?? null)
    applyStored(cached.meta, cached.chunks)
    for (const answer of snippets) results.addSnippets(answer)
    restored.value = true
    const search = cached.meta.search
    // a DT search (hbsearch.exe) is shown as stored: it has no files of ours to read again (pressing search searches it afresh)
    if (search.dt) return search
    if (indexed) {
      void updateRestoredIndexed(search, indexed)
      return search
    }
    // in the background; when another search is running it stays as stored (pressing search again continues it)
    void asRunningSearch(() => continueStored(search.folders, search.skipped), true)
    return search
  }

  /** The filter changed: the hits shown are those of the files inside it (null = all). The page calls this; the list reads `results`. */
  function setScope(inScope: ((path: string) => boolean) | null) {
    results.setScope(inScope)
    // the rows are another set of hits: the list is rebuilt (selection, highlight and scroller start over)
    generation.value++
    version.value++
  }

  /** The rows' order (the sort menu). The list is rebuilt in it at once. */
  function setOrder(order: FolderSearchOrder) {
    if (order === results.rowOrder) return
    results.setOrder(order)
    generation.value++
    version.value++
  }
  // Best match while results stream: the rows sorted when the order was picked stay put and new hits are added below them (no
  // reshuffle under the reader); when the stream ends everything is sorted into place once.
  watch(running, (now) => {
    if (now || !results.applyOrder()) return
    generation.value++
    version.value++
  })

  onScopeDispose(() => { disposed = true; results.stopPages(); detach(); void stopOwn() })

  return {
    results: resultsRef, version, generation, placeKeptIn, running, filesSearched, filesTotal, filesFailed, error, query, interrupted, restored, notices, unreadableHits,
    searchedWith, matchedTermsOf, start, searchAgain, extend, covers, cancel, clear, restore, setScope, setOrder, conflict, admit, answerConflict,
  }
}
