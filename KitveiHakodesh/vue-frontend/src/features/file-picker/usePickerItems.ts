import { computed, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useLocalFileSearch, type LocalFileSearchSortOrder } from '@/features/local-file-search/useLocalFileSearch'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'
import { explorerPlaces } from '@/webview-host/filePickerApi'
import { QUICK_ACCESS, samePath } from './explorerPaths'
import { FILE_KINDS, isOfKind, type FileKind } from './fileTypes'
import { useDriveWatch } from './useDriveWatch'
import { useExplorerArrange, useExplorerSelection } from './useExplorerItems'
import { useFilePicker, type ExplorerItem } from './useFilePicker'
import { useFolderWatch } from './useFolderWatch'
import { useFoundItems } from './useFoundItems'
import { useQuickFolders } from './useQuickFolders'
import { useRecentFiles } from './useRecentFiles'

export type PickerItems = ReturnType<typeof usePickerItems>

/** The list on screen: the open folder's items, quick access, or what the search found; and what is chosen in it. */
export function usePickerItems(o: {
  savedPath: string
  onPath: (folder: string) => void
  /** In the side panel, which has no tree, quick access stands under the drives too. */
  inPanel: boolean
}) {
  const { filePickerSort, filePickerSearchFolder } = storeToRefs(useSettingsStore())
  const folder = useFilePicker({ savedPath: o.savedPath, onPath: o.onPath })
  const { path, entries, error, refresh } = folder

  const kind = ref<FileKind>('all')
  const ofKind = computed(() => (kind.value === 'all' ? entries.value : entries.value.filter((item) => isOfKind(item, kind.value))))
  const { sortBy, descending, shown: arranged, sort } = useExplorerArrange(ofKind, filePickerSort)

  // ── Quick access: a page of its own (QUICK_ACCESS); in the side panel under the drives too ──
  const { own: ownFolders, frequent, read: readFrequent } = useQuickFolders()
  const { files: recentFiles, paths: recentPaths, read: readRecent, readWhile } = useRecentFiles()
  /** Desktop, Downloads and Documents stand there always. */
  onMounted(() => {
    void explorerPlaces().then((places) => { ownFolders.value = places.filter((place) => place.kind === 'folder') }, () => {})
    void readFrequent()
  })
  const isQuickPage = computed(() => path.value === QUICK_ACCESS)
  /** The open folder; '' where there is none (This PC, quick access). */
  const folderPath = computed(() => (isQuickPage.value ? '' : path.value))
  const isAtDrives = computed(() => /^[a-z]:\\$/i.test(entries.value[0]?.path ?? ''))
  const showsQuick = computed(() => isQuickPage.value || (o.inPanel && isAtDrives.value))
  readWhile(() => showsQuick.value)
  useFolderWatch(folderPath, folder)
  // This PC shows the drives; a folder that could not be read may be on the one that came back, an open one on the one that went.
  useDriveWatch(() => { if (!isQuickPage.value) void refresh() })
  const quick = computed<ExplorerItem[]>(() => (showsQuick.value ? [...ownFolders.value, ...frequent.value] : [])
    .filter((one) => !arranged.value.some((drive) => samePath(drive.path, one.path)))
    .map(({ name, path }) => ({ name, path, isFolder: true, size: 0, modifiedMs: 0, typeName: '' })))
  const recent = computed(() => (showsQuick.value ? recentFiles.value.filter((item) => isOfKind(item, kind.value)) : []))
  const shown = computed(() => (showsQuick.value ? [...arranged.value, ...quick.value, ...recent.value] : arranged.value))
  const groups = computed(() => (showsQuick.value ? [{ count: arranged.value.length }, { count: quick.value.length, label: isQuickPage.value ? undefined : t('filePicker.quickAccess') }, { count: recent.value.length, label: t('filePicker.dialog.recentFiles') }].filter((group) => group.count) : undefined))
  const selection = useExplorerSelection(shown)

  /** The path whose name is being edited. */
  const renaming = ref<string | null>(null)

  // ── Search: the app's file search, its results in place of the folder, in the same view ──
  const query = ref('')
  const searching = computed(() => !!query.value.trim())
  const searchOrder = ref<LocalFileSearchSortOrder>('relevance')
  const search = useLocalFileSearch(query, searchOrder, () => (kind.value === 'all' ? undefined : FILE_KINDS[kind.value]), () => (filePickerSearchFolder.value && folderPath.value) || undefined)
  const found = useFoundItems(search.results, search.rowsVersion, search.loadRow, searchOrder)
  watch(searching, () => { selection.none(); found.choose(-1) })
  watch(() => found.listNumber, () => { renaming.value = null })
  watch(path, () => {
    selection.none()
    renaming.value = null
    query.value = ''
  })

  // ── Whichever of the two is on screen ──
  const itemAt = (index: number): ExplorerItem | undefined => (searching.value ? found.list.itemAt(index) : shown.value[index])
  const itemCount = computed(() => (searching.value ? found.list.count : shown.value.length))
  const activeIndex = computed(() => (searching.value ? found.index : selection.active.value))
  const choose = (index: number) => (searching.value ? found.choose(index) : selection.only(index))
  const chosen = computed<ExplorerItem | null>(() => (searching.value ? found.chosen : selection.selectedItems.value[0] ?? null))
  const foundSelected = computed<ReadonlySet<string>>(() => new Set(found.chosen ? [found.chosen.path] : []))
  /** A folder is on screen, and commands may act in it. */
  const inFolder = computed(() => !!folderPath.value && !error.value && !searching.value)

  return {
    folder, kind, sortBy, descending, sort,
    ownFolders, recentPaths, readRecent, isQuickPage, folderPath, showsQuick, shown, groups, selection, renaming,
    query, searching, search, found,
    itemAt, itemCount, activeIndex, choose, chosen, foundSelected, inFolder,
  }
}
