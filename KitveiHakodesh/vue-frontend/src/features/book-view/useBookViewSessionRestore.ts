/**
 * Restores per-book view state from IDB on mount: scroll position, selected line,
 * zoom, auto-sync setting, and - for EACH commentary panel - whether it was open,
 * its scroll position, filter and pinned book.
 *
 * Two sources feed this, and the per-panel state comes from both:
 *   - `BookState`    per tab + book. Always used.
 *   - `LastReadState` per book, tab-independent. Used when the reader turned on
 *     "remember my last place in a book", or when this tab has been in this book
 *     before (so reopening the same book in a NEW tab starts clean when the
 *     setting is off).
 *
 * Also exposes where the lines pane OPENS: `initialLineIndex` (a requested line) or
 * `initialScrollTop` / `initialScrollOffset` (the saved place). A WindowedScroller
 * takes its start row as an argument of its creation, so the lines pane is created
 * only once `idbResolved` is true - by then these three are final. Nothing lands on
 * a saved position afterwards.
 */
import { ref } from 'vue'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { COMMENTARY_SLOTS } from './bookViewTypes'
import type { Ref } from 'vue'
import type { BookState } from '@/stores/tabStatePersistence'
import type {
  CommentaryPanelPersistState,
  CommentaryPanelPersistStates,
  CommentarySlot,
  CommentaryTreeState,
  CommentaryTreeStatePersist,
  TocPersistState,
  PinnedCommentaryGroup,
  SideEditionPersistState,
} from './bookViewTypes'
import {
  hasCommentaryCheckState,
  hydrateCommentaryCheckState,
  isCommentaryBookUnchecked,
} from './commentary/uncheckedCommentaryBooks'
import { logged } from '@/utils/errorLog'

/** The slice of a commentary panel that session restore writes into. */
export interface RestorableCommentaryPanel {
  scopeKey: string
  visible: Ref<boolean>
  scrollIndex: Ref<number | null>
  scrollOffset: Ref<number | null>
  fraction: Ref<number>
  treeState: CommentaryTreeState
  restorePin: (group: PinnedCommentaryGroup) => void
}

/** What session restore needs in order to bring the TOC panel back. */
export interface RestorableToc {
  visible: Ref<boolean>
  /**
   * Hands the saved inner state over BEFORE the panel is shown, so the tree is
   * created at its saved row (the start row is an argument of creation).
   */
  stage: (saved: TocPersistState) => void
}

export function useBookViewSessionRestore(
  tabId: string,
  bookId: number | undefined,
  openTocLineIndex: number | undefined,
  /**
   * Pixels into that line, when the navigation is a return to an exact place (Back,
   * a recents row) rather than a jump to a line's start. Undefined = the line's start.
   */
  openTocLineOffsetPx: number | undefined,
  panels: Record<CommentarySlot, RestorableCommentaryPanel>,
  selectedLineId: Ref<number | null>,
  commentaryLineId: Ref<number | null>,
  toc?: RestorableToc,
) {
  const tabStore = useTabStore()
  const bookViewStore = useBookViewStore()
  const settingsStore = useSettingsStore()

  // A requested LINE opens at its start (`initialLineIndex`); an exact PLACE to return
  // to opens like a saved place does (`initialScrollTop` + offset). Either way the
  // saved state below does not override it.
  const isExactPlace = openTocLineIndex != null && openTocLineOffsetPx != null
  const initialLineIndex = ref<number | undefined>(isExactPlace ? undefined : openTocLineIndex)
  const initialScrollTop = ref<number | undefined>(isExactPlace ? openTocLineIndex : undefined)
  const initialScrollOffset = ref<number>(isExactPlace ? openTocLineOffsetPx! : 0)
  /**
   * The saved state has been read (or could not be): the lines pane's start row is
   * final. BookViewPage creates the lines pane on this - see the file comment.
   */
  const idbResolved = ref(false)
  /** The saved version's title, or null for the merged text. Applied by useBookView. */
  const restoredVersionTitle = ref<string | null>(null)
  /** The saved side-by-side HebrewBooks edition, or null for none. Applied by BookViewPage. */
  const restoredSideEdition = ref<SideEditionPersistState | null>(null)
  /** The saved Pages view choice: the tab's own save, else the book's last-read one. Applied by BookViewPage. */
  const restoredPagesView = ref(false)
  /** The tab's saved Pages view choices (fit, paper, arrangement), or null for none. Applied by BookViewPage. */
  const restoredPages = ref<NonNullable<BookState['pages']> | null>(null)

  /** Resolved per-panel saved state, filled by _applyRestoreData. */
  let _restoredPanels: CommentaryPanelPersistStates = {}

  const _idbPromise: Promise<void> = bookId == null
    ? Promise.resolve()
    : (() => {
        return Promise.all([
          tabStore.getBookViewState(tabId, bookId),
          tabStore.getLastReadPos(bookId),
        ]).then(([bookSaved, lastRead]) => {
          _restoredPanels = _applyRestoreData(bookSaved ?? null, lastRead ?? null)
        })
      })()

  // A failed read still opens the book - at the requested line, or at the top.
  _idbPromise.catch(logged('useBookViewSessionRestore: useBookViewSessionRestore')).then(() => { idbResolved.value = true })

  function _applyRestoreData(
    bookSaved: Awaited<ReturnType<typeof tabStore.getBookViewState>>,
    lastRead: Awaited<ReturnType<typeof tabStore.getLastReadPos>>,
  ): CommentaryPanelPersistStates {
    // When resumeLastRead is off, only use lastRead as a fallback if there is
    // already a per-tab bookSaved entry — i.e. the user has visited this book
    // in this tab before. Opening the same book in a brand-new tab should start
    // from scratch when the setting is disabled.
    const useLastRead = settingsStore.resumeLastRead || bookSaved != null
    const restoredLineId = bookSaved?.selectedLineId ?? (useLastRead ? lastRead?.selectedLineId : undefined)

    // Text zoom falls back to last-read like everything else — the commentary
    // panels' zoom already travels inside commentaryPanels, so without the
    // fallback reopening a book restored their zoom but reset the text's.
    const restoredZoom = bookSaved?.zoom ?? (useLastRead ? lastRead?.zoom : undefined)
    if (restoredZoom != null) bookViewStore.setLinesZoom(tabId, bookId!, restoredZoom)

    // This book's clean-text choice, same rule as the zoom. None saved = follows the global choice.
    const restoredClean = bookSaved?.cleanTextOptions ?? (useLastRead ? lastRead?.cleanTextOptions : undefined)
    if (restoredClean != null) bookViewStore.restoreCleanOptions(tabId, bookId!, restoredClean)

    // This book's own font choices, same rule. None saved = follows the global settings.
    const restoredFont = bookSaved?.fontOverrides ?? (useLastRead ? lastRead?.fontOverrides : undefined)
    if (restoredFont != null) bookViewStore.restoreBookFont(tabId, bookId!, restoredFont)

    // The alternate version, by title. Only recorded here — the version list it has
    // to be matched against loads asynchronously and may arrive either side of this,
    // so useBookView applies it once both are in hand.
    restoredVersionTitle.value = bookSaved?.versionTitle ?? (useLastRead ? lastRead?.versionTitle ?? null : null)
    // The side-by-side edition. The PICK falls back to last-read even with resumeLastRead
    // off - which edition a reader chose for a book is a preference about the book, so
    // a new tab or a restart shows it again. The column width is layout, and follows the
    // same rule as everything else here.
    const savedSideEdition = bookSaved?.sideEdition ?? (useLastRead ? lastRead?.sideEdition : undefined)
    const pickedEditionId = savedSideEdition?.editionId ?? lastRead?.sideEdition?.editionId ?? null
    restoredSideEdition.value = savedSideEdition || pickedEditionId != null
      ? { editionId: pickedEditionId, fraction: savedSideEdition?.fraction ?? null }
      : null
    // Lines or pages: a tab's own save (pagesView absent = lines) wins over last-read.
    restoredPagesView.value = bookSaved ? bookSaved.pagesView === true : useLastRead && lastRead?.pagesView === true
    restoredPages.value = bookSaved?.pages ?? null
    // autoSelectTopLine is deliberately NOT restored here. It is a single app-wide
    // preference (one ref, persisted in localStorage, toggled from the toolbar) — there is
    // no per-tab storage for it, so writing a per-(tab, book) snapshot into it does not
    // restore anything, it flips the setting for every other tab and the other split pane.
    // The field stays in the saved state as a record of what was in force at the time.

    // Per-panel state: the tab's own save wins, then the book's last-read save.
    // Merged per slot rather than per field so a panel never restores half of one
    // save and half of the other.
    const resolved: CommentaryPanelPersistStates = {}
    for (const slot of COMMENTARY_SLOTS) {
      const saved =
        bookSaved?.commentaryPanels?.[slot] ??
        (useLastRead ? lastRead?.commentaryPanels?.[slot] : undefined)
      if (saved) resolved[slot] = saved
    }

    for (const slot of COMMENTARY_SLOTS) {
      const saved = resolved[slot]
      if (!saved) continue
      const panel = panels[slot]

      // Check-tree first: _applyFilterState derives every isChecked from it.
      // Skipped when the scope already has live state — the reader has been in
      // this panel during this session (a tab switch remounts the view), and
      // their current ticks outrank the last save.
      if (!hasCommentaryCheckState(panel.scopeKey)) {
        hydrateCommentaryCheckState(panel.scopeKey, saved.checkState)
      }

      if (saved.filterState) _applyFilterState(panel, saved.filterState)

      // Reopen a panel that was open, whether or not a line came back with it.
      // It used to require a restored line, which silently dropped every panel
      // for a reader who had opened one while scrolling without ever clicking a
      // line. A panel with no line simply shows its empty state, and the
      // hasCommentaries watcher in useBookViewCommentaryPanel closes it outright
      // when the book has no commentary at all.
      if (saved.visible) panel.visible.value = true
    }

    // The TOC panel. Unlike the commentary panels this does NOT wait on a restored
    // line — the TOC is how a reader finds a line in the first place, so a book
    // opened without one should still come back with the panel they left open.
    const savedToc = bookSaved?.toc ?? (useLastRead ? lastRead?.toc : undefined)
    if (savedToc && toc) {
      if (savedToc.visible) {
        // Staged first: the tree mounts with it as its initial state when the panel shows.
        toc.stage(savedToc)
        toc.visible.value = true
      }
    }

    if (restoredLineId != null) {
      selectedLineId.value = restoredLineId
      // Deliberately NOT commentaryLineId: that would load the commentary list
      // before line chunks have finished loading. Each panel sets it when it first becomes visible.
    }

    if (openTocLineIndex == null) {
      const scrollIndex = bookSaved?.scrollIndex ?? (useLastRead ? lastRead?.scrollIndex : undefined)
      const scrollOffset = bookSaved?.scrollOffset ?? (useLastRead ? lastRead?.scrollOffset : undefined)
      if (scrollIndex != null) {
        initialScrollTop.value = scrollIndex
        initialScrollOffset.value = scrollOffset ?? 0
      }
    }

    return resolved
  }

  function _applyFilterState(panel: RestorableCommentaryPanel, saved: CommentaryTreeStatePersist) {
    // Only the reader's own input is restored. The visibility list itself is NOT:
    // syncVisibilityList rebuilds it from the live commentary groups as soon as they
    // load, and which entries are ticked comes from the check-tree hydrated from
    // `checkState` above — so seeding the list here buys nothing and costs a flash of
    // rows the restored data cannot fully describe (it has no book titles).
    panel.treeState.searchQuery = saved.searchQuery
    panel.treeState.tokens = saved.tokens ?? []
  }

  function _seedPanel(slot: CommentarySlot, saved: CommentaryPanelPersistState) {
    const panel = panels[slot]

    if (saved.zoom != null) bookViewStore.setCommentaryZoom(tabId, bookId!, slot, saved.zoom)
    if (saved.fraction != null) panel.fraction.value = saved.fraction
    if (saved.pinnedGroup != null) panel.restorePin(saved.pinnedGroup)

    // Publish the persisted place into the panel's refs. This is ALL session restore
    // does for commentary scroll: the place is what the panel's scroller is CREATED
    // at, when the commentary list has loaded (CommentaryView / useCommentaryScroll.
    // startRow). Nothing moves a panel to it afterwards. The list needs a service
    // round trip that cannot even start before this runs, so the place is always
    // there in time.
    if (saved.scrollIndex == null || saved.scrollOffset == null) return
    // A user line-click before the IDB read resolves sets commentaryLineId and
    // invalidates any saved position — don't overwrite that with stale values.
    if (commentaryLineId.value != null) return
    panel.scrollIndex.value = saved.scrollIndex
    panel.scrollOffset.value = saved.scrollOffset
  }

  async function restore(): Promise<void> {
    if (bookId == null) return
    await _idbPromise
    for (const slot of COMMENTARY_SLOTS) {
      const saved = _restoredPanels[slot]
      if (saved) _seedPanel(slot, saved)
    }
  }

  return { initialLineIndex, initialScrollTop, initialScrollOffset, idbResolved, restoredVersionTitle, restoredSideEdition, restoredPagesView, restoredPages, restore }
}
