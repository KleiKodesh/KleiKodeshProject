import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { t } from '@/i18n'
import { useTabStore } from '@/stores/tabStore'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useHebrewBooksHistoryStore } from '@/stores/hebrewBooksHistoryStore'
import { openLocalFile, triggerHbDownload } from '@/webview-host/bridge'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import { addinDisplayTitle } from '@/features/local-file-search/otzariaAddins'
import type { FileSearchResult } from '@/features/global-search/useGlobalSearch'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import type { RecentLocation } from '@/stores/recentLocations'
import { logged } from '@/utils/errorLog'

/**
 * Turns a selection in the home search dropdown (or a recently-opened tile) into
 * a navigation. Every handler calls `resetSearch` first — the dropdown closes and
 * the query clears, so returning to the home page shows a blank search bar.
 *
 * All four sources honour `openInNewTab` (Ctrl/⌘-click).
 */
export function useHomeSearchNavigation(resetSearch: () => void) {
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()
  const localFileStore = useLocalFileStore()
  const settingsStore = useSettingsStore()
  const hebrewBooksHistoryStore = useHebrewBooksHistoryStore()

  function onSelectCatalogBook(bookId: number, bookTitle: string, openInNewTab = false) {
    resetSearch()
    paneNavigation.openOrUpdateActiveTab(
      { route: '/book-view', title: bookTitle, bookId },
      openInNewTab,
    )
  }

  function onSelectCatalogToc(item: TocFsItem, openInNewTab = false) {
    resetSearch()
    paneNavigation.openOrUpdateActiveTab(
      {
        route: '/book-view',
        title: item.book.title,
        bookId: item.book.id,
        openTocEntryId: item.tocEntryId,
        openTocLineIndex: item.tocLineIndex ?? undefined,
      },
      openInNewTab,
    )
  }

  function onSelectHebrewBook(book: HebrewBook, openInNewTab = false) {
    openInNewTab ||= !!paneNavigation.opensNewTabs
    resetSearch()
    hebrewBooksHistoryStore.trackAccess(book)
    // Download lifecycle is tab-id-driven (see useHebrewBooks.openBook) — for a
    // Ctrl/⌘-click open a fresh placeholder tab and target its id.
    const tabId = openInNewTab
      ? paneNavigation.openTab({ route: '/pdf-view', title: book.title }).id
      : paneNavigation.openTargetTabId
    localFileStore.startHbDownload(book.title, tabId, String(book.id))
    triggerHbDownload(
      String(book.id),
      book.title,
      tabId,
      settingsStore.hebrewBooksLocalFolder || undefined,
      navigator.onLine,
    ).catch(logged('useHomeSearchNavigation: onSelectHebrewBook'))
  }

  async function onSelectFile(item: FileSearchResult, openInNewTab = false) {
    openInNewTab ||= !!paneNavigation.opensNewTabs
    resetSearch()
    // Dev opens local files too now: openLocalFile authorizes the path with the service and
    // serves it through the same-origin /khs-file proxy (hosted keeps its C# path).

    const { fullPath, fileName } = item
    const extension = fileName.substring(fileName.lastIndexOf('.')).toLowerCase()
    const dotIndex = fileName.lastIndexOf('.')
    const titleWithoutExtension = dotIndex > 0 ? fileName.substring(0, dotIndex) : fileName

    const isHtmlLike = extension === '.htm' || extension === '.html'
    const route = opensInFastDocView(fullPath)
    ? '/fast-doc-view'
    : isHtmlLike ? '/html-view' : '/pdf-view'

    // The addin name is known synchronously, so the placeholder tab gets it too —
    // otherwise a Ctrl/⌘-clicked addin reads "index" for as long as openLocalFile
    // takes, which is the very title this treatment exists to replace.
    const displayTitle = item.addinName ? addinDisplayTitle(item.addinName) : (item.displayName || titleWithoutExtension)

    // Capture the target tab id up front (a new tab for Ctrl/⌘-click, else the
    // current active tab) and patch it by id — openLocalFile awaits, and the
    // active tab may change during that await.
    const targetTabId = openInNewTab
      ? paneNavigation.openTab({ route, title: displayTitle }).id
      : paneNavigation.openTargetTabId

    if (route === '/fast-doc-view') {
      tabStore.updateTab(targetTabId, {
        route,
        title: displayTitle,
        localFileName: fileName,
        localFilePath: fullPath,
        localFileVirtualUrl: undefined,
        isOtzariaAddin: false,
      })
      return
    }

    const restored = await openLocalFile(fullPath)
    if (!restored?.url) return
    // Route by what is actually served (dev Word docs may render to HTML via the fallback).
    const servedRoute =
      restored.kind === 'html' ? '/html-view' : restored.kind === 'pdf' ? '/pdf-view' : route

    // An Otzaria addin is presented by its addin name, and the tab is flagged so
    // HtmlViewPage activates the addin bridge — same as the file-search page.
    //
    // isOtzariaAddin is written unconditionally, never spread in only when true:
    // updateTab merges, so an omitted key leaves a previous addin's `true` on the
    // tab, and the next plain HTML file opened here would get the bridge injected
    // into it. Gated on the served route for the same reason bridge.ts and
    // localFileStore.ts gate theirs — only /html-view ever reads the flag.
    tabStore.updateTab(targetTabId, {
      route: servedRoute,
      title: displayTitle,
      localFileName: fileName,
      localFilePath: fullPath,
      localFileVirtualUrl: restored.url,
      isOtzariaAddin: !!item.addinName && servedRoute === '/html-view',
    })
  }

  function openRecentEntry(entry: RecentLocation, openInNewTab = false) {
    if (entry.route === '/web-view' && entry.webUrl) {
      paneNavigation.openOrUpdateActiveTab({ route: '/web-view', title: entry.title, webUrl: entry.webUrl }, openInNewTab)
      return
    }
    if (entry.route === '/book-view' && entry.bookId !== undefined) {
      // Resume where the reader stopped: the entry carries the saved position,
      // exactly as the address bar's rows apply it.
      const resumePatch = tabStore.locationPatch(entry.id)
      paneNavigation.openOrUpdateActiveTab(
        resumePatch ?? { route: '/book-view', title: entry.title, bookId: entry.bookId },
        openInNewTab,
      )
      return
    }
    if (entry.route === '/search' || entry.route === '/user-space-search' || entry.route === '/hebrewbooks-search') {
      // A search page comes back with its last search (locationPatch marks it a restore, not a fresh visit).
      const patch = tabStore.locationPatch(entry.id)
      if (patch) {
        paneNavigation.openOrUpdateActiveTab(patch, openInNewTab)
        return
      }
    }
    localFileStore.openFromHistory(entry, openInNewTab)
  }

  function openFullTextSearch(query: string) {
    paneNavigation.updateActiveTab({
      route: '/search',
      title: t('home.searchTabTitle', { query }),
      searchQuery: query,
    })
  }

  return {
    onSelectCatalogBook,
    onSelectCatalogToc,
    onSelectHebrewBook,
    onSelectFile,
    openRecentEntry,
    openFullTextSearch,
  }
}
