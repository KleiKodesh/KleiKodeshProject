import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { NO_FILE, useLocalFileStore } from '@/stores/localFileStore'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { searchResultOpensNewTab } from '@/composables/useOpenInNewTab'

/** Where a search result opens: a new tab, the current tab, or the other pane of the results' own split tab. */
export type SearchResultPlace = 'tab' | 'current' | 'split'

/**
 * Opens a full-text search result (library, user space, HebrewBooks) at `place` (placeFor): a new tab, the current
 * tab (Back returns to the results), or the other pane of the current tab, beside the results. `targetTabId` is the current
 * tab as it was at the click: in the side panel, the main area's active tab. `opened` gets the id of the tab it landed in -
 * later than this call when a PDF with unsaved edits stood there and the reader is asked first, never when they refuse.
 * Returns whether it opened at once (false: that question is on screen, so the focus is the question's).
 */
export function useOpenSearchResult() {
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()
  const localFileStore = useLocalFileStore()

  /**
   * Where a click on a result of this page opens. In a split tab: beside the results, in the other pane (Ctrl/middle-click:
   * a new tab). Else as the search bar's toggle says (searchResultOpensNewTab) - in the side panel too, which is no pane.
   */
  function placeFor(withModifier: boolean): SearchResultPlace {
    if (tabStore.otherPaneOf(paneNavigation.activeTabId)) return withModifier ? 'tab' : 'split'
    return searchResultOpensNewTab(withModifier) ? 'tab' : 'current'
  }

  function openSearchResult(
    place: SearchResultPlace,
    destination: Omit<Tab, 'id'>,
    { targetTabId = paneNavigation.openTargetTabId, opened }: { targetTabId?: string; opened?: (tabId: string) => void } = {},
  ): boolean {
    if (place === 'tab') {
      // Opened on its own line: `opened?.(...)` without a callback never evaluates its argument.
      const { id } = paneNavigation.openTab(destination)
      opened?.(id)
      return true
    }
    // Nothing of the document shown there before stays on the tab. The nonce shows another hit in the same document too.
    const patch = {
      bookId: undefined, ...NO_FILE, isOtzariaAddin: false,
      pdfInitialOutlineTarget: undefined, pdfInitialPage: undefined, pdfInitialSearch: undefined, fastDocViewInitialHit: undefined,
      ...destination, navNonce: tabStore.nextNavNonce(),
    }
    const landsIn = place === 'split' ? tabStore.otherPaneOf(targetTabId) : targetTabId
    const show = () => {
      if (landsIn) localFileStore.releaseTabFile(landsIn)
      if (place === 'split') {
        const id = tabStore.showBeside(targetTabId, patch)
        if (id) opened?.(id)
        return
      }
      tabStore.updateTab(targetTabId, patch)
      opened?.(targetTabId)
    }
    if (landsIn && tabStore.guardPdfLeave(landsIn, show)) return false
    show()
    return true
  }

  return { placeFor, openSearchResult }
}
