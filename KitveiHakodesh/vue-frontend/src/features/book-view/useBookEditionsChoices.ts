import { computed, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { useUserEditionsStore, type ScanKey } from '@/stores/userEditionsStore'
import { useSettingsStore, type EditionsOpenMode } from '@/stores/settingsStore'
import { pickLocalFilePath } from '@/webview-host/bridge'
import { hasTabStrip } from '@/webview-host/tabMode'
import { useBookEditionOpen, userItemAsEdition, type EditionOpenPlace } from './useBookEditionOpen'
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
 * Where it opens (settings editionsOpenMode): in the text's place in this tab (the tab moves to the PDF view,
 * which has its own commentary panels), beside the book, or in a tab of its own (not in single tab mode).
 * `other` (Ctrl+click) opens it in a new tab this once - or, when that is the choice already, in the text's place.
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

  function whereToOpen(other: boolean): EditionOpenPlace {
    let where: EditionsOpenMode = settings.editionsOpenMode
    if (where === 'tab' && !hasTabStrip()) where = 'split'
    if (other && hasTabStrip()) where = where === 'tab' ? 'switch' : 'tab'
    return where === 'switch' ? 'here' : where === 'tab' ? 'tab' : 'beside'
  }

  const bookId = computed(() => paneNavigation.activeTab.bookId ?? 0)
  const userEditions = computed(() => userEditionsStore.editionsOf(bookId.value))

  /** Suggestions the reader can open now: on the computer, or downloadable while online. */
  const visibleEditions = computed(() => getEditions().filter((e) => e.isOnDisk || isOnline.value))

  // The reader's own items, read for each book shown.
  watch(bookId, (id) => void userEditionsStore.load(id), { immediate: true })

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
    editionOpen.openHebrewBooksEdition(edition, whereToOpen(other))
  }

  function openLocalPdf(filePath: string, title: string, other = false) {
    onPicked()
    editionOpen.openLocalPdf(filePath, title, whereToOpen(other))
  }

  function openUserItem(item: UserEdition, other = false) {
    if (unavailableReason(item)) return
    userEditionsStore.rememberScan(bookId.value, item.id)
    if (item.kind === 'file' && item.filePath) openLocalPdf(item.filePath, item.title, other)
    else if (item.kind === 'hb' && item.hbId) openHebrewBooksEdition(userItemAsEdition(item), other)
  }

  function openTalmud(other = false) {
    const path = getTalmudPdfPath()
    if (!path) return
    userEditionsStore.rememberScan(bookId.value, 'talmud')
    // Named after the scan, the tractate: the book may be Rashi or Tosafot on it.
    openLocalPdf(path, stripExtension(path.slice(path.lastIndexOf('\\') + 1)), other)
  }

  /**
   * The scan the toolbar button opens in one click: the Talmud scan and the reader's own items that
   * are on this computer - the one opened last, else the first (the Talmud scan before the items).
   * Null when there is none: the button then opens the list.
   */
  const quickScan = computed<{ key: ScanKey; title: string; open: (other?: boolean) => void } | null>(() => {
    const scans: { key: ScanKey; title: string; open: (other?: boolean) => void }[] = []
    if (getTalmudPdfPath()) scans.push({ key: 'talmud', title: t('bookView.hebrewBooks.otzariaTalmud'), open: openTalmud })
    for (const item of userEditions.value) {
      const isLocal = item.kind === 'file' ? item.fileExists : item.isOnDisk
      if (isLocal) scans.push({ key: item.id, title: item.title, open: (other) => openUserItem(item, other) })
    }
    const last = userEditionsStore.lastScanOf(bookId.value)
    return scans.find((scan) => scan.key === last) ?? scans[0] ?? null
  })

  /** Ctrl (or Cmd) held: open the other way this once. Not in single tab mode. */
  function isOther(event: MouseEvent): boolean {
    return hasTabStrip() && (event.ctrlKey || event.metaKey)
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
    const forBook = bookId.value
    const row = await userEditionsStore.addFile(forBook, picked.filePath, title)
    if (row) userEditionsStore.rememberScan(forBook, row.id)
    openLocalPdf(picked.filePath, title)
  }

  return {
    userEditions,
    visibleEditions,
    isShownBeside,
    detailsFor,
    unavailableReason,
    openHebrewBooksEdition,
    openUserItem,
    openTalmud,
    quickScan,
    isOther,
    removeUserItem,
    addPdfFromComputer,
  }
}
