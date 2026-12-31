import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'
import type { FastDocViewApi, FastDocViewSearchLanguage, FastDocViewSearchStep } from '@/webview-host/fastDocViewApi'
import { SearchMatchIndex } from '@/utils/searchMatchIndex'
import { searchPhraseWords } from '@/utils/searchPhrase'

/** Blocks the service scans per search call (it stops sooner at the end of the known blocks): the service's own
 * cap (FastDocViewOpenDocuments.MaxBlocksPerSearch), so a scan takes as few round trips as the service allows. */
export const FAST_DOC_VIEW_SEARCH_BLOCKS_PER_STEP = 2000
/** While the index still grows, the search waits this long before looking at new blocks. */
const WAIT_FOR_INDEX_MS = 300
/** The book view search's keystroke debounce (useBookViewSearch): a lone character waits longer. */
const DEBOUNCE_MS = 150
const SINGLE_CHAR_DEBOUNCE_MS = 600

export interface FastDocViewSearchOptions {
  api: FastDocViewApi
  documentId: () => string | null | undefined
  /** The row at the top of the view (a block, or a note in the notes pane): the scan starts here, and the count anchors here. */
  currentBlock: () => number
  /**
   * What is searched: the document's text (`blocks`, the default) or its footnotes and endnotes
   * (`notes`, rows = the notes pane's notes). Two separate searches with separate results, like the
   * book view's lines search and commentary panel search - a note's match is never a match on the
   * block that references it (the reader could not be shown it there).
   */
  scope?: 'blocks' | 'notes'
  /**
   * Whether the document's index is final (reactive). Blocks a step reports provisional (searched while it was still
   * building, with text that depended on what only the final index knows) are searched again once this turns true -
   * the same signal that refetches provisional blocks - and their hits replaced. Omitted: always final.
   */
  isIndexComplete?: () => boolean
  /** The query language's options for this query text (a folder search's hit opened with its query), or null for the plain substring search. */
  language?: (text: string) => FastDocViewSearchLanguage | null
  /** The text sent with the query language (the search options' signs written on its words). Omitted: as typed. */
  sentText?: (text: string) => string
  /** Changes when the search options do (reactive): the query is searched again. */
  optionsVersion?: () => number
  /** Plain text of several words: matched in order, next to each other, whatever punctuation is between (searchPhrase.ts). Omitted: literally as typed. */
  phrase?: boolean
  /** A failed step: reopens on a "source changed" error (true), else false - useFastDocViewDocument's reopenIfSourceChanged. */
  reopenIfSourceChanged?: (caught: unknown, documentId: string) => Promise<boolean>
  /**
   * Another step source over the blocks (find / replace in editing mode: the paragraphs' own text). Set:
   * every run scans, never narrows to the previous query's hits (an operator sign may match where the query before did not).
   */
  stepper?: (documentId: string, text: string, fromBlock: number, maxBlocks: number) => Promise<FastDocViewSearchStep>
  /** Whether this search reads the query now (reactive); false: another one does, and this one holds nothing. Omitted: always. */
  isActive?: () => boolean
  /** Rows the service scans per call at most (its own cap: a step past it would leave rows unsearched). Default FAST_DOC_VIEW_SEARCH_BLOCKS_PER_STEP. */
  blocksPerStep?: number
}

/** One match: the block it is in and which occurrence of the query within that block (the book view's BookViewMatch). */
export interface FastDocViewMatch {
  block: number
  occurrence: number
}

/** A search as the service got it: the same typed text under other options is another search. */
export const searchKeyOf = (sentText: string, language: FastDocViewSearchLanguage | null | undefined) =>
  JSON.stringify([sentText, language?.maxWordDistance ?? null, language?.requireOrdered ?? null])

/**
 * In-document search over the windowed document, behaving like the book view's search
 * (useBookViewSearch + useBookViewSearchPanel): typing never moves the view; the count shows the
 * match nearest the reader as current; the FIRST Enter (or Shift+Enter) after a new query or a
 * reader scroll re-anchors to the match nearest the view in that direction, later presses step.
 * The service scans bounded steps of blocks and returns hit block indexes with the match count of
 * each (no text); every occurrence is one match, as the book view's per-line counts. The scan
 * runs from the reader's block to the end, then wraps; a newer query cancels the running loop.
 */
export function useFastDocViewSearch(options: FastDocViewSearchOptions) {
  const query = ref('')
  /**
   * The results as matching BLOCKS plus a running count of occurrences - not an object per
   * occurrence (the book view's search keeps the same shape). See SearchMatchIndex for why;
   * do not go back to a list of matches. Match k is matches.value.at(k).
   */
  const matches = shallowRef<SearchMatchIndex>(SearchMatchIndex.EMPTY)
  /** The words a query language matched so far (the page marks these, not the typed text); empty for a plain search. */
  const markWords = shallowRef<string[]>([])
  /** True once a step was matched by a query language: the page marks `markWords` (none yet = nothing), never the typed text. */
  const isLanguageSearch = ref(false)
  /**
   * The query the shown results belong to (the book view's resultsQuery): set when a run publishes its first
   * results, so the marks never show the text being typed over the previous query's blocks. '' = no results.
   */
  const resultsQuery = ref('')
  /** The search the shown results belong to (searchKeyOf); '' = no results. */
  const resultsKey = ref('')
  const currentMatch = ref(0)
  const isSearching = ref(false)
  let generation = 0
  /** False until the first step after a query change or a reader scroll (see step). */
  let isNavigationArmed = false
  /** This run's blocks searched over the partial index whose text may change (FastDocViewSearchStep.provisionalBlocks). */
  let provisionalBlocks = new Set<number>()
  let isRecountingProvisional = false
  /** The running query and its generation, for the provisional recount. */
  let runningText = ''
  let runningDocumentId: string | null = null

  const matchCount = computed(() => matches.value.total)
  const blocksPerStep = options.blocksPerStep ?? FAST_DOC_VIEW_SEARCH_BLOCKS_PER_STEP

  /** One bounded scan of this search's scope. */
  const searchStep = (documentId: string, text: string, from: number, max: number) => {
    if (options.stepper) return options.stepper(documentId, text, from, max)
    const { sentText, language } = readQuery(text)
    return options.scope === 'notes'
      ? options.api.searchNotes(documentId, sentText, false, from, max, language, options.phrase)
      : options.api.search(documentId, sentText, false, from, max, language, options.phrase)
  }

  /** The typed text as the service gets it. */
  function readQuery(text: string) {
    const language = options.language?.(text) ?? null
    return { sentText: language ? options.sentText?.(text) ?? text : text, language }
  }
  /** The key (searchKeyOf) a typed text is searched under now. */
  function keyOfQuery(text: string) {
    const { sentText, language } = readQuery(text)
    return searchKeyOf(sentText, language)
  }

  /** A step's matched words joined to those found so far; a new list is published only when a word was new. */
  function noteWords(step: FastDocViewSearchStep): FastDocViewSearchStep {
    if (step.language && !isLanguageSearch.value) isLanguageSearch.value = true
    const known = markWords.value
    const added = step.words?.filter((word, i, all) => !known.includes(word) && all.indexOf(word) === i) ?? []
    if (added.length) markWords.value = [...known, ...added]
    return step
  }

  const isActive = options.isActive ?? (() => true)
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  watch(query, (value) => {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = null
    if (!isActive()) return
    const delay = value.trim().length === 1 ? SINGLE_CHAR_DEBOUNCE_MS : DEBOUNCE_MS
    debounceTimer = setTimeout(() => { debounceTimer = null; if (isActive()) void run(value) }, delay)
  })
  onScopeDispose(() => { if (debounceTimer) clearTimeout(debounceTimer) })

  /** The match number nearest the reader: the first at or after the view's top block. */
  function nearestIndex(found: SearchMatchIndex): number {
    const nearest = found.firstAtOrAfter(options.currentBlock())
    return nearest >= found.total ? 0 : nearest
  }

  /** The step's hit blocks and their counts; `keep` filters blocks (the wrap phase). */
  function matchesOf(step: FastDocViewSearchStep, keep: (block: number) => boolean = () => true): SearchMatchIndex {
    const blocks: number[] = []
    const counts: number[] = []
    for (let i = 0; i < step.hitBlocks.length; i++) {
      const block = step.hitBlocks[i]!
      if (!keep(block)) continue
      blocks.push(block)
      counts.push(Math.max(1, step.hitCounts[i] ?? 1))
    }
    return SearchMatchIndex.fromRowCounts(blocks, counts)
  }

  /** New results in place of the old (a step's matches added, or blocks recounted), keeping the current match. */
  function replaceMatches(next: SearchMatchIndex) {
    // Once navigating, the current match is a MATCH (block + occurrence): matches inserted before
    // it (the wrap phase) must not shift it to another one. A recount that removed it moves to the
    // next match at or after its place.
    const current = isNavigationArmed ? matches.value.at(currentMatch.value) : null
    matches.value = next
    if (!current) {
      currentMatch.value = nearestIndex(next)
      return
    }
    const same = next.indexOf(current.row, current.occurrence)
    if (same >= 0) currentMatch.value = same
    else {
      const after = next.firstAtOrAfter(current.row + 1)
      currentMatch.value = after >= next.total ? 0 : after
    }
  }

  /** A step's results added to those found so far (the scan arrives in steps). */
  function insertMatches(found: SearchMatchIndex) {
    if (found.total === 0) return
    replaceMatches(matches.value.mergedWith(found))
  }

  /** The step's provisional blocks (those `keep` takes) are noted, and recounted at once if the index is already final. */
  function noteProvisional(step: FastDocViewSearchStep, keep: (block: number) => boolean = () => true) {
    for (const block of step.provisionalBlocks ?? []) if (keep(block)) provisionalBlocks.add(block)
    void recountProvisional()
  }

  /**
   * Once the index is final: the blocks searched provisionally are searched again (runs of adjacent blocks per call)
   * and their hits replaced - a block's count may grow, shrink or drop to none, never counted twice.
   */
  async function recountProvisional() {
    if (isRecountingProvisional || provisionalBlocks.size === 0) return
    if (!(options.isIndexComplete?.() ?? true)) return
    const myGeneration = generation
    const documentId = runningDocumentId
    const text = runningText
    if (!documentId) return
    isRecountingProvisional = true
    try {
      while (provisionalBlocks.size > 0 && myGeneration === generation && options.documentId() === documentId) {
        const blocks = [...provisionalBlocks].sort((a, b) => a - b)
        provisionalBlocks.clear()
        // every block's new count first, then one replacement: the current match moves once, to its final place
        const recounted: number[] = []
        const counts: number[] = []
        for (let i = 0; i < blocks.length;) {
          let end = i + 1
          while (end < blocks.length && blocks[end] === blocks[end - 1]! + 1 && end - i < blocksPerStep) end++
          const first = blocks[i]!
          const count = end - i
          const step = await searchStep(documentId, text, first, count)
          if (myGeneration !== generation || options.documentId() !== documentId) return
          noteWords(step)
          // hitBlocks ascend: one walk beside the block range, no search per block
          let hit = 0
          for (let block = first; block < first + count; block++) {
            while (hit < step.hitBlocks.length && step.hitBlocks[hit]! < block) hit++
            recounted.push(block)
            counts.push(step.hitBlocks[hit] === block ? Math.max(1, step.hitCounts[hit] ?? 1) : 0)
          }
          i = end
        }
        replaceMatches(matches.value.withRowsRecounted(recounted, counts))
      }
    } catch (caught) {
      // A failed recount leaves the matches found so far; the reader can search again. A changed file reopens (the search runs again).
      console.error('useFastDocViewSearch: provisional recount failed', caught)
      void options.reopenIfSourceChanged?.(caught, documentId)
    } finally {
      isRecountingProvisional = false
      // a newer run noted blocks while this (older) recount was still waiting for the service
      if (myGeneration !== generation && provisionalBlocks.size > 0) void recountProvisional()
    }
  }
  // A reopen (the file changed on disk) gives the document a new id: the query runs again on it, from the reader's block.
  watch(options.documentId, (documentId, previous) => {
    if (isActive() && documentId && previous && documentId !== previous && query.value.trim()) void run(query.value)
  })
  if (options.isIndexComplete) watch(options.isIndexComplete, (complete) => { if (complete) void recountProvisional() })

  /** The last plain query that searched the WHOLE final document, and its hit blocks: a query extending it (typed on)
   * can only match inside those blocks, so it searches them alone. Null when the last run did not finish. */
  let lastFullRun: { documentId: string; text: string; hitBlocks: readonly number[] } | null = null
  /** More separate runs of previous hits than this: one scan of the whole document is cheaper than a call per run
   * (only without the host's block-list search, which takes any number of hit blocks in one call). */
  const MAX_NARROWED_RUNS = 40
  /** Blocks per block-list search call (the service's FastDocViewOpenDocuments.MaxBlocksPerBlockListSearch). */
  const BLOCK_LIST_MAX = 20000
  const searchBlocks = options.scope === 'notes' || options.stepper ? undefined : options.api.searchBlocks?.bind(options.api)

  /** The runs of adjacent blocks among `blocks` (ascending), each at most one search step long: [first, count]. */
  function blockRuns(blocks: readonly number[]): [number, number][] {
    const runs: [number, number][] = []
    for (let i = 0; i < blocks.length;) {
      let end = i + 1
      while (end < blocks.length && blocks[end] === blocks[end - 1]! + 1 && end - i < blocksPerStep) end++
      runs.push([blocks[i]!, end - i])
      i = end
    }
    return runs
  }

  /** The text as it is matched: a text that contains the previous one's can only match where that one did. */
  const matchedText = (text: string) => options.phrase ? searchPhraseWords(text).join(' ') : text.trim()

  async function run(text: string) {
    const previousRun = lastFullRun
    lastFullRun = null
    const myGeneration = ++generation
    isNavigationArmed = false
    provisionalBlocks = new Set<number>()
    const documentId = options.documentId()
    runningText = text
    runningDocumentId = documentId ?? null
    // The previous results stay shown (count, marks) until this run's first answer replaces them - no flicker to 0
    // while typing on; resultsQuery follows the results, never the typed text.
    let hasStarted = false
    const runKey = text.trim() ? keyOfQuery(text) : ''
    const start = () => {
      if (hasStarted) return
      hasStarted = true
      matches.value = SearchMatchIndex.EMPTY
      markWords.value = []
      isLanguageSearch.value = false
      currentMatch.value = 0
      resultsQuery.value = text.trim() ? text : ''
      resultsKey.value = runKey
    }
    if (!text.trim() || !documentId) {
      start()
      isSearching.value = false
      return
    }
    isSearching.value = true
    const startBlock = Math.max(0, options.currentBlock())
    const isCurrent = () => myGeneration === generation && options.documentId() === documentId
    const isPlain = !options.language?.(text) && !options.stepper
    const isFinal = options.isIndexComplete?.() ?? true
    // Typed on from a finished plain search: only its hit blocks can match the longer text.
    const narrowedBlocks = previousRun && isPlain && isFinal && previousRun.documentId === documentId && text.trim() !== previousRun.text.trim() &&
      matchedText(previousRun.text) !== '' && matchedText(text).includes(matchedText(previousRun.text)) ? previousRun.hitBlocks : null
    const narrowedRuns = narrowedBlocks && !searchBlocks ? blockRuns(narrowedBlocks) : null
    if (narrowedBlocks && (searchBlocks || narrowedRuns!.length <= MAX_NARROWED_RUNS)) {
      try {
        const blocks: number[] = []
        const counts: number[] = []
        const take = (step: FastDocViewSearchStep, first = 0, end = Infinity) => {
          for (let i = 0; i < step.hitBlocks.length; i++) {
            const block = step.hitBlocks[i]!
            if (block < first || block >= end) continue
            blocks.push(block)
            counts.push(Math.max(1, step.hitCounts[i] ?? 1))
          }
        }
        if (searchBlocks) {
          // the previous hit blocks, however widely spread: one block-list call per BLOCK_LIST_MAX blocks
          for (let first = 0; first < narrowedBlocks.length; first += BLOCK_LIST_MAX) {
            const step = await searchBlocks(documentId, text, false, narrowedBlocks.slice(first, first + BLOCK_LIST_MAX), options.phrase)
            if (!isCurrent()) return
            take(step)
          }
        } else {
          for (const [first, count] of narrowedRuns!) {
            const step = await searchStep(documentId, text, first, count)
            if (!isCurrent()) return
            take(step, first, first + count)
          }
        }
        // every narrowed part answered: the new results replace the old in one publish
        start()
        insertMatches(SearchMatchIndex.fromRowCounts(blocks, counts))
        lastFullRun = { documentId, text, hitBlocks: blocks }
      } catch (caught) {
        console.error('useFastDocViewSearch: narrowed search failed', caught)
        void options.reopenIfSourceChanged?.(caught, documentId)
      } finally {
        if (myGeneration === generation) { start(); isSearching.value = false }
      }
      return
    }
    let reachedEnd = false
    try {
      // From the reader's block to the end of the document...
      let from = startBlock
      while (isCurrent()) {
        const step = await searchStep(documentId, text, from, blocksPerStep)
        if (!isCurrent()) return
        start()
        noteWords(step)
        insertMatches(matchesOf(step))
        noteProvisional(step)
        if (step.reachedEnd || step.nextBlock < 0) { reachedEnd = !!step.reachedEnd; break }
        if (step.nextBlock <= from) await new Promise((resolve) => setTimeout(resolve, WAIT_FOR_INDEX_MS))
        from = Math.max(from, step.nextBlock)
      }
      // ...then from the start up to where it began.
      from = 0
      while (isCurrent() && from < startBlock) {
        const step = await searchStep(documentId, text, from, Math.min(blocksPerStep, startBlock - from))
        if (!isCurrent()) return
        start()
        noteWords(step)
        insertMatches(matchesOf(step, (block) => block < startBlock))
        noteProvisional(step, (block) => block < startBlock)
        if (step.nextBlock < 0 || step.nextBlock <= from) break
        from = step.nextBlock
      }
      // every block searched, none provisionally: a query typed on from this one searches only its hits
      if (isCurrent() && reachedEnd && isPlain && isFinal && (options.isIndexComplete?.() ?? true) && provisionalBlocks.size === 0) {
        lastFullRun = { documentId, text, hitBlocks: [...matches.value.rows] }
      }
    } catch (caught) {
      // A failed step leaves the matches found so far; the reader can search again. A changed file reopens (the search runs again).
      console.error('useFastDocViewSearch: search step failed', caught)
      void options.reopenIfSourceChanged?.(caught, documentId)
    } finally {
      if (myGeneration === generation) { start(); isSearching.value = false }
    }
  }

  /**
   * One step in `direction`; returns the match to show. The first press after a query change
   * or a reader scroll re-anchors: forward to the first match at or after the view's top block,
   * backward to the last one above it. Later presses step match by match (through a block's
   * occurrences, then on to the next block) and wrap.
   */
  function step(direction: 'forward' | 'backward'): FastDocViewMatch | undefined {
    const found = matches.value
    if (found.total === 0) return undefined
    if (!isNavigationArmed) {
      isNavigationArmed = true
      if (direction === 'forward') {
        currentMatch.value = nearestIndex(found)
      } else {
        const before = found.lastBefore(options.currentBlock())
        currentMatch.value = before < 0 ? found.total - 1 : before
      }
    } else {
      currentMatch.value = (currentMatch.value + (direction === 'forward' ? 1 : -1) + found.total) % found.total
    }
    return currentMatchAsBlock()
  }

  /** Match `index` made the current one (a side bar row clicked); later steps go on from it. Returns it. */
  function select(index: number): FastDocViewMatch | undefined {
    if (index < 0 || index >= matches.value.total) return undefined
    isNavigationArmed = true
    currentMatch.value = index
    return currentMatchAsBlock()
  }

  /** The current match as its block and occurrence. */
  function currentMatchAsBlock(): FastDocViewMatch | undefined {
    const match = matches.value.at(currentMatch.value)
    return match ? { block: match.row, occurrence: match.occurrence } : undefined
  }

  /** The reader scrolled: the next step re-anchors to the view (as in the book view). */
  function onReaderScroll() {
    isNavigationArmed = false
  }

  /** The query searched again now (the text changed under it, or its options did), from the reader's block. */
  function refresh() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
    return run(query.value)
  }

  /**
   * Blocks `blocks` (ascending) searched again now (a replace changed them) and their counts replaced in one publish; the
   * current match kept where it can be. Always scans (unlike the provisional recount, it waits for nothing).
   */
  async function recount(blocks: readonly number[]): Promise<void> {
    const myGeneration = generation
    const documentId = runningDocumentId
    const text = runningText
    if (!documentId || !text.trim() || blocks.length === 0) return
    const recounted: number[] = []
    const counts: number[] = []
    for (const [first, count] of blockRuns(blocks)) {
      const step = await searchStep(documentId, text, first, count)
      if (myGeneration !== generation || options.documentId() !== documentId) return
      let hit = 0
      for (let block = first; block < first + count; block++) {
        while (hit < step.hitBlocks.length && step.hitBlocks[hit]! < block) hit++
        recounted.push(block)
        counts.push(step.hitBlocks[hit] === block ? Math.max(1, step.hitCounts[hit] ?? 1) : 0)
      }
    }
    replaceMatches(matches.value.withRowsRecounted(recounted, counts))
  }

  function clear() {
    if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null }
    generation++
    provisionalBlocks = new Set<number>()
    lastFullRun = null   // a reopened document may hold other text: never narrow from hits found before
    matches.value = SearchMatchIndex.EMPTY
    markWords.value = []
    isLanguageSearch.value = false
    resultsQuery.value = ''
    resultsKey.value = ''
    currentMatch.value = 0
    isSearching.value = false
    isNavigationArmed = false
  }

  if (options.optionsVersion) watch(options.optionsVersion, () => { if (isActive() && query.value.trim()) void refresh() })
  if (options.isActive) watch(options.isActive, (active) => { if (active) void refresh(); else clear() })

  return { query, resultsQuery, resultsKey, keyOfQuery, matches, markWords, isLanguageSearch, matchCount, currentMatch, currentMatchAsBlock, isSearching, step, select, onReaderScroll, clear, refresh, recount }
}
