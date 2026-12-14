/**
 * Find / replace in editing mode (notebooks), following VS Code's find model (microsoft/vscode, src/vs/editor/contrib/find/
 * browser/findModel.ts, findDecorations.ts, replaceAllCommand.ts, replacePattern.ts; src/vs/editor/common/model/
 * textModelSearch.ts), with its model in the service:
 *
 * - The search runs in the SERVICE over the windowed document (fastDocViewFind: each paragraph's text as the edit
 *   offsets count it, with match case / whole word / regex), in the in-document search's bounded steps - the page never
 *   holds the document; it gets hit blocks and counts (useFastDocViewSearch's `stepper`).
 * - Only the MOUNTED rows are highlighted, with the CSS Custom Highlight API (no DOM change, as the spelling underlines):
 *   their text is matched here with the same options, the current match in its own highlight.
 * - Replace changes the current match's paragraph only (one service edit, one undo step); the block is searched again and
 *   the next match becomes current. Replace All is ONE service edit over the hit paragraphs' range (one undo step, one
 *   index update - FastDocView DocxParagraphReplaceMatches), then the query is searched again.
 * - The text changing under the search (typing) searches again after a pause, as VS Code's model listener does.
 */
import { USUAL_WORD_SEPARATORS } from './fastDocViewWordOperations'
import { editTrail } from './editTrail'
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useDebounceFn, useMutationObserver } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { domOffset, domPosition, domText } from '@/features/notebooks/notebookDomText'
import { fastDocViewFind, type FastDocViewEditAction, type FastDocViewEditResult, type FastDocViewFindOptions } from '@/webview-host/notebooksApi'
import type { FastDocViewSearchStep } from '@/webview-host/fastDocViewApi'
import { BLOCK_ROW, blockNoteReferences, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import type { FastDocViewMatch, useFastDocViewSearch } from './useFastDocViewSearch'

/** The highlights' names (styled in FastDocViewPage: `::highlight(...)`). */
export const FIND_HIGHLIGHT = 'fast-doc-view-find'
export const FIND_CURRENT_HIGHLIGHT = 'fast-doc-view-find-current'
/** The search runs again this long after the text changed under it (findModel.ts: _updateDecorationsScheduler, 100 ms). */
const REFRESH_AFTER_EDIT_MS = 100

interface SharedHighlight { add(range: Range): unknown; delete(range: Range): boolean }

/** VS Code's default editor.wordSeparators (wordHelper.ts USUAL_WORD_SEPARATORS) and its whitespace: what ends a word. */
const WORD_SEPARATORS = USUAL_WORD_SEPARATORS + ' \t\r\n'
const isSeparator = (char: string | undefined) => char !== undefined && WORD_SEPARATORS.includes(char)

/** VS Code's whole-word test (textModelSearch.ts isValidMatch), as the service's DocxParagraphFind.IsWholeWord. */
export function isWholeWordMatch(text: string, start: number, length: number): boolean {
  const end = start + length
  const left = start === 0 || isSeparator(text[start - 1]) || (length > 0 && isSeparator(text[start]))
  const right = end === text.length || isSeparator(text[end]) || (length > 0 && isSeparator(text[end - 1]))
  return left && right
}

/**
 * The page's pattern for `options` (the mounted rows' highlights), as the service builds its own (DocxParagraphFind.Pattern);
 * null when the browser cannot read it (a .NET-only regex construct: the count and replace still work, unhighlighted).
 */
export function findPattern(options: FastDocViewFindOptions): RegExp | null {
  if (!options.query) return null
  // textModelSearch.ts SearchParams.parseSearchRequest: the escaped text or the regex, unicode; whole word filters the matches
  const pattern = options.isRegex ? options.query : options.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  try {
    return new RegExp(pattern, options.matchCase ? 'gu' : 'giu')
  } catch {
    return null
  }
}

/**
 * The matches of `pattern` in `text`, as [start, end) offsets: VS Code's Searcher.next (textModelSearch.ts) - empty
 * matches count (stepped past), a match that is not a whole word is passed over, the line's end stops it. A match that
 * runs across a note mark (`marks`: [start, end) text spans; a numbered mark has no length, a custom mark is its own text)
 * is passed over too, as the service's find does (DocxParagraphFind.MarkPlaces / SpansMark: Word counts a reference mark as
 * one character, so a match never runs across a numbered one nor takes part of a custom one).
 */
/** [start, end) runs across a mark: a numbered one strictly inside, or part of a custom one (DocxParagraphFind.SpansMark). */
function spansMark(marks: readonly (readonly [number, number])[], start: number, end: number): boolean {
  return marks.some(([from, to]) => from === to ? from > start && from < end : start < to && end > from && !(start <= from && end >= to))
}

export function matchesIn(pattern: RegExp, text: string, wholeWord: boolean, marks: readonly (readonly [number, number])[] = []): [number, number][] {
  const found: [number, number][] = []
  pattern.lastIndex = 0
  let previousStart = -1
  let previousLength = 0
  for (;;) {
    if (previousStart + previousLength === text.length) break
    const match = pattern.exec(text)
    if (!match) break
    const start = match.index
    const length = match[0].length
    if (start === previousStart && length === previousLength) {
      if (length > 0) break
      pattern.lastIndex += (text.codePointAt(pattern.lastIndex) ?? 0) > 0xffff ? 2 : 1
      continue
    }
    previousStart = start
    previousLength = length
    if ((!wholeWord || isWholeWordMatch(text, start, length)) && !spansMark(marks, start, start + length)) found.push([start, start + length])
  }
  return found
}

export function useFastDocViewFindReplace(options: {
  search: ReturnType<typeof useFastDocViewSearch>
  documentId: () => string | null | undefined
  /** The editing host (the continuous view's scroller, or the Pages view's). */
  host: Ref<HTMLElement | null>
  editor: { replaceMatches: (action: Extract<FastDocViewEditAction, { action: 'replaceMatches' }>) => Promise<FastDocViewEditResult> }
  /** The text search is on screen (the bar on the text, or the side bar's search tab): highlights only then. */
  shown: () => boolean
  /** Told whenever blocks change; returns the unsubscribe (useFastDocViewDocument's onBlocksChanged). */
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number) => void) => () => void
  /** The editing session's find (queued with its edits and saves); absent: the service is called on `documentId`. */
  find?: (options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number) => Promise<FastDocViewSearchStep>
  /** The drawn row of a block in the view being edited (the Pages view's chosen copy of a page-cut block); null: not drawn. */
  blockRow?: (block: number) => HTMLElement | null
  /**
   * The block as the file has it after the edits queued before (its HTML, and its text as edit offsets count it), for a
   * landing whose row is not drawn here; absent: such a landing goes to the block start.
   */
  fileBlock?: (block: number) => Promise<{ html: string; text?: string } | null>
  /** Brings a match into view (the bar's own landing). */
  land: (match: FastDocViewMatch) => Promise<unknown> | void
}) {
  const { search } = options
  const hostWindow = useHostWindow()
  const matchCase = ref(false)
  const wholeWord = ref(false)
  const isRegex = ref(false)
  const replaceVisible = ref(false)
  const replaceText = ref('')
  /** The service refused the regex (it does not parse): the bar says so. */
  const invalidPattern = ref(false)
  const isReplacing = ref(false)

  const findOptions = (text: string): FastDocViewFindOptions =>
    ({ query: text, matchCase: matchCase.value, wholeWord: wholeWord.value, isRegex: isRegex.value })

  /** The search's step source (useFastDocViewSearch's `stepper`): the service's find over the paragraphs. */
  async function stepper(documentId: string, text: string, fromBlock: number, maxBlocks: number): Promise<FastDocViewSearchStep> {
    try {
      const step = options.find ? await options.find(findOptions(text), fromBlock, maxBlocks)
        : await fastDocViewFind(documentId, findOptions(text), fromBlock, maxBlocks)
      invalidPattern.value = false
      return step
    } catch (error) {
      if (!isRegex.value) throw error
      // an invalid .NET regex (or another failure in regex mode, logged in full): nothing found, the bar says it
      console.error('[FastDocView] find failed (regex mode)', { query: text, error })
      invalidPattern.value = true
      return { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }
    }
  }

  // an option changed: the query searched again with it (VS Code)
  watch([matchCase, wholeWord, isRegex], () => {
    invalidPattern.value = false
    if (search.query.value.trim()) void search.refresh()
  })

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

  const pattern = computed(() => {
    const query = search.resultsQuery.value
    return query.trim() ? findPattern(findOptions(query)) : null
  })

  function draw() {
    const all: Range[] = []
    const current: Range[] = []
    const regex = options.shown() ? pattern.value : null
    const found = search.matches.value
    const currentMatch = regex && found.total > 0 ? search.currentMatchAsBlock() : undefined
    if (regex && found.total > 0) {
      for (const row of options.host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []) {
        const block = rowBlock(row)
        if (!found.has(block)) continue
        const root = rowTextRoot(row)
        if (!root) continue
        const inRow = matchesInRoot(regex, row, root)
        // the current match is marked only where the browser counts the block's matches as the service did (a .NET-only
        // regex construct, \w / \d read otherwise): never a wrong match shown as the one Replace changes
        const countsAgree = inRow.length === found.firstAtOrAfter(block + 1) - found.firstAtOrAfter(block)
        inRow.forEach(([start, end], occurrence) => {
          const from = domPosition(root, start)
          const to = domPosition(root, end)
          if (!from || !to) return
          const range = root.ownerDocument.createRange()
          range.setStart(from.node, from.offset)
          range.setEnd(to.node, to.offset)
          if (countsAgree && currentMatch && currentMatch.block === block && currentMatch.occurrence === occurrence) current.push(range)
          else all.push(range)
        })
      }
    }
    setRanges(FIND_HIGHLIGHT, all)
    setRanges(FIND_CURRENT_HIGHLIGHT, current)
  }
  const drawSoon = useDebounceFn(draw, 50)
  watch([() => search.matches.value, () => search.currentMatch.value, pattern, () => options.shown()], () => drawSoon())
  // rows mounting / unmounting, a paragraph drawn again
  useMutationObserver(options.host, () => drawSoon(), { childList: true, subtree: true, characterData: true })
  onScopeDispose(() => {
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
   * A match's places ([start, end), text offsets) for the caret to land on - always some place in its block. The drawn
   * row's text is read first (counted as the highlights count it); when the row is not drawn or the browser counts the
   * block's matches otherwise than the service did, the file's own paragraph text (the service) is matched instead, and
   * the mismatch goes to the edit trail; nothing matched there either: the block's start.
   */
  async function matchPlaces(match: FastDocViewMatch): Promise<[{ block: number; offset: number }, { block: number; offset: number }]> {
    const at = (range: [number, number]) => [{ block: match.block, offset: range[0] }, { block: match.block, offset: range[1] }] as [{ block: number; offset: number }, { block: number; offset: number }]
    const regex = pattern.value
    if (!regex) return at([0, 0])
    const found = search.matches.value
    const expected = found.firstAtOrAfter(match.block + 1) - found.firstAtOrAfter(match.block)
    let drawnCount: number | null = null
    const rows = options.blockRow ? [options.blockRow(match.block)].filter((row): row is HTMLElement => !!row)
      : [...options.host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []]
    for (const row of rows) {
      if (rowBlock(row) !== match.block) continue
      const root = rowTextRoot(row)
      if (!root) break
      const inRow = matchesInRoot(regex, row, root)
      drawnCount = inRow.length
      const range = inRow.length === expected ? inRow[match.occurrence] : undefined
      if (range) return at(range)
      break
    }
    // not drawn here (or drawn otherwise than the service counted): the block as the file has it after the queued edits,
    // drawn off-screen from its own HTML and counted exactly as the drawn row is (its text, its note references)
    fallbackLandings++
    editTrail('find landing from the file', () => ({ match, expected, drawnCount }))
    const fileRange = await fileMatch(regex, match).catch((error: unknown) => {
      console.error('[FastDocView] reading a find match from the file failed', { match, error })
      return null
    })
    if (fileRange) return at(fileRange)
    console.error('[FastDocView] a find match was not found in its block: the caret goes to the block start', { match, expected, drawnCount })
    return at([0, 0])
  }

  /** The matches of a drawn copy of a block, as the highlights count them: its text, never across a note reference. */
  function matchesInRoot(regex: RegExp, row: HTMLElement, root: HTMLElement): [number, number][] {
    const marks = blockNoteReferences(row).map((mark): [number, number] => {
      // a custom mark spans its run's text, from the run's start (data-note-mark-before: text before the reference)
      const at = domOffset(root, mark, 0) - (Number(mark.dataset.noteMarkBefore) || 0)
      return [at, at + (Number(mark.dataset.noteMarkLength) || 0)]
    })
    return matchesIn(regex, domText(root), wholeWord.value, marks)
  }

  /**
   * The match in the block's file HTML (after the edits queued before: the session's settled), parsed off-screen and
   * counted by matchesInRoot; its text checked against the session's own paragraph text (edit offsets).
   */
  async function fileMatch(regex: RegExp, match: FastDocViewMatch): Promise<[number, number] | null> {
    const file = options.fileBlock
    if (!file) return null
    const block = await file(match.block)
    if (!block) return null
    // an inert document (DOMParser): never the live page, so no picture loads and no on* handler runs. A tab is the text's own
    // '\t' here and the drawn row's .tab-space span ('\t' too, notebookDomText lockedText), so both count the same offsets.
    const parsed = new hostWindow.DOMParser().parseFromString(`<!DOCTYPE html><body><div>${block.html}</div>`, 'text/html')
    const row = parsed.body.firstElementChild as HTMLElement
    const root = rowTextRoot(row) ?? row
    if (block.text !== undefined && domText(root) !== block.text) {
      editTrail('find landing: the file HTML counts otherwise than the edit offsets', () => ({ match, html: domText(root), text: block.text }))
      return null
    }
    return matchesInRoot(regex, row, root)[match.occurrence] ?? null
  }

  /** How many landings needed the file (the live test asserts none when the row is drawn). */
  let fallbackLandings = 0

  /** The match the bar last brought into view (a step, a side bar row, a replace): VS Code's "selection sits on a find match". */
  let shownMatch: FastDocViewMatch | null = null
  function noteShown(match: FastDocViewMatch | null | undefined) { shownMatch = match ?? null }

  /**
   * Replace (findModel.ts replace()): when the match shown is the current one it is replaced and the next becomes current
   * and is shown; otherwise the current match is only shown (the next press replaces it).
   */
  async function replaceOne(): Promise<void> {
    if (isReplacing.value || !search.resultsQuery.value.trim() || invalidPattern.value) return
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
      const countIn = (block: number) => search.matches.value.firstAtOrAfter(block + 1) - search.matches.value.firstAtOrAfter(block)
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
    if (isReplacing.value || !search.resultsQuery.value.trim() || invalidPattern.value) return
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
      showToast(t('fastDocView.findReplace.replacedAll', { count: result.replaced ?? 0 }))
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

  return { matchCase, wholeWord, isRegex, replaceVisible, replaceText, invalidPattern, isReplacing, stepper, replaceOne, replaceAll, noteShown, matchPlaces, fallbackLandings: () => fallbackLandings }
}
