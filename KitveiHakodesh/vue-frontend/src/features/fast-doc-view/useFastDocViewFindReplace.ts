/**
 * Find / replace in editing mode (notebooks), following VS Code's find model (microsoft/vscode, src/vs/editor/contrib/find/
 * browser/findModel.ts, findDecorations.ts, replaceAllCommand.ts, replacePattern.ts; src/vs/editor/common/model/
 * textModelSearch.ts), with its model in the service:
 *
 * - The search runs in the SERVICE over the windowed document (fastDocViewFind: each paragraph's text as the edit
 *   offsets count it, matched as the reader's search matches: one plain word a substring, several words
 *   or operator signs the library query language), in the in-document search's bounded steps - the page never
 *   holds the document; it gets hit blocks and counts (useFastDocViewSearch's `stepper`).
 * - Only the MOUNTED rows are highlighted, with the CSS Custom Highlight API (no DOM change, as the spelling underlines):
 *   the service tells where their matches are (fastDocViewFindPlaces: the matches it counted, nothing is matched here), the
 *   current match in its own highlight.
 * - Which matches a replace takes is the service's rule (FtsTextQuery.MatchSpans): words standing together in the typed order.
 * - Replace changes the current match's paragraph only (one service edit, one undo step); the block is searched again and
 *   the next match becomes current. Replace All is ONE service edit over the hit paragraphs' range (one undo step, one
 *   index update - FastDocView DocxParagraphReplaceFound), then the query is searched again.
 * - The text changing under the search (typing) searches again after a pause, as VS Code's model listener does.
 */
import { editTrail } from './editTrail'
import { onScopeDispose, ref, watch, type Ref } from 'vue'
import { useDebounceFn, useMutationObserver } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { domPosition, domText } from '@/features/notebooks/notebookDomText'
import { fastDocViewFind, fastDocViewFindPlaces, type FastDocViewEditAction, type FastDocViewEditResult, type FastDocViewFindOptions, type FastDocViewFoundPlaces } from '@/webview-host/notebooksApi'
import type { FastDocViewSearchLanguage, FastDocViewSearchStep } from '@/webview-host/fastDocViewApi'
import { BLOCK_ROW, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import type { FastDocViewMatch, useFastDocViewSearch } from './useFastDocViewSearch'

/** The highlights' names (styled in FastDocViewPage: `::highlight(...)`). */
export const FIND_HIGHLIGHT = 'fast-doc-view-find'
export const FIND_CURRENT_HIGHLIGHT = 'fast-doc-view-find-current'
/** The search runs again this long after the text changed under it (findModel.ts: _updateDecorationsScheduler, 100 ms). */
const REFRESH_AFTER_EDIT_MS = 100

interface SharedHighlight { add(range: Range): unknown; delete(range: Range): boolean }

export function useFastDocViewFindReplace(options: {
  search: ReturnType<typeof useFastDocViewSearch>
  documentId: () => string | null | undefined
  /** The editing host (the continuous view's scroller, or the Pages view's). */
  host: Ref<HTMLElement | null>
  editor: { sendPendingTyping: () => void; replaceMatches: (action: Extract<FastDocViewEditAction, { action: 'replaceMatches' }>) => Promise<FastDocViewEditResult> }
  /** The text search is on screen (the bar on the text, or the side bar's search tab): highlights only then. */
  shown: () => boolean
  /** Told whenever blocks change; returns the unsubscribe (useFastDocViewDocument's onBlocksChanged). */
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number) => void) => () => void
  /** The editing session's find (queued with its edits and saves); absent: the service is called on `documentId`. */
  find?: (options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number) => Promise<FastDocViewSearchStep>
  /** The drawn row of a block in the view being edited (the Pages view's chosen copy of a page-cut block); null: not drawn. */
  blockRow?: (block: number) => HTMLElement | null
  /** The editing session's places of the matches in the blocks shown (queued as `find`); absent: the service is called on `documentId`. */
  findPlaces?: (options: FastDocViewFindOptions, blocks: readonly number[]) => Promise<FastDocViewFoundPlaces[]>
  /** The query language's word distance / order for this query text (a folder search's hit opened with its query), or null. */
  language?: (text: string) => FastDocViewSearchLanguage | null
  /** Brings a match into view (the bar's own landing). */
  land: (match: FastDocViewMatch) => Promise<unknown> | void
}) {
  const { search } = options
  const hostWindow = useHostWindow()
  const replaceVisible = ref(false)
  const replaceText = ref('')
  const isReplacing = ref(false)

  const findOptions = (text: string): FastDocViewFindOptions => {
    const language = options.language?.(text)
    return language ? { query: text, maxWordDistance: language.maxWordDistance, requireOrdered: language.requireOrdered } : { query: text }
  }

  /** The search's step source (useFastDocViewSearch's `stepper`): the service's find over the paragraphs. */
  const stepper = (documentId: string, text: string, fromBlock: number, maxBlocks: number): Promise<FastDocViewSearchStep> =>
    options.find ? options.find(findOptions(text), fromBlock, maxBlocks) : fastDocViewFind(documentId, findOptions(text), fromBlock, maxBlocks)

  /** Where the results' matches are in `blocks`, as the edits before it left them. */
  async function placesOf(blocks: readonly number[]): Promise<FastDocViewFoundPlaces[]> {
    const documentId = options.documentId()
    const query = findOptions(search.resultsQuery.value)
    if (options.findPlaces) return options.findPlaces(query, blocks)
    return documentId ? fastDocViewFindPlaces(documentId, query, blocks) : []
  }
  /** How many matches the search counted in `block`. */
  const countIn = (block: number) => search.matches.value.firstAtOrAfter(block + 1) - search.matches.value.firstAtOrAfter(block)

  // ── highlights of the mounted rows ──
  const highlights = new Map<string, SharedHighlight>()
  let ownRanges = new Map<string, Range[]>()
  function highlightNamed(name: string): SharedHighlight | null {
    const known = highlights.get(name)
    if (known) return known
    const registry = (hostWindow as unknown as { CSS?: { highlights?: Map<string, SharedHighlight> } }).CSS?.highlights
    const HighlightClass = (hostWindow as unknown as { Highlight?: new () => SharedHighlight }).Highlight
    if (!registry || !HighlightClass) return null
    const highlight = registry.get(name) ?? new HighlightClass()
    registry.set(name, highlight)
    highlights.set(name, highlight)
    return highlight
  }
  function setRanges(name: string, ranges: Range[]) {
    const highlight = highlightNamed(name)
    if (!highlight) return
    for (const range of ownRanges.get(name) ?? []) highlight.delete(range)
    for (const range of ranges) highlight.add(range)
    ownRanges.set(name, ranges)
  }

  /** Counts up with each drawing asked for: an older answer of the service is dropped. */
  let drawing = 0
  /** Highlights the matches in the drawn rows: the rows' blocks are asked of the service, at most the rows on screen and around. */
  async function draw() {
    const mine = ++drawing
    const found = search.matches.value
    const rows = options.shown() && found.total > 0 && search.resultsQuery.value.trim()
      ? [...options.host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []].filter((row) => found.has(rowBlock(row))) : []
    if (rows.length === 0) {
      setRanges(FIND_HIGHLIGHT, [])
      setRanges(FIND_CURRENT_HIGHLIGHT, [])
      return
    }
    const places = await placesOf([...new Set(rows.map(rowBlock))])
    if (mine !== drawing) return
    const byBlock = new Map(places.map((place) => [place.block, place]))
    const before = (name: string, root: HTMLElement) => (ownRanges.get(name) ?? []).filter((range) => root.contains(range.startContainer))
    const all: Range[] = []
    const current: Range[] = []
    const currentMatch = search.currentMatchAsBlock()
    for (const row of rows) {
      const root = rowTextRoot(row)
      const place = byBlock.get(rowBlock(row))
      if (!root || !place || !row.isConnected) continue
      // the row shows typing not sent yet (the places are in the text without it): its highlights stay until the edit is in
      if (domText(root) !== place.text) {
        all.push(...before(FIND_HIGHLIGHT, root))
        current.push(...before(FIND_CURRENT_HIGHLIGHT, root))
        continue
      }
      for (let i = 0; i < place.startsAndLengths.length; i += 2) {
        const start = place.startsAndLengths[i]!
        const from = domPosition(root, start)
        const to = domPosition(root, start + place.startsAndLengths[i + 1]!)
        if (!from || !to) continue
        const range = root.ownerDocument.createRange()
        range.setStart(from.node, from.offset)
        range.setEnd(to.node, to.offset)
        if (currentMatch && currentMatch.block === place.block && currentMatch.occurrence === i / 2) current.push(range)
        else all.push(range)
      }
    }
    setRanges(FIND_HIGHLIGHT, all)
    setRanges(FIND_CURRENT_HIGHLIGHT, current)
  }
  const drawNow = () => { draw().catch((error: unknown) => console.error('[FastDocView] drawing the find matches failed', error)) }
  const drawSoon = useDebounceFn(drawNow, 50)
  watch([() => search.matches.value, () => search.currentMatch.value, () => options.shown()], () => drawSoon())
  // rows mounting / unmounting, a paragraph drawn again
  useMutationObserver(options.host, () => drawSoon(), { childList: true, subtree: true, characterData: true })
  onScopeDispose(() => {
    drawing++
    for (const name of [...ownRanges.keys()]) setRanges(name, [])
    ownRanges = new Map()
  })

  // ── the text changed under the search: searched again after a pause (never during this composable's own replace) ──
  let isStale = false
  /** Block ranges this composable's own replaces changed: their block changes come later (fetched again), never a refresh. */
  const ownChanges: [number, number][] = []
  const refreshSoon = useDebounceFn(() => {
    if (!isStale || isReplacing.value) return
    isStale = false
    if (search.query.value.trim() && options.shown()) void search.refresh()
  }, REFRESH_AFTER_EDIT_MS)
  onScopeDispose(options.onBlocksChanged((first, oldLast, newLast) => {
    const own = ownChanges.findIndex(([from, to]) => oldLast === newLast && first >= from && oldLast <= to)
    if (own >= 0) { ownChanges.splice(own, 1); return }
    if (isReplacing.value || !search.resultsQuery.value.trim()) return
    shownMatch = null        // the text changed: the shown match may have moved (findModel.ts: setStartPosition, research)
    isStale = true
    void refreshSoon()
  }))

  function forget(own: [number, number]) {
    const at = ownChanges.indexOf(own)
    if (at >= 0) ownChanges.splice(at, 1)
  }

  /** The search finished (Replace All needs every hit block). */
  function searchDone(): Promise<void> {
    if (!search.isSearching.value) return Promise.resolve()
    return new Promise((resolve) => {
      const stop = watch(() => search.isSearching.value, (searching) => { if (!searching) { stop(); resolve() } })
    })
  }

  function replaceAction(block: number, endBlock: number, occurrence: number): Extract<FastDocViewEditAction, { action: 'replaceMatches' }> {
    return { action: 'replaceMatches', block, endBlock, occurrence, text: replaceText.value, ...findOptions(search.resultsQuery.value) }
  }

  function reportFailure(what: string, error: unknown) {
    console.error(`[FastDocView] ${what} failed`, error)
    showToast(t('fastDocView.findReplace.failed'), { variant: 'error', duration: 6000 })
  }

  /**
   * A match's places ([start, end), text offsets) for the caret to land on - always some place in its block. The service's
   * copy as it is now is asked first, and taken when it has the text the row shows (a landing never waits for edits still
   * queued elsewhere); else the copy after those edits; no such match there either: the block's start.
   */
  async function matchPlaces(match: FastDocViewMatch): Promise<[{ block: number; offset: number }, { block: number; offset: number }]> {
    const row = options.blockRow?.(match.block)
    const root = row && rowTextRoot(row)
    const documentId = options.documentId()
    const expected = countIn(match.block)
    let place: FastDocViewFoundPlaces | undefined
    if (root && documentId) {
      const now = await fastDocViewFindPlaces(documentId, findOptions(search.resultsQuery.value), [match.block])
        .catch((error: unknown) => { editTrail('find landing: the copy is not open now', () => ({ match, error: String(error) })); return [] })
      if (now[0]?.text === domText(root) && now[0].startsAndLengths.length === expected * 2) place = now[0]
    }
    if (!place) options.editor.sendPendingTyping()       // the row shows keys not sent yet: the places are read after them
    place ??= (await placesOf([match.block]).catch((error: unknown) => {
      console.error('[FastDocView] reading a find match failed', { match, error })
      return []
    }))[0]
    const start = place?.startsAndLengths[match.occurrence * 2]
    const length = place?.startsAndLengths[match.occurrence * 2 + 1]
    if (start !== undefined && length !== undefined) return [{ block: match.block, offset: start }, { block: match.block, offset: start + length }]
    console.error('[FastDocView] a find match was not found in its block: the caret goes to the block start', { match, expected, place })
    return [{ block: match.block, offset: 0 }, { block: match.block, offset: 0 }]
  }

  /** The match the bar last brought into view (a step, a side bar row, a replace): VS Code's "selection sits on a find match". */
  let shownMatch: FastDocViewMatch | null = null
  function noteShown(match: FastDocViewMatch | null | undefined) { shownMatch = match ?? null }

  /**
   * Replace (findModel.ts replace()): when the match shown is the current one it is replaced and the next becomes current
   * and is shown; otherwise the current match is only shown (the next press replaces it).
   */
  async function replaceOne(): Promise<void> {
    if (isReplacing.value || !search.resultsQuery.value.trim()) return
    if (isStale) { isStale = false; await search.refresh() }
    const match = search.currentMatchAsBlock()
    if (!match) return
    if (!shownMatch || shownMatch.block !== match.block || shownMatch.occurrence !== match.occurrence) {
      const selected = search.select(search.currentMatch.value)
      noteShown(selected)
      if (selected) await options.land(selected)
      return
    }
    isReplacing.value = true
    try {
      const index = search.currentMatch.value
      const before = countIn(match.block)
      const own: [number, number] = [match.block, match.block]
      ownChanges.push(own)
      const result = await options.editor.replaceMatches(replaceAction(match.block, match.block, match.occurrence))
        .catch((error: unknown) => { forget(own); throw error })
      if (!result.replaced) forget(own)       // nothing changed: no block change will come
      await search.recount([match.block])
      forget(own)       // the recount reflects the change: a later block change there is the user's
      // the replaced text (with its neighbours) matches again ("a" -> "aa"): go on past it, never replace it again
      if ((result.replaced ?? 0) > 0 && countIn(match.block) > before - (result.replaced ?? 0)) search.select((index + 1) % search.matches.value.total)
      // words found apart: not replaced (told), the next match is gone on to
      if (!result.replaced && countIn(match.block) > 0) {
        showToast(t('fastDocView.findReplace.notTogether'))
        search.select((index + 1) % search.matches.value.total)
      }
      // the match now current (the next one) is shown; later steps go on from it
      const next = search.select(search.currentMatch.value)
      noteShown(next)
      if (next) await options.land(next)
    } catch (error) {
      reportFailure('replace', error)
    } finally {
      isReplacing.value = false
      drawSoon()
    }
  }

  /** Replace All: one service edit over the hit paragraphs (one undo step), then the query searched again. */
  async function replaceAll(): Promise<void> {
    if (isReplacing.value || !search.resultsQuery.value.trim()) return
    isReplacing.value = true
    try {
      if (isStale) { isStale = false; await search.refresh() }
      await searchDone()
      const rows = search.matches.value.rows
      if (rows.length === 0) return
      // rows ascend: the range from the first hit paragraph to the last
      const own: [number, number] = [rows[0]!, rows[rows.length - 1]!]
      ownChanges.push(own)
      const result = await options.editor.replaceMatches(replaceAction(own[0], own[1], -1))
        .catch((error: unknown) => { forget(own); throw error })
      if (!result.replaced) forget(own)
      showToast(result.replaced ? t('fastDocView.findReplace.replacedAll', { count: result.replaced }) : t('fastDocView.findReplace.notTogether'))
      await search.refresh()
      forget(own)       // the new search reflects the change
      noteShown(null)   // the next Replace shows the current match first
    } catch (error) {
      reportFailure('replace all', error)
    } finally {
      isReplacing.value = false
      drawSoon()
    }
  }

  return { replaceVisible, replaceText, isReplacing, stepper, replaceOne, replaceAll, noteShown, matchPlaces }
}
