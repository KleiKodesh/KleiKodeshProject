import { onBeforeUnmount, onScopeDispose } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import type { Tab } from '@/stores/tabStore'
import { navigatesDestinationsInPlace } from '@/webview-host/bridge'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'

/**
 * Keeps a search page's query on its tab. The page unmounts on every switch away:
 *  - Tab SWITCH, or a NEW tab opened with Ctrl+click: the tab is still this page's route, so the query is
 *    saved on it and restored when the user comes back (the page restores it on mount).
 *  - In-place NAVIGATION (a result opened in this tab): the route has already changed, so the query is
 *    stale and is cleared, not saved. Except where every page opens in the one tab (Word, dev): there
 *    the nav button returns to the page as it was left, so it is saved too.
 * Saved as well when the page goes hidden or closes, so a restart brings it back.
 */
export function useTabSearchQuery(options: {
  /** The route this page is mounted on. */
  route: string
  /** The tab field holding the query. */
  field: 'booksSearchQuery' | 'notebooksSearchQuery' | 'hebrewBooksSearchQuery' | 'fileSearchQuery'
  query: () => string
}) {
  const tabId = usePaneNavigation().activeTabId
  const tabStore = useTabStore()
  function save() {
    const keep = navigatesDestinationsInPlace || tabStore.tabOrStandIn(tabId)?.route === options.route
    tabStore.updateTab(tabId, { [options.field]: keep ? options.query() || undefined : undefined } as Partial<Tab>)
  }
  onScopeDispose(registerPositionCapture(save, tabId))
  onBeforeUnmount(save)
}
