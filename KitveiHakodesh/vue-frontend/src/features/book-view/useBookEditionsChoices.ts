import { computed, onMounted } from 'vue'
import { useOnline } from '@vueuse/core'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { useUserEditionsStore } from '@/stores/userEditionsStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { pickLocalFilePath } from '@/webview-host/bridge'
import { useBookEditionOpen, userItemAsEdition } from './useBookEditionOpen'
import type { HebrewBooksEdition, UserEdition } from '@/webview-host/queries.types'
import { useI18n } from 'vue-i18n'

/**
 * What the scanned-editions list offers and what picking each thing does - ONE implementation
 * shared by the list shown in the toolbar dropdown (BookViewHebrewBooksPicker) and by the
 * dropdown's row in the toolbar's "more" menu, so the two never drift apart.
 *
 * Every pick opens at the outline entry for the section the reader is in now - read at click
 * time; a PDF whose bookmarks do not match opens at its start (useBookEditionOpen).
 * `onPicked` runs when something was picked (the host closes its list).
 *
 * Where it opens: beside the book, or in a new tab when the "open in a new tab" setting is on.
 * `other` (Ctrl+click, the row's hover button) opens it the other way this once.
 */
export function useBookEditionsChoices(
  getEditions: () => HebrewBooksEdition[],
  getTalmudPdfPath: () => string | null,
  onPicked: () => void,
) {
  const { t } = useI18n()
  const paneNavigation = usePaneNavigation()
  const tabStore = useTabStore()
  const userEditionsStore = useUserEditionsStore()
  const editionOpen = useBookEditionOpen()
  const isOnline = useOnline()
  const settings = useSettingsStore()

  function inNewTab(other: boolean): boolean {
    return settings.editionsInNewTab !== other
  }

  const bookId = computed(() => paneNavigation.activeTab.bookId ?? 0)
  const userEditions = computed(() => userEditionsStore.editionsOf(bookId.value))

  /** Suggestions the reader can open now: on the computer, or downloadable while online. */
  const visibleEditions = computed(() => getEditions().filter((e) => e.isOnDisk || isOnline.value))

  /** Loads the reader's own items for this book. */
  function loadUserEditions() {
    void userEditionsStore.load(bookId.value)
  }
  onMounted(loadUserEditions)

  /** The edition the other pane of this tab (split view) shows now. */
  function isShownBeside(edition: HebrewBooksEdition): boolean {
    const tab = paneNavigation.activeTab
    const beside = tab.splitOf ? tabStore.tabs.find((t) => t.id === tab.splitOf) : tabStore.splitPaneOf(tab.id)
    return beside?.route === '/pdf-view' && beside.localFileHbBookId === String(edition.id)
  }

  /** Author, place, year and page count - whichever of them the catalogue has. */
  function detailsFor(edition: HebrewBooksEdition): string {
    return [
      edition.author,
      edition.printingPlace,
      edition.printingYear,
      edition.pages ? t('bookView.hebrewBooks.pages', { n: edition.pages }) : '',
    ]
      .map((part) => (part ?? '').trim())
      .filter(Boolean)
      .join(' · ')
  }

  /** Why a user item cannot open now, or '' when it can. */
  function unavailableReason(item: UserEdition): string {
    if (item.kind === 'file') return item.fileExists ? '' : t('bookView.hebrewBooks.fileMissing')
    return item.isOnDisk || isOnline.value ? '' : t('bookView.hebrewBooks.notAvailableOffline')
  }

  function openHebrewBooksEdition(edition: HebrewBooksEdition, other = false) {
    onPicked()
    editionOpen.openHebrewBooksEdition(edition, inNewTab(other))
  }

  function openLocalPdf(filePath: string, title: string, other = false) {
    onPicked()
    editionOpen.openLocalPdf(filePath, title, inNewTab(other))
  }

  function openUserItem(item: UserEdition, other = false) {
    if (unavailableReason(item)) return
    if (item.kind === 'file' && item.filePath) openLocalPdf(item.filePath, item.title, other)
    else if (item.kind === 'hb' && item.hbId) openHebrewBooksEdition(userItemAsEdition(item), other)
  }

  function openTalmud(other = false) {
    const path = getTalmudPdfPath()
    if (path) openLocalPdf(path, paneNavigation.activeTab.title, other)
  }

  /** Drops an item from the list (the file itself is never touched). */
  function removeUserItem(item: UserEdition) {
    void userEditionsStore.remove(bookId.value, item.id)
  }

  function stripExtension(fileName: string): string {
    const dot = fileName.lastIndexOf('.')
    return dot > 0 ? fileName.substring(0, dot) : fileName
  }

  /** Asks for a PDF on this computer, adds it to the list and opens it. */
  async function addPdfFromComputer() {
    const picked = await pickLocalFilePath({ pdfOnly: true })
    if (!picked) return
    const title = stripExtension(picked.fileName)
    await userEditionsStore.addFile(bookId.value, picked.filePath, title)
    openLocalPdf(picked.filePath, title)
  }

  return {
    userEditions,
    visibleEditions,
    loadUserEditions,
    isShownBeside,
    detailsFor,
    unavailableReason,
    openHebrewBooksEdition,
    openUserItem,
    openTalmud,
    removeUserItem,
    addPdfFromComputer,
  }
}
