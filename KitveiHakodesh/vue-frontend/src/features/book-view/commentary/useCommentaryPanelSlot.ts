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
 *
 * That is what makes the two panels genuinely independent views of one line.
 */
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import { reactive, ref, computed, shallowRef, watch } from 'vue'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useCommentarySearch } from './useCommentarySearch'
import { useCommentaryRender } from './useCommentaryRender'
import { useGroupsForDisplay, filterVisibleGroups } from './useCommentary'
import { commentaryScopeKey } from './uncheckedCommentaryBooks'
import { usePinnedCommentary } from '../useBookViewPinnedCommentary'
import { useCommentaryPanelDetach } from './useCommentaryPanelDetach'
import { useCommentaryPanelSource, type LiveCommentarySource } from './useCommentaryPanelSource'
import { useCommentarySyncMode } from './useCommentarySyncMode'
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

type CommentaryViewInstance = {
  topVisibleFlatIndex: number
  activeBookId: number | null
  activePinnedGroup: { bookId: number; sectionLabel: string; subSectionLabel: string } | null
  getFilterButtonEl?: () => HTMLElement | null
  scrollToGroup: (bookId: number, sectionLabel?: string, subSectionLabel?: string, reason?: string) => void
  scrollToFlatIndex: (index: number, occurrence?: number) => void
  captureScrollPos?: () => { scrollIndex: number; scrollOffset: number } | null
}

/** The fetch layer and line-level annotations both panels read from. */
export interface SharedCommentaryDeps extends LiveCommentarySource {
  bookId: number | undefined
  groups: import('vue').Ref<CommentaryGroup[]>
  staticFilterGroups: import('vue').Ref<CommentaryGroup[]>
  /** False until staticFilterGroups has loaded; gates the no-text placeholder,
   *  whose POSITION comes from that ordering. */
  staticFilterGroupsLoaded: import('vue').Ref<boolean>
  loading: import('vue').Ref<boolean>
  loadError: import('vue').Ref<boolean>
  /** The lines the commentary covers when a whole section or a range is picked. */
  sectionLineIds: () => number[] | null
  sectionRange: () => { fromIndex: number; toIndex: number } | null
  ensureLineContents: (lineIds: number[], growFirst?: number[], growThen?: number[]) => Promise<void>
  trimLineContents: (panel: CommentarySlot, keep: ((lineId: number) => boolean) | null) => void
  userAnnotations: CommentaryUserAnnotations
  selectedLineId: import('vue').Ref<number | null>
  commentaryLineId: import('vue').Ref<number | null>
  hasCommentaries: import('vue').Ref<boolean>
  lines: () => { loadedCount: number }
  ensureStaticFilterGroupsLoaded: () => void
  getHighlightsForLine: (lineId: number) => Highlight[]
  getNotesForLine: (lineId: number) => Note[]
  getWordLinkAnchorsForLine: (lineId: number) => WordLinkAnchor[]
  getLineNotesForLine: (lineId: number) => LineNote[]
  /** Left out of every panel (over the scanned daf: the commentaries printed on it). */
  hiddenOnScan: (group: CommentaryGroup) => boolean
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
  const getCommentaryZoom = () =>
    shared.bookId != null ? bookViewStore.getCommentaryZoom(tabId, shared.bookId, slot) : 100

  const panel = useBookViewCommentaryPanel(
    shared.selectedLineId,
    shared.commentaryLineId,
    shared.lines,
    shared.hasCommentaries,
    shared.ensureStaticFilterGroupsLoaded,
  )

  // The line this panel shows and its commentary: the book's, unless the panel follows
  // the scroll in another mode than the book's line, or is in its own window and was
  // told to stop following the book.
  const detachment = useCommentaryPanelDetach(slot)
  const { syncMode, setSyncMode } = useCommentarySyncMode(slot)
  const source = useCommentaryPanelSource(slot, shared.bookId, shared, detachment.followsBook, syncMode, panel.commentaryVisible)

  // Books with content on the line this panel shows - the filter tree greys the rest.
  // null: no line to compare with. Kept as it was while a load is in flight, so the
  // tree does not flicker; a line with no commentary at all gives an empty set.
  const liveBookIds = shallowRef<Set<number> | null>(null)
  watch(
    [source.loading, source.commentaryLineId, source.groups],
    ([loading, lineId, groups]) => {
      if (loading) return
      liveBookIds.value = lineId == null ? null : new Set(groups.map((group) => group.bookId))
    },
    { immediate: true },
  )

  const treeState = reactive<CommentaryTreeState>({ searchQuery: '', tokens: [], visibilityList: [] })
  const fraction = ref(DEFAULT_FRACTION[slot])

  const { pinnedCommentaryGroup, isPinSettled: isPinKnown, restorePin, setCommentator, pinExplicitly } = usePinnedCommentary(
    shared.bookId,
    () => source.commentaryLineId.value,
    () => source.groups.value,
    DEFAULT_COMMENTATOR_RANK[slot],
    FALLS_BACK_TO_FIRST_DEFAULT[slot],
  )

  const groupsForDisplay = useGroupsForDisplay(
    () => source.groups.value,
    () => pinnedCommentaryGroup.value?.bookId ?? null,
    () => shared.staticFilterGroups.value,
    () => source.selectedLineId.value,
    () => shared.staticFilterGroupsLoaded.value,
    () => source.commentaryLineId.value,
    () => pinnedCommentaryGroup.value?.bookTitle,
  )

  // The scroller is created at the commentator's row, so it waits until that row can
  // be in the list. A commentator with no text on this line is shown by a "no text"
  // row that groupsForDisplay can only place once the full commentator list has
  // loaded; without this wait the scroller opened at the top whenever the line's
  // commentary arrived first.
  const isPinSettled = computed(() => {
    if (!isPinKnown.value) return false
    const pinned = pinnedCommentaryGroup.value
    if (pinned == null || shared.staticFilterGroupsLoaded.value) return true
    return source.groups.value.some((group) => group.bookId === pinned.bookId)
  })

  // Exactly the rows this panel renders. The panel's search scans this same list,
  // so a flat index means the same row in both.
  const visibleGroups = computed(() =>
    filterVisibleGroups(groupsForDisplay.value, scopeKey, treeState.visibilityList).filter((group) => !shared.hiddenOnScan(group)),
  )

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
    if (filterOpen.value) tocOpen.value = false
    // The full book list is only worth fetching once a tree actually opens.
    if (filterOpen.value) shared.ensureStaticFilterGroupsLoaded()
  }

  function closeFilter() {
    filterOpen.value = false
  }

  // ── This panel's TOC tree ──────────────────────────────────────────────────
  // The book's TOC, as a dropdown over this panel: a picked entry loads that section's
  // commentary here only (source.loadTocEntry). One dropdown at a time.
  const tocOpen = ref(false)
  const hasToc = computed(() => shared.tocEntries().length > 0)

  function toggleToc() {
    if (!panel.commentaryVisible.value) return
    tocOpen.value = !tocOpen.value
    if (tocOpen.value) filterOpen.value = false
  }

  function closeToc() {
    tocOpen.value = false
  }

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
    tocOpen.value = false
    detachment.attach()
  })

  // Per panel: the render cache is keyed partly by the active search query, and
  // the two panels search independently - one shared cache would thrash.
  const { commentaryFontPx, renderContent, trimRenderCache, setCurrentMark, annotationOffsetLengthOf } = useCommentaryRender(
    () => groupsForDisplay.value,
    getCommentaryZoom,
    shared.getHighlightsForLine,
    shared.getNotesForLine,
    shared.getWordLinkAnchorsForLine,
    shared.getLineNotesForLine,
    // read at render time, when the search below exists
    () => search.highlightWords.value,
  )

  const search = useCommentarySearch(
    () => visibleGroups.value,
    () => viewRef()?.topVisibleFlatIndex ?? 0,
  )

  return {
    slot,
    scopeKey,
    treeState,
    liveBookIds,
    filterOpen,
    toggleFilter,
    closeFilter,
    tocOpen,
    hasToc,
    toggleToc,
    closeToc,
    fraction,
    detachment,
    syncMode,
    setSyncMode,
    source,
    pinnedCommentaryGroup,
    isPinSettled,
    restorePin,
    setCommentator,
    pinExplicitly,
    groupsForDisplay,
    visibleGroups,
    commentaryFontPx,
    renderContent,
    trimRenderCache,
    annotationOffsetLengthOf,
    setCurrentMark,
    search,
    visible: panel.commentaryVisible,
    scrollIndex: panel.commentaryScrollIndex,
    scrollOffset: panel.commentaryScrollOffset,
    onScroll: panel.onCommentaryScroll,
  }
}

export type CommentaryPanel = ReturnType<typeof useCommentaryPanelSlot>
