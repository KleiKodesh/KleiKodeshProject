/**
 * The main text's position save: the reader's place in the book, with everything saved beside
 * it (zoom, clean text, fonts, the commentary panels, the TOC panel, the version), per tab +
 * book and as the book's last-read record. The place itself is the lines view's
 * (useBookViewLinesScroll); only the main text saves it here - a commentary shown in a panel's
 * single mode is saved with its panel's state.
 */
import { watch, onBeforeUnmount } from 'vue'
import { watchDebounced } from '@vueuse/core'
import type { Ref } from 'vue'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { peekBookViewState } from '@/stores/tabStatePersistence'
import { COMMENTARY_SLOTS } from '../bookViewTypes'
import type {
  CommentaryPanelLiveStates,
  CommentaryPanelPersistStates,
  CommentaryTreeState,
  CommentaryTreeStatePersist,
  TocPersistState,
} from '../bookViewTypes'
import type { useTabStore } from '@/stores/tabStore'
import type { useBookViewStore } from '@/stores/bookViewStore'

/** What only the save needs, beside the lines view's own props. */
export interface BookViewLinesSaveProps {
  /**
   * Both commentary panels' persistable state, read at save time.
   *
   * A getter rather than eight pass-through props: this composable owns none of it
   * and only ferries it to IDB alongside the scroll position it does own. The
   * panels themselves own it - see useCommentaryPanelSlot.
   */
  commentaryPersistState?: () => CommentaryPanelLiveStates
  /** The TOC panel's state, read at save time like the commentary panels'. */
  tocPersistState?: () => TocPersistState
  /** The side panel is open: saved as soon as it opens or closes. */
  tocVisible?: boolean
  /**
   * The alternate version the text is being read in, by versionTitle — read at save
   * time like the panels above. null = the book's merged text.
   */
  versionPersistState?: () => string | null
}

export interface BookViewLinesSaveStoreRefs {
  tabStore: ReturnType<typeof useTabStore>
  bookViewStore: ReturnType<typeof useBookViewStore>
  zoom: Ref<number>
  tabId: string
  bookId: number
}

export function useBookViewLinesSave(
  /** The lines view, null until it is mounted (then there is no place to save yet). */
  view: () => {
    isPositionSaveHeld: () => boolean
    savablePosition: () => { scrollIndex: number; scrollOffset: number } | null
  } | null,
  props: BookViewLinesSaveProps & { commentaryVisible?: boolean; selectedLineId?: number | null },
  { tabStore, bookViewStore, zoom, tabId, bookId }: BookViewLinesSaveStoreRefs,
) {
  const isSaveHeld = () => view()?.isPositionSaveHeld() ?? true

  /** Copy for storage: the reader's custom groups only — see CommentaryTreeStatePersist. */
  function cloneFilterState(state: CommentaryTreeState): CommentaryTreeStatePersist {
    return state.groups.length
      ? { groups: state.groups.map((group) => ({ name: group.name, books: group.books.map((book) => ({ ...book })) })) }
      : {}
  }

  /** Every panel's state for this save. */
  function commentaryPanelsForSave(): CommentaryPanelPersistStates {
    const live = props.commentaryPersistState?.() ?? {}
    const result: CommentaryPanelPersistStates = {}
    for (const slot of COMMENTARY_SLOTS) {
      const panel = live[slot]
      if (!panel) continue
      result[slot] = {
        ...panel,
        filterState: panel.filterState ? cloneFilterState(panel.filterState) : undefined,
      }
    }
    return result
  }

  // Returns the last-read put so a host flush (persistenceFlush.ts) can wait for it;
  // every other caller is fire-and-forget. The per-tab state put is the same kind of
  // write to the same driver, so one of the two is enough to wait on.
  function savePos(ignoreHold = false): Promise<void> | undefined {
    // Mid-flight programmatic positions are transient — persisting one would
    // overwrite the reader's real place with wherever a jump happened to be
    // passing through.
    if (!ignoreHold && isSaveHeld()) return
    const position = view()?.savablePosition()
    if (!position) return

    const commentaryPanels = commentaryPanelsForSave()
    const toc = props.tocPersistState?.()
    const versionTitle = props.versionPersistState?.() ?? null

    const cleanTextOptions = bookViewStore.ownCleanOptions(tabId, bookId)
    const fontOverrides = bookViewStore.ownBookFont(tabId, bookId)

    tabStore.setBookViewState(tabId, bookId, {
      ...position,
      selectedLineId: props.selectedLineId,
      zoom: zoom.value,
      cleanTextOptions,
      fontOverrides,
      commentaryPanels,
      toc,
      versionTitle,
      // the Pages view's own choices (fit, paper, arrangement) stay while the lines view is shown
      pages: peekBookViewState(tabId, bookId)?.pages,
    })
    return tabStore.setLastReadPos(bookId, {
      ...position,
      selectedLineId: props.selectedLineId,
      // Zoom rides along here too, so reopening a book in a new tab restores the
      // text zoom and not just the commentary panels'.
      zoom: zoom.value,
      cleanTextOptions,
      fontOverrides,
      commentaryPanels,
      toc,
      versionTitle,
    })
  }

  // The side panel opened or closed: saved now (no scroll may follow before a tab switch).
  watch(() => props.tocVisible, () => { void savePos() })

  watch(
    () => props.commentaryVisible,
    (visible) => { if (!visible) savePos() },
  )

  // The book's own font choices are saved when they change: nothing else (a scroll, a
  // tab switch) is sure to follow a change made in the toolbar's font dropdown.
  // Debounced: a slider drag changes it on every step.
  watchDebounced(
    () => bookViewStore.ownBookFont(tabId, bookId),
    () => { void savePos() },
    { debounce: 300 },
  )

  // Hidden / reload / close in the browser, window.__khsFlushPersistence in the
  // WebView2 hosts (which fire none of those), and the tab's own close (by tab id)
  // all take the position through this one registration - see persistenceFlush.ts
  // for why the position must be captured BEFORE the coalesced stores flush.
  let lastCaptureSuppressed = false
  const unregisterHostFlush = registerPositionCapture(() => {
    lastCaptureSuppressed = isSaveHeld()
    return savePos()
  }, tabId)

  onBeforeUnmount(() => {
    unregisterHostFlush()
    // Runs before the lines view itself unmounts: its rows are still there to be read.
    // A view leaving while its tab stays open (tab switch, navigation within the
    // tab) has only this save. A closed tab's view unmounts after the tab has left
    // the list, and the close already captured this same position (disposeClosedTab
    // -> capturePositionsForTab): saving again would only repeat the last-read put
    // (the per-tab put the store drops anyway). The one exception is a close that
    // fell inside a suppressed window - that capture wrote nothing, so this is its
    // save, as it was before the close-time capture existed.
    // The view is leaving: whatever it shows last is where the reader is, so the
    // hold does not apply (as before, when the unmount released it).
    if (tabStore.isOpenTab(tabId) || lastCaptureSuppressed) savePos(true)
  })
}
