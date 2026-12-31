/**
 * Find and replace in a notebook exactly as VS Code's (microsoft/vscode, MIT License): the find model of
 * src/vs/editor/contrib/find/browser/findModel.ts over findDecorations.ts, with its state (findState.ts) and what its
 * controller does (findController.ts). Matching and the replace text: vsCodeFind.ts; places and lines: vsCodeFindPlaces.ts.
 *
 * - The document stays windowed: the service searches it in bounded steps; what only the page reads (a few kinds of expression) is matched on
 *   the paragraphs' texts, handed over in steps too and dropped. Only one of those that can match a line end needs the whole text at once
 *   (its matches may start and end anywhere): that text is held while it is matched, then dropped.
 * - The matches are kept as places, at most MATCHES_LIMIT (VS Code's own limit); past it next / previous are searched from the
 *   selection on, and Replace All searches the document again for all of them.
 * - A replace is one service edit: one undo step. `replacePlain`, found where the text is, past the matches listed or when each match makes its own text;
 *   `replaceEach`, the places and texts from here, for the listed ones and for what only the page reads.
 * - Which of the two engines reads an expression is decided by the expression alone, before any text is read (DocxExpressionFind's constructor).
 *   JavaScript's cannot be stopped inside a match, as in VS Code, whose find runs on the window's own thread too (findModel.ts research -> textModel.ts
 *   findMatches): an expression that never ends holds the page up. In the service neither a match nor a search has a limit, and nothing waits for one that is
 *   not wanted any more: a find ends when the bar is closed (Escape), when something else is looked for, and gives way to an edit. A replace always finishes,
 *   and what is asked meanwhile comes after it, as in VS Code, where the window handles nothing until it is over (findModel.ts replaceAll): closing the bar, the
 *   tab or the app waits for it (`runningReplace`). Our own, for one that never ends: once it is told as slow it can be stopped, nothing changed, and the user is told.
 * - Not VS Code's: find in selection has no button, it is Word's way (user): text the user selected is what is searched,
 *   exactly as selected; nothing selected, the whole document. A match the find selected is no selection of the user's.
 */
import { computed, onScopeDispose, readonly, ref, shallowRef, watch, type Ref } from 'vue'
import { useDebounceFn, useMutationObserver } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { domPosition, domText } from '@/features/notebooks/notebookDomText'
import type { FastDocViewEditAction, FastDocViewEditResult, FastDocViewFindTexts, FastDocViewPlainFind, FastDocViewPlainFindMore, FastDocViewPlainMatches } from '@/webview-host/notebooksApi'
import { SearchMatchIndex } from '@/utils/searchMatchIndex'
import type { ReaderSearchSnippet } from '@/components/sideBar/readerSideBarTypes'
import { cellRanges } from './useFastDocViewCellSelection'
import { BLOCK_ROW, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import { FIND_CURRENT_HIGHLIGHT, FIND_HIGHLIGHT, FIND_SCOPE_HIGHLIGHT, useFindHighlights } from './fastDocViewFindHighlights'
import { USUAL_WORD_SEPARATORS } from './fastDocViewWordOperations'
import { editTiming } from './editTrail'
import { escapeRegExpCharacters, escapeReplaceText, parseSearch, propertiesOf, regexError, ReplacePattern, type VsCodeSearch } from './vsCodeFind'
import {
  addChange, changedBlocks, comparePlaces, edgeAfterTyping, FoundPlaces, isEmptyRange, JoinedBlocks, lineBounds, linesText, matchesInBlock, nextInBlock,
  firstBlockFrom, isInCells, movedCells, nextCell, placesOfCells, samePlace, sameRange, stretchAt, type BlockChange, type FindCells, type JoinedBlock, type FindChange, type FindMatch, type FindPlace, type FindRange,
} from './vsCodeFindPlaces'

/** findModel.ts MATCHES_LIMIT. */
export const MATCHES_LIMIT = 19999
/** findModel.ts _updateDecorationsScheduler. */
const RESEARCH_AFTER_EDIT_MS = 100
/** findController.ts _updateHistoryDelayer. */
const HISTORY_DELAY_MS = 500
const HISTORY_LIMIT = 100
/** A search longer than this is told as under way: what is shown until it ends is of the search before. */
const SLOW_AFTER_MS = 1000
/** Blocks asked of the service per step (its own cap). */
const BLOCKS_PER_STEP = 2000
/** "To the end" for the service (its int.MaxValue). */
const SERVICE_END = 0x7fffffff
const SNIPPET_CHARS = 90
const SNIPPET_TEXTS = 200

// VS Code keeps the toggles for every editor of its window; here for every notebook, as long as the app runs
const matchCase = ref(false)
const wholeWord = ref(false)
const isRegex = ref(false)
const preserveCase = ref(false)
const findHistory: string[] = []
const replaceHistory: string[] = []

/** base/common/history.ts: the newest last, a repeated text moved there. */
function remember(history: string[], text: string) {
  if (!text) return
  const known = history.indexOf(text)
  if (known >= 0) history.splice(known, 1)
  history.push(text)
  if (history.length > HISTORY_LIMIT) history.shift()
}

/** What is searched: the user's selection; with `cells` those of one table block, from the first one's start to the last one's end. */
interface Scope extends FindRange {
  startText: string; endText: string; cells?: FindCells
  /** The selected cells are gone, or which they are is not known any more: nothing is searched, counted or replaced until the user selects anew (not VS Code's: its scope's decoration is empty then and grows over all that an undo puts back there, here cells that were not selected; intervalTree.ts nodeAcceptEdit). */
  isEnded?: true
}
type ReplaceAction = Extract<FastDocViewEditAction, { action: 'replaceEach' | 'replacePlain' }>
/** The new text as it is typed, for the service to make each match's from. */
type Replacement = Required<Pick<FastDocViewPlainFindMore, 'replaceText' | 'preserveCase'>>
/** The find text or the document changed while something ran on it: what was begun is dropped. */
class Superseded extends Error {}
/** The user stopped the Replace All, or looks for something else than what the command was given for: nothing is changed (of a replace the user is told, onStopped). */
class Stopped extends Error {}

export function useVsCodeFind(options: {
  /** The find box's text (shared with the app's own search, which reads it when a notebook was opened from a search result). */
  query: Ref<string>
  /** The find is on screen and reads the query VS Code's way. */
  isActive: () => boolean
  documentId: () => string | null | undefined
  blockCount: () => number
  host: Ref<HTMLElement | null>
  /** The texts of up to `maxBlocks` blocks, after the edits queued before; with `containing` a block without it (case aside) may come as null. */
  texts: (fromBlock: number, maxBlocks: number, containing?: string) => Promise<FastDocViewFindTexts>
  /** One short step of the matches, searched in the service (none: all is read here). */
  plainMatches?: (find: FastDocViewPlainFind, fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number, more?: FastDocViewPlainFindMore) => Promise<FastDocViewPlainMatches>
  /** Start and end of each stretch of table `block`'s text in the cells selected from one of `cells` to the other (`isCell`: one, selected as a cell). */
  cellPlaces: (block: number, cells: number[], isCell: boolean) => Promise<number[]>
  /** The editor's selection, shown active or not, `active`: the end its caret is at (none told: the end); null: none yet. */
  selection: () => Promise<(FindRange & { active?: FindPlace }) | null>
  /** Counts the user's own moves of the caret or the selection: the same number, it is the user's still, whatever became of the text it was on. */
  userMoves: () => number
  /** The selection put on `range`, and with `reveal` brought into view. */
  select: (range: FindRange, reveal: boolean) => Promise<void>
  /** The selection is where a find put it (not moved by the user since). */
  isSelectionFound: () => boolean
  /** `opens`: the opens of the file the matches were found in. */
  replace: (action: ReplaceAction, opens?: number) => Promise<FastDocViewEditResult>
  /** Stops the Replace All sent (or about to be) with this `stopId`, while it still searches. */
  stopReplace?: (stopId: string) => Promise<void>
  /** That a replace was refused because it was stopped. */
  isStopped?: (error: unknown) => boolean
  /** That a replace was refused because the service does not read the expression. */
  isNotRead?: (error: unknown) => boolean
  /** A replace the user asked for was stopped, nothing changed. */
  onStopped?: () => void
  /** The block for which a replace was refused; null: another error, or not told. */
  refusedBlock: (error: unknown) => number | null
  /** How often the file was opened again: the places read before are not known to be the same text's after. */
  opens?: () => number
  /** The focus is in the text: a search made again after a change there moves nothing. */
  isTextFocused?: () => boolean
  /** The typing so far is sent, and every edit made is told (onBlocksChanged called). */
  settled: () => Promise<void>
  /** The cells selected, `from` being the start they were read with (`selection`), are at these places now: what is kept of them while the find has the focus moves with the scope. The same place twice: they are not known. */
  moveSelectedCells?: (from: FindPlace, start: FindPlace, end: FindPlace) => void
  /** `cells`: the table cells that came and went, as the file tells; undefined: not known. */
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, cells?: { added: number; removed: number }) => void) => () => void
  onError: (what: string, error: unknown) => void
}) {
  const { query } = options
  const hostWindow = useHostWindow()
  const replaceText = ref('')
  const isReplaceVisible = ref(false)
  const isReplacing = ref(false)
  const isSearching = ref(false)
  const found = shallowRef(FoundPlaces.EMPTY)
  /** 1-based; 0: not known (VS Code shows "?"). */
  const position = ref(0)
  const currentMatch = shallowRef<FindRange | null>(null)
  const scope = shallowRef<Scope | null>(null)
  /** The query `found` belongs to. */
  const resultsQuery = ref('')
  const matchCount = computed(() => found.value.count)
  const isLimited = computed(() => matchCount.value >= MATCHES_LIMIT)

  const optionsNow = () => ({ query: query.value, matchCase: matchCase.value, wholeWord: wholeWord.value, isRegex: isRegex.value })
  const error = computed(() => regexError(optionsNow()))
  /** The search takes long. */
  const isSlow = ref(false)
  let slowTimer: ReturnType<typeof setTimeout> | undefined
  onScopeDispose(() => clearTimeout(slowTimer))

  // ── reading ──
  let generation = 0
  /** Counts the document's changes: an answer read across one is of no text that ever was. */
  let textVersion = 0
  /** The text as it is now: false once it changes. */
  const textUnchanged = () => {
    const version = textVersion, opens = options.opens?.()
    return () => version === textVersion && opens === options.opens?.()
  }
  /** options.opens when the listed matches were searched for. */
  let foundOpens = options.opens?.()
  /** The last search failed (told): nothing is listed. */
  let hasFailed = false

  /** The blocks first..last in order, a step at a time; `visit` returning false ends it. */
  async function eachBlock(first: number, last: number, isCurrent: () => boolean, visit: (block: number, content: JoinedBlock) => boolean | void, containing: string | null = null): Promise<void> {
    for (let from = first; from <= last;) {
      const step = await options.texts(from, Math.min(BLOCKS_PER_STEP, last - from + 1), containing ?? undefined)
      if (!isCurrent()) throw new Superseded()
      for (let i = 0; i < step.texts.length; i++)
        if (visit(from + i, { text: step.texts[i] ?? null, marks: step.marks[i] ?? null, edges: step.edges[i]! }) === false) return
      if (step.reachedEnd || step.nextBlock <= from) return
      from = step.nextBlock
    }
  }
  const isEnded = () => !!scope.value?.isEnded
  const textOf = async (block: number) => (await options.texts(block, 1)).texts[0] ?? ''
  const searchRange = (): FindRange =>
    scope.value ?? { start: { block: 0, offset: 0 }, end: { block: Math.max(0, options.blockCount() - 1), offset: Infinity } }

  /** The cells searched, as the service is told them. */
  const cellsForService = () => {
    const now = scope.value
    return now?.cells ? { cells: placesOfCells(now.startText, now.cells), isCell: now.cells.isCell } : undefined
  }
  const isInScope = (match: FindRange) => !scope.value?.cells || isInCells(scope.value.cells, match)
  /** The next match of a text searched here that is in the scope; with cells searched, those between them are passed over. */
  function nextInScope(next: (from: FindPlace) => FindMatch | null, from: FindPlace): FindMatch | null {
    for (let at: FindPlace | null = from; at;) {
      const match = next(at)
      if (!match || isInScope(match)) return match
      const cell: number | undefined = nextCell(scope.value!.cells!, match.start.offset)
      at = cell === undefined ? null : { block: match.start.block, offset: cell }
    }
    return null
  }

  const plainFind = (): FastDocViewPlainFind => ({ query: query.value, matchCase: matchCase.value, wholeWord: wholeWord.value, isRegex: isRegex.value })
  /** A text over lines is an expression to the service. */
  const isSentAsExpression = (find: FastDocViewPlainFind) => !find.isRegex && find.query.includes('\n')
  /** As the service is told it: with what the expression's Unicode properties stand for. */
  const forService = (find: FastDocViewPlainFind): FastDocViewPlainFind =>
    find.isRegex ? { ...find, ...propertiesOf(find.query, find.matchCase) } : isSentAsExpression(find) ? { ...find, query: escapeRegExpCharacters(find.query), isRegex: true } : find
  const replaceTextForService = (find: FastDocViewPlainFind, text: string) => (isSentAsExpression(find) ? escapeReplaceText(text) : text)
  /** The last expression the service answered it does not read: all of it is searched here then. */
  let readHere = ''
  const keyOf = (find: FastDocViewPlainFind) => `${find.matchCase} ${find.isRegex} ${find.query}`
  const isInService = (search: VsCodeSearch, find: FastDocViewPlainFind) => search.inService && !!options.plainMatches && readHere !== keyOf(find)

  /** A match; `text`: what it becomes, when it was asked and is made from the match. */
  interface ServiceMatch extends FindMatch { text?: string }
  interface ServiceFind extends Omit<FastDocViewPlainFindMore, 'startBlock' | 'startOffset' | 'isGoingOn'> {
    /** Where the range searched begins, when the search begins inside it: a match with a line end sees what stands before. */
    rangeStart?: FindPlace
    /** The last match alone is kept. */
    isLastOnly?: boolean
  }
  /** The matches the service finds in `range`, at most `limit`; null: it does not read this expression. */
  async function serviceMatches(find: FastDocViewPlainFind, { start, end }: FindRange, limit: number, isCurrent: () => boolean, { rangeStart = start, isLastOnly, ...more }: ServiceFind = {}): Promise<ServiceMatch[] | null> {
    const asked = forService(find)
    let matches: ServiceMatch[] = [], found = 0
    if (more.replaceText !== undefined) more.replaceText = replaceTextForService(find, more.replaceText)
    for (let from = start, isGoingOn = false; from.block >= 0 && from.block <= end.block && found < limit;) {
      const step = await options.plainMatches!(asked, from.block, from.offset, end.block, Math.min(end.offset, SERVICE_END), Math.min(limit - found, SERVICE_END),
        { ...cellsForService(), ...more, startBlock: rangeStart.block, startOffset: rangeStart.offset, isGoingOn })
      if (!isCurrent()) throw new Superseded()
      if (step.refused) {
        readHere = keyOf(find)
        return null
      }
      for (let i = 0; i < step.places.length && found < limit; i += 2, found++) {
        const block = step.places[i]!, offset = step.places[i + 1]!
        const matchEnd = step.ends ? { block: step.ends[i]!, offset: step.ends[i + 1]! } : { block, offset: offset + (step.lengths?.[i / 2] ?? find.query.length) }
        matches.push({ start: { block, offset }, end: matchEnd, groups: null, text: step.texts?.[i / 2] })
      }
      if (isLastOnly) matches = matches.slice(-1)
      const nextOffset = step.nextOffset ?? -1, isSamePlace = nextOffset < 0 && step.nextBlock === from.block      // the same place: ended before it got past it
      isGoingOn = nextOffset >= 0 || (isSamePlace && isGoingOn)
      from = { block: step.nextBlock, offset: nextOffset >= 0 ? nextOffset : isSamePlace ? from.offset : 0 }
    }
    return matches
  }

  /** Every match in the scope (or the document), in order, at most `limit`. */
  async function allMatches(search: VsCodeSearch, withGroups: boolean, limit: number, isCurrent: () => boolean, range = searchRange(), find = plainFind()): Promise<FindMatch[]> {
    if (isEnded()) return []
    const { start, end } = range
    const to = (block: number) => (block === end.block ? end.offset : Infinity)
    const inService = isInService(search, find) ? await serviceMatches(find, range, limit, isCurrent) : null
    if (inService) return inService
    if (search.multiline) {
      const joined = new JoinedBlocks(search, start.block, start.offset)
      await eachBlock(start.block, end.block, isCurrent, (block, content) => joined.add(content, to(block)))
      return scope.value?.cells ? joined.matches(withGroups, Infinity).filter(isInScope).slice(0, limit) : joined.matches(withGroups, limit)
    }
    const matches: FindMatch[] = []
    await eachBlock(start.block, end.block, isCurrent, (block, content) => {
      for (const match of matchesInBlock(search, block, content, block === start.block ? start.offset : 0, to(block), withGroups, scope.value?.cells ? Infinity : limit - matches.length)) if (isInScope(match) && matches.length < limit) matches.push(match)
      return matches.length < limit
    }, search.containing)
    return matches
  }

  /** The last whole search: what for, and the edits since. After an edit only the blocks it changed are searched again. */
  let held: { key: string; places: FoundPlaces; changes: BlockChange[] } | null = null
  /** Counts the searched selections: a new one is another search (its edges moving with the text are not). */
  let scopeNumber = 0
  const heldKey = (find: FastDocViewPlainFind) => JSON.stringify([find, scopeNumber, options.documentId(), foundOpens])
  /** More edits apart than this between two searches: all is searched. */
  const MOST_CHANGES = 64

  /**
   * The list as a whole search would make it, from the last one and the edits since: a cost by the blocks changed, and by the list (at most
   * MATCHES_LIMIT), not by the document. VS Code searches everything again (findModel.ts research); its model is in the page's memory. Null: search all.
   */
  async function matchesAfterEdits(search: VsCodeSearch, find: FastDocViewPlainFind, isCurrent: () => boolean): Promise<FoundPlaces | null> {
    if (!held || search.multiline || held.key !== heldKey(find) || held.changes.length > MOST_CHANGES) return null
    const { places, changes } = held
    const { start, end } = searchRange()
    // a full list ends inside a block: from that block on nothing is known
    const lastListed = places.count >= MATCHES_LIMIT ? places.at(places.count - 1)!.start.block : null
    const dirty = changedBlocks(changes)
    const until = lastListed === null ? Infinity : firstBlockFrom(lastListed, changes)
    const parts = dirty.map(([from, to]) => [Math.max(from, start.block), Math.min(to, end.block, until - 1)] as const).filter(([from, to]) => to >= from)
    if (parts.reduce((sum, [from, to]) => sum + to - from + 1, 0) > (end.block - start.block + 1) / 2) return null
    const part = (from: number, to: number): FindRange => ({ start: { block: from, offset: from === start.block ? start.offset : 0 }, end: { block: to, offset: to === end.block ? end.offset : Infinity } })
    const kept = places.kept(changes, until)
    const more: FindMatch[] = []
    for (const [from, to] of parts) more.push(...await allMatches(search, false, MATCHES_LIMIT - more.length, isCurrent, part(from, to), find))
    const missing = MATCHES_LIMIT - kept.length / 4 - more.length
    if (until <= end.block && missing > 0) more.push(...await allMatches(search, false, missing, isCurrent, part(Math.max(until, start.block), end.block), find))
    return FoundPlaces.merged(kept, more, MATCHES_LIMIT)
  }

  /**
   * _getNextMatch: searched from `after` on, around the end, inside the scope. With `replacement` what the match becomes is told too, where the service makes it.
   * One with a line end sees all of the scope before it, as the list does; VS Code's sees its own line only (textModelSearch.ts _doFindNextMatchMultiline), and
   * so never steps to a match its list holds, nor replaces it, where a lookbehind reads the line before.
   */
  async function searchNext(search: VsCodeSearch, after: FindPlace, isCurrent: () => boolean, replacement?: Replacement): Promise<ServiceMatch | null> {
    if (isEnded()) return null
    const { start, end } = searchRange()
    const from = comparePlaces(after, start) < 0 || comparePlaces(end, after) < 0 ? start : after
    const to = (block: number) => (block === end.block ? end.offset : Infinity)
    const find = plainFind()
    const look = async (place: FindPlace, last: number): Promise<ServiceMatch | null> => {
      if (isInService(search, find)) {
        const inService = await serviceMatches(find, { start: place, end: { block: last, offset: to(last) } }, 1, isCurrent, { seesLines: true, rangeStart: { block: start.block, offset: 0 }, ...replacement })
        if (inService) return inService[0] ?? null
      }
      if (search.multiline) {
        const joined = new JoinedBlocks(search, start.block)
        await eachBlock(start.block, last, isCurrent, (_, content) => joined.add(content))
        const match = nextInScope((from) => joined.next(from), place)
        return match && comparePlaces(match.end, end) > 0 ? null : match
      }
      const hit: { match: FindMatch | null } = { match: null }
      await eachBlock(place.block, last, isCurrent, (block, content) => {
        hit.match = nextInScope((from) => nextInBlock(search, block, content, from.offset, to(block)), { block, offset: block === place.block ? place.offset : 0 })
        return !hit.match
      }, search.containing)
      return hit.match
    }
    return (await look(from, end.block)) ?? (samePlace(from, start) ? null : look(start, search.multiline ? end.block : from.block))
  }

  /** findPreviousMatch: the last match that ends at or before `before`, around the start, inside the scope (read backward in steps; with a line end, all from the start on, as VS Code's _doFindPreviousMatchMultiline). */
  async function searchPrevious(search: VsCodeSearch, before: FindPlace, isCurrent: () => boolean): Promise<FindMatch | null> {
    if (isEnded()) return null
    const { start, end } = searchRange()
    const from = comparePlaces(before, start) < 0 || comparePlaces(end, before) < 0 ? end : before
    const find = plainFind()
    if (search.multiline) {
      const lastUpTo = async (place: FindPlace) => {
        const inService = isInService(search, find) ? await serviceMatches(find, { start, end: place }, Infinity, isCurrent, { isLastOnly: true }) : null
        return (inService ?? await allMatches(search, false, Infinity, isCurrent, { start, end: place }, find)).at(-1) ?? null
      }
      return (await lastUpTo(from)) ?? (samePlace(from, end) ? null : lastUpTo(end))
    }
    const look = async (place: FindPlace, first: number): Promise<FindMatch | null> => {
      for (let last = place.block; last >= first; last -= BLOCKS_PER_STEP) {
        if (isInService(search, find)) {
          const from = Math.max(first, last - BLOCKS_PER_STEP + 1)
          const range = {
            start: { block: from, offset: from === start.block ? start.offset : 0 },
            end: { block: last, offset: last === place.block ? place.offset : last === end.block ? end.offset : Infinity },
          }
          const inService = await serviceMatches(find, range, Infinity, isCurrent, { isLastOnly: true })
          if (inService?.length) return inService[0]!
          if (inService) continue
        }
        const hit: { match: FindMatch | null } = { match: null }
        await eachBlock(Math.max(first, last - BLOCKS_PER_STEP + 1), last, isCurrent, (block, content) => {
          const lowest = block === start.block ? start.offset : 0
          const highest = block === place.block ? place.offset : block === end.block ? end.offset : Infinity
          hit.match = matchesInBlock(search, block, content, lowest, highest, false, Infinity).filter(isInScope).at(-1) ?? hit.match
        }, search.containing)
        if (hit.match) return hit.match
      }
      return null
    }
    return (await look(from, start.block)) ?? (samePlace(from, end) ? null : look(end, from.block))
  }

  // ── the find model ──
  /** findDecorations.ts _startPosition: where typing in the find box searches from. */
  let startPosition: FindPlace = { block: 0, offset: 0 }
  /** The user moved the selection, or with `isFresh` the find starts (or the text changed): setStartPosition. */
  async function takeStartPosition(isFresh = false) {
    if (!isFresh && options.isSelectionFound()) return      // the find put the selection there: not a move of the user's
    currentMatch.value = null
    if (!isFresh) owesMove = false      // the user put the selection elsewhere
    const selection = await options.selection()
    if (selection) startPosition = selection.active ?? selection.end
  }
  /** The text took the focus: a search still running moves nothing there. */
  const dropMove = () => { owesMove = false }
  const selectionNow = async (): Promise<FindRange & { active?: FindPlace }> => (await options.selection()) ?? { start: startPosition, end: startPosition }

  /** The text changed and is not searched again yet. */
  let isStale = false
  /** A search that is to move the selection has not yet: cut short by a change of the text, the next one moves it. */
  let owesMove = false
  /** The search now running, for what must not act on results being replaced. */
  let running: Promise<void> = Promise.resolve()

  /**
   * research: searched again, and with `moveCursor` the next match from the start position selected. `isKnownEmpty`: the text is known to hold no
   * match of what is asked now (Replace All looked while it replaced), so it is not read.
   */
  function research(moveCursor: boolean, isKnownEmpty = false): Promise<void> {
    const mine = ++generation
    clearTimeout(slowTimer)
    isSlow.value = false
    slowTimer = setTimeout(() => { isSlow.value = isSearching.value }, SLOW_AFTER_MS)
    isStale = false
    hasFailed = false
    owesMove = moveCursor
    const work = run(mine, isKnownEmpty).catch((caught: unknown) => {
      if (!(caught instanceof Superseded)) {
        options.onError('search', caught)
        if (mine === generation) {
          hasFailed = true
          publish(FoundPlaces.EMPTY, '')      // what is listed is of another search
        }
        return
      }
      if (mine !== generation || !options.isActive()) return
      // the document changed under it (typing sent meanwhile)
      isStale = true
      void researchSoon()
    }).finally(() => {
      if (mine !== generation) return
      clearTimeout(slowTimer)
      isSearching.value = isSlow.value = false
    })
    return (running = work)
  }
  async function run(mine: number, isKnownEmpty: boolean): Promise<void> {
    const isSameText = textUnchanged()
    foundOpens = options.opens?.()
    const isCurrent = () => mine === generation && isSameText()
    const search = options.isActive() ? parseSearch(optionsNow()) : null
    if (!search || !options.documentId()) {
      publish(FoundPlaces.EMPTY, '')
      owesMove = false
      return
    }
    isSearching.value = true
    const searched = query.value, find = plainFind()
    if (selectionTaken) {
      await selectionTaken
      if (mine !== generation) throw new Superseded()
    }
    await keepScope(isCurrent)
    if (isEnded()) {
      publish(FoundPlaces.EMPTY, searched)
      owesMove = false
      return
    }
    // a document longer than one step: the match to show does not wait for the count
    if (owesMove && (!search.multiline || isInService(search, find)) && options.blockCount() > BLOCKS_PER_STEP) {
      const first = await searchNext(search, startPosition, isCurrent)
      if (first && owesMove && !isEmptyRange(first)) {
        await setCurrent(first)
        if (mine === generation) owesMove = false
      }
    }
    const places = isKnownEmpty ? FoundPlaces.EMPTY : (await matchesAfterEdits(search, find, isCurrent)) ?? FoundPlaces.of(await allMatches(search, false, MATCHES_LIMIT, isCurrent, searchRange(), find))
    if (!isCurrent()) throw new Superseded()
    publish(places, searched)
    held = { key: heldKey(find), places, changes: [] }
    const selection = await options.selection()
    if (!isCurrent()) throw new Superseded()
    if (selection) {
      const index = found.value.touching(selection)
      if (found.value.indexOf(selection) >= 0) currentMatch.value = { start: selection.start, end: selection.end }
      // getCurrentMatchesPosition, else the count of the matches before the selection (0 is "?")
      position.value = index >= 0 ? index + 1 : found.value.countBefore(selection.start)
    }
    if (!owesMove) return
    await moveToNext(startPosition, isCurrent, () => owesMove)
    if (mine === generation) owesMove = false
  }
  function publish(places: FoundPlaces, forQuery: string) {
    held = null
    found.value = places
    resultsQuery.value = forQuery
    position.value = 0
    currentMatch.value = null
  }
  /** _setCurrentFindMatch. */
  async function setCurrent(match: FindRange): Promise<void> {
    // the bar closed while it was looked for: the text is the user's again, its selection stays
    if (!options.isActive()) throw new Superseded()
    const range = { start: match.start, end: match.end }
    position.value = found.value.indexOf(range) + 1
    await options.select(range, true)
    // after it: the selection moving is told as the user's until the find has put it there
    currentMatch.value = range
  }

  /** _nextSearchPosition / _prevSearchPosition: one character on (a line on with ^ or $), around the document's end. */
  async function oneOn(place: FindPlace, direction: 1 | -1): Promise<FindPlace> {
    const usesLineStops = isRegex.value && /[\^$]/.test(query.value)
    const text = await textOf(place.block)
    const line = lineBounds(text, place.offset)
    const isAtEdge = direction > 0 ? place.offset >= line.end : place.offset <= line.start
    if (!usesLineStops && !isAtEdge) return { block: place.block, offset: place.offset + direction }
    const count = options.blockCount()
    if (direction > 0) return line.end < text.length ? { block: place.block, offset: line.end + 1 } : { block: (place.block + 1) % count, offset: 0 }
    if (line.start > 0) return { block: place.block, offset: line.start - 1 }
    const previous = (place.block - 1 + count) % count
    return { block: previous, offset: (await textOf(previous)).length }
  }

  const isEmptyAt = (match: FindRange | null, place: FindPlace) => !!match && isEmptyRange(match) && samePlace(match.start, place)
  async function moveToNext(after: FindPlace, isCurrent: () => boolean, mayMove = () => true): Promise<void> {
    const look = async (place: FindPlace): Promise<FindRange | null> => {
      if (!isLimited.value) return found.value.after(place)
      const search = parseSearch(optionsNow())
      return search ? searchNext(search, place, isCurrent) : null
    }
    if (matchCount.value === 0) return
    let match = await look(after)
    if (isEmptyAt(match, after)) match = await look(await oneOn(after, 1))
    if (!isCurrent()) throw new Superseded()
    if (match && mayMove()) await setCurrent(match)
  }
  async function moveToPrevious(before: FindPlace, isCurrent: () => boolean): Promise<void> {
    const look = async (place: FindPlace): Promise<FindRange | null> => {
      if (!isLimited.value) return found.value.before(place)
      const search = parseSearch(optionsNow())
      return search ? searchPrevious(search, place, isCurrent) : null
    }
    if (matchCount.value === 0) return
    let match = await look(before)
    if (isEmptyAt(match, before)) match = await look(await oneOn(before, -1))
    if (!isCurrent()) throw new Superseded()
    if (match) await setCurrent(match)
  }

  /** The text may change under a command (typing sent meanwhile): nothing is done yet then, it starts over. */
  const COMMAND_TRIES = 5
  /** User commands one after the other: each starts from where the one before left the selection. */
  let commands: Promise<unknown> = Promise.resolve()
  interface Command { isStopped: boolean; whenStopped: Promise<never>; stop: () => void }
  function newCommand(): Command {
    let reject = (_: Error) => {}
    const made: Command = { isStopped: false, whenStopped: new Promise<never>((_, no) => { reject = no }), stop: () => { made.isStopped = true; reject(new Stopped()) } }
    made.whenStopped.catch(() => undefined)      // it may be waited for by nobody
    return made
  }
  /** Asked for and not over, the one at work among them. */
  const commandsWaiting = new Set<Command>()
  let commandAtWork: Command | null = null
  /** What a command waits for: no longer than until it is stopped. */
  const unlessStopped = <T>(wait: Promise<T>): Promise<T> => (commandAtWork ? Promise.race([wait, commandAtWork.whenStopped]) : wait)
  /** `dropped`: it ended before it did anything, stopped or given for what is not looked for any more. */
  function command(what: string, work: () => Promise<void>, mine = newCommand(), dropped = () => {}): Promise<void> {
    commandsWaiting.add(mine)
    const attempt = async () => {
      if (mine.isStopped) return dropped()
      commandAtWork = mine
      try {
        for (let tries = 1; ; tries++) {
          try { return await work() } catch (caught) {
            if (caught instanceof Stopped || (caught instanceof Superseded && (mine.isStopped || !options.isActive()))) return dropped()
            if (!(caught instanceof Superseded) || tries === COMMAND_TRIES) throw caught
          }
        }
      } finally { commandAtWork = null }
    }
    const done = commands.then(attempt).catch((caught: unknown) => options.onError(what, caught)).finally(() => commandsWaiting.delete(mine))
    commands = done
    return done
  }
  /** textUnchanged for a command's own search: once something else is looked for the command ends (Stopped), it was given for what was. */
  const commandUnchanged = () => {
    const isSameText = textUnchanged(), asked = generation, mine = commandAtWork
    return () => {
      if (mine?.isStopped) throw new Stopped()
      if (!isSameText()) return false
      if (asked !== generation) throw new Stopped()
      return true
    }
  }
  /** What is looked for, to be held against what it was when a command was given: VS Code's commands run at once, here one may wait for a long search. */
  const askedNow = () => JSON.stringify(plainFind())
  /** The results are those of the box and of the text as they are now. */
  async function upToDate(): Promise<void> {
    await unlessStopped(options.settled())
    for (;;) {
      if (isStale || foundOpens !== options.opens?.()) void research(owesMove)
      const seen = running
      await unlessStopped(seen)      // (stopped, the search goes on: it is the box's)
      // a search that failed is not made again here: an open that fails counts too, so it would never end
      if (seen === running && (hasFailed || (!isStale && foundOpens === options.opens?.()))) return
    }
  }

  /** `inSelection`: the user's selection is what is searched (not for the selected text itself, looked for in the document). */
  const step = (direction: 'forward' | 'backward', inSelection = true) => command('find', async () => {
    // matchFindAction: an empty find box is filled from the text first
    const seeded = query.value || scope.value ? null : await selectionText(true)
    if (seeded) setQueryFromText(seeded)
    // from cells the user selected: the first one's start (their end), not where the selection's own ends stand in two of them
    const isFromCells = !seeded && inSelection && await unlessStopped(readScope()) && !!scope.value?.cells
    const asked = askedNow()
    await upToDate()
    if (askedNow() !== asked) throw new Stopped()      // something else was typed meanwhile, and has its own match selected
    const selection = isFromCells && scope.value && !options.isSelectionFound() ? { start: scope.value.start, end: scope.value.end } : await selectionNow()
    if (direction === 'forward') await moveToNext(selection.end, commandUnchanged())
    else await moveToPrevious(selection.start, commandUnchanged())
  })
  /** moveToMatch (a side bar row). */
  const goTo = (index: number) => command('find', async () => {
    const match = found.value.at(index)
    if (match) await setCurrent(match)
  })

  // ── replace ──
  const replacePattern = () => (isRegex.value ? ReplacePattern.parse(replaceText.value) : ReplacePattern.fromStaticValue(replaceText.value))
  /** The edit being made: its own block changes never search again by themselves (_ignoreModelContentChanged). */
  let isApplying = false
  /** `selection`: put back where the edit moved it, as the service tells (null: none to put back). */
  async function apply(changes: readonly FindChange[], selection: FindRange | null): Promise<void> {
    const places: number[] = []
    for (const { start, end } of changes) places.push(start.block, start.offset, end.block, end.offset)
    const first = changes[0]!
    const isOneText = changes.every((change) => change.text === first.text)
    await applyAs({
      action: 'replaceEach', block: first.start.block, endBlock: changes[changes.length - 1]!.end.block, places,
      replacements: isOneText ? [first.text] : changes.map((change) => change.text),
    }, selection)
  }
  /** True: no match is left in the range replaced, and the text is still as the edit left it. */
  async function applyAs(action: ReplaceAction, selection: FindRange | null, opens = foundOpens): Promise<boolean> {
    isApplying = true
    if (replaceAtWork) replaceAtWork.isSent = true
    try {
      // the replace's own stages in the timing log: the edit, the edits queued behind it, the selection put back
      let stage = performance.now()
      const { hasNoMatchLeft, kept } = await options.replace(selection ? { ...action, keep: [selection.start.block, selection.start.offset, selection.end.block, selection.end.offset] } : action, opens)
      const isSameText = textUnchanged()
      editTiming(`${action.action}: edit made and drawn`, stage)
      stage = performance.now()
      await options.settled()
      editTiming(`${action.action}: queued edits settled`, stage)
      stage = performance.now()
      if (kept) await options.select({ start: { block: kept[0]!, offset: kept[1]!, ...(selection?.start.isCell && { isCell: true }) }, end: { block: kept[2]!, offset: kept[3]! } }, false)
      editTiming(`${action.action}: selection put back`, stage)
      return hasNoMatchLeft === true && isSameText()
    } catch (caught) {
      // refused for one place, nothing replaced: that match is shown, for the user to see which (the message says why)
      const block = options.refusedBlock(caught)
      if (block !== null) {
        const match = found.value.after({ block, offset: 0 })
        if (match?.start.block === block) await setCurrent(match)
        else await options.select({ start: { block, offset: 0 }, end: { block, offset: 0 } }, true)
      }
      throw caught
    } finally { isApplying = false }
  }
  /** `isSent`: it is the document's edit now, made whatever becomes of this page. */
  interface Replace extends Command { stopId: string; isSent: boolean }
  const isReplace = (one: Command): one is Replace => 'stopId' in one
  let replaceAtWork: Replace | null = null
  /** The replaces asked for and not over, for what waits for them; null: none. `over` never rejects. */
  const runningReplace = shallowRef<{ over: Promise<void>; stop: () => void } | null>(null)
  /** They take long: told, and Escape stops them. */
  const isReplaceSlow = ref(false)
  let slowReplaceTimer: ReturnType<typeof setTimeout> | undefined
  /** One stop is told once, however many it stopped. */
  let isStopTold = false
  function replacing(what: string, work: () => Promise<void>): Promise<void> {
    const mine: Replace = Object.assign(newCommand(), { stopId: `replace-${crypto.randomUUID()}`, isSent: false })
    if (!runningReplace.value) slowReplaceTimer = setTimeout(() => { isReplaceSlow.value = true }, SLOW_AFTER_MS)
    const done = command(what, async () => {
      isReplacing.value = true
      replaceAtWork = mine
      try { await work() } catch (caught) {
        throw options.isStopped?.(caught) ? new Stopped() : caught
      } finally {
        replaceAtWork = null
        isReplacing.value = false
      }
    }, mine, () => {
      if (mine.isStopped && isStopTold) return
      isStopTold = mine.isStopped
      options.onStopped?.()
    }).then(() => {
      if ([...commandsWaiting].some(isReplace)) return
      clearTimeout(slowReplaceTimer)
      isReplaceSlow.value = false
      runningReplace.value = null
    })
    runningReplace.value = { over: done, stop: stopReplaces }
    return done
  }
  /**
   * Our own way out of a replace that has no end, or waits behind a find that has none: what still searches ends with nothing changed, the commands before it too; one past
   * its search is made all the same.
   */
  function stopReplaces(): void {
    isStopTold = false
    for (const one of commandsWaiting) one.stop()
    if (replaceAtWork?.isSent) options.stopReplace?.(replaceAtWork.stopId).catch((caught: unknown) => console.error('[FastDocView] stopping a Replace All failed', caught))
  }
  // the page goes: a replace not sent yet has nothing left to search in, and the user is told
  onScopeDispose(() => {
    clearTimeout(slowReplaceTimer)
    isStopTold = false
    for (const one of commandsWaiting) if (!isReplace(one) || !one.isSent) one.stop()
  })

  /** replace: the match the selection sits on is replaced and the next one selected; else the next match is only selected. */
  const replaceOne = () => {
    const asked = askedNow(), pattern = replacePattern(), replacement = { replaceText: replaceText.value, preserveCase: preserveCase.value }
    return replacing('replace', () => replaceOneOf(asked, pattern, replacement))
  }
  async function replaceOneOf(asked: string, pattern: ReplacePattern, replacement: Replacement): Promise<void> {
    const isFromCells = await unlessStopped(readScope()) && !!scope.value?.cells
    await upToDate()
    if (askedNow() !== asked) throw new Stopped()      // something else was typed meanwhile: that is not what was to be replaced
    const search = parseSearch(optionsNow())
    if (!search || matchCount.value === 0) return
    const isUnchanged = commandUnchanged()
    // (from cells the user selected: their start, a place and no match of the list, so looked for)
    const isAtCells = isFromCells && !!scope.value && !options.isSelectionFound()
    const selection: Awaited<ReturnType<typeof selectionNow>> = isAtCells ? { start: scope.value!.start, end: scope.value!.start } : await selectionNow()
    if (!isUnchanged()) throw new Superseded()      // the list is of another text
    // a match of the list, which is this very text's: not looked for again (VS Code's replace() calls _getNextMatch each time, in memory; here it is a trip to the service).
    // Looked for where the new text is made from it, and where a selection searched may hide from the list what \b, ^ or a lookbehind sees before it (searchNext)
    const isFixedText = !pattern.hasReplacementPatterns && !replacement.preserveCase, seesRound = isRegex.value || wholeWord.value
    const isListed = !isAtCells && isFixedText && !(scope.value && seesRound) && found.value.indexOf(selection) >= 0
    const match: ServiceMatch | null = isListed ? { start: selection.start, end: selection.end, groups: null } : await searchNext(search, selection.start, isUnchanged, replacement)
    if (!match) return
    if (!sameRange(match, selection)) {
      startPosition = selection.active ?? selection.end
      await setCurrent(match)
      return
    }
    const change = { start: match.start, end: match.end, text: match.text ?? pattern.build(match.groups, replacement.preserveCase) }
    await apply([change], { start: match.end, end: match.end })
    // where the replaced text ends, kept inside its line as VS Code's positions are
    const lineEnd = change.text.search(/[\n\u2028]/)
    startPosition = { block: match.start.block, offset: match.start.offset + (lineEnd < 0 ? change.text.length : lineEnd) }
    void research(true)      // (the replace is over: a search that takes long is the find's, and holds nothing up)
  }

  /**
   * _largeReplaceAll: found and replaced in one step where the text is, when more match than are listed or each match has its own text; the service tells
   * where the selection is after it. Two things of VS Code's are not taken over: it forgets the whole word box there, and hands String.replace's own
   * arguments on as groups ($2 of an expression with one group becomes the match's place in the text).
   */
  async function replaceAllInService(search: VsCodeSearch, replacement: Replacement, selection: FindRange | null, { start, end }: FindRange, find: FastDocViewPlainFind, list: typeof found.value | null, opens: number | undefined): Promise<boolean> {
    // from the first listed match's paragraph on, from its start: what stands before the match on its line is seen by \b, ^ and a lookbehind. In a selection the
    // text before it is not, in the list neither (VS Code: textModelSearch.ts _doFindMatchesLineByLine matches the line's part in the range alone). One with a line end sees paragraphs before, too
    const from = list && !search.multiline && list.at(0)!.start.block > start.block ? { block: list.at(0)!.start.block, offset: 0 } : start
    try {
      return await applyAs({
        action: 'replacePlain', stopId: replaceAtWork!.stopId, block: from.block, offset: from.offset, endBlock: end.block, endOffset: Math.min(end.offset, SERVICE_END),
        text: replaceTextForService(find, replacement.replaceText), preserveCase: replacement.preserveCase, ...cellsForService(), ...forService(find),
      }, selection, opens)
    } catch (caught) {
      if (!options.isNotRead?.(caught)) throw caught
      readHere = keyOf(find)
      throw new Superseded()      // begun again, searched here
    }
  }

  /** replaceAll: every match in the scope (also past the limit), one edit; the selection stays on its text. */
  const replaceAll = () => {
    const asked = askedNow(), pattern = replacePattern(), replacement = { replaceText: replaceText.value, preserveCase: preserveCase.value }
    return replacing('replace all', () => replaceAllOf(asked, pattern, replacement))
  }
  async function replaceAllOf(asked: string, pattern: ReplacePattern, replacement: Replacement): Promise<void> {
    const began = performance.now()
    const mine = replaceAtWork!
    await unlessStopped(readScope())
    await unlessStopped(options.settled())
    // what the service finds and replaces in one step does not wait for the matches to be counted: as VS Code's, it runs at once
    const isInOneStep = (of: VsCodeSearch | null) => !!of && isInService(of, plainFind())
    const isCounted = !isSearching.value && !isStale && !hasFailed && foundOpens === options.opens?.()
    const waitsForCount = !isCounted && (!isInOneStep(parseSearch(optionsNow())) || !!scope.value)      // (a selection searched is put on its text by the search, after each edit)
    if (waitsForCount) await upToDate()
    // something else was typed meanwhile: that is not what was to be replaced
    if (askedNow() !== asked) throw new Stopped()
    const search = parseSearch(optionsNow()), isListed = isCounted || waitsForCount
    if (!search || isEnded() || (isListed && matchCount.value === 0)) return
    // all taken now, before anything is waited for: the box, its toggles and the text may change meanwhile
    const isUnchanged = textUnchanged(), opens = options.opens?.()
    const isSameText = () => {
      if (mine.isStopped) throw new Stopped()
      return isUnchanged()
    }
    const needsGroups = pattern.hasReplacementPatterns || replacement.preserveCase
    const range = searchRange()
    const find = plainFind()
    const listed = isListed ? found.value : null
    const isWholeList = !!listed && !isLimited.value
    const selection = await unlessStopped(options.selection())
    if (!isSameText()) throw new Superseded()
    if ((!isWholeList || needsGroups) && isInService(search, find)) {
      editTiming('replace all before the edit', began)
      const editing = performance.now()
      const isWholeText = !scope.value
      const isNoneLeft = await replaceAllInService(search, replacement, selection, range, find, listed, opens)
      editTiming('replace all edit', editing)
      // asked of the same text as what was replaced: the box, its toggles and the scope may have changed meanwhile
      const now = plainFind(), isSameFind = now.query === find.query && now.matchCase === find.matchCase && now.wholeWord === find.wholeWord && now.isRegex === find.isRegex
      // (the replace is over: a search that takes long is the find's, and holds nothing up)
      void research(false, isNoneLeft && isSameFind && isWholeText && !scope.value && !!parseSearch(optionsNow())?.inService)
      return
    }
    // all of them are known, on this very text: not searched again
    const matches = !needsGroups && isWholeList ? listed!.all() : await allMatches(search, needsGroups, Infinity, isSameText, range, find)
    if (matches.length === 0) return
    const changes = matches.map((match) => ({ start: match.start, end: match.end, text: pattern.build(match.groups, replacement.preserveCase) }))
    if (!isSameText()) throw new Superseded()
    await apply(changes, selection)
    void research(false)
  }

  // ── find in selection ──
  /** The scope over cells of table `block`, its text being `text`. */
  async function cellScope(block: number, text: string, cells: Omit<FindCells, 'places'>): Promise<Scope> {
    const places = await options.cellPlaces(block, placesOfCells(text, { ...cells, places: [] }), cells.isCell)
    return { start: { block, offset: places[0] ?? 0 }, end: { block, offset: places.at(-1) ?? 0 }, startText: text, endText: text, cells: { ...cells, places } }
  }
  /** The cells that came to and went from the scope's table since its text was read, as the file told; both 1: not known. */
  const NO_CELLS_MOVED = { added: 0, removed: 0 }, NOT_KNOWN = { added: 1, removed: 1 }
  let cellsMoved = NO_CELLS_MOVED
  /** A text changed among the changes that brought or took cells: the texts no longer tell where the others went, as with both. */
  const cellsMovedAfter = ({ added, removed }: { added: number; removed: number }) => {
    const isMoved = (one: { added: number; removed: number }) => one.added + one.removed > 0
    return isTableChanged && isMoved({ added, removed }) !== isMoved(cellsMoved) ? NOT_KNOWN : { added: cellsMoved.added + added, removed: cellsMoved.removed + removed }
  }
  /** Whether the scope's table changed since its text was read. */
  let isTableChanged = false
  /** The start of the selected cells the scope was read from, for the editor to know the selection by (moveSelectedCells). */
  let scopeFrom: FindPlace | null = null
  /** options.userMoves when the scope was read. */
  let scopeMoves = 0
  /** The scope kept on its text as the text changes (research). */
  async function keepScope(isCurrent: () => boolean) {
    const now = scope.value
    if (!now || now.isEnded) return
    const last = Math.max(0, options.blockCount() - 1)
    const start = { ...now.start, block: Math.min(now.start.block, last) }
    const end = { ...now.end, block: Math.min(now.end.block, last) }
    const startText = await textOf(start.block)
    const endText = end.block === start.block ? startText : await textOf(end.block)
    if (!isCurrent()) throw new Superseded()
    if (now.cells) {
      const cells = now.startText.includes('\x07') && !startText.includes('\x07') ? null : movedCells(now.cells, now.startText, startText, cellsMoved)
      const place = { block: start.block, offset: 0 }
      const next: Scope = cells ? await cellScope(start.block, startText, cells) : { start: place, end: place, startText: '', endText: '', isEnded: true }
      if (!isCurrent()) throw new Superseded()
      scope.value = next
      cellsMoved = NO_CELLS_MOVED
      isTableChanged = false
      if (scopeFrom && startText !== now.startText) options.moveSelectedCells?.(scopeFrom, next.start, next.end)
      return
    }
    start.offset = Math.min(startText.length, edgeAfterTyping(start.offset, false, now.startText, startText))
    end.offset = Math.min(endText.length, edgeAfterTyping(end.offset, true, now.endText, endText))
    scope.value = { start, end: comparePlaces(end, start) < 0 ? start : end, startText, endText }
  }
  /** The scope is the user's selection, none when nothing is selected; a match the find selected changes nothing. True: the user has text selected. */
  async function readScope(): Promise<boolean> {
    if (options.isSelectionFound()) return false
    const isSameText = textUnchanged()
    const moves = options.userMoves(), selection = await options.selection()
    // the cells searched, or that there are none any more: until the user moves the caret or selects, whatever an edit made of the selection
    if ((scope.value?.cells || isEnded()) && options.userMoves() === scopeMoves) {
      if (selection && !isEmptyRange(selection)) scopeFrom = selection.start
      await keepScope(isSameText)
      return !!scope.value?.cells
    }
    let next: typeof scope.value = null
    if (selection && !isEmptyRange(selection)) {
      const end = { ...selection.end }
      // a selection that ends at a line's start ends with the line before
      const endsBefore = end.offset === 0 && end.block > selection.start.block
      if (endsBefore) end.block--
      const startText = await textOf(selection.start.block)
      const endText = await textOf(end.block)
      // over cells of a table: those cells, whole
      const isInTable = selection.start.block === selection.end.block && (selection.start.isCell || startText.slice(selection.start.offset, selection.end.offset).includes('\x07'))
      if (isInTable) {
        const { start } = selection, from = stretchAt(startText, start.offset), to = stretchAt(startText, selection.end.offset)
        next = await cellScope(start.block, startText, { from, to, isCell: !!start.isCell })
      } else if (endsBefore) end.offset = endText.length
      else if (end.offset > 0 && linesText(endText)[end.offset - 1] === '\n') end.offset--
      if (!next && !samePlace(selection.start, end)) next = { start: selection.start, end, startText, endText }
    }
    if (!isSameText()) throw new Superseded()
    if (options.isSelectionFound()) return false      // a find selected its match meanwhile
    if (next) startPosition = next.start
    scopeFrom = next?.cells ? selection!.start : null
    scopeMoves = moves
    const now = scope.value
    if (next ? !now || !sameRange(now, next) || now.cells?.from !== next.cells?.from || now.cells?.to !== next.cells?.to || now.cells?.isCell !== next.cells?.isCell : now) {
      scope.value = next
      cellsMoved = NO_CELLS_MOVED
      isTableChanged = false
      scopeNumber++
      void research(owesMove)
    }
    return !!next
  }
  /** The user selected text, or no longer has any: the search follows (readScope). */
  async function takeScope(): Promise<boolean> {
    let isSelected = false
    await command('find in selection', async () => { isSelected = await readScope() })
    return isSelected
  }

  /** The selection the find box is entered from, being read: what is typed there meanwhile waits for it. */
  let selectionTaken: Promise<void> | null = null
  /**
   * The find box is entered: the search starts where the user's selection is and stays in it; whether it does. VS Code reads both in the step that opens the box (findController.ts start,
   * _start's searchScope), before a letter can be typed. Behind another command nothing waits for it: that command may wait for the search.
   */
  async function takeSelection(isFresh = false): Promise<boolean> {
    const isNext = commandsWaiting.size === 0, position = takeStartPosition(isFresh)
    let isSelected = false
    const taken = command('find in selection', async () => { await position; isSelected = await readScope() })
    if (isNext) selectionTaken = taken
    await taken
    if (selectionTaken === taken) selectionTaken = null
    return isSelected
  }

  // ── the text changed under the find: searched again after a pause ──
  const researchSoon = useDebounceFn(() => {
    if (!isStale || isApplying) return
    if (options.isActive()) void research(owesMove && !options.isTextFocused?.())
  }, RESEARCH_AFTER_EDIT_MS)
  onScopeDispose(options.onBlocksChanged((first, oldLast, newLast, cells) => {
    textVersion++
    snippets.clear()
    if (!options.isActive()) held = null
    else if (held) addChange(held.changes, { first, oldLast, newLast })
    const now = scope.value
    const delta = newLast - oldLast
    if (now?.cells && first <= now.start.block && now.start.block <= oldLast) {
      // (tables that came or went as blocks: which of those there now is the scope's is not told, and another may read the same)
      cellsMoved = cellsMovedAfter(cells && !(delta > 0 && cells.added > 0) && !(delta < 0 && cells.removed > 0) ? cells : NOT_KNOWN)
      isTableChanged = true
    }
    if (now && delta !== 0) {
      const moved = (block: number) => (block > oldLast ? block + delta : block > newLast && block >= first ? Math.max(first, newLast) : block)
      const isEndGrown = now.end.block === oldLast && now.end.block > now.start.block
      scope.value = { ...now, start: { ...now.start, block: moved(now.start.block) }, end: { ...now.end, block: isEndGrown ? Math.max(first, newLast) : moved(now.end.block) } }
    }
    if (isApplying || !options.isActive()) return
    isStale = true
    if (!owesMove) takeStartPosition(true).catch((caught: unknown) => options.onError('search', caught))
    void researchSoon()
  }))
  onScopeDispose(() => { generation++; textVersion++ })

  // ── the box and its toggles ──
  let isOwnQueryChange = false
  /** The find box typed in: searched at once, the next match from the start position selected. */
  function typeQuery(text: string) {
    if (text === query.value) return
    isOwnQueryChange = true
    query.value = text
    isOwnQueryChange = false
    void research(true)
  }
  // set from elsewhere (the side bar's box, the bar of a tab shown again, a new copy of the file): searched, nothing moves
  watch([query, () => options.isActive(), options.documentId], () => { if (!isOwnQueryChange) void research(false) }, { flush: 'sync' })
  const toggles = { matchCase, wholeWord, isRegex, preserveCase }
  let isOwnToggle = false
  /** `moveCursor`: pressed in the bar (its keys change the toggle alone). */
  function toggle(name: keyof typeof toggles, moveCursor: boolean) {
    isOwnToggle = true
    toggles[name].value = !toggles[name].value
    isOwnToggle = false
    if (name !== 'preserveCase') void research(moveCursor || owesMove)
  }
  // toggled in another notebook
  watch([matchCase, wholeWord, isRegex], () => { if (!isOwnToggle && options.isActive()) void research(owesMove) }, { flush: 'sync' })

  const rememberSoon = useDebounceFn(() => { remember(findHistory, query.value); remember(replaceHistory, replaceText.value) }, HISTORY_DELAY_MS)
  watch([query, replaceText], () => { if (options.isActive()) void rememberSoon() })

  // ── seeding from the text ──
  /** getSelectionSearchString 'single': the selection inside one line, or the word at the caret (`orWord`); null: neither. */
  async function selectionText(orWord: boolean): Promise<string | null> {
    const selection = await options.selection()
    if (!selection || selection.start.block !== selection.end.block) return null
    const text = linesText(await textOf(selection.start.block))
    if (!isEmptyRange(selection)) {
      const selected = text.slice(selection.start.offset, selection.end.offset)
      return selected.includes('\n') ? null : selected
    }
    if (!orWord) return null
    const line = lineBounds(text, selection.start.offset)
    return wordAt(text.slice(line.start, line.end), selection.start.offset - line.start)
  }
  const setQueryFromText = (text: string) => { query.value = isRegex.value ? escapeRegExpCharacters(text) : text }
  /** Ctrl+F / Ctrl+H: the start position taken (`isFresh`: the bar was closed), and the find box filled from the text; false when it was not (text selected to search in, or typed in meanwhile too). */
  async function seed(orWord: boolean, isFresh = false): Promise<boolean> {
    const before = query.value
    if (await takeSelection(isFresh)) return false
    const text = await selectionText(orWord)
    if (!text || query.value !== before) return false
    setQueryFromText(text)
    return true
  }
  /** Ctrl+F3: the selection, or the word at the caret, looked for. */
  const stepToSelectionText = (direction: 'forward' | 'backward') => {
    void command('find', async () => {
      const text = await selectionText(true)
      if (scope.value) {
        scope.value = null
        scopeNumber++
        void research(false)
      }
      if (text) setQueryFromText(text)
    })
    return step(direction, false)
  }

  function close() {
    scope.value = null
    scopeNumber++
    isReplaceVisible.value = false
  }

  // ── the drawn rows ──
  const { setRanges, rangesIn } = useFindHighlights(hostWindow)
  /** What a row was last drawn from: while its text differs and no new results are in, it was typed in. */
  const drawnFrom = new WeakMap<HTMLElement, { found: FoundPlaces; length: number }>()
  function rangeIn(root: HTMLElement, block: number, range: FindRange, length: number): Range | null {
    const from = domPosition(root, range.start.block < block ? 0 : range.start.offset)
    const to = domPosition(root, range.end.block > block ? length : Math.min(length, range.end.offset))
    if (!from || !to) return null
    const drawn = root.ownerDocument.createRange()
    drawn.setStart(from.node, from.offset)
    drawn.setEnd(to.node, to.offset)
    return drawn
  }
  function draw() {
    const all: Range[] = []
    const current: Range[] = []
    const scoped: Range[] = []
    const now = found.value
    if (options.isActive() && (now.count > 0 || scope.value)) {
      for (const row of options.host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []) {
        const block = rowBlock(row)
        const root = rowTextRoot(row)
        if (!root) continue
        const [from, to] = now.indexesIn(block)
        const inScope = scope.value && scope.value.start.block <= block && block <= scope.value.end.block ? scope.value : null
        if (from >= to && !inScope) continue
        const length = domText(root).length
        const before = drawnFrom.get(root)
        // typed in and not searched again yet: the marks stay on their letters (live ranges)
        if (before && before.found === now && before.length !== length) {
          all.push(...rangesIn(FIND_HIGHLIGHT, root))
          current.push(...rangesIn(FIND_CURRENT_HIGHLIGHT, root))
          scoped.push(...rangesIn(FIND_SCOPE_HIGHLIGHT, root))
          continue
        }
        drawnFrom.set(root, { found: now, length })
        if (inScope?.cells) scoped.push(...cellRanges(root, placesOfCells(domText(root), inScope.cells), inScope.cells.isCell))
        else if (inScope) {
          const range = rangeIn(root, block, inScope, length)
          if (range) scoped.push(range)
        }
        for (let i = from; i < to; i++) {
          const match = now.at(i)!
          const range = rangeIn(root, block, match, length)
          if (range) (currentMatch.value && sameRange(currentMatch.value, match) ? current : all).push(range)
        }
      }
    }
    setRanges(FIND_HIGHLIGHT, all)
    setRanges(FIND_CURRENT_HIGHLIGHT, current)
    setRanges(FIND_SCOPE_HIGHLIGHT, scoped)
  }
  const drawSoon = useDebounceFn(draw, 30, { maxWait: 100 })
  watch([found, currentMatch, scope, () => options.isActive()], () => void drawSoon())
  useMutationObserver(options.host, () => void drawSoon(), { childList: true, subtree: true, characterData: true })

  // ── the side bar's rows ──
  const matches = computed(() => {
    const { rows, counts } = found.value.rowCounts()
    return SearchMatchIndex.fromRowCounts(rows, counts)
  })
  const snippets = new Map<number, string>()
  const snippetsAsked = new Set<number>()
  const snippetVersion = ref(0)
  function askSnippet(block: number) {
    if (snippetsAsked.has(block)) return
    snippetsAsked.add(block)
    const isSameText = textUnchanged()
    textOf(block).then((text) => {
      if (isSameText()) snippets.set(block, linesText(text))
      for (const old of snippets.keys()) {
        if (snippets.size <= SNIPPET_TEXTS) break
        snippets.delete(old)
      }
      snippetVersion.value++
    }).catch((caught: unknown) => console.error('[FastDocView] reading a find result failed', { block, caught }))
      .finally(() => snippetsAsked.delete(block))
  }
  function snippetOf(index: number): ReaderSearchSnippet | null {
    void snippetVersion.value
    const match = found.value.at(index)
    if (!match) return null
    const { block, offset } = match.start
    const text = snippets.get(block)
    if (text === undefined) { askSnippet(block); return null }
    const end = match.end.block === block ? match.end.offset : text.length
    return { before: text.slice(Math.max(0, offset - SNIPPET_CHARS), offset), match: text.slice(offset, end), after: text.slice(end, end + SNIPPET_CHARS) }
  }

  return {
    matchCase, wholeWord, isRegex, preserveCase, replaceText, isReplaceVisible, isReplacing, isSearching, isSlow, error,
    matchCount, isLimited, found: readonly(found), position, currentMatch, scope, resultsQuery, matches, snippetOf, snippetVersion,
    findHistory, replaceHistory, typeQuery, toggle, takeSelection, takeScope, step, goTo, replaceOne, replaceAll, seed, stepToSelectionText, takeStartPosition, dropMove, close, runningReplace, isReplaceSlow,
  }
}

/** getWordAtPosition with the default word pattern: the word holding or touching `offset`, or null. */
export function wordAt(text: string, offset: number): string | null {
  const separators = escapeRegExpCharacters(USUAL_WORD_SEPARATORS).replace(/-/g, '\\-')
  for (const match of text.matchAll(new RegExp(`(-?\\d*\\.\\d\\w*)|([^${separators}\\s]+)`, 'g')))
    if (match.index <= offset && offset <= match.index + match[0].length) return match[0]
  return null
}
