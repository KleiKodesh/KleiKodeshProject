import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHebrewBooks } from '@/features/hebrewbooks/useHebrewBooks'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { peekBookViewState } from '@/stores/tabStatePersistence'
import { isVstoEnvironment } from '@/webview-host/bridge'
import type { HebrewBooksEdition, UserEdition } from '@/webview-host/queries.types'

/** A HebrewBooks user item as an edition, so it opens like one. */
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

/**
 * Opening a scanned edition from the book view: beside the book, in the OTHER pane of the same
 * tab (split view - the tab splits now if it was not split; a second pane already open shows the
 * edition instead). The PDF opens at the section the reader is in now (read at call time); one
 * whose bookmarks do not match opens at its start.
 *
 * `inNewTab`: a tab of its own instead (the "open in split view" switch off, or Ctrl+click). In the Word pane it opens beside, as always.
 */
export function useBookEditionOpen() {
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()
  const { openEditionIn } = useHebrewBooks()
  const localFileStore = useLocalFileStore()

  /** The fields every edition tab starts with: the reader's section, and the text book (for its related books in the PDF). */
  function sourceFields(): Omit<Tab, 'id' | 'title'> {
    const book = paneNavigation.activeTab
    return {
      route: '/pdf-view',
      pdfInitialOutlineTarget: book.tocPath || undefined,
      pdfSourceBookId: book.bookId,
      pdfSourceLineIndex: book.bookId != null ? peekBookViewState(book.id, book.bookId)?.scrollIndex : undefined,
    }
  }

  /** Shows a /pdf-view placeholder beside the book, at the reader's section. Returns its tab id. */
  function openBeside(fields: Omit<Tab, 'id' | 'route'>): string {
    return tabStore.showBeside(paneNavigation.activeTabId, { ...sourceFields(), ...fields })
  }

  /** Opens a /pdf-view placeholder in a new tab, at the reader's section. Returns its tab id. */
  function openInNewTab(fields: Omit<Tab, 'id' | 'route'>): string {
    return tabStore.openTab({ ...sourceFields(), ...fields }).id
  }

  /**
   * The other pane already shows a PDF with unsaved edits: ask first, once, and run `open` only
   * after the reader agreed (the tab patches inside then pass the same guard without asking again).
   */
  function guardOtherPane(open: () => void): boolean {
    const tab = tabStore.tabs.find((t) => t.id === paneNavigation.activeTabId)
    const otherId = tab?.splitOf ?? (tab ? tabStore.splitPaneOf(tab.id)?.id : undefined)
    return !!otherId && tabStore.guardPdfLeave(otherId, open)
  }

  function openHebrewBooksEdition(edition: HebrewBooksEdition, inNewTab = false) {
    if (inNewTab && !isVstoEnvironment) {
      openEditionIn(edition, openInNewTab({ title: edition.title }))
      return
    }
    if (guardOtherPane(() => openHebrewBooksEdition(edition))) return
    const tabId = openBeside({ title: edition.title })
    if (tabId) openEditionIn(edition, tabId)
  }

  /** A PDF on this computer (one of the reader's own items, or the Talmud scan). */
  function openLocalPdf(filePath: string, title: string, inNewTab = false) {
    if (inNewTab && !isVstoEnvironment) {
      void localFileStore.restoreTab(openInNewTab({ title, localFileName: title, localFilePath: filePath }))
      return
    }
    if (guardOtherPane(() => openLocalPdf(filePath, title))) return
    const tabId = openBeside({ title, localFileName: title, localFilePath: filePath })
    if (tabId) void localFileStore.restoreTab(tabId)
  }

  return { openHebrewBooksEdition, openLocalPdf }
}
