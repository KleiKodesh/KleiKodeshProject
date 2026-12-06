import { computed } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useBookViewStore } from '@/stores/bookViewStore'
import type { BookFontField, BookFontOverrides } from '@/stores/bookFont'

/**
 * The font values in force for the book of the tab this component is drawn in: the book's own
 * choices (the toolbar's font dropdown) over the global settings. Call it in setup: the tab and
 * book are captured then, so a tab in the background keeps reading its own book's values.
 * Without a book (FastDocView) it is the global settings.
 */
export function useBookFont() {
  const paneNavigation = usePaneNavigation()
  const bookViewStore = useBookViewStore()
  const tabId = paneNavigation.activeTabId
  const bookId = paneNavigation.activeTab.route === '/book-view' ? paneNavigation.activeTab.bookId ?? null : null

  const values = computed(() => bookViewStore.getBookFont(tabId, bookId))
  const own = computed(() => (bookId == null ? undefined : bookViewStore.ownBookFont(tabId, bookId)))
  const hasOwn = computed(() => !!own.value && Object.keys(own.value).length > 0)

  /** A v-model for one field: reads the value in force, writes the book's own choice. */
  function field<K extends BookFontField>(name: K) {
    return computed({
      get: () => values.value[name] as Required<BookFontOverrides>[K],
      set: (value: Required<BookFontOverrides>[K]) => {
        if (bookId != null) bookViewStore.setBookFontField(tabId, bookId, name, value)
      },
    })
  }

  /** "Set as default": the book's values become the settings page's, and the book follows them again. */
  function makeDefault() {
    if (bookId != null) bookViewStore.makeBookFontDefault(tabId, bookId)
  }

  /** "Reset": drop the book's own choices; it follows the settings page's values again. */
  function reset() {
    if (bookId != null) bookViewStore.resetBookFont(tabId, bookId)
  }

  return { values, own, hasOwn, field, makeDefault, reset }
}
