import { selectedTextWithoutSeifLabels } from './lines/seifLabel'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * Search panel state and navigation for the book view.
 *
 * Orchestrates content search and commentary search behind a unified interface.
 * Owns: panel open/close, mode switching, query forwarding, match navigation,
 * and scrolling the active match into view.
 */
import { ref, computed, nextTick, watch } from 'vue'
import { removeDiacriticsForSearch } from '@/utils/hebrewTextProcessing'
import { COMMENTARY_SLOTS, searchModeForSlot, slotForSearchMode } from './bookViewTypes'
import type { CommentarySlot, SearchMode } from './bookViewTypes'

type ContentSearch = {
  query: import('vue').Ref<string>
  matchCount: import('vue').Ref<number>
  currentMatchIdx: import('vue').Ref<number>
  currentMatchLineIndex: import('vue').Ref<number>
  currentMatchOccurrence: import('vue').Ref<number>
  gotoNearestMatch?: (direction: 'forward' | 'backward') => void
  next: () => void
  prev: () => void
  clear: () => void
}

type CommentarySearch = {
  query: import('vue').Ref<string>
  matchCount: import('vue').Ref<number>
  currentMatchIdx: import('vue').Ref<number>
  currentMatchFlatIndex: import('vue').Ref<number>
  currentMatchOccurrence: import('vue').Ref<number>
  /** Which text is searched (usePanelSearch). */
  searchedText: import('vue').Ref<number | null | undefined>
  gotoNearestMatch?: (direction: 'forward' | 'backward') => void
  next: () => void
  prev: () => void
  clear: () => void
}

type LinesContentInstance = {
  scrollToLine: (
    lineIndex: number,
    options?: { occurrence?: number; direction?: 'forward' | 'backward' },
  ) => void
  focusScroller: () => void
}

type CommentaryViewInstance = {
  scrollToFlatIndex: (index: number, occurrence?: number) => void
}

export function useBookViewSearchPanel(
  contentSearch: ContentSearch,
  /** One search per commentary panel: each scans only the rows its panel renders. */
  commentarySearches: Record<CommentarySlot, CommentarySearch>,
  linesContentRef: () => LinesContentInstance | null,
  commentaryViewRefs: Record<CommentarySlot, () => CommentaryViewInstance | null>,
  searchBarRef: () => { focus: (opts?: { selectAll?: boolean }) => void } | null,
  clearFullTextSearchHighlights: () => void,
  /**
   * Counter bumped whenever the READER scrolls the book text (never when the app
   * jumps it). Watched below to re-anchor the next Enter/Shift+Enter to wherever
   * they scrolled to.
   */
  userScrollTick: import('vue').Ref<number>,
  /** A panel with a find bar of its own (it is in its own window): this bar leaves its search alone. */
  hasOwnFindBar: (slot: CommentarySlot) => boolean = () => false,
  /** The reader changed the search text (typed, emptied, filled from a selection) or moved the search to another panel. */
  onReaderChange: () => void = () => {},
  /** Changes when the search options do: the next step starts from the reader's place, as after a new query. */
  optionsVersion: () => number = () => 0,
) {
  const hostWindow = useHostWindow()
  const searchVisible = ref(false)
  const searchMode = ref<SearchMode>('content')

  // Tracks whether the user has pressed next/prev at least once since the
  // panel opened or the mode changed. On the first press we jump to the
  // nearest match rather than advancing past it.
  const searchNavigationState: Record<SearchMode, boolean> = {
    content: false,
    ...(Object.fromEntries(
      COMMENTARY_SLOTS.map((slot) => [searchModeForSlot(slot), false]),
    ) as Record<Exclude<SearchMode, 'content'>, boolean>),
  }

  function searchForMode(mode: SearchMode): ContentSearch | CommentarySearch {
    const slot = slotForSearchMode(mode)
    return slot ? commentarySearches[slot] : contentSearch
  }

  // A reader scroll re-arms the re-anchor for the BOOK TEXT search. The next
  // Enter/Shift+Enter then jumps to the match nearest where they scrolled to,
  // instead of resuming from the match they left behind — which, after scrolling
  // a long way, would send them back across the whole book.
  //
  // Only 'content' is re-armed: this tick tracks the book text scroller, and each
  // commentary panel keeps its own place. Their re-anchor already reads a live
  // cursor (topVisibleFlatIndex), so a commentary scroll needs no signal here.
  watch(userScrollTick, () => {
    searchNavigationState.content = false
  })

  // A panel that shows another text (its single mode, another commentary) is searched afresh.
  for (const slot of COMMENTARY_SLOTS)
    watch(commentarySearches[slot].searchedText, () => { searchNavigationState[searchModeForSlot(slot)] = false })

  watch(optionsVersion, () => {
    for (const mode of Object.keys(searchNavigationState) as SearchMode[]) searchNavigationState[mode] = false
  })

  const activeSearch = computed(() => searchForMode(searchMode.value))
  const activeMatchCount = computed(() => activeSearch.value.matchCount.value)
  const activeMatchIdx = computed(() => activeSearch.value.currentMatchIdx.value)

  function scrollContentMatch(direction: 'forward' | 'backward') {
    const slot = slotForSearchMode(searchMode.value)
    if (!slot) {
      if (contentSearch.currentMatchLineIndex.value === -1) return
      // Same jump the TOC makes, refined to the matching occurrence within the
      // line, and landed at the edge this step is travelling toward.
      linesContentRef()?.scrollToLine(contentSearch.currentMatchLineIndex.value, {
        occurrence: contentSearch.currentMatchOccurrence.value,
        direction,
      })
      return
    }
    const search = commentarySearches[slot]
    if (search.currentMatchFlatIndex.value === -1) return
    commentaryViewRefs[slot]()?.scrollToFlatIndex(
      search.currentMatchFlatIndex.value,
      search.currentMatchOccurrence.value,
    )
  }

  // Element the current selection (or caret) is anchored in, if any.
  function selectionAnchorElement(): Element | null {
    const node = hostWindow.getSelection()?.anchorNode
    if (!node) return null
    return node instanceof Element ? node : node.parentElement
  }

  /**
   * Which commentary panel the selection/caret is inside, or null for the book text.
   * Every panel's view (CommentaryView, SingleCommentaryView) looks alike here, so the slot comes from the data attribute
   * each one stamps on its root rather than from the shared `.commentary-view` class.
   */
  function selectionCommentarySlot(): CommentarySlot | null {
    const host = selectionAnchorElement()?.closest('[data-commentary-slot]')
    const slot = host?.getAttribute('data-commentary-slot')
    return COMMENTARY_SLOTS.includes(slot as CommentarySlot) ? (slot as CommentarySlot) : null
  }

  // Text currently selected in the lines or commentary view, normalized for
  // use as a search query: diacritics removed, non-word characters collapsed
  // to single spaces — except `-`, `"`, and `״` between word characters
  // (hyphenated words, acronyms like רמב"ם), which are kept.
  function selectionPrefill(): string {
    const sel = hostWindow.getSelection()
    if (!sel || sel.isCollapsed) return ''
    if (!selectionAnchorElement()?.closest('.lines-content, .commentary-view')) return ''
    return removeDiacriticsForSearch(selectedTextWithoutSeifLabels(sel))
      .replace(/[^\p{L}\p{N}\s"״-]+/gu, ' ')
      .replace(/(?<![\p{L}\p{N}])["״-]+|["״-]+(?![\p{L}\p{N}])/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  function prefillFromSelection(target: ContentSearch | CommentarySearch) {
    const prefill = selectionPrefill()
    if (!prefill) return
    clearFullTextSearchHighlights()
    if (prefill !== target.query.value.trim()) onReaderChange()
    target.query.value = prefill
  }

  // The bar was shown by a result opened from the side panel, which kept the focus: the first Ctrl+F goes into it.
  let isShownWithoutFocus = false
  function setShownWithoutFocus(value: boolean) {
    isShownWithoutFocus = value
  }
  watch(searchVisible, (visible) => { if (!visible) isShownWithoutFocus = false }, { flush: 'sync' })

  /** Closes the bar; a search of the book text gives the keys back to the text. */
  function closeSearch() {
    const wasContent = searchMode.value === 'content'
    searchVisible.value = false
    if (wasContent) nextTick(() => linesContentRef()?.focusScroller())
  }

  function openContentSearch() {
    if (searchVisible.value && searchMode.value === 'content' && !isShownWithoutFocus) {
      closeSearch()
      return
    }
    isShownWithoutFocus = false
    searchVisible.value = true
    searchMode.value = 'content'
    searchNavigationState.content = false
    prefillFromSelection(contentSearch)
    nextTick(() => searchBarRef()?.focus())
  }

  /**
   * Ctrl+F inside a commentary panel searches THAT panel — pressing it again in the
   * same panel closes the bar, pressing it in the other panel re-targets the bar.
   */
  function openCommentarySearch(slot: CommentarySlot) {
    const mode = searchModeForSlot(slot)
    if (searchVisible.value && searchMode.value === mode) {
      searchVisible.value = false
      return
    }
    searchVisible.value = true
    searchMode.value = mode
    searchNavigationState[mode] = false
    prefillFromSelection(commentarySearches[slot])
    nextTick(() => searchBarRef()?.focus())
  }

  // Toolbar toggle: close if open in any mode; otherwise open in the mode matching
  // where the selection/caret sits — the commentary panel it is inside, or the book
  // text everywhere else.
  function toggleSearch() {
    if (searchVisible.value) {
      searchVisible.value = false
      return
    }
    const slot = selectionCommentarySlot()
    if (slot) openCommentarySearch(slot)
    else openContentSearch()
  }

  function onModeChange(mode: SearchMode) {
    const currentQuery = activeSearch.value.query.value
    contentSearch.clear()
    for (const slot of COMMENTARY_SLOTS) if (!hasOwnFindBar(slot)) commentarySearches[slot].clear()
    searchMode.value = mode
    searchNavigationState[mode] = false
    if (!currentQuery) return
    searchForMode(mode).query.value = currentQuery
  }

  function onQueryChange(query: string) {
    if (query.trim()) {
      clearFullTextSearchHighlights()
    }
    // the bar also reports a text it was given: only another text is an edit
    if (query.trim() !== activeSearch.value.query.value.trim()) onReaderChange()
    activeSearch.value.query.value = query
    owedStep = null // a step asked of the previous query does not carry to this one
    searchNavigationState[searchMode.value] = false
  }

  /**
   * One step through the matches, in `direction`.
   *
   * The first press after the panel opens, after the query changes, or after the
   * READER scrolls does not advance — it re-anchors to the match nearest the
   * current view, travelling the way the key points: Enter to the first match at
   * or after the top of the view, Shift+Enter to the last one above it. Anything
   * else would ignore where the reader just navigated to.
   *
   * Every later press steps normally from there.
   */
  // Enter pressed before the results are in (the first search in a book can take a
  // moment): the step is carried out when they arrive, instead of being dropped and
  // leaving the reader to press again.
  let owedStep: { mode: SearchMode; direction: 'forward' | 'backward' } | null = null
  watch(activeMatchCount, (count) => {
    const owed = owedStep
    if (!count || !owed) return
    owedStep = null
    if (owed.mode === searchMode.value && searchVisible.value) stepSearch(owed.direction)
  })
  watch([searchMode, searchVisible], () => { owedStep = null })
  // However the search is moved (the bar's mode, Ctrl+F in a panel): sync, so a search carried over already runs by the new rules.
  watch(searchMode, () => onReaderChange(), { flush: 'sync' })

  function stepSearch(direction: 'forward' | 'backward') {
    const search = activeSearch.value
    if (search.matchCount.value === 0) {
      if (search.query.value.trim()) owedStep = { mode: searchMode.value, direction }
      return
    }
    if (!searchNavigationState[searchMode.value]) {
      searchNavigationState[searchMode.value] = true
      search.gotoNearestMatch?.(direction)
    } else if (direction === 'forward') {
      search.next()
    } else {
      search.prev()
    }
    scrollContentMatch(direction)
  }

  function onSearchNext() { stepSearch('forward') }

  /**
   * The side bar's search tab works on the BOOK TEXT search: its box and keys aim the bar there
   * first (the bar keeps the query), then act as the bar's.
   */
  function aimAtContent() {
    if (searchMode.value !== 'content') onModeChange('content')
  }
  function onSideQueryChange(query: string) {
    aimAtContent()
    onQueryChange(query)
  }
  function onSideStep(previous: boolean) {
    aimAtContent()
    stepSearch(previous ? 'backward' : 'forward')
  }
  /** A side bar row clicked: that match becomes the current one and is shown. */
  function selectContentMatch(index: number) {
    aimAtContent()
    if (index < 0 || index >= contentSearch.matchCount.value) return
    contentSearch.currentMatchIdx.value = index
    searchNavigationState.content = true
    scrollContentMatch('forward')
  }
  function onSearchPrev() { stepSearch('backward') }

  return {
    searchVisible,
    searchMode,
    activeMatchCount,
    activeMatchIdx,
    openContentSearch,
    closeSearch,
    setShownWithoutFocus,
    openCommentarySearch,
    toggleSearch,
    onModeChange,
    onQueryChange,
    onSearchNext,
    onSearchPrev,
    onSideQueryChange,
    onSideStep,
    selectContentMatch,
  }
}
