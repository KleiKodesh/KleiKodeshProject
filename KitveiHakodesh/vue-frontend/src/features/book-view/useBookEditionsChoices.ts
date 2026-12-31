import { computed, watch } from 'vue'
import { useOnline } from '@vueuse/core'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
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
 * One scan of the book is the checked one (`target`): the reader's choice, else a default. The toolbar
 * button opens it; the list under the button only moves the check (`choose`).
 * `onOpened` runs when something was opened (the host closes its list).
 *
 * Where it opens (settings editionsOpenMode): in the text's place in this tab (the tab moves to the PDF view,
 * which has its own commentary panels), beside the book, or in a tab of its own (not in single tab mode).
 * `other` (Ctrl+click) opens it in a new tab this once - or, when that is the choice already, in the text's place.
 */
export function useBookEditionsChoices(
  book: { readonly editions: HebrewBooksEdition[]; readonly talmudPdfPath: string | null; readonly talmudPdfDownloadable: boolean },
  onOpened: () => void,
  /** The tractate's scan is not on disk: the toolbar asks, then downloads and opens it. */
  onDownloadTalmud: () => void,
) {
  const { t } = useI18n()
  const paneNavigation = usePaneNavigation()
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

  const canOpen = (edition: HebrewBooksEdition) => edition.isOnDisk || isOnline.value
  /** Suggestions the reader can open now: on the computer, or downloadable while online. */
  const visibleEditions = computed(() => book.editions.filter(canOpen))

  // The reader's own items, read for each book shown.
  watch(bookId, (id) => void userEditionsStore.load(id), { immediate: true })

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
    onOpened()
    editionOpen.openHebrewBooksEdition(edition, whereToOpen(other))
  }

  function openLocalPdf(filePath: string, title: string, other = false) {
    onOpened()
    editionOpen.openLocalPdf(filePath, title, whereToOpen(other))
  }

  function openUserItem(item: UserEdition, other = false) {
    if (item.kind === 'file' && item.filePath) openLocalPdf(item.filePath, item.title, other)
    else if (item.kind === 'hb' && item.hbId) openHebrewBooksEdition(userItemAsEdition(item), other)
  }

  function openTalmud(other = false) {
    const path = book.talmudPdfPath
    // Named after the scan, the tractate: the book may be Rashi or Tosafot on it.
    if (path) return openLocalPdf(path, stripExtension(path.slice(path.lastIndexOf('\\') + 1)), other)
    onOpened()
    onDownloadTalmud()
  }

  const isLocalItem = (item: UserEdition) => (item.kind === 'file' ? item.fileExists : item.isOnDisk)
  /** A scan of the book is on this computer: the Talmud scan or one of the reader's own items. */
  const hasLocalScan = computed(() => !!book.talmudPdfPath || userEditions.value.some(isLocalItem))

  interface Scan { key: ScanKey; title: string; open: (other?: boolean) => void }
  const talmudScan = (): Scan | null =>
    book.talmudPdfPath || book.talmudPdfDownloadable
      ? { key: 'talmud', title: t('bookView.hebrewBooks.otzariaTalmud'), open: openTalmud }
      : null
  const itemScan = (item?: UserEdition): Scan | null =>
    item ? { key: item.id, title: item.title, open: (other) => openUserItem(item, other) } : null
  const editionScan = (edition?: HebrewBooksEdition): Scan | null =>
    edition ? { key: `hb:${edition.id}`, title: edition.title, open: (other) => openHebrewBooksEdition(edition, other) } : null

  /** The scan of a key, when it can open now. */
  function scanOf(key: ScanKey | undefined, editions = book.editions): Scan | null {
    if (key === 'talmud') return talmudScan()
    return (
      itemScan(userEditions.value.find((item) => item.id === key && !unavailableReason(item))) ??
      editionScan(editions.find((edition) => `hb:${edition.id}` === key && canOpen(edition)))
    )
  }

  /**
   * The scan the toolbar button opens, given the catalog's editions: the one the reader chose; else one
   * on this computer (the Talmud scan before the reader's items); else the recommended one (the Talmud
   * scan, offered for download, before the catalog's best). Null when there is none.
   */
  function targetAmong(editions: HebrewBooksEdition[]): Scan | null {
    return (
      scanOf(userEditionsStore.lastScanOf(bookId.value), editions) ??
      (book.talmudPdfPath ? talmudScan() : null) ??
      itemScan(userEditions.value.find(isLocalItem)) ??
      talmudScan() ??
      editionScan(editions.find((edition) => edition.isBest && canOpen(edition)))
    )
  }
  const target = computed(() => targetAmong(book.editions))

  /** The target cannot be told before the catalog's editions are read: one of them was chosen, or nothing else is there. */
  const targetNeedsEditions = computed(
    () => !book.editions.length && (!target.value || String(userEditionsStore.lastScanOf(bookId.value)).startsWith('hb:')),
  )

  /** Checks a scan: the toolbar button opens it from now on. */
  function choose(key: ScanKey) {
    userEditionsStore.rememberScan(bookId.value, key)
  }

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

  /** Asks for a PDF on this computer, adds it to the list and checks it - or, with `open`, opens it and leaves the check. */
  async function addPdfFromComputer(open: boolean) {
    const forBook = bookId.value
    const picked = await pickLocalFilePath({ pdfOnly: true })
    if (!picked) return
    const title = stripExtension(picked.fileName)
    const row = await userEditionsStore.addFile(forBook, picked.filePath, title)
    if (open) openLocalPdf(picked.filePath, title)
    else if (row) userEditionsStore.rememberScan(forBook, row.id)
  }

  return {
    userEditions,
    visibleEditions,
    detailsFor,
    unavailableReason,
    openHebrewBooksEdition,
    hasLocalScan,
    target,
    targetAmong,
    scanOf,
    targetNeedsEditions,
    choose,
    isOther,
    removeUserItem,
    addPdfFromComputer,
  }
}
