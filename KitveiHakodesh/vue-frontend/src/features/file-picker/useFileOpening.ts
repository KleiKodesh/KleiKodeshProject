import { onBeforeUnmount, ref } from 'vue'
import { openLocalFileInTab } from '@/composables/openLocalFileInTab'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import type { LocalFileSearchResult } from '@/features/local-file-search/useLocalFileSearch'
import { t } from '@/i18n'
import { explorerEntries } from '@/webview-host/filePickerApi'
import { joinPath, normalizePath, parentOf } from './explorerPaths'
import { FILE_KINDS } from './fileTypes'
import type { OpenFileRequest } from './openFilePicker'
import { reportFailure } from './reportFailure'
import type { FileNameField } from './useFileNameField'
import type { ExplorerItem } from './useFilePicker'
import type { FoundItem } from './useFoundItems'
import type { PickerItems } from './usePickerItems'

export type FileOpening = ReturnType<typeof useFileOpening>

const isFullPath = (text: string) => /^([a-z]:\\|\\\\)/i.test(text)

/** Opening a folder in the list, and a file in the app: by a click, by what is chosen, or by what is typed. */
export function useFileOpening(o: {
  items: PickerItems
  name: FileNameField
  request: () => OpenFileRequest
  /** A page opens a file at one click, as the catalog does; Windows' dialog chooses it. */
  page: boolean
  close: () => void
  focusList: () => void
}) {
  const { folder: { open, up }, folderPath, kind, chosen, choose, itemAt } = o.items
  const { fileName, typed, closeSuggestions } = o.name
  /** What could not be opened, said in a message. */
  const problem = ref('')

  function openFolder(folder: string) {
    void open(folder)
    o.focusList()
  }
  function openFile(file: { path: string; name: string; title?: string; isOtzariaAddin?: boolean }, newTab = false) {
    o.close()
    void openLocalFileInTab(o.request().pane, file, newTab || o.request().newTab).catch(reportFailure)
  }
  const openFound = (item: LocalFileSearchResult, newTab = false) => openFile({ path: item.fullPath, name: item.fileName, title: item.addinName || item.displayName, isOtzariaAddin: !!item.addinName }, newTab)
  function openItem(item: ExplorerItem, newTab = false) {
    if (item.isFolder) return openFolder(item.path)
    if ('hit' in item) return openFound((item as FoundItem).hit, newTab)
    openFile(item, newTab)
  }

  // ── Clicks: one click opens a folder and chooses a file; with Ctrl a folder too is only chosen ──
  let folderOpenedAt = 0
  /** The second click of a double click on a folder: it falls on what the folder holds, and is not meant for it. */
  const isLateClick = () => performance.now() - folderOpenedAt < 500
  function press(index: number, event: MouseEvent) {
    if (event.detail > 1 && isLateClick()) return
    choose(index)
    o.focusList()
    const item = itemAt(index)
    if (o.page && item && !item.isFolder) return openItem(item, wantsNewTab(event))
    if (!item?.isFolder || event.ctrlKey) return
    folderOpenedAt = performance.now()
    openFolder(item.path)
  }
  function pressTwice(index: number) {
    const item = itemAt(index)
    if (item && !o.page && !isLateClick()) openItem(item)
  }
  function openNewTab(index: number) {
    const item = itemAt(index)
    if (item) openItem(item, true)
  }

  // ── What is typed ──
  let isOpen = true
  onBeforeUnmount(() => { isOpen = false })
  /** One question at a time: Enter pressed twice opens once. */
  let isAsking = false
  /** Not a full path: from the open folder on. */
  const fullPathOf = (text: string) => (isFullPath(text) ? text : folderPath.value && text ? joinPath(folderPath.value, text.replace(/^\\+/, '')) : '')
  /** The address: a folder, or as in Windows a file, which opens. */
  async function openAddress(typedPath: string) {
    const text = normalizePath(typedPath)
    const full = fullPathOf(text)
    if (!full) { problem.value = t('filePicker.dialog.notFound', { name: text }); return }
    try {
      const file = parentOf(full) ? (await explorerEntries('', [full]))[0]?.entry : null
      if (!isOpen) return
      if (file && !file.isFolder) openFile({ path: full, name: file.name })
      else openFolder(full)
    } catch (err) { reportFailure(err) }
  }
  /** The chosen item, or what is written in the name field. */
  async function openChosen(newTab = false) {
    closeSuggestions()
    if (!typed.value) { if (chosen.value) openItem(chosen.value, newTab); return }
    const text = normalizePath(fileName.value)
    if (!text) return
    if (text === '..') { fileName.value = ''; return void up() }
    const full = fullPathOf(text)
    const folder = full && parentOf(full)
    // A drive itself.
    if (full && !folder) { fileName.value = ''; return openFolder(full) }
    if (isAsking) return
    isAsking = true
    try {
      const name = full.slice(folder.length).replace(/^\\/, '')
      // The extension may be left out, as in Windows.
      const found = full ? await explorerEntries(folder, [name, ...FILE_KINDS[kind.value].map((extension) => name + extension)]) : []
      // Closed meanwhile: nothing opens any more.
      if (!isOpen) return
      const entry = found.find((one) => one.entry)?.entry
      if (!entry) problem.value = t(found[0]?.isOther ? 'filePicker.dialog.notSupported' : 'filePicker.dialog.notFound', { name: fileName.value.trim() })
      else {
        if (entry.isFolder) fileName.value = ''
        openItem({ ...entry, path: joinPath(folder, entry.name) }, newTab)
      }
    } catch (err) { reportFailure(err) } finally { isAsking = false }
  }
  return { problem, openFolder, openItem, press, pressTwice, openNewTab, openAddress, openChosen }
}
