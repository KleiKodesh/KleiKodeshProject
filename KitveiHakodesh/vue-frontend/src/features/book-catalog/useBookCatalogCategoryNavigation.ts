import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'

/**
 * Opens the book catalog at a given category — the usual '/books' destination
 * navigation, then the category id stamped on the tab it lands on.
 * BookCatalogPage consumes the stamp (tab.catalogCategoryId) and walks to it.
 *
 * The stamp goes to the REAL tab the catalog opened in (openTargetTabId), not the page's
 * own: from the rail's side panel the page's own tab is the panel's stand-in, and the
 * catalog tab would open at its root.
 */
export function useBookCatalogCategoryNavigation() {
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()

  function openCatalogCategory(categoryId: number, openInNewTab: boolean): void {
    paneNavigation.navigateToDestination('/books', openInNewTab)
    tabStore.updateTab(paneNavigation.openTargetTabId, { catalogCategoryId: categoryId })
  }

  return { openCatalogCategory }
}
