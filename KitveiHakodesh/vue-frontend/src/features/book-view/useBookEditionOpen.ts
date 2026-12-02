import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHebrewBooks } from '@/features/hebrewbooks/useHebrewBooks'
import { useHebrewBooksSideEditionStore } from '@/stores/hebrewBooksSideEditionStore'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useHebrewBooksSideEditionMode } from './useHebrewBooksSideEditionMode'
import type { HebrewBooksEdition, UserEdition } from '@/webview-host/queries.types'

/** A HebrewBooks user item as an edition, so it opens (and shows side by side) like one. */
export function userItemAsEdition(item: UserEdition): HebrewBooksEdition {
  return {
    id: Number(item.hbId),
    title: item.title,
    author: '',
    printingPlace: '',
    printingYear: '',
    pages: null,
    isBest: false,
    isCertain: true,
    isOnDisk: item.isOnDisk,
  } as HebrewBooksEdition
}

/** A local-file item's id among the side column's editions: negative, so it never meets a HebrewBooks id. */
export function localItemEditionId(userItemId: number): number {
  return -userItemId
}

/** A local-file user item as an edition for the side column (filePath marks it as a local PDF). */
export function localItemAsEdition(item: UserEdition): HebrewBooksEdition & { filePath: string } {
  return { ...userItemAsEdition(item), id: localItemEditionId(item.id), isOnDisk: true, filePath: item.filePath! }
}

/**
 * Opening a scanned edition from the book view, at the section the reader is in now (read at
 * call time). A HebrewBooks edition follows the side-panel toggle; a PDF on this computer
 * always opens in a new tab. A PDF whose bookmarks do not match opens at its start.
 */
export function useBookEditionOpen() {
  const paneNavigation = usePaneNavigation()
  const { openEdition } = useHebrewBooks()
  const sideEditionStore = useHebrewBooksSideEditionStore()
  const localFileStore = useLocalFileStore()
  const { opensSideBySide } = useHebrewBooksSideEditionMode()

  function openHebrewBooksEdition(edition: HebrewBooksEdition) {
    if (opensSideBySide.value) sideEditionStore.pickEdition(paneNavigation.activeTab.id, paneNavigation.activeTab.bookId, edition.id)
    else openEdition(edition, 'newTab', paneNavigation.activeTab.tocPath)
  }

  /** A PDF on this computer. One of the reader's own items (userItemId) follows the side-panel toggle too. */
  function openLocalPdf(filePath: string, title: string, userItemId?: number) {
    if (userItemId != null && opensSideBySide.value) {
      sideEditionStore.pickEdition(paneNavigation.activeTab.id, paneNavigation.activeTab.bookId, localItemEditionId(userItemId))
      return
    }
    const tabId = paneNavigation.openTab({
      route: '/pdf-view',
      title,
      localFileName: title,
      localFilePath: filePath,
      pdfInitialOutlineTarget: paneNavigation.activeTab.tocPath || undefined,
    }).id
    void localFileStore.restoreTab(tabId)
  }

  return { openHebrewBooksEdition, openLocalPdf }
}
