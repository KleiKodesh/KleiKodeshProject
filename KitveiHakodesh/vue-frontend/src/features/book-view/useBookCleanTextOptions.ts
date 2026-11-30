import { computed } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useBookViewStore } from '@/stores/bookViewStore'

/**
 * The clean-text options (CLEAN_TEXT bits) in force for the book of the tab this component is
 * drawn in. Call it in setup: the tab and book are captured then, so a tab in the background
 * keeps reading its own book's choice. Without a book (FastDocView) it is the global last choice.
 */
export function useBookCleanTextOptions() {
  const paneNavigation = usePaneNavigation()
  const bookViewStore = useBookViewStore()
  const tabId = paneNavigation.activeTabId
  const bookId = paneNavigation.activeTab.route === '/book-view' ? paneNavigation.activeTab.bookId : null
  return computed({
    get: () => bookViewStore.getCleanOptions(tabId, bookId),
    set: (value: number) => bookViewStore.setCleanOptions(tabId, bookId, value),
  })
}
