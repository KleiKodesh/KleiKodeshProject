import { computed } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useBookViewStore } from '@/stores/bookViewStore'

/**
 * The clean-text options (CLEAN_TEXT bits) in force for the book of the tab this component is
 * drawn in: 0 while the cleaning is paused (Ctrl+Shift+D). Call it in setup: the tab and book are
 * captured then, so a tab in the background keeps reading its own book's choice. Without a book
 * (FastDocView) it is the global last choice.
 */
export function useBookCleanTextOptions() {
  const { tabId, bookId, bookViewStore } = captureBook()
  return computed({
    get: () => bookViewStore.getCleanOptions(tabId, bookId),
    set: (value: number) => bookViewStore.setCleanOptions(tabId, bookId, value),
  })
}

/**
 * The switches' side of the same choice: the saved options (ignoring a pause), and the session-only
 * pause itself. Setting the options ends a pause.
 */
export function useBookCleanTextSwitches() {
  const { tabId, bookId, bookViewStore } = captureBook()
  const savedOptions = computed({
    get: () => bookViewStore.getSavedCleanOptions(tabId, bookId),
    set: (value: number) => bookViewStore.setCleanOptions(tabId, bookId, value),
  })
  const paused = computed({
    get: () => bookViewStore.isCleanPaused(tabId, bookId),
    set: (value: boolean) => bookViewStore.setCleanPaused(tabId, bookId, value),
  })
  return { savedOptions, paused }
}

function captureBook() {
  const paneNavigation = usePaneNavigation()
  const bookViewStore = useBookViewStore()
  const tabId = paneNavigation.activeTabId
  const bookId = paneNavigation.activeTab.route === '/book-view' ? paneNavigation.activeTab.bookId : null
  return { tabId, bookId, bookViewStore }
}
