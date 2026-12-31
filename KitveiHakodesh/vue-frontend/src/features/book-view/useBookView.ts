import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * Central composable for the book view page.
 * Owns all data loading, state, event handlers, and watchers.
 * BookViewPage.vue is a shell that calls this and passes results to the template.
 *
 * THE COMMENTARY PANELS
 * The book view hosts one panel per CommentarySlot — 'bottom' under the text, and
 * 'side' / 'side-left' on either side of it. All are anchored to the same clicked
 * line and share ONE useCommentary fetch — re-querying would be byte-identical work
 * on the app's heaviest payload — while everything downstream of the fetch (pin,
 * filter tree, scroll, search, render) is built per panel by useCommentaryPanelSlot.
 * Nothing here names a slot: add one to COMMENTARY_SLOTS and this file follows.
 *
 * Concerns extracted into focused composables:
 * - useBookViewKeyboardShortcuts  — Ctrl+zoom and Ctrl+arrow section navigation
 * - useBookViewLineSelection      — single-click and Ctrl-click multi-select
 * - useBookViewSidePanel          — TOC / commentary-tree panel open/close
 * - useBookViewSearchPanel        — search panel state and match navigation
 * - useCommentaryPanelSlot        — everything one commentary panel owns
 */
import { useTabFindBar } from '@/composables/useTabFindBar'
import { useReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import { createCommentaryUserAnnotations } from './commentary/commentaryUserAnnotations'
import { ref, shallowRef, computed, watch, onMounted, onBeforeUnmount, inject, nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { useBookViewStore } from '@/stores/bookViewStore'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import type { TocBridge } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLocalFileStore } from '@/stores/localFileStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useToc } from './toc/useBookViewToc'
import { useLines } from './lines/useBookViewLinesTable'
import { useStaticCommentaryFilterGroups } from './commentary/useCommentary'
import { ensureConnectionTypeNamesLoaded } from './commentary/commentaryConnectionTypes'
import { useBookViewSearch } from './useBookViewSearch'
import { useCommentaryNavigation } from './commentary/useCommentaryNavigation'
import { useCommentaryPanelSlot } from './commentary/useCommentaryPanelSlot'
import { serializeCommentaryCheckState } from './commentary/uncheckedCommentaryBooks'
import { useBookViewScrollSync, createCommentarySyncFollower, createCommentarySyncRegistry, type CommentarySyncMode } from './useBookViewScrollSync'
import { useBookViewSessionRestore } from './useBookViewSessionRestore'
import { useBookViewKeyboardShortcuts } from './useBookViewKeyboardShortcuts'
import { useBookViewLineSelection } from './useBookViewLineSelection'
import { useBookViewSidePanel } from './useBookViewSidePanel'
import { useBookViewSearchPanel } from './useBookViewSearchPanel'
import { useBookViewTocNavigation } from './useBookViewTocNavigation'
import { useBookViewCommentaryAnnotations } from './useBookViewCommentaryAnnotations'
import { COMMENTARY_SLOTS } from './bookViewTypes'
import { slotForSearchMode } from '@/components/readingSearchModes'
import type { CommentaryGroup } from './commentary/useCommentary'
import type { CommentaryPanel } from './commentary/useCommentaryPanelSlot'
import type { OwnCommentaryAnchor } from './commentary/useCommentaryPanelSource'
import type {
  CommentaryPanelLiveStates,
  CommentarySlot,
  TocPersistState,
} from './bookViewTypes'
import type { ScrollToLineOptions } from './lines/useBookViewLinesNavigation'
import type { Highlight } from './lines/useBookViewHighlights'
import type { Note } from './lines/useBookViewNotes'
import { createWordLinkTreatments } from './lines/useWordLinkAnchors'
import { injectBookWordLinkTargets } from './lines/bookWordLinkTargets'
import type { LineNote, TocEntry, WordLinkAnchor } from '@/webview-host/queries.types'
import { logged } from '@/utils/errorLog'
export type { SearchMode } from './bookViewTypes'

// Component instance types — used only for ref typing
type ToolbarInstance = { tocBtnRef: HTMLElement | null; createBookmark: () => void; openCleanText: () => void }
type LinesContentInstance = {
  scrollToLine: (lineIndex: number, options?: ScrollToLineOptions) => void
  scrollToLineId: (lineId: number, lineIndex?: number, options?: ScrollToLineOptions) => void
  focusScroller: () => void
  scrollerElement: () => HTMLElement | null | undefined
  readCurrentPosition: () => { lineIndex: number; fullLineIndex: number } | null
  retainedLineRanges: () => ReadonlyArray<readonly [number, number]>
  onLinesTextEvicted: (lineIds: number[]) => void
  $el?: HTMLElement
}
type SearchBarInstance = { focus: (opts?: { selectAll?: boolean }) => void }
type CommentaryViewInstance = {
  topVisibleFlatIndex: number
  activeBookId: number | null
  activePinnedGroup: { bookId: number; sectionLabel: string; subSectionLabel: string } | null
  getFilterButtonEl?: () => HTMLElement | null
  scrollToGroup: (bookId: number, sectionLabel?: string, subSectionLabel?: string, reason?: string) => void
  scrollToFlatIndex: (index: number, occurrence?: number) => void
  captureScrollPos?: () => { scrollIndex: number; scrollOffset: number } | null
  $el?: HTMLElement
}

/** The TOC tree component, for the state it owns and the book view persists. */
type TocTreeInstance = {
  snapshotState: () => Omit<TocPersistState, 'visible'>
}

export function useBookView(
  toolbarRef: () => ToolbarInstance | null,
  linesContentRef: () => LinesContentInstance | null,
  searchBarRef: () => SearchBarInstance | null,
  /** One CommentaryView ref per panel, set by BookViewPage. */
  commentaryViewRefs: Record<CommentarySlot, () => CommentaryViewInstance | null>,
  /** Whichever TOC tree is rendered (docked or overlay), or null while closed. */
  tocTreeRef: () => TocTreeInstance | null = () => null,
  /** The lowest zoom of the text view now shown (the Pages view goes lower than the lines view). */
  linesMinZoom: () => number = () => ZOOM_CONFIG.MIN,
) {
  const hostWindow = useHostWindow()
  const bookViewStore = useBookViewStore()
  const tabStore = useTabStore()
  const settingsStore = useSettingsStore()
  const paneNavigation = usePaneNavigation()
  const { toolbarPosition } = storeToRefs(bookViewStore)

  // ── Tab state captured at mount (stable for component lifetime) ──────────

  const tabId = paneNavigation.activeTabId
  const bookId = paneNavigation.activeTab.bookId
  const bookTitle = paneNavigation.activeTab.title

  const openTocEntryId = paneNavigation.activeTab.openTocEntryId
  const openTocLineIndex = paneNavigation.activeTab.openTocLineIndex
  const openTocLineOffsetPx = paneNavigation.activeTab.openTocLineOffsetPx
  const flashOpenLine = paneNavigation.activeTab.flashOpenLine ?? false
  const openPassage = paneNavigation.activeTab.openPassage
  const searchHighlightLineIndex = paneNavigation.activeTab.searchHighlightLineIndex
  // A library search's hit: its query opens in the search bar (marked through the bar, dismissed
  // by closing it), read with that search's word distance and order. One-shot: consumed here.
  const openedSearchQuery = paneNavigation.activeTab.searchHighlightQuery?.trim() ?? ''
  const openedSearchKeepsFocus = paneNavigation.activeTab.searchHighlightKeepFocus ?? false
  const openedSearchLanguage = {
    maxWordDistance: paneNavigation.activeTab.searchHighlightMaxWordDistance ?? settingsStore.searchMaxWordDistance,
    requireOrdered: paneNavigation.activeTab.searchHighlightRequireOrdered ?? settingsStore.searchRequireOrdered,
  }
  if (openedSearchQuery)
    paneNavigation.updateActiveTab({ searchHighlightQuery: undefined, searchHighlightMaxWordDistance: undefined, searchHighlightRequireOrdered: undefined, searchHighlightKeepFocus: undefined })
  const searchHighlightOffset = paneNavigation.activeTab.searchHighlightOffset
  const searchHighlightMarks = paneNavigation.activeTab.searchHighlightMarks
  const searchHighlightTerms = paneNavigation.activeTab.searchHighlightTerms
  const openNoteIndex = paneNavigation.activeTab.openNoteIndex
  // One-shot: a later remount of this tab must not pop the note open again.
  if (openNoteIndex != null) paneNavigation.updateActiveTab({ openNoteIndex: undefined })

  // Where to open is ONE navigation's argument: it is consumed here, whatever set it
  // (a TOC entry, a search result, a deep link, Back, a recents row). Left on the tab,
  // the next remount of this tab (a tab switch) would open at that line again
  // instead of where the reader has since got to.
  if (openTocEntryId != null || openTocLineIndex != null || flashOpenLine)
    paneNavigation.updateActiveTab({
      openTocEntryId: undefined,
      openTocLineIndex: undefined,
      openTocLineOffsetPx: undefined,
      flashOpenLine: undefined,
      openPassage: undefined,
    })
  // The search highlight goes with a TOC or deep-link open (it belongs to an earlier
  // navigation); after a search-result open it stays until the reader scrolls.
  if (openTocEntryId != null || flashOpenLine)
    paneNavigation.updateActiveTab({
      searchHighlightLineIndex: undefined,
      searchHighlightOffset: undefined,
      searchHighlightMarks: undefined,
      searchHighlightTerms: undefined,
    })

  // ── Data loading ─────────────────────────────────────────────────────────

  const {
    getActiveTocEntry, getActiveAltTocEntry, getTocPath, getAltTocPaths,
    altTocSections, tocLabelSections, tocLabelPrintingNumbers, altTocPane,
    tocEntries, tocSearchTree,
    loading: tocLoading, error: tocError, tocLoaded,
  } = useToc(() => bookId, () => bookTitle)

  const {
    lineDecorations,
    lines, linesRevision, open: openBook, ensureLines, ensureLineIds, readLines,
    hasCommentaries, hasRelatedBooks, hasTeamim: bookHasTeamim, isCommentary: bookIsCommentary, title: bookTitleFromLibrary, categoryPath: bookCategoryPath, protection: bookProtection, publisherBanner, sourceFilePath,
    hasVersions, versions, versionReadFailures, activeVersionId, setVersion, loadVersions, loadHebrewBooksEditions,
    hebrewBooksEditions, hebrewBooksTalmudPdfPath, hebrewBooksTalmudPdfDownloadable,
  } = useLines(() => bookId, {
    retainedRanges: () => linesContentRef()?.retainedLineRanges() ?? [],
    onTextEvicted: (lineIds) => linesContentRef()?.onLinesTextEvicted(lineIds),
    wordLinkTreatments: createWordLinkTreatments(injectBookWordLinkTargets()),
  })

  // Warm up the connection type ID table immediately — single tiny query that must
  // resolve before any line-tap commentary load fires its reverse queries.
  void ensureConnectionTypeNamesLoaded()

  // A tab opened without a name (the caller only had the book's id) takes the book's own
  // title once its metadata arrives - nothing else would ever fill it in.
  watch(bookTitleFromLibrary, (title) => {
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    if (title && tab && tab.bookId === bookId && !tab.title) tabStore.updateTabWithoutHistory(tabId, { title })
    // The recents entry keeps the book as it was when last opened (home card path).
    if (title && bookId != null) tabStore.recordBookDetails(bookId, title, bookCategoryPath.value)
  })

  // A personal book of Otzaria's that is a file: the tab shows the file itself.
  watch(sourceFilePath, (path) => {
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    if (path && tab?.route === '/book-view' && tab.bookId === bookId)
      useLocalFileStore().showBookFile(tabId, path, bookTitleFromLibrary.value || bookTitle)
  })

  const hasToc = computed(() => tocLoaded.value && tocEntries.value.length > 0)

  // ── Core reactive state ───────────────────────────────────────────────────

  const activeTocEntryId = ref<number | undefined>(undefined)
  const activeAltTocEntryId = ref<number | undefined>(undefined)
  const selectedLineId = ref<number | null>(null)
  const commentaryLineId = ref<number | null>(null)

  // ── Deferred wiring ────────────────────────────────────────────
  // A cycle has to be broken here — a holder whose members are replaced once the
  // real owner exists: panels need annotation getters <-> annotations need the
  // panels' groups.
  // Every call site runs after setup (a render, or a user action), so the holders are
  // always populated by the time they are read.

  const annotationFns = {
    getHighlightsForLine: (_lineId: number): Highlight[] => [],
    getNotesForLine: (_lineId: number): Note[] => [],
    getWordLinkAnchorsForLine: (_lineId: number): WordLinkAnchor[] => [],
    getLineNotesForLine: (_lineId: number): LineNote[] => [],
  }

  // ── Line selection ────────────────────────────────────────────────────────

  const {
    manualSelectionLineIds,
    selectedSectionLineIds, selectedSectionLineRange, clearManualSelection, onLineSelected: onLineSelectedRaw,
    headingSectionRange, sectionLineIdsIn,
  } = useBookViewLineSelection(
    () => lines.value,
    () => tocEntries.value,
    commentaryLineId,
    selectedLineId,
    ensureLineIds,
  )

  // ── Commentary data (shared by both panels) ───────────────────────────────

  // The user's notes and highlights on the commentary panels' lines: filled by every
  // commentary source with the text it fetches, released with it.
  const commentaryUserAnnotations = createCommentaryUserAnnotations()

  // ── The commentary panels (one per slot) ──────────────────────────────────

  // The lines that follow the scroll: the book's own, and each panel's own while its
  // sync mode differs from the book's (see useBookViewScrollSync).
  const commentarySync = createCommentarySyncRegistry()
  // The book's line follows the scroll in the mode of the first open panel that follows
  // the book; with none open it does not follow at all. Read once every panel exists.
  let liveSyncMode = (): CommentarySyncMode => 'off'

  // The reader's place, as the heading line of the section scrolled to (or shown by the scanned
  // PDF) or the line picked, whichever came last: a panel linked to another book follows the
  // matching place of it (the service resolves it: links, citations, TOC).
  const placeLineId = ref<number | null>(null)
  watch(activeTocEntryId, (id) => {
    const entry = id == null ? undefined : tocEntries.value.find((e) => e.id === id)
    if (entry?.lineId != null) placeLineId.value = entry.lineId
  })
  watch(commentaryLineId, (id) => { if (id != null) placeLineId.value = id })
  const hostLine = computed(() => (bookId != null && placeLineId.value != null ? { bookId, lineId: placeLineId.value } : null))

  /** The library search that opened the book, kept per tab in the store until the reader edits its query. */
  const openedSearch = shallowRef(bookViewStore.getOpenedLibrarySearch(tabId))
  watch(openedSearch, (opened) => bookViewStore.setOpenedLibrarySearch(tabId, opened), { flush: 'sync' })
  const searchStateKey = `${tabId}|${bookId}`
  const searchOptions = useReaderSearchOptions({ opened: openedSearch, stateKey: searchStateKey })
  // The commentary panels never read the opened search, so a panel's own bar must not show or change it.
  const panelSearchOptions = useReaderSearchOptions({ stateKey: searchStateKey, ownPerWord: searchOptions.ownPerWord })

  const sharedCommentaryDeps = {
    searchOptions: panelSearchOptions,
    hostPlace: () => null,
    hostLine: () => hostLine.value,
    topLine: () => {
      const top = linesContentRef()?.readCurrentPosition()
      const lineId = top ? lines.value.at(top.fullLineIndex)?.id ?? 0 : 0
      return bookId != null && lineId > 0 ? { bookId, lineId } : null
    },
    sync: commentarySync,
    liveSyncMode: () => liveSyncMode(),
    headingSectionRange,
    sectionLineIdsIn,
    ensureLineIds,
    tocEntries: () => tocEntries.value,
    tocSearchTree: () => tocSearchTree.value,
    selectTocEntryLine: (entry: TocEntry) => selectTocEntryLine(entry),
    bookId,
    scannedDafBookTitle: () => null,
    sectionLineIds: () => selectedSectionLineIds.value,
    sectionRange: () => selectedSectionLineRange.value,
    userAnnotations: commentaryUserAnnotations,
    staticFilter: useStaticCommentaryFilterGroups(bookId),
    selectedLineId,
    commentaryLineId,
    hasCommentaries,
    lines: () => lines.value,
    getHighlightsForLine: (lineId: number) => annotationFns.getHighlightsForLine(lineId),
    getNotesForLine: (lineId: number) => annotationFns.getNotesForLine(lineId),
    getWordLinkAnchorsForLine: (lineId: number) => annotationFns.getWordLinkAnchorsForLine(lineId),
    getLineNotesForLine: (lineId: number) => annotationFns.getLineNotesForLine(lineId),
  }

  const panels = Object.fromEntries(
    COMMENTARY_SLOTS.map((slot) => [
      slot,
      useCommentaryPanelSlot(slot, tabId, commentaryViewRefs[slot], sharedCommentaryDeps),
    ]),
  ) as Record<CommentarySlot, CommentaryPanel>

  /** The open panel whose sync mode the book's own line follows. */
  const liveSyncPanel = computed(() =>
    COMMENTARY_SLOTS.find((slot) => panels[slot].visible.value && panels[slot].detachment.followsBook.value) ?? null,
  )
  const liveSyncModeRef = computed<CommentarySyncMode>(() =>
    liveSyncPanel.value ? panels[liveSyncPanel.value].syncMode.value : 'off',
  )
  liveSyncMode = () => liveSyncModeRef.value
  const liveSyncFollower = createCommentarySyncFollower(commentarySync, liveSyncMode, commentaryLineId)
  // The reader's own choice of line (anything the scroll sync did not load) ends the
  // mark the panels' own lines skip the scroll sync's loads by.
  watch(commentaryLineId, (id) => {
    if (id !== commentarySync.lastLiveCommit) commentarySync.lastLiveCommit = null
  }, { flush: 'sync' })
  for (const slot of COMMENTARY_SLOTS) panels[slot].source.start()

  /** True when any panel shows commentary — gates line selection and the backfill hold. */
  const anyCommentaryVisible = computed(() =>
    COMMENTARY_SLOTS.some((slot) => panels[slot].visible.value),
  )

  /** The open panels in display order, for the search bar's mode menu. */
  const openCommentarySlots = computed(() =>
    COMMENTARY_SLOTS.filter((slot) => panels[slot].visible.value),
  )

  /**
   * An explicit line click voids every panel's saved commentary place: the new
   * line's list opens at the panel's commentator, and a place saved for another
   * line's list (a session-restored one included) must not be what its scroller is
   * created at. The place repopulates as soon as the new list is on screen — the
   * panel reports where it is on every scroll.
   */
  function onLineSelected(lineId: number, isCtrlClick: boolean) {
    // Before the no-op check below: a click on the line the commentary already sits on
    // is still the reader's own choice of what to follow.
    forgetFollowedLevel()
    // A click on the very line the scroll sync loaded: no value changes, so the panels on
    // their own line are told directly that the reader picked it.
    if (commentarySync.lastLiveCommit === lineId && commentaryLineId.value === lineId && !isCtrlClick) {
      commentarySync.lastLiveCommit = null
      for (const take of commentarySync.readerPicks) take()
    }
    // Re-clicking the already-selected line is a no-op: the panels keep their
    // scroll positions instead of being reset to their pinned group.
    if (!onLineSelectedRaw(lineId, isCtrlClick)) return
    // The invalidation runs after the raw handler but in the same tick, before
    // the commentary reload watcher flushes.
    for (const slot of COMMENTARY_SLOTS) {
      panels[slot].scrollIndex.value = null
      panels[slot].scrollOffset.value = null
    }
  }

  /**
   * Ctrl+Down / Ctrl+Up: selects the next / previous line, exactly as a click would,
   * and keeps it on screen. Needs an open commentary panel and an already selected
   * line; stops at the first and last line.
   */
  async function stepSelectedLine(delta: 1 | -1) {
    if (!anyCommentaryVisible.value || selectedLineId.value == null) return
    const current = lines.value.indexOfId(selectedLineId.value)
    if (current == null) return
    const target = current + delta
    if (target < 0 || target >= lines.value.length) return
    if ((lines.value.at(target)?.id ?? 0) <= 0) {
      await ensureLineIds(target, target + 1).catch(logged('useBookView: ensureLineIds'))
    }
    const lineId = lines.value.at(target)?.id ?? 0
    if (lineId <= 0) return
    onLineSelected(lineId, false)
    linesContentRef()?.scrollToLineId(lineId, target, { skipIfVisible: true })
  }

  /**
   * The toolbar's next / previous line buttons (always: they only move the view, never the
   * selected line), and Ctrl+Down / Ctrl+Up with no commentary open: brings the next / previous line to
   * the top. A line cut off at the top counts as the current one's neighbour: Down
   * lands on the first whole line, Up on the cut one.
   */
  function scrollOneLine(delta: 1 | -1) {
    const content = linesContentRef()
    const position = content?.readCurrentPosition()
    if (!content || !position) return
    const cut = position.lineIndex !== position.fullLineIndex
    const target = delta > 0
      ? (cut ? position.fullLineIndex : position.lineIndex + 1)
      : (cut ? position.lineIndex : position.lineIndex - 1)
    if (target < 0 || target >= lines.value.length) return
    content.scrollToLine(target, { force: true })
  }

  /** Ctrl+Down / Ctrl+Up: next / previous line (selects it with a commentary open). */
  function stepLine(delta: 1 | -1) {
    if (anyCommentaryVisible.value) void stepSelectedLine(delta)
    else scrollOneLine(delta)
  }

  /**
   * Enter (caret browsing): selects the line the caret is in, as a click would.
   * Only with a commentary open and a collapsed caret inside the lines pane.
   */
  function selectLineAtCaret(): boolean {
    if (!anyCommentaryVisible.value) return false
    const scrollerElement = linesContentRef()?.scrollerElement()
    const selection = hostWindow.getSelection()
    if (!scrollerElement || !selection?.isCollapsed || !selection.focusNode) return false
    const node = selection.focusNode
    const element = node instanceof Element ? node : node.parentElement
    const row = element?.closest<HTMLElement>('[data-index]')
    if (!row || !scrollerElement.contains(row)) return false
    const lineId = lines.value.at(Number(row.dataset.index))?.id ?? 0
    if (lineId <= 0) return false
    onLineSelected(lineId, false)
    return true
  }

  // ── TOC ───────────────────────────────────────────────────────────────────

  const {
    forgetFollowedLevel,
    onTocEntryChosen,
    currentScrollLineIndex,
    currentFullLineIndex,
    userScrollTick,
    onLinesScrolled,
    onLinesMoveEnd,
    syncOpeningPlace,
  } = useBookViewScrollSync(
    () => lines.value,
    activeTocEntryId,
    activeAltTocEntryId,
    commentarySync,
    liveSyncFollower,
    getActiveTocEntry,
    (id) => tocEntries.value.find((e) => e.id === id) ?? null,
    getActiveAltTocEntry,
    getTocPath,
    () => linesContentRef()?.readCurrentPosition() ?? null,
    () => tocEntries.value,
  )

  // The book's line got another mode (a mode chosen, a panel opened or closed): it moves
  // to it now - but only when the reader scrolled since the line was last set, so a
  // restored or freshly clicked line is never overwritten.
  let scrollTickAtLineSet = userScrollTick.value
  watch(commentaryLineId, () => { scrollTickAtLineSet = userScrollTick.value }, { flush: 'sync' })
  watch(liveSyncModeRef, () => {
    if (userScrollTick.value !== scrollTickAtLineSet) commentarySync.resync(liveSyncFollower)
  })
  // The panel the book's line follows got a mode chosen in its menu: the line moves to it now.
  for (const slot of COMMENTARY_SLOTS) {
    watch(panels[slot].syncMode, () => {
      if (liveSyncPanel.value === slot) commentarySync.resync(liveSyncFollower)
    })
  }

  // The alt sections finish loading after the reader is already scrolled, and no
  // scroll event follows, so resolve the active alt entry against the current position here.
  watch(altTocPane, () => {
    activeAltTocEntryId.value = getActiveAltTocEntry(currentScrollLineIndex.value)?.id
  })

  // ── Commentary annotations (shared — hoisted above the panels' v-if) ─────

  /**
   * Every group any panel displays: each panel holds its own list (its commentator, its
   * filter), so the union is by identity - notes and TOC paths must resolve in every panel.
   */
  const annotationGroups = computed<CommentaryGroup[]>(() => {
    const lists = COMMENTARY_SLOTS.map((slot) => panels[slot].groupsForDisplay.value)
    const seen = new Set<CommentaryGroup>()
    const union: CommentaryGroup[] = []
    for (const list of lists) {
      for (const group of list) {
        if (seen.has(group)) continue
        seen.add(group)
        union.push(group)
      }
    }
    return union
  })

  const {
    getHighlightsForLine, applyHighlight, clearHighlight,
    getNotesForLine, createNote, updateNote, deleteNote,
    getWordLinkAnchorsForLine, scheduleWordLinkAnchorsLoad,
    getLineNotesForLine: getCommentaryLineNotesForLine, scheduleLineNotesLoad,
    prepareForLines: prepareCommentaryExportData,
    prepareForRenderedHtml: prepareCommentaryExportTargets,
    resolveWordLinkTarget: resolveCommentaryWordLinkTarget,
    commentaryTocPaths,
  } = useBookViewCommentaryAnnotations(
    () => annotationGroups.value,
    (lineId) => {
      for (const slot of COMMENTARY_SLOTS) {
        const bookIdOfLine = panels[slot].source.data.bookIdOfLine(lineId)
        if (bookIdOfLine != null) return bookIdOfLine
      }
      return undefined
    },
    commentaryUserAnnotations,
  )

  annotationFns.getHighlightsForLine = getHighlightsForLine
  annotationFns.getNotesForLine = getNotesForLine
  annotationFns.getWordLinkAnchorsForLine = getWordLinkAnchorsForLine
  annotationFns.getLineNotesForLine = getCommentaryLineNotesForLine

  // ── Search panel ──────────────────────────────────────────────────────────

  const contentSearch = useBookViewSearch({
    bookId: () => bookId,
    activeVersionId: () => activeVersionId.value,
    lineCount: () => lines.value.length,
    currentLineIndex: () => currentFullLineIndex.value,
    readQuery: (text) => searchOptions.read(text),
    optionsVersion: () => searchOptions.version.value,
  })

  const searchPanel = useBookViewSearchPanel(
    contentSearch,
    Object.fromEntries(
      COMMENTARY_SLOTS.map((slot) => [slot, panels[slot].search]),
    ) as Record<CommentarySlot, CommentaryPanel['search']>,
    linesContentRef,
    commentaryViewRefs,
    searchBarRef,
    () => {
      paneNavigation.updateActiveTab({
        searchHighlightLineIndex: undefined,
        searchHighlightOffset: undefined,
        searchHighlightMarks: undefined,
        searchHighlightTerms: undefined,
      })
    },
    userScrollTick,
    (slot) => panels[slot].detachment.isDetached.value,
    // Any edit, or moving the search to another panel, ends the opened library search's rules for good.
    () => { openedSearch.value = null },
    () => searchOptions.version.value,
  )

  // In-session search query: restore the last query for this tab (kept in the
  // bookViewStore, never persisted across sessions) so reopening the search bar
  // shows it again, then keep the store in sync as the user types. Cleared on
  // tab close by the store's prune watch. Results are only *shown* while the
  // search bar is visible — see the searchVisible-gated props in BookViewPage.
  // The commentary query is stored per panel for the same reason the panels are
  // separate at all: each keeps its own place.
  contentSearch.query.value = bookViewStore.getSearchQuery(tabId)
  // A library search's hit opened here: its query in the open bar, like a folder search's hit in FastDocView.
  if (openedSearchQuery) {
    contentSearch.query.value = openedSearchQuery
    bookViewStore.setSearchQuery(tabId, openedSearchQuery)
    openedSearch.value = { query: openedSearchQuery, ...openedSearchLanguage }
    searchPanel.searchMode.value = 'content'
    searchPanel.searchVisible.value = true
    searchPanel.setShownWithoutFocus(openedSearchKeepsFocus)
  }
  watch(contentSearch.query, (q) => bookViewStore.setSearchQuery(tabId, q))
  // The query is kept above; the bar's open state survives a tab switch too (issue #416).
  const findBar = useTabFindBar({ tabId, documentKey: bookId, visible: searchPanel.searchVisible,
    mode: searchPanel.searchMode,
    canRestoreMode: (saved) => { const slot = slotForSearchMode(saved); return !slot || panels[slot].visible.value } })
  for (const slot of COMMENTARY_SLOTS) {
    const search = panels[slot].search
    search.query.value = bookViewStore.getCommentarySearchQuery(tabId, slot)
    watch(search.query, (q) => bookViewStore.setCommentarySearchQuery(tabId, slot, q))
  }

  // ── Side panel (the TOC; each panel owns its own filter tree) ─────────────

  const sidePanel = useBookViewSidePanel(toolbarRef)
  /** A search result opened here: a contents panel restored beside it leaves the focus alone, until the reader opens or switches it. */
  const tocKeepsFocus = ref(!!openedSearchQuery)
  let isSessionRestored = false
  watch([sidePanel.tocVisible, sidePanel.mode], () => { if (isSessionRestored) tocKeepsFocus.value = false }, { flush: 'sync' })

  // ── TOC navigation + keyboard shortcuts ──────────────────────────────────

  const {
    onTocSelect: onTocSelectRaw, onAltTocSelect, navigateToAdjacentTocSection, altTocLabelMap,
  } = useBookViewTocNavigation(
    () => tocEntries.value,
    activeTocEntryId,
    activeAltTocEntryId,
    linesContentRef,
    getActiveTocEntry,
    getActiveAltTocEntry,
    getTocPath,
    tocLabelSections,
    tocLabelPrintingNumbers,
    openTocEntryId,
  )

  /**
   * A TOC pick in a commentary panel that follows the book: the book selects the entry's
   * line, as a click on it would, so every following panel loads its commentary. The lines
   * view stays where it is scrolled (the reader asked for commentary, not to move the text).
   */
  function selectTocEntryLine(entry: TocEntry) {
    if (entry.lineId == null) return
    onLineSelected(entry.lineId, false)
  }

  /** A TOC panel click: scrolls, and is the reader's own choice of what the commentary follows. */
  function onTocSelect(entry: TocEntry) {
    onTocEntryChosen(entry.lineId ?? null)
    onTocSelectRaw(entry)
  }

  useBookViewKeyboardShortcuts(
    linesContentRef,
    COMMENTARY_SLOTS.map((slot) => commentaryViewRefs[slot]),
    () => hasToc.value,
    navigateToAdjacentTocSection,
    () => toolbarRef()?.openCleanText(),
    () => toolbarRef()?.createBookmark(),
    stepLine,
    selectLineAtCaret,
    linesMinZoom,
  )

  // ── Commentary section navigation ─────────────────────────────────────────
  // One instance per panel: the next/prev buttons live inside a panel's header, so
  // the navigation must reopen and re-pin THAT panel.

  const commentaryNavigation = Object.fromEntries(
    COMMENTARY_SLOTS.map((slot) => [
      slot,
      useCommentaryNavigation(
        bookId, selectedLineId, commentaryLineId, panels[slot].visible,
        () => lines.value, () => tocEntries.value, linesContentRef,
        () => manualSelectionLineIds.value,
        clearManualSelection,
        (_targetLineId, commentaryBookId, anchorChanges) =>
          stagePinsForNavigation(slot, commentaryBookId, anchorChanges),
      ),
    ]),
  ) as Record<CommentarySlot, ReturnType<typeof useCommentaryNavigation>>

  /**
   * Staged by useCommentaryNavigation at the instant the anchor line changes.
   *
   * The navigation changes commentaryLineId, which fires EVERY panel's pin watcher
   * - and a panel with no pending pin falls back to its default commentator. So
   * snapshot all panels (as a line tap does), then override the navigating slot: it
   * re-pins to the book it navigated, the others keep whatever they were showing.
   */
  function stagePinsForNavigation(
    slot: CommentarySlot,
    commentaryBookId: number,
    anchorChanges: boolean,
  ) {
    // The anchor is already on the target line, so no pin watcher will fire and a
    // staged pin would sit unclaimed until some later change picked it up. Apply
    // this panel's pin directly and scroll it, leaving the other panel alone.
    if (!anchorChanges) {
      panels[slot].pinExplicitly(commentaryBookId)
      // A scroller not open yet takes it as where its next one is created (goTo queues it).
      commentaryViewRefs[slot]()?.scrollToGroup(commentaryBookId, undefined, undefined, 'nav-same-anchor')
      return
    }
    // Section nav steers this panel to this book; the other panels keep theirs.
    panels[slot].pinExplicitly(commentaryBookId)
  }

  /**
   * Section navigation for a panel that does not follow the book: the same steps, over
   * the panel's own line. The book's line, selection and scroll place are not touched.
   */
  const ownAnchorNavigation = new WeakMap<OwnCommentaryAnchor, ReturnType<typeof useCommentaryNavigation>>()
  function navigationOverOwnAnchor(slot: CommentarySlot, anchor: OwnCommentaryAnchor) {
    let navigation = ownAnchorNavigation.get(anchor)
    if (!navigation) {
      navigation = useCommentaryNavigation(
        bookId, anchor.selectedLineId, anchor.commentaryLineId, panels[slot].visible,
        () => lines.value, () => tocEntries.value, () => null,
        () => null,
        anchor.clearSection,
        (_targetLineId, commentaryBookId, anchorChanges) =>
          stagePinsForNavigation(slot, commentaryBookId, anchorChanges),
      )
      ownAnchorNavigation.set(anchor, navigation)
    }
    return navigation
  }

  function onNavigateSection(slot: CommentarySlot, direction: 'next' | 'prev', commentaryBookId: number) {
    // A panel linked to another book steps through that book's sections.
    const linkedBook = panels[slot].linked.value
    if (linkedBook) {
      panels[slot].pinExplicitly(commentaryBookId)
      linkedBook.step(direction === 'next' ? 1 : -1)
      return
    }
    const ownAnchor = panels[slot].source.ownAnchor.value
    const navigation = ownAnchor ? navigationOverOwnAnchor(slot, ownAnchor) : commentaryNavigation[slot]
    return navigation.onNavigateSection(direction, commentaryBookId)
  }

  function openBookTarget(targetBookId: number, lineIndex: number | undefined) {
    // The commentary list's title when the book is in it; a word-link citation usually
    // targets a book that is not, and then the opened book view names its own tab.
    paneNavigation.openBookTarget({
      title: annotationGroups.value.find((group) => group.bookId === targetBookId)?.bookTitle ?? '',
      route: '/book-view',
      bookId: targetBookId,
      openTocLineIndex: lineIndex,
    })
  }

  /**
   * The text's context menu, "commentaries on this paragraph": the commentary panel on this line
   * (the open one, else the bottom one), at the commentator picked; none picked = the line's list.
   */
  function showCommentatorOnLine(lineId: number, commentaryBookId?: number) {
    const slot = COMMENTARY_SLOTS.find((s) => panels[s].visible.value) ?? 'bottom'
    const sameLine = panels[slot].visible.value && commentaryLineId.value === lineId
    panels[slot].visible.value = true
    if (commentaryBookId != null) panels[slot].pinExplicitly(commentaryBookId)
    // "Every commentary" is the list, not one commentary as a whole book.
    else if (panels[slot].single.isOn.value) panels[slot].toggleSingle()
    // A new line reloads the list at the pinned commentator; the same line only needs the jump.
    onLineSelected(lineId, false)
    if (commentaryBookId != null && sameLine)
      commentaryViewRefs[slot]()?.scrollToGroup(commentaryBookId, undefined, undefined, 'context-menu')
  }

  /** The text's context menu, "links": the linked book, at the linked line. */
  function openLinkedBook(targetBookId: number, lineIndex: number | undefined, title: string) {
    paneNavigation.openBookTarget({ title, route: '/book-view', bookId: targetBookId, openTocLineIndex: lineIndex })
  }

  // ── Persistence ───────────────────────────────────────────────────────────

  /**
   * Every panel's persistable state, read at save time by BookViewLinesContent (whose
   * useBookViewLinesSave owns the scroll-position save this rides along with). Plain objects only — the
   * values end up in IndexedDB, which cannot clone a reactive proxy.
   */
  function commentaryPersistState(): CommentaryPanelLiveStates {
    const result: CommentaryPanelLiveStates = {}
    for (const slot of COMMENTARY_SLOTS) {
      const panel = panels[slot]
      const pinned = panel.pinnedCommentaryGroup.value
      result[slot] = {
        visible: panel.visible.value,
        scrollIndex: panel.scrollIndex.value,
        scrollOffset: panel.scrollOffset.value,
        filterState: panel.treeState,
        checkState: serializeCommentaryCheckState(panel.scopeKey),
        pinnedGroup: pinned ? { ...pinned } : null,
        fraction: panel.fraction.value,
        zoom: bookId != null ? bookViewStore.getCommentaryZoom(tabId, bookId, slot) : undefined,
        linkedBook: panel.linked.value
          ? { bookId: panel.linked.value.bookId, title: panel.linked.value.title, tocEntryId: panel.linked.value.savedEntryId() }
          : null,
        single: panel.single.persistState(),
      }
    }
    return result
  }

  /**
   * The TOC panel's persistable state.
   *
   * The tree component only exists while the panel is open, so its inner state is
   * re-snapshotted whenever it is reachable and remembered after it closes —
   * otherwise closing the panel (or saving while it is shut) would persist an
   * empty tree over a good one. `visible` always comes from the live flag.
   */
  let lastTocInnerState: Omit<TocPersistState, 'visible'> | undefined

  function tocPersistState(): TocPersistState {
    const tree = tocTreeRef()
    if (tree) lastTocInnerState = tree.snapshotState()
    return {
      ...lastTocInnerState,
      visible: sidePanel.tocVisible.value,
    }
  }

  // Snapshot on close: the panel's subtree is destroyed by then, so the state has
  // to be taken while the component is still mounted.
  /**
   * The saved TOC state the tree is CREATED with on a session restore - its trees open
   * at their saved rows instead of opening at the active entry and moving. Dropped
   * once the panel closes: a later reopen shows the tree as the reader left it.
   */
  const restoredTocState = shallowRef<TocPersistState | null>(null)

  watch(sidePanel.tocVisible, (visible, wasVisible) => {
    if (wasVisible && !visible) {
      restoredTocState.value = null
      const tree = tocTreeRef()
      if (tree) lastTocInnerState = tree.snapshotState()
    }
  }, { flush: 'sync' })

  // The TOC tab unmounts when the search tab is chosen: keep its state, and create it with
  // that state when the reader comes back to it (as a restored session does).
  watch(sidePanel.mode, (mode, previous) => {
    if (previous !== 'toc' || mode === 'toc' || !sidePanel.tocVisible.value) return
    const tree = tocTreeRef()
    if (tree) lastTocInnerState = tree.snapshotState()
    if (lastTocInnerState) restoredTocState.value = { ...lastTocInnerState, visible: true }
  }, { flush: 'sync' })

  // ── Session restore ───────────────────────────────────────────────────────

  const {
    initialLineIndex, initialScrollTop, initialScrollOffset,
    idbResolved, restoredVersionTitle, restoredPagesView, restoredPages, restore: restoreSession,
  } = useBookViewSessionRestore(
    tabId, bookId, openTocLineIndex, openTocLineOffsetPx,
    panels,
    selectedLineId, commentaryLineId,
    {
      visible: sidePanel.tocVisible,
      stage: (saved) => { restoredTocState.value = saved },
    },
  )

  // ── Alternate versions ──────────────────────────────────────────────────────
  //
  // Persistence stores the version's TITLE, and the list to resolve it against loads
  // asynchronously after the text — so the saved title is applied by a watcher on the
  // list rather than at restore time, whichever of the two lands second.
  //
  // Once only: a `versions` list that arrives after the reader has already picked a
  // version (or deliberately gone back to the merged text) must not overwrite that.
  let versionRestoreDone = false

  watch(versions, (list) => {
    if (versionRestoreDone || list.length === 0) return
    versionRestoreDone = true
    const title = restoredVersionTitle.value
    if (title == null) return
    // A title that no longer resolves — the library changed underneath the saved
    // state — leaves the book in its merged text rather than guessing at a substitute.
    const match = list.find((v) => v.versionTitle === title)
    if (match) setVersion(match.id)
  }, { immediate: true })

  // A saved version needs the list to be matched against: read it once the book says it has versions.
  // Asked again after a failed read (versionReadFailures: bumped after a wait, a few times at most).
  watch(() => [hasVersions.value && idbResolved.value && restoredVersionTitle.value != null, versionReadFailures.value] as const, ([needed, failures]) => {
    void failures // re-run after a failed read's wait (useLines paces and caps it)
    if (needed && !versionRestoreDone) loadVersions()
  }, { immediate: true })

  /** The active version's title, for persistence. null = the merged text. */
  function versionPersistState(): string | null {
    // Not restored yet (the list has not come): keep the saved choice rather than save "merged text".
    if (!versionRestoreDone && restoredVersionTitle.value != null) return restoredVersionTitle.value
    return versions.value.find((v) => v.id === activeVersionId.value)?.versionTitle ?? null
  }

  /** Toolbar handler — switch the text to a version, or back to the merged text. */
  function selectVersion(versionId: number | null) {
    // The reader's own choice from here on; a late-arriving list must not override it.
    versionRestoreDone = true
    setVersion(versionId)
  }

  watch(() => bookId, () => {
    selectedLineId.value = null
    commentaryLineId.value = null
    clearManualSelection()
    // A new book brings its own versions and its own saved title.
    versionRestoreDone = false
  })

  // The book's open (ONE call: metadata + the window the view opens on), fired the moment the
  // opening line is known: at once for a navigation that names its line (the saved state never
  // overrides it), else when the saved place has been read from IndexedDB. Never waits on the TOC.
  watch(
    () => initialLineIndex.value ?? initialScrollTop.value ?? (idbResolved.value ? 0 : undefined),
    (lineIndex) => { if (lineIndex != null) openBook(lineIndex) },
    { immediate: true },
  )

  // The breadcrumb and the active TOC entry of the opening place, however the book was opened.
  syncOpeningPlace(() =>
    initialLineIndex.value ?? initialScrollTop.value ?? (idbResolved.value ? 0 : undefined))

  // Set on unmount: restoreSession() awaits IndexedDB, and its continuation must not act for a closed tab.
  let unmounted = false

  onMounted(async () => {
    // A library search's hit opens with its bar already showing, so the bar's own focus-on-show never fires: the caret goes
    // in it here, before the lines open (they take the focus only when no input has it). From the side panel the focus stays in the panel.
    if (openedSearchQuery && !openedSearchKeepsFocus) void nextTick(() => searchBarRef()?.focus())
    await restoreSession()
    isSessionRestored = true
    if (unmounted) return // tab closed while restore awaited IndexedDB
    // after the session restore: a commentary search comes back only when its panel is open again
    if (!openedSearchQuery) findBar.restore()
  })

  // Register the TOC bridge synchronously at setup so the title bar breadcrumb
  // can read tocEntries immediately when the tab becomes active, without waiting
  // for onMounted (which runs after an async restoreSession await).
  const tocBridge: TocBridge = {
    get tocEntries() { return tocEntries.value },
    navigateToEntry: (entry) => onTocSelect(entry),
  }
  bookViewStore.registerTocBridge(tabId, tocBridge)

  onBeforeUnmount(() => {
    // The page's own hook runs before its children unmount: the TOC tree is still
    // there. The lines pane saves the TOC in ITS unmount, after the tree has gone -
    // without this snapshot a tab switch saved only `visible`.
    const tocTree = tocTreeRef()
    if (tocTree) lastTocInnerState = tocTree.snapshotState()

    unmounted = true

    // Both the bridge and tocPath are keyed by tab, and an in-place navigation
    // mounts the next book before this one tears down — so only clear what we
    // still own, or we wipe the incoming book's breadcrumb state.
    const stillOurs = bookViewStore.getTocBridge(tabId) === tocBridge
    if (stillOurs) paneNavigation.updateActiveTab({ tocPath: undefined })
    bookViewStore.unregisterTocBridge(tabId, tocBridge)
  })

  // The search query intentionally survives closing the search bar (in-session,
  // per-tab) so reopening restores it. Results are hidden while the bar is closed
  // via the searchVisible-gated props in BookViewPage, so no clear() here.

  // ── Public API ────────────────────────────────────────────────────────────

  return {
    // store state
    toolbarPosition,
    toolbarVisible: computed(() => bookViewStore.getToolbarVisible()),
    // tab data
    searchHighlightLineIndex, searchHighlightOffset, searchHighlightMarks, searchHighlightTerms,
    openNoteIndex,
    // book metadata
    bookHasTeamim,
    bookIsCommentary,
    bookProtection,
    publisherBanner,
    // alternate versions (empty for most books — the toolbar control hides)
    hasVersions, versions, activeVersionId, selectVersion, versionPersistState, loadVersions, loadHebrewBooksEditions,
    // scanned editions: catalog suggestions on HebrewBooks, and Otzaria's tractate PDF (Talmud)
    hebrewBooksEditions, hebrewBooksTalmudPdfPath, hebrewBooksTalmudPdfDownloadable,
    // UI state
    selectedLineId,
    searchMode: searchPanel.searchMode,
    searchOptions,
    activeTocEntryId,
    restoredTocState,
    activeAltTocEntryId,
    tocVisible: sidePanel.tocVisible,
    sidePanelVisible: sidePanel.sidePanelVisible,
    sidePanelToggleButtonEl: sidePanel.sidePanelToggleButtonEl,
    searchVisible: searchPanel.searchVisible,
    // the two commentary panels
    panels,
    anyCommentaryVisible,
    openCommentarySlots,
    commentaryPersistState,
    tocPersistState,
    // data
    tabId, bookId,
    lineDecorations,
    lines, linesRevision, ensureLines, readLines, hasCommentaries, hasRelatedBooks, hasToc, tocLoaded,
    tocEntries, tocSearchTree, altTocSections, altTocPane, tocLoading, tocError,
    altTocLabelMap, selectedSectionLineIds, manualSelectionLineIds,
    // commentary annotation (hoisted — survive v-if toggle)
    getHighlightsForLine, applyHighlight, clearHighlight,
    getNotesForLine, createNote, updateNote, deleteNote,
    scheduleWordLinkAnchorsLoad,
    getCommentaryLineNotesForLine, scheduleLineNotesLoad,
    prepareCommentaryExportData, prepareCommentaryExportTargets, resolveCommentaryWordLinkTarget,
    commentaryTocPaths,
    // export
    bookTitle,
    // scroll / search state
    currentScrollLineIndex,
    idbResolved, restoredPagesView, restoredPages, initialLineIndex, initialScrollTop, initialScrollOffset,
    flashOpenLine,
    openPassage,
    activeMatchCount: searchPanel.activeMatchCount,
    activeMatchIdx: searchPanel.activeMatchIdx,
    contentSearch,
    // handlers
    onLinesScrolled, onLinesMoveEnd, onTocSelect, onAltTocSelect,
    onLineSelected, onNavigateSection, navigateToAdjacentTocSection, scrollOneLine,
    openBookTarget,
    showCommentatorOnLine,
    openLinkedBook,
    openContentSearch: searchPanel.openContentSearch,
    closeSearch: searchPanel.closeSearch,
    tocKeepsFocus,
    openCommentarySearch: searchPanel.openCommentarySearch,
    toggleSearch: searchPanel.toggleSearch,
    onQueryChange: searchPanel.onQueryChange,
    onSearchNext: searchPanel.onSearchNext,
    onSearchPrev: searchPanel.onSearchPrev,
    onModeChange: searchPanel.onModeChange,
    toggleTocPanel: sidePanel.toggleTocPanel,
    toggleSearchPanel: sidePanel.toggleSearchPanel,
    sideMode: sidePanel.mode,
    onSideQueryChange: searchPanel.onSideQueryChange,
    onSideStep: searchPanel.onSideStep,
    selectContentMatch: searchPanel.selectContentMatch,
    closeSidePanel: sidePanel.closeSidePanel,
    getActiveTocEntry, getActiveAltTocEntry, getTocPath, getAltTocPaths,
  }
}
