import { ref, computed, watch } from 'vue'
import { t } from '@/i18n'
import { useDebounceFn } from '@vueuse/core'
import { useHebrewBooksHistoryStore, hebrewBooksHistoryRevision } from '@/stores/hebrewBooksHistoryStore'
import { searchHbCatalog, getHbPdfUrl, type HebrewBook } from './hebrewBooksCatalog'
import { useLocalFileStore } from '@/stores/localFileStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useSettingsStore } from '@/stores/settingsStore'
import type { HebrewBooksEdition } from '@/webview-host/queries.types'
import { triggerHbDownload, triggerHbSaveAs, checkHbLocalFiles, revealHbLocalFile } from '@/webview-host/bridge'
import { logged } from '@/utils/errorLog'
import type { FilterPillItem } from '@/components/FilterPills.vue'

/** An edition as the HebrewBooks book record the history and download flow key on. */
export function editionAsHebrewBook(edition: HebrewBooksEdition): HebrewBook {
  const { id, title, author, printingPlace, printingYear, pages } = edition
  return { id, title, author, printingPlace, printingYear, pages, categories: '' }
}

export function useHebrewBooks() {
  const localFileStore = useLocalFileStore()
  const history = useHebrewBooksHistoryStore()
  const settings = useSettingsStore()
  const paneNavigation = usePaneNavigation()

  const books = ref<HebrewBook[]>([])
  const isLoading = ref(false)
  /** A typed search is running (the spinner in the search field). */
  const isSearching = ref(false)
  const error = ref<string | null>(null)
  const searchTerm = ref('')

  // IDs of books whose PDF exists in the configured local folder.
  // For search results: populated directly from the hasLocalFile flag C# stamps on each result.
  // For history items: populated via a checkHbLocalFiles round-trip (C# never sees history IDs).
  const localFileBookIds = ref(new Set<string>())

  // IDs of books whose Save As download is running; their download button spins.
  const downloadingBookIds = ref(new Set<string>())

  // History path — C# doesn't know these IDs, so we ask explicitly.
  async function refreshLocalFileIdsFromHistory(bookList: HebrewBook[]) {
    const folder = settings.hebrewBooksLocalFolder
    if (!folder || !bookList.length) {
      localFileBookIds.value = new Set()
      return
    }
    const ids = bookList.map((book) => String(book.id))
    const result = await checkHbLocalFiles(ids, folder).catch(() => ({ existingIds: [] }))
    localFileBookIds.value = new Set(result.existingIds ?? [])
  }

  // Search path — C# already stamped hasLocalFile on each result, no extra call needed.
  function applyLocalFileIdsFromSearchResults(bookList: HebrewBook[]) {
    const ids = new Set<string>()
    for (const book of bookList) {
      if (book.hasLocalFile) ids.add(String(book.id))
    }
    localFileBookIds.value = ids
  }

  async function load() {
    isLoading.value = true
    error.value = null
    try {
      books.value = await history.getHistory()
      await refreshLocalFileIdsFromHistory(books.value)
    } catch {
      error.value = t('hebrewBooks.error.loadFailed')
    } finally {
      isLoading.value = false
    }
  }

  // Each run's number: an answer that comes back after a newer run started is dropped, so a
  // slow older search never overwrites the list (the service also cancels it: superseded).
  let searchGeneration = 0

  const runSearch = useDebounceFn(async (term: string) => {
    const mine = ++searchGeneration
    try {
      if (!term.trim()) {
        const historyBooks = await history.getHistory()
        if (mine !== searchGeneration) return
        books.value = historyBooks
        await refreshLocalFileIdsFromHistory(books.value)
      } else {
        const found = await searchHbCatalog(term, settings.hebrewBooksLocalFolder || undefined)
        if (mine !== searchGeneration || found === null) return
        books.value = found
        applyLocalFileIdsFromSearchResults(books.value)
      }
    } finally {
      // A newer run is still on its way: its own run ends the spinner.
      if (mine === searchGeneration) isSearching.value = false
    }
  }, 200)

  // A book opened in another page (Word pane / desktop app): the history list shown follows.
  watch(hebrewBooksHistoryRevision, () => { if (!searchTerm.value.trim()) void runSearch('') })

  function search(term: string) {
    searchTerm.value = term
    isSearching.value = !!term.trim()
    runSearch(term)
  }

  async function trackAccess(book: HebrewBook) {
    await history.trackAccess(book)
  }

  function openBook(book: HebrewBook, openInNewTab = false) {
    // The whole download→convert→navigate lifecycle is driven by tab id
    // (startHbDownload / finishHbDownload / cancelHbDownload all target the tab
    // via updateTab). For a Ctrl/⌘-click we open a fresh placeholder tab and
    // hand its id to the download so the result lands there instead of here.
    const tabId = openInNewTab || paneNavigation.opensNewTabs
      ? paneNavigation.openTab({ route: '/pdf-view', title: book.title }).id
      : paneNavigation.openTargetTabId
    startBookDownload(book, tabId)
  }

  /**
   * Opens a scanned edition of the text book the reader is in, through the same
   * local-folder / cache / download flow as any HebrewBooks book. `outlineTarget` is the
   * book view breadcrumb; the PDF viewer jumps to the matching outline entry once loaded.
   */
  /**
   * Downloads an edition into the /pdf-view tab `tabId` (already showing its placeholder), which
   * then shows the PDF - the book view opens editions this way in the tab's second pane.
   */
  function openEditionIn(edition: HebrewBooksEdition, tabId: string) {
    startBookDownload(editionAsHebrewBook(edition), tabId, true)
  }

  /** Records the access and starts the download into `tabId`, which then shows the PDF. `placeholder`: see startHbDownload. */
  function startBookDownload(book: HebrewBook, tabId: string, placeholder = false) {
    trackAccess(book)
    localFileStore.startHbDownload(book.title, tabId, String(book.id), placeholder)
    triggerHbDownload(
      String(book.id),
      book.title,
      tabId,
      settings.hebrewBooksLocalFolder || undefined,
      navigator.onLine,
    ).catch(logged('useHebrewBooks: startBookDownload'))
  }

  async function downloadBook(book: HebrewBook) {
    if (!navigator.onLine) {
      localFileStore.downloadErrorMessage = t('hebrewBooks.error.noInternet')
      return
    }
    const id = String(book.id)
    if (downloadingBookIds.value.has(id)) return
    downloadingBookIds.value = new Set(downloadingBookIds.value).add(id)
    try {
      const result = await triggerHbSaveAs(id, book.title, getHbPdfUrl(book.id))
      if (result.notFound) localFileStore.downloadErrorMessage = t('hebrewBooks.error.notOnServer')
      else if (result.error) localFileStore.downloadErrorMessage = t('hebrewBooks.error.downloadFailed')
    } catch {
      localFileStore.downloadErrorMessage = t('hebrewBooks.error.downloadFailed')
    } finally {
      const updated = new Set(downloadingBookIds.value)
      updated.delete(id)
      downloadingBookIds.value = updated
    }
  }

  function revealInFolder(book: HebrewBook) {
    const folder = settings.hebrewBooksLocalFolder
    if (!folder) return
    revealHbLocalFile(String(book.id), folder).catch(logged('useHebrewBooks: String'))
  }

  // ── Tag pills: the categories of the books on show, most common first ──────────
  const selectedTags = ref<string[]>([])

  const tagsOf = (book: HebrewBook): string[] =>
    (book.categories || '').split(';').map((tag) => tag.trim()).filter(Boolean)

  const tagPills = computed<FilterPillItem[]>(() => {
    const counts = new Map<string, number>()
    for (const book of books.value) {
      for (const tag of new Set(tagsOf(book))) counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
    return [...counts]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'he'))
      .map(([tag, count]) => ({ key: tag, label: tag, title: `${tag} (${count})` }))
  })

  // A new result set can lack a picked tag: only tags still on offer filter (none picked = all).
  const displayedBooks = computed(() => {
    // The pills only show while searching, so the history list is never filtered.
    if (!searchTerm.value.trim()) return books.value
    const available = new Set(tagPills.value.map((pill) => pill.key))
    const picked = selectedTags.value.filter((tag) => available.has(tag))
    if (!picked.length) return books.value
    return books.value.filter((book) => tagsOf(book).some((tag) => picked.includes(tag)))
  })

  return {
    displayedBooks,
    tagPills,
    selectedTags,
    isLoading,
    isSearching,
    error,
    searchTerm,
    localFileBookIds,
    downloadingBookIds,
    load,
    search,
    trackAccess,
    openBook,
    openEditionIn,
    downloadBook,
    revealInFolder,
  }
}
