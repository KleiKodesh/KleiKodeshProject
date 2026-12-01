import { onBeforeUnmount } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import type { Tab } from '@/stores/tabStore'

/**
 * Keeps a search page's query on its tab. The page unmounts on every switch away:
 *  - Tab SWITCH, or a NEW tab opened with Ctrl+click: the tab is still this page's route, so the query is
 *    saved on it and restored when the user comes back (the page restores it on mount).
 *  - In-place NAVIGATION (a result opened in this tab): the route has already changed, so the query is
 *    stale and is cleared, not saved.
 */
export function useTabSearchQuery(options: {
  /** The route this page is mounted on. */
  route: string
  /** The tab field holding the query. */
  field: 'booksSearchQuery' | 'hebrewBooksSearchQuery' | 'fileSearchQuery'
  query: () => string
}) {
  const tabId = usePaneNavigation().activeTabId
  const tabStore = useTabStore()
  onBeforeUnmount(() => {
    const stillHere = tabStore.tabs.find((t) => t.id === tabId)?.route === options.route
    tabStore.updateTab(tabId, { [options.field]: stillHere ? options.query() || undefined : undefined } as Partial<Tab>)
  })
}
