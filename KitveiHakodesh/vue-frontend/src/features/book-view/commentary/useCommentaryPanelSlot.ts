/**
 * Everything ONE commentary panel owns.
 *
 * The book view builds one of these per CommentarySlot (see useBookView): a
 * 'bottom' panel stacked under the text, and a 'side' / 'side-left' column on
 * either side of it. All are anchored to the same clicked line and share one
 * `useCommentary` fetch - re-querying would be byte-identical work on the app's
 * heaviest payload - but everything downstream of the fetch is per panel:
 *
 *   - which book is pinned (and which default commentator it opens on)
 *   - the filter tree: whether it is open, its search query, tokens, visibility
 *     list and check-tree scope
 *   - scroll position, and its save/restore across close and remount
 *   - the in-panel search (Ctrl+F) and its render cache
 *   - the divider position
 *   - whether it is shown in its own window (useCommentaryPanelDetach)
 *   - how it follows the book's scroll: by line, by TOC section, or not
 *     (useCommentarySyncMode)
 *   - which line it shows: the book's, or its own while it follows the scroll in
 *     another mode or does not follow the book (useCommentaryPanelSource)
 *   - which book's commentaries it shows: the book's own, or another book linked to it
 *     (its "book" tab; useLinkedCommentaryBook)
 *   - whether it shows the commentators' list or one commentary as a whole book
 *     (its single mode; useSingleCommentary)
 *
 * That is what makes the two panels genuinely independent views of one line.
 */
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import { reactive, ref, computed, shallowReactive, shallowRef, watch } from 'vue'
import { useBookViewStore } from '@/stores/bookViewStore'
import type { ReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { useCommentarySearch } from './useCommentarySearch'
import { usePanelSearch } from './usePanelSearch'
import { useCommentaryRender } from './useCommentaryRender'
import type { CommentaryPanelInputs } from './useCommentary'
import { logged } from '@/utils/errorLog'
import { commentaryCheckFilterOf, commentaryScopeKey } from './uncheckedCommentaryBooks'
import { usePinnedCommentary } from '../useBookViewPinnedCommentary'
import { useCommentaryPanelDetach } from './useCommentaryPanelDetach'
import { useCommentaryPanelSource, type LiveCommentarySource } from './useCommentaryPanelSource'
import { useSingleCommentary } from './useSingleCommentary'
import { useCommentarySyncMode } from './useCommentarySyncMode'
import { createLinkedCommentaryBook, type LinkedCommentaryBook } from './useLinkedCommentaryBook'
import { useBookViewCommentaryPanel } from '../useBookViewCommentaryPanel'
import type { CommentaryGroup } from './useCommentary'
import type { CommentarySlot, CommentaryTreeState } from '../bookViewTypes'
import type { Highlight } from '../lines/useBookViewHighlights'
import type { Note } from '../lines/useBookViewNotes'
import type { LineNote, WordLinkAnchor } from '@/webview-host/queries.types'

/**
 * Default divider position per slot: fraction of the pane the panel takes.
 *
 * The two side columns are equal to each other but each slightly narrower than the
 * book column between them, so opening both leaves the text the widest of the three
 * (0.3 / 0.4 / 0.3). The book is what the reader is reading; the commentaries flank it.
 */
const DEFAULT_FRACTION: Record<CommentarySlot, number> = {
  bottom: 0.5,
  side: 0.3,
  'side-left': 0.3,
}

/**
 * Which of the book's default commentators each panel opens on. Opening all three
 * panels on a book with several defaults then shows three different commentators.
 */
const DEFAULT_COMMENTATOR_RANK: Record<CommentarySlot, number> = { bottom: 0, side: 1, 'side-left': 2 }

/**
 * Whether a panel falls back to the FIRST default commentator when the book has
 * no default at its own rank.
 *
 * The two original panels do: a book with one default opens that commentator in
 * both. The left panel does not - a third panel showing a third copy of the same
 * commentator is noise, so with no third default it stays unpinned and simply
 * renders the commentary list from the top without scrolling anywhere.
 */
const FALLS_BACK_TO_FIRST_DEFAULT: Record<CommentarySlot, boolean> = {
  bottom: true,
  side: true,
  'side-left': false,
}

export type CommentaryViewInstance = {
  topVisibleFlatIndex: number
  activeBookId: number | null
  activePinnedGroup: { bookId: number; sectionLabel: string; subSectionLabel: string } | null
  getFilterButtonEl?: () => HTMLElement | null
  scrollToGroup: (bookId: number, sectionLabel?: string, subSectionLabel?: string, reason?: string) => void
  scrollToFlatIndex: (index: number, occurrence?: number) => void
  captureScrollPos?: () => { scrollIndex: number; scrollOffset: number } | null
}

/** The tabs of a panel's filter dropdown. */
export type CommentaryFilterTab = 'tree' | 'toc' | 'book'

/** The fetch layer and line-level annotations both panels read from. */
export interface SharedCommentaryDeps extends LiveCommentarySource {
  bookId: number | undefined
  /** The lines the commentary covers when a whole section or a range is picked. */
  sectionLineIds: () => number[] | null
  sectionRange: () => { fromIndex: number; toIndex: number } | null
  userAnnotations: CommentaryUserAnnotations
  selectedLineId: import('vue').Ref<number | null>
  commentaryLineId: import('vue').Ref<number | null>
  hasCommentaries: import('vue').Ref<boolean>
  lines: () => { loadedCount: number }
  getHighlightsForLine: (lineId: number) => Highlight[]
  getNotesForLine: (lineId: number) => Note[]
  getWordLinkAnchorsForLine: (lineId: number) => WordLinkAnchor[]
  getLineNotesForLine: (lineId: number) => LineNote[]
  /** The search options of the view's search bar, read by the panels' searches too. */
  searchOptions: ReaderSearchOptions
  /** The book's title while its scanned daf is shown (the panels leave out the commentaries printed on it), else null. */
  scannedDafBookTitle: () => string | null
}

export function useCommentaryPanelSlot(
  slot: CommentarySlot,
  tabId: string,
  viewRef: () => CommentaryViewInstance | null,
  shared: SharedCommentaryDeps,
) {
  // Scopes this panel's virtual check-tree. Both slots of a tab share the prefix
  // so tab teardown clears them together (see uncheckedCommentaryBooks).
  const scopeKey = commentaryScopeKey(tabId, slot)

  const bookViewStore = useBookViewStore()
  // Per panel: each panel zooms independently (Ctrl+scroll inside its scroller).
  // A view with no library book of its own keeps its zoom under 0 (as CommentaryView does).
  const getCommentaryZoom = () => bookViewStore.getCommentaryZoom(tabId, shared.bookId ?? 0, slot)

  // What of this panel decides its list; bound below, once its pin and filter exist (reactive,
  // so the list's watchers see the bound functions).
  const inputs = shallowReactive<CommentaryPanelInputs>({
    pinned: () => null,
    pinSettled: () => false,
    filter: () => commentaryCheckFilterOf(scopeKey),
    // The scanned daf prints the book's own commentaries, not another linked book's.
    scannedDafBookTitle: () => {
      const title = shared.scannedDafBookTitle()
      return !linked.value || linked.value.title === title ? title : null
    },
    savedRow: () => null,
    filterOpen: () => false,
  })

  // One commentary as a whole book instead of the list (useSingleCommentary, below, follows it).
  const isSingle = ref(false)

  // The other book this panel shows the commentaries of; null = the book itself.
  const linked = shallowRef<LinkedCommentaryBook | null>(null)

  const panel = useBookViewCommentaryPanel(
    shared.selectedLineId,
    shared.commentaryLineId,
    shared.lines,
    () => shared.hasCommentaries.value || linked.value != null,
    () => { source.data.ensureStaticFilterGroupsLoaded().catch(logged('useCommentaryPanelSlot: static filter groups')) },
  )

  // The line this panel shows and its commentary: the book's, unless the panel follows
  // the scroll in another mode than the book's line, or is in its own window and was
  // told to stop following the book.
  const detachment = useCommentaryPanelDetach(slot)
  const { syncMode, setSyncMode } = useCommentarySyncMode(slot)
  const source = useCommentaryPanelSource(slot, shared.bookId, shared, detachment.followsBook, syncMode, panel.commentaryVisible, inputs, linked, () => !isSingle.value)

  /**
   * Shows the commentaries of another book in this panel, or (null, or the book itself) of
   * the book again. `tocEntryId`: the section to open on (a restored panel's).
   */
  function linkBook(book: { bookId: number; title: string; tocEntryId?: number | null } | null) {
    const target = book && book.bookId !== shared.bookId ? book : null
    if ((target?.bookId ?? null) === (linked.value?.bookId ?? null)) return
    // The place saved for the last book's list means nothing in the new one.
    panel.commentaryScrollIndex.value = null
    panel.commentaryScrollOffset.value = null
    linked.value = target ? createLinkedCommentaryBook(target.bookId, target.title, target.tocEntryId ?? null) : null
  }

  // Books with content on the line this panel shows - the filter tree greys the rest. From the
  // line's UNFILTERED groups (an unchecked book still has text), read while the tree is open.
  // null: nothing to compare with (no line, or another line's groups not read yet). Kept while
  // the SAME line's list is read again (a filter change), so the tree does not flicker; a line
  // with no commentary at all gives an empty set.
  const liveBookIds = shallowRef<Set<number> | null>(null)
  let liveBookIdsLine: number | null = null
  watch(
    [source.loading, source.commentaryLineId, source.data.liveFilterGroups, source.data.liveFilterGroupsLoaded],
    ([loading, lineId, live, loaded]) => {
      if (lineId !== liveBookIdsLine) { liveBookIds.value = null; liveBookIdsLine = lineId }
      if (lineId == null || loading || !loaded) return
      liveBookIds.value = new Set(live.filter((group) => !group.placeholder).map((group) => group.bookId))
    },
    { immediate: true },
  )

  const treeState = reactive<CommentaryTreeState>({ searchQuery: '', tokens: [], visibilityList: [], groups: [] })
  const fraction = ref(DEFAULT_FRACTION[slot])

  const { pinnedCommentaryGroup, isPinSettled: isPinKnown, restorePin, setCommentator, pinExplicitly } = usePinnedCommentary(
    () => linked.value?.bookId ?? shared.bookId,
    () => source.commentaryLineId.value,
    () => source.groups.value,
    DEFAULT_COMMENTATOR_RANK[slot],
    FALLS_BACK_TO_FIRST_DEFAULT[slot],
  )

  // The panel's list as Core built it for this panel: its commentator's "no text" row, its
  // check tree and the scanned-daf rule already applied. The panel's search scans this same
  // list, so a flat index means the same row in both.
  const groupsForDisplay = source.groups
  const visibleGroups = source.groups

  // The list waits until the panel knows its commentator (Core opens the list there).
  inputs.pinned = () => pinnedCommentaryGroup.value
  inputs.pinSettled = () => isPinKnown.value
  inputs.savedRow = () => panel.commentaryScrollIndex.value ?? null
  inputs.filterOpen = () => filterOpen.value

  // ── This panel's filter tree ────────────────────────────────────────────────
  // Every panel owns its own tree, so all of them can be open at once and none
  // can re-target another's. Where the trees used to share the book view's side
  // panel (and so also fought the TOC for it), each is now a dropdown belonging to
  // one panel: clipped to its own column for the side slots, full body height for
  // 'bottom' (which is why BookViewPage renders that one - see CommentaryPanelHost).
  const filterOpen = ref(false)

  function toggleFilter() {
    // A closed panel has no tree to filter. Same guard the shared side panel had.
    if (!panel.commentaryVisible.value) return
    filterOpen.value = !filterOpen.value
    // The full book list is only worth fetching once a tree actually opens.
    if (filterOpen.value) source.data.ensureStaticFilterGroupsLoaded().catch(logged('useCommentaryPanelSlot: static filter groups'))
  }

  function closeFilter() {
    filterOpen.value = false
  }

  // The dropdown's tab: the commentary tree, or the book's TOC (CommentaryFilterTabs).
  const filterTab = ref<CommentaryFilterTab>('tree')

  // Closing the panel takes its tree with it, whatever closed it: the header's
  // close button, a line with no commentary at all (hasCommentaries), or a pane
  // narrowing past the side columns' minimum width. All three funnel through
  // commentaryVisible, so watching it covers every path - an orphaned tree with
  // no panel beside it was the failure mode worth designing out.
  // A detached panel that closes is no longer detached: reopening it puts it back in
  // its place in the book view.
  watch(panel.commentaryVisible, (visible) => {
    if (visible) return
    filterOpen.value = false
    detachment.attach()
  })

  // Per panel: the render cache is keyed partly by the active search query, and
  // the two panels search independently - one shared cache would thrash.
  const { commentaryFontPx, renderContent, trimRenderCache, setCurrentMark, annotationOffsetLengthOf, shownContentOf } = useCommentaryRender(
    () => groupsForDisplay.value,
    getCommentaryZoom,
    shared.getHighlightsForLine,
    shared.getNotesForLine,
    shared.getWordLinkAnchorsForLine,
    shared.getLineNotesForLine,
    // read at render time, when the search below exists
    () => listSearch.highlightWords.value,
  )

  const listSearch = useCommentarySearch(
    () => visibleGroups.value,
    { readQuery: (text) => shared.searchOptions.read(text), version: () => shared.searchOptions.version.value },
    () => viewRef()?.topVisibleFlatIndex ?? 0,
    () => source.data.listArgs(),
  )

  // ── One commentary as a whole book ──────────────────────────────────────────
  const single = useSingleCommentary({
    isOn: isSingle,
    visible: panel.commentaryVisible,
    pinned: pinnedCommentaryGroup,
    isPinSettled: () => isPinKnown.value,
    pinExplicitly,
    anchor: () => {
      const lineId = source.commentaryLineId.value
      const anchorBookId = linked.value?.bookId ?? shared.bookId
      return lineId != null && anchorBookId != null ? { bookId: anchorBookId, lineId } : null
    },
    readerPlace: () => (linked.value ? null : shared.topLine?.() ?? shared.hostLine?.() ?? null),
    commentaries: source.staticFilter,
    openingLineIds: shared.sync.openingLineIds,
    searchOptions: shared.searchOptions,
  })

  /** The toolbar's button: the commentators' list, or the one being read as a whole book. */
  function toggleSingle() {
    // The list opens on the commentator just read, not at the row it was left on.
    panel.commentaryScrollIndex.value = null
    panel.commentaryScrollOffset.value = null
    isSingle.value = !isSingle.value
  }

  const search = usePanelSearch(isSingle, listSearch, single.search, () => single.bookId.value)

  return {
    slot,
    searchOptions: shared.searchOptions,
    scopeKey,
    treeState,
    liveBookIds,
    filterOpen,
    toggleFilter,
    closeFilter,
    filterTab,
    fraction,
    detachment,
    linked,
    linkBook,
    /** The view has a library book of its own (the book view), which the panel shows unless linked. */
    hasOwnBook: shared.bookId != null,
    syncMode,
    setSyncMode,
    single,
    toggleSingle,
    source,
    pinnedCommentaryGroup,
    restorePin,
    setCommentator,
    pinExplicitly,
    groupsForDisplay,
    visibleGroups,
    commentaryFontPx,
    renderContent,
    trimRenderCache,
    annotationOffsetLengthOf,
    shownContentOf,
    setCurrentMark,
    search,
    visible: panel.commentaryVisible,
    scrollIndex: panel.commentaryScrollIndex,
    scrollOffset: panel.commentaryScrollOffset,
    onScroll: panel.onCommentaryScroll,
  }
}

export type CommentaryPanel = ReturnType<typeof useCommentaryPanelSlot>
