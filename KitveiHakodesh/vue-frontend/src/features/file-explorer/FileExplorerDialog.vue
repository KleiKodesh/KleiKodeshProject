<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Component } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener, useWindowSize } from '@vueuse/core'
import {
  IconAppsList20Regular, IconAppsListDetail20Regular, IconGrid20Regular, IconImage20Regular, IconSquare20Regular, IconSquareMultiple20Regular, IconTextAlignJustify20Regular, IconTextColumnThree20Regular,
  IconArrowClockwise20Regular, IconArrowSort20Regular, IconArrowRedo20Regular, IconArrowUndo20Regular, IconChevronDown12Regular, IconChevronDown16Regular, IconClipboardPaste20Regular, IconCopy20Regular, IconCut20Regular,
  IconDelete20Regular, IconDismiss16Regular, IconDismiss20Regular, IconFilter20Regular, IconFolderAdd20Regular, IconFolderOpen20Regular, IconLink20Regular, IconInfo20Regular, IconPanelLeft20Regular, IconPanelRight20Regular, IconPin20Regular, IconPinOff20Regular, IconRename20Regular, IconSearch20Regular, IconFullScreenMaximize20Regular, IconFullScreenMinimize20Regular,
} from '@iconify-prerendered/vue-fluent'
import appIconUrl from '@/assets/icons/KitveiHakodesh.svg'
import AlertDialog from '@/components/AlertDialog.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { openLocalFileInTab } from '@/composables/openLocalFileInTab'
import { showToast } from '@/composables/useToast'
import { useLocalFileSearch, type LocalFileSearchResult, type LocalFileSearchSortOrder } from '@/features/local-file-search/useLocalFileSearch'
import { t } from '@/i18n'
import { peekFrequentFolders, useFrequentFoldersStore } from '@/stores/frequentFoldersStore'
import { useSettingsStore, type FileExplorerView } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { copyTextToClipboard } from '@/utils/clipboard'
import { fileSystemSearchWarmup, revealFileInFolder } from '@/webview-host/bridge'
import { explorerDelete, explorerEntries, explorerHoldsOther, explorerNewFolder, explorerPlaces, explorerPaste, explorerRename, explorerTransfer, explorerUndo, explorerVerb } from '@/webview-host/fileExplorerApi'
import FileExplorerAddressBar from './FileExplorerAddressBar.vue'
import FileExplorerItems from './FileExplorerItems.vue'
import FileExplorerPanelBar from './FileExplorerPanelBar.vue'
import FileExplorerTree from './FileExplorerTree.vue'
import { startExplorerDrag, takeExplorerDrag } from './explorerDrag'
import { crumbsOf, joinPath, normalizePath, parentOf, QUICK_ACCESS, samePath, THIS_PC } from './explorerPaths'
import { FILE_KINDS, isOfKind, patternsOf, type FileKind } from './fileTypes'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useOpenFilePage } from './openFilePage'
import { openFilePageAsked, openFileRequest, type OpenFileRequest } from './openFileDialog'
import { useCutItems } from './useCutItems'
import { explorerKey } from './explorerKeys'
import { reportFailure } from './reportFailure'
import { EXPLORER_VIEWS, SORT_KEYS, type FolderSortKey, type SortKey, useExplorerArrange, useExplorerSelection } from './useExplorerItems'
import { useFileExplorer, type ExplorerItem } from './useFileExplorer'
import { clearFileIcons } from './useFileIcons'
import { useRecentFiles } from './useRecentFiles'
import { useQuickFolders } from './useQuickFolders'
import { useDriveWatch } from './useDriveWatch'
import { useFolderWatch } from './useFolderWatch'
import { useFoundItems, type FoundItem } from './useFoundItems'

/**
 * Windows' open-file dialog, drawn by the app: its rows, its bottom bar and its ways (one file at a time; a click chooses, a double
 * click opens; a folder opens at one click, the reader's wish), over the app's own folder list, which shows only what the app can open.
 */
const props = defineProps<{ request: OpenFileRequest; /** Drawn in its tab, without a window's frame. */ page?: boolean }>()
const emit = defineEmits<{ close: [] }>()

// The document viewer comes with it: loaded only once a preview is shown.
const FileExplorerPreview = defineAsyncComponent(() => import('./FileExplorerPreview.vue'))

const hostWindow = useHostWindow()
/** Drawn in the rail's side panel: narrow, so without the tree, the preview and the name field. */
const inPanel = useIsInNavSidePanel()
const showOpenFilePage = useOpenFilePage()
const { fileExplorerLastPath, fileExplorerTreeWidth, fileExplorerTreeOpen, fileExplorerView, fileExplorerPreviewOpen, fileExplorerAsPage, fileExplorerPlace, fileExplorerSort, fileExplorerSearchFolder } = storeToRefs(useSettingsStore())

const tabStore = useTabStore()
const tabId = props.request.pane.activeTabId
const explorer = useFileExplorer({
  savedPath: props.request.folder || fileExplorerLastPath.value,
  onPath: (folder) => {
    fileExplorerLastPath.value = folder
    if (props.page) tabStore.updateTab(tabId, { explorerPath: folder })
  },
})
const { path, entries, loading, error, crumbs, canBack, canForward, canUp, history, at, start, open, back, forward, up, refresh, apply } = explorer

const kind = ref<FileKind>('all')
const ofKind = computed(() => (kind.value === 'all' ? entries.value : entries.value.filter((item) => isOfKind(item, kind.value))))
const { sortBy, descending, shown: arranged, sort } = useExplorerArrange(ofKind, fileExplorerSort)
// ── Quick access: a page of its own (QUICK_ACCESS); in the side panel, which has no tree, under the drives too ──
const { own: ownFolders, frequent, read: readFrequent } = useQuickFolders()
const { files: recentFiles, paths: recentPaths, read: readRecent, readWhile } = useRecentFiles()
const isQuickPage = computed(() => path.value === QUICK_ACCESS)
/** The open folder; '' where there is none (This PC, quick access). */
const folderPath = computed(() => (isQuickPage.value ? '' : path.value))
const isAtDrives = computed(() => /^[a-z]:\\$/i.test(entries.value[0]?.path ?? ''))
const showsQuick = computed(() => isQuickPage.value || (inPanel && isAtDrives.value))
readWhile(() => showsQuick.value)
useFolderWatch(folderPath, explorer)
// This PC shows the drives; a folder that could not be read may be on the one that came back, an open one on the one that went.
useDriveWatch(() => { if (!isQuickPage.value) void refresh() })
const quick = computed<ExplorerItem[]>(() => (showsQuick.value ? [...ownFolders.value, ...frequent.value] : [])
  .filter((folder) => !arranged.value.some((drive) => samePath(drive.path, folder.path)))
  .map(({ name, path }) => ({ name, path, isFolder: true, size: 0, modifiedMs: 0, typeName: '' })))
const recent = computed(() => (showsQuick.value ? recentFiles.value.filter((item) => isOfKind(item, kind.value)) : []))
const shown = computed(() => (showsQuick.value ? [...arranged.value, ...quick.value, ...recent.value] : arranged.value))
const groups = computed(() => (showsQuick.value ? [{ count: arranged.value.length }, { count: quick.value.length, label: isQuickPage.value ? undefined : t('fileExplorer.quickAccess') }, { count: recent.value.length, label: t('fileExplorer.dialog.recentFiles') }].filter((group) => group.count) : undefined))
const selection = useExplorerSelection(shown)
const { selected, selectedItems, active } = selection

/** The path whose name is being edited. */
const renaming = ref<string | null>(null)

// ── Search: the app's file search, its results in place of the folder, in the same view ──
const query = ref('')
const searching = computed(() => !!query.value.trim())
const searchOrder = ref<LocalFileSearchSortOrder>('relevance')
const { results, rowsVersion, loadRow, searching: searchBusy, showLoadingAnimation, indexBuilding, errorMessage } = useLocalFileSearch(query, searchOrder, () => (kind.value === 'all' ? undefined : FILE_KINDS[kind.value]), () => (fileExplorerSearchFolder.value && folderPath.value) || undefined)
const found = useFoundItems(results, rowsVersion, loadRow, searchOrder)
watch(searching, () => { selection.none(); found.choose(-1) })
watch(() => found.listNumber, () => { renaming.value = null })

/** The list on screen: the folder's, or what was found. */
const itemAt = (index: number): ExplorerItem | undefined => (searching.value ? found.list.itemAt(index) : shown.value[index])
const itemCount = computed(() => (searching.value ? found.list.count : shown.value.length))
const activeIndex = computed(() => (searching.value ? found.index : active.value))
const choose = (index: number) => (searching.value ? found.choose(index) : selection.only(index))
const chosen = computed<ExplorerItem | null>(() => (searching.value ? found.chosen : selectedItems.value[0] ?? null))
const foundSelected = computed<ReadonlySet<string>>(() => new Set(found.chosen ? [found.chosen.path] : []))

// A page's folder may be chosen from outside (a home tile) while it is on screen.
watch(() => props.page && props.request.pane.activeTabId === tabId && props.request.pane.activeTab.explorerPath, (folder) => { if (typeof folder === 'string' && folder !== path.value) void open(folder) })

/** From a dialog to a page of the tab and back; kept for the next time. */
function switchPlace() {
  const { pane, newTab } = props.request, folder = path.value
  fileExplorerAsPage.value = !props.page
  if (!props.page) {
    emit('close')
    showOpenFilePage(pane, folder, newTab)
    return
  }
  // The tab goes back to what it showed before; one opened for this page goes with it.
  if (inPanel) { openFileRequest.value = { pane, newTab: false, folder, hostWindow }; return }
  const ownTab = !tabStore.canGoBack(tabId) && tabStore.tabs.length > 1
  if (tabStore.canGoBack(tabId)) tabStore.goHistory(tabId, -1)
  else if (ownTab) tabStore.closeTab(tabId)
  else pane.updateActiveTab({ route: '/', title: t('stores.tabTitle.home') })
  // After the page that comes back has taken the focus: the dialog is the last to take it.
  void nextTick(() => hostWindow.requestAnimationFrame(() => { openFileRequest.value = { pane, newTab: ownTab, folder, hostWindow } }))
}

// ── Opening ──────────────────────────────────────────────────────────────────
const root = ref<HTMLElement | null>(null)
const nameField = ref<HTMLInputElement | null>(null)
/** The field itself, or in the side panel the bar that holds it. */
const searchField = ref<{ focus: () => void; openSearch?: () => void; showPath?: () => void } | null>(null)
const list = ref<InstanceType<typeof FileExplorerItems> | null>(null)
const focusedBefore = hostWindow.document.activeElement as HTMLElement | null
function toSearch() {
  if (searchField.value?.openSearch) searchField.value.openSearch()
  else searchField.value?.focus()
}
let started = false
// The index is woken now, so that the first letter typed in the search finds it ready.
onMounted(() => { void start().finally(() => { started = true }); toSearch(); fileSystemSearchWarmup() })
watch(openFilePageAsked, (asked) => { if (props.page && asked?.hostWindow === hostWindow && asked.tabId === (inPanel ? undefined : tabId)) toSearch() })
// The side panel's bar opens as the search field, and shows the path from the first folder gone to.
watch(path, () => { if (started) searchField.value?.showPath?.() }, { flush: 'post' })
onBeforeUnmount(() => { if (!props.page && focusedBefore?.isConnected) focusedBefore.focus({ preventScroll: true }) })
const addressBar = ref<InstanceType<typeof FileExplorerAddressBar> | null>(null)
/** In the side panel the field keeps the focus, as in the catalog: it hands the list's keys on. */
const focusList = () => (inPanel ? searchField.value?.focus() : root.value?.focus({ preventScroll: true }))
/** A field was left: to the list, unless it was left for another field. */
const focusListAfterField = () => void nextTick(() => { if (!hostWindow.document.activeElement?.closest('.open-dialog input')) focusList() })

function openFolder(folder: string) {
  void open(folder)
  focusList()
}
function openItem(item: ExplorerItem, newTab = false) {
  if (item.isFolder) return openFolder(item.path)
  if ('hit' in item) return openFound((item as FoundItem).hit, newTab)
  openFile(item, newTab)
}
/** One click opens a folder and chooses a file; with Ctrl a folder too is only chosen. */
let folderOpenedAt = 0
/** The second click of a double click on a folder: it falls on what the folder holds, and is not meant for it. */
const isLateClick = () => performance.now() - folderOpenedAt < 500
function press(index: number, event: MouseEvent) {
  if (event.detail > 1 && isLateClick()) return
  choose(index)
  focusList()
  const item = itemAt(index)
  // A page opens at one click, as the catalog does (Ctrl: in a new tab); Windows' dialog chooses.
  if (props.page && item && !item.isFolder) return openItem(item, wantsNewTab(event))
  if (!item?.isFolder || event.ctrlKey) return
  folderOpenedAt = performance.now()
  openFolder(item.path)
}
function pressTwice(index: number) {
  const item = itemAt(index)
  if (item && !props.page && !isLateClick()) openItem(item)
}
function openNewTab(index: number) {
  const item = itemAt(index)
  if (item) openItem(item, true)
}
function openFile(file: { path: string; name: string; title?: string; isOtzariaAddin?: boolean }, newTab = false) {
  emit('close')
  void openLocalFileInTab(props.request.pane, file, newTab || props.request.newTab).catch(reportFailure)
}

// ── The file name: the chosen file's, or typed ───────────────────────────────
const fileName = ref('')
/** Typed since the last choice in the list: then Open means what is written, not what is chosen. */
const typed = ref(false)
const problem = ref('')
watch(() => chosen.value?.path, () => {
  const item = chosen.value
  if (!item) return
  typed.value = false
  if (!item.isFolder) fileName.value = item.name
})
watch(path, () => {
  selection.none()
  renaming.value = null
  query.value = ''
  if (!typed.value) fileName.value = ''
})

const suggesting = ref<'names' | 'recent' | null>(null)
const pointed = ref(-1)
/** As in Windows: under typing, the names here that begin so; under the arrow, the files opened last. */
const suggestions = computed(() => {
  if (suggesting.value === 'recent') return recentPaths.value.slice(0, 10)
  const text = fileName.value.trim().toLowerCase()
  if (suggesting.value !== 'names' || !text) return []
  const found: string[] = []
  for (const item of shown.value) {
    if (item.name.toLowerCase().startsWith(text) && item.name.toLowerCase() !== text) found.push(item.name)
    if (found.length === 8) break
  }
  return found
})
function onTyped() {
  typed.value = true
  pointed.value = -1
  suggesting.value = 'names'
}
function take(name: string) {
  fileName.value = name
  typed.value = true
  suggesting.value = null
  nameField.value?.focus()
}
function onNameKeydown(event: KeyboardEvent) {
  if (problem.value) return
  const count = suggestions.value.length
  if (event.code === 'Escape' && count) suggesting.value = null
  else if (count && (event.code === 'ArrowDown' || event.code === 'ArrowUp')) pointed.value = (pointed.value + (event.code === 'ArrowDown' ? 1 : -1) + count + (pointed.value < 0 && event.code === 'ArrowUp' ? 1 : 0)) % count
  else if (event.code === 'Enter' || event.code === 'NumpadEnter') {
    if (count && pointed.value >= 0) take(suggestions.value[pointed.value]!)
    else void openChosen()
  } else return
  event.preventDefault()
  event.stopPropagation()
}

let isOpen = true
onBeforeUnmount(() => { isOpen = false })
/** One question at a time: Enter pressed twice opens once. */
let isAsking = false
const isFullPath = (text: string) => /^([a-z]:\\|\\\\)/i.test(text)
/** The address: a folder, or as in Windows a file, which opens. Not a full path: from the open folder on. */
async function openAddress(typedPath: string) {
  const text = normalizePath(typedPath)
  const full = isFullPath(text) ? text : folderPath.value && text ? joinPath(folderPath.value, text.replace(/^\\+/, '')) : ''
  if (!full) { problem.value = t('fileExplorer.dialog.notFound', { name: text }); return }
  try {
    const file = parentOf(full) ? (await explorerEntries('', [full]))[0]?.entry : null
    if (!isOpen) return
    if (file && !file.isFolder) openFile({ path: full, name: file.name })
    else openFolder(full)
  } catch (err) { reportFailure(err) }
}
async function openChosen(newTab = false) {
  suggesting.value = null
  if (!typed.value) { if (chosen.value) openItem(chosen.value, newTab); return }
  const text = normalizePath(fileName.value)
  if (!text) return
  if (text === '..') { fileName.value = ''; return void up() }
  const full = isFullPath(text) ? text : folderPath.value ? joinPath(folderPath.value, text.replace(/^\\+/, '')) : ''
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
    if (!entry) problem.value = t(found[0]?.isOther ? 'fileExplorer.dialog.notSupported' : 'fileExplorer.dialog.notFound', { name: fileName.value.trim() })
    else {
      if (entry.isFolder) fileName.value = ''
      openItem({ ...entry, path: joinPath(folder, entry.name) }, newTab)
    }
  } catch (err) { reportFailure(err) } finally { isAsking = false }
}

// ── Commands ─────────────────────────────────────────────────────────────────
/** After a command: these names of the open folder as they are now. */
async function reread(folder: string, names: string[]) {
  if (path.value !== folder) return
  if (!apply(folder, await explorerEntries(folder, names)) && path.value === folder) await refresh()
}
const nameOf = (of: string) => of.slice(of.lastIndexOf('\\') + 1)
const inFolder = computed(() => !!folderPath.value && !error.value && !searching.value)
/** Asked first, for files not shown here: the delete, or the undo that deletes. */
const deleting = shallowRef<(() => void) | null>(null)

const { cut, readCut } = useCutItems()
async function verb(name: string, folder: string, paths: string[]) {
  try {
    if (!(await explorerVerb(folder || THIS_PC, paths, name))) showToast(t('fileExplorer.notOffered'))
    else if (name === 'cut' || name === 'copy') await readCut()
  } catch (err) { reportFailure(err) }
}
/** To the Recycle Bin, or `forGood` (Shift+Delete), which Windows itself asks about. */
async function askDelete(item: ExplorerItem, forGood = false) {
  try {
    // Files not shown would go with their folder: said first.
    if (item.isFolder && (await explorerHoldsOther([item.path])) !== 'no') { deleting.value = () => void remove(item.path, forGood); return }
  } catch (err) { return reportFailure(err) }
  await remove(item.path, forGood)
}
/** The found row of this file, when results are shown. */
const foundNow = (of: string) => (searching.value && found.chosen?.path === of ? found.chosen : null)
const removing = new Set<string>()
async function remove(target: string, forGood: boolean) {
  if (removing.has(target)) return
  removing.add(target)
  try {
    const folder = path.value, item = foundNow(target)
    await explorerDelete([target], forGood)
    if (item) await found.changed(item)
    else if (samePath(parentOf(target), folder)) await reread(folder, [nameOf(target)])
  } catch (err) { reportFailure(err) } finally { removing.delete(target) }
}
function confirmDelete() {
  const what = deleting.value
  deleting.value = null
  what?.()
  focusList()
}
async function paste() {
  try {
    if ((await explorerPaste(path.value)) === 'nothing') showToast(t('fileExplorer.nothingToPaste'))
    else await refresh()
  } catch (err) { reportFailure(err) }
  void readCut()
}
async function undo(redo = false, sure = false) {
  try {
    const left = await explorerUndo(redo, sure)
    if (left === 'holdsOther') { deleting.value = () => void undo(redo, true); return }
    if (left === 'nothing' || left === 'cannot') showToast(t(`fileExplorer.${left === 'cannot' ? 'cannotUndo' : redo ? 'nothingToRedo' : 'nothingToUndo'}`))
    else await Promise.all([refresh(), found.recheck()])
  } catch (err) { reportFailure(err) }
}
async function rename(item: ExplorerItem, name: string) {
  try {
    const folder = path.value, hit = foundNow(item.path)
    if (!(await explorerRename(item.path, name))) return
    if (hit) await found.changed(hit, name)
    else await reread(folder, [item.name, name])
  } catch (err) { reportFailure(err) }
}
function endRename() {
  renaming.value = null
  focusListAfterField()
}
async function newFolder() {
  const folder = path.value
  try {
    const made = await explorerNewFolder(folder, t('fileExplorer.newFolderName'))
    if (!made || path.value !== folder) return
    await reread(folder, [nameOf(made)])
    const index = shown.value.findIndex((item) => samePath(item.path, made))
    if (index < 0) return
    selection.only(index)
    list.value?.reveal(index)
    await nextTick()
    renaming.value = shown.value.find((item) => samePath(item.path, made))?.path ?? null
  } catch (err) { reportFailure(err) }
}

// ── The buttons' menus ───────────────────────────────────────────────────────
const buttonMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const buttonItems = shallowRef<ContextMenuItem[]>([])
/** A right-click's menu is wider than a button's, as in Windows. */
const RIGHT_CLICK_MENU_PX = 220
const menuMinWidth = ref<number>()
function openBelow(event: MouseEvent, items: ContextMenuItem[], of = event.currentTarget as HTMLElement) {
  const button = of.getBoundingClientRect()
  buttonItems.value = items
  menuMinWidth.value = undefined
  void nextTick(() => buttonMenu.value?.showAtPosition(button.left, button.bottom + 2, button.right))
}
/** The commands on the chosen item or the folder: under Organize, with what the window shows (`layout`), and on a right-click. */
function commands(layout: ContextMenuItem[] = []): ContextMenuItem[] {
  const item = chosen.value, movable = !!item && canChange(item)
  return [
    { label: t('fileExplorer.cut'), icon: IconCut20Regular, disabled: !movable, action: () => void verb('cut', parentOf(item!.path), [item!.path]) },
    { label: t('fileExplorer.copy'), icon: IconCopy20Regular, disabled: !item, action: () => void verb('copy', parentOf(item!.path), [item!.path]) },
    { label: t('fileExplorer.paste'), icon: IconClipboardPaste20Regular, disabled: !inFolder.value, action: () => void paste() },
    { label: t('fileExplorer.undo'), icon: IconArrowUndo20Regular, action: () => void undo() },
    { label: t('fileExplorer.redo'), icon: IconArrowRedo20Regular, action: () => void undo(true) },
    { type: 'separator' },
    ...layout,
    { label: t('fileExplorer.delete'), icon: IconDelete20Regular, disabled: !movable, action: () => void askDelete(item!) },
    { label: t('fileExplorer.rename'), icon: IconRename20Regular, disabled: !movable, action: () => { renaming.value = item!.path } },
    { label: t('fileExplorer.properties'), icon: IconInfo20Regular, disabled: !item && !inFolder.value, action: properties },
  ]
}
const organizeMenu = (event: MouseEvent) => openBelow(event, commands(inPanel ? [] : [
  { type: 'submenu', label: t('fileExplorer.dialog.layout'), items: [
    { type: 'checkbox', label: t('fileExplorer.tree'), checked: fileExplorerTreeOpen.value, onChange: () => { fileExplorerTreeOpen.value = !fileExplorerTreeOpen.value } },
    { type: 'checkbox', label: t('fileExplorer.preview'), checked: fileExplorerPreviewOpen.value, onChange: () => { fileExplorerPreviewOpen.value = !fileExplorerPreviewOpen.value } },
  ] },
  { type: 'separator' },
]))

// ── Right-click ──────────────────────────────────────────────────────────────
function openAt(event: MouseEvent, items: ContextMenuItem[]) {
  buttonItems.value = items
  menuMinWidth.value = RIGHT_CLICK_MENU_PX
  void nextTick(() => buttonMenu.value?.showAtPosition(event.clientX, event.clientY))
}
async function copyPath(of: string) {
  if (await copyTextToClipboard(of)) { showToast(t('localFileSearch.pathCopied')); void readCut() }
  else showToast(t('localFileSearch.copyPathFailed'), { variant: 'error' })
}
const placeLines = (of: string): ContextMenuItem[] => [
  { label: t('localFileSearch.openFileLocation'), icon: IconFolderOpen20Regular, action: () => void revealFileInFolder(of) },
  { label: t('fileExplorer.copyPath'), icon: IconLink20Regular, action: () => void copyPath(of) },
]
// ── Quick access: the top of the tree takes any folder the reader pins ──
const frequentFolders = useFrequentFoldersStore()
/** Desktop, Downloads and Documents stand there always. */
onMounted(() => {
  void explorerPlaces().then((places) => { ownFolders.value = places.filter((place) => place.kind === 'folder') }, () => {})
  void readFrequent()
})
function pinLine(folder: string): ContextMenuItem[] {
  if (!folder || ownFolders.value.some((own) => samePath(own.path, folder))) return []
  const pinned = !!peekFrequentFolders()?.some((entry) => entry.pinned && samePath(entry.path, folder))
  return [{ label: t(`fileExplorer.${pinned ? 'unpin' : 'pin'}`), icon: pinned ? IconPinOff20Regular : IconPin20Regular, action: () => void frequentFolders.setFolderPin(folder, !pinned).then((done) => { if (!done) showToast(t('fileExplorer.tooManyPins')) }) }]
}
function itemMenu(index: number, event: MouseEvent) {
  choose(index)
  const item = itemAt(index)
  if (item) openAt(event, [
    ...(item.isFolder ? pinLine(item.path) : []),
    ...placeLines(item.path),
    { type: 'separator' },
    ...commands(),
  ])
}
function folderMenu(event: MouseEvent) {
  selection.none()
  openAt(event, [
    { label: t('fileExplorer.newFolderName'), icon: IconFolderAdd20Regular, disabled: !inFolder.value, action: () => void newFolder() },
    { label: t('fileExplorer.refresh'), icon: IconArrowClockwise20Regular, action: reload },
    ...pinLine(folderPath.value),
    ...(folderPath.value ? placeLines(folderPath.value) : []),
    { type: 'separator' },
    ...commands(),
  ])
}
function treeMenu(folder: string, _name: string, event: MouseEvent) {
  if (folder && folder !== QUICK_ACCESS) openAt(event, [
    ...pinLine(folder),
    ...placeLines(folder),
    { label: t('fileExplorer.properties'), icon: IconInfo20Regular, action: () => void verb('properties', parentOf(folder), [folder]) },
  ])
}

const VIEW_ICONS: Record<FileExplorerView, Component> = {
  extraLarge: IconSquare20Regular, large: IconImage20Regular, medium: IconSquareMultiple20Regular, small: IconGrid20Regular, list: IconTextColumnThree20Regular, details: IconTextAlignJustify20Regular, tiles: IconAppsList20Regular, content: IconAppsListDetail20Regular,
}
const viewMenu = (event: MouseEvent) => openBelow(event, EXPLORER_VIEWS.map((view) => ({ type: 'checkbox', icon: VIEW_ICONS[view], tick: true, label: t(`fileExplorer.views.${view}`), checked: fileExplorerView.value === view, onChange: () => { fileExplorerView.value = view; buttonMenu.value?.hide() } })))
/** Explorer's orders and the file search's in one menu, for the folder or for what was found; one that does not apply there is grey. */
function sortMenu(event: MouseEvent) {
  const by: SortKey = searching.value ? found.sortBy : sortBy.value, down = searching.value ? found.descending : descending.value
  const canSort = (key: SortKey) => (searching.value ? found.canSort(key) : key !== 'relevance' && key !== 'path' && !isQuickPage.value)
  const set = (key: SortKey, to: boolean) => {
    if (searching.value) found.sort(key, to)
    else sort(key as FolderSortKey, to)
    buttonMenu.value?.hide()
  }
  const direction = (to: boolean): ContextMenuItem => ({ type: 'checkbox', label: t(`fileExplorer.${to ? 'descending' : 'ascending'}`), checked: by !== 'relevance' && down === to, disabled: by === 'relevance' || !canSort(by), onChange: () => set(by, to) })
  openBelow(event, [
    ...SORT_KEYS.map((key): ContextMenuItem => ({ type: 'checkbox', label: t(`fileExplorer.sortBy.${key}`), checked: by === key && canSort(key), disabled: !canSort(key), onChange: () => set(key, key === by || by === 'relevance' ? key === 'modified' || key === 'created' || (key === by && down) : down) })),
    { type: 'separator' },
    direction(false),
    direction(true),
  ])
}
const kindName = (of: FileKind) => t(`fileExplorer.kinds.${of}`)
const kindMenu = (event: MouseEvent) => openBelow(event, (Object.keys(FILE_KINDS) as FileKind[]).map((of) => ({ type: 'checkbox', label: kindName(of), checked: kind.value === of, onChange: () => { kind.value = of; buttonMenu.value?.hide() } })))
const openMenu = (event: MouseEvent) => openBelow(event, [
  { label: t('fileExplorer.open'), action: () => void openChosen() },
  { label: t('fileExplorer.openNewTab'), action: () => void openChosen(true) },
], (event.currentTarget as HTMLElement).parentElement!)

// ── Dragging into a folder: to the same drive moves, to another copies; Ctrl copies, Shift moves ──
function dragItem(index: number, event: DragEvent) {
  choose(index)
  const item = itemAt(index)
  if (item) startExplorerDrag([item.path], event)
}
async function dropOn(folder: string, event: DragEvent) {
  const paths = takeExplorerDrag()
  // Not into itself, nor into where it is.
  if (!paths.length || paths.some((from) => samePath(from, folder) || folder.toLowerCase().startsWith(from.toLowerCase() + '\\') || samePath(parentOf(from), folder))) return
  const driveOf = (of: string) => crumbsOf(of)[0]?.path.toLowerCase()
  try {
    await explorerTransfer(paths, folder, event.ctrlKey || (!event.shiftKey && driveOf(paths[0]!) !== driveOf(folder)))
    await refresh()
  } catch (err) { reportFailure(err) }
}

/** Enter pressed before the answer: the first of what is found then opens, not of what was there before. */
let enterWaits: { newTab: boolean } | null = null
watch(searchBusy, (busy) => {
  if (busy || !enterWaits) return
  const item = itemAt(0), { newTab } = enterWaits
  enterWaits = null
  if (item) openItem(item, newTab)
})
/** In the search field: the arrows go through what was found, Enter opens the chosen one, or the first. */
function onSearchKeydown(event: KeyboardEvent) {
  enterWaits = null
  if (explorerKey(event)) return
  if (event.code === 'Escape' && query.value) { event.preventDefault(); event.stopPropagation(); query.value = ''; return }
  if (!searching.value) {
    const isText = event.key.length === 1 && !event.ctrlKey && !event.metaKey
    // While the field itself shows, the editing keys are its own; under the path they are the list's.
    const isFieldShown = !(event.target as Element).closest('.is-hidden')
    if (!inPanel || isText || event.altKey || (isFieldShown && event.ctrlKey) || (event.code === 'Backspace' && event.repeat) || !listKey(event)) return
    event.preventDefault()
    event.stopPropagation()
    return
  }
  if (event.code === 'Enter' || event.code === 'NumpadEnter') {
    if (searchBusy.value) enterWaits = { newTab: event.ctrlKey }
    else { const item = found.index >= 0 ? found.chosen : itemAt(0); if (item) openItem(item, event.ctrlKey) }
  }
  else if (event.code === 'F2') { if (!listKey(event)) return }
  else if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.code) || !listKey(event)) return
  event.preventDefault()
  event.stopPropagation()
}
const openFound = (item: LocalFileSearchResult, newTab = false) => openFile({ path: item.fullPath, name: item.fileName, title: item.addinName || item.displayName, isOtzariaAddin: !!item.addinName }, newTab)

// ── Keys ─────────────────────────────────────────────────────────────────────
function reload() {
  clearFileIcons()
  if (showsQuick.value) void readRecent()
  void refresh()
}
// The dialog is modal: a page under it that takes the focus while it is still loading gives it back.
useEventListener(hostWindow.document, 'focusin', (event: FocusEvent) => {
  if (!props.page && (event.target as Element).closest('.app-shell')) searchField.value?.focus()
})
function onKeydown(event: KeyboardEvent) {
  // A message over the dialog has the keys.
  if (event.defaultPrevented || problem.value || deleting.value) return
  if (event.code === 'Escape' && !props.page) { event.preventDefault(); event.stopPropagation(); emit('close'); return }
  const target = event.target as Element
  const inField = !!target.closest('input')
  if (explorerKey(event) ? !wayKey(event) : event.altKey || inField || target.closest('.preview, .folder-tree') || (target.closest('button') && ['Enter', 'Space'].includes(event.code)) || !listKey(event)) return
  event.preventDefault()
  event.stopPropagation()
}
function wayKey(event: KeyboardEvent): boolean {
  const key = explorerKey(event)
  if (key === 'refresh') reload()
  else if (key === 'search' || (key === 'address' && inPanel)) toSearch()
  else if (key === 'address') addressBar.value?.edit()
  else if (key === 'up') { if (canUp.value) void up() }
  else if (key === 'back') { if (canBack.value) void back() }
  else if (key === 'forward') { if (canForward.value) void forward() }
  else if (key === 'properties') properties()
  else return false
  return true
}
function properties() {
  const target = chosen.value?.path ?? (inFolder.value ? path.value : '')
  if (target) void verb('properties', parentOf(target), [target])
}
/** Not a drive, nor quick access; nor a book or an add-in found by its Hebrew name: what is written is not the name of the file that would go. */
const canChange = (item: ExplorerItem) => !!parentOf(item.path) && (inFolder.value || searching.value) && !('hit' in item && ((item as FoundItem).hit.addinName || (item as FoundItem).hit.displayName))
function listKey(event: KeyboardEvent): boolean {
  const { code } = event
  if (event.ctrlKey && (code === 'KeyZ' || (code === 'KeyY' && !event.shiftKey))) { void undo(code === 'KeyY' || event.shiftKey); return true }
  const item = chosen.value
  if (event.ctrlKey) {
    if (event.shiftKey || (!inFolder.value && !searching.value)) return false
    if (code === 'KeyV') { if (inFolder.value) void paste() }
    else if ((code === 'KeyC' || (code === 'KeyX' && item && canChange(item))) && item) void verb(code === 'KeyC' ? 'copy' : 'cut', parentOf(item.path), [item.path])
    else return false
    return true
  }
  // Rows run right to left in Hebrew: the left arrow goes on; in English the right one.
  const perLine = list.value?.columns ?? 1, from = activeIndex.value, page = list.value?.page() ?? 10
  // The list view runs down in columns: down is the next item, sideways the next column.
  const line = (by: number) => list.value?.step(from, by) ?? from, item1 = (by: number) => from + by
  const [upDown, across] = list.value?.sideways ? [item1, line] : [line, item1]
  const steps: Record<string, number> = { ArrowDown: from < 0 ? 0 : upDown(1), ArrowUp: from < 0 ? 0 : upDown(-1), Home: 0, End: itemCount.value - 1, PageDown: from + page, PageUp: from - page }
  if (perLine > 1 || list.value?.sideways) { const on = hostWindow.getComputedStyle(root.value!).direction === 'rtl' ? 1 : -1; steps.ArrowLeft = from < 0 ? 0 : across(on); steps.ArrowRight = from < 0 ? 0 : across(-on) }
  if (steps[code] !== undefined) moveTo(steps[code]!)
  else if (code === 'Enter' || code === 'NumpadEnter') void openChosen()
  else if (code === 'F2') { if (item && canChange(item)) renaming.value = item.path }
  else if (code === 'Delete') { if (item && !event.repeat && canChange(item)) void askDelete(item, event.shiftKey) }
  else if (code === 'Backspace') { if (canBack.value) void back() }
  else if (event.key.length === 1 && !searching.value) jumpTo(event.key)
  else return false
  return true
}
function moveTo(index: number) {
  if (!itemCount.value) return
  const to = Math.min(itemCount.value - 1, Math.max(0, index))
  choose(to)
  list.value?.reveal(to)
}
/** Letters typed one after another go to the name that begins so, as in Windows' lists; the same letter again goes to the next one. */
let letters = '', lettersAt = 0
function jumpTo(key: string) {
  const now = Date.now()
  letters = (now - lettersAt < 1000 ? letters : '') + key.toLowerCase()
  lettersAt = now
  const same = [...letters].every((letter) => letter === letters[0])
  const start = same ? letters[0]! : letters, count = shown.value.length
  const from = Math.max(0, active.value + (same ? 1 : 0))
  for (let i = 0; i < count; i++) if (shown.value[(from + i) % count]!.name.toLowerCase().startsWith(start)) return moveTo((from + i) % count)
}

// ── The window: moved by its title, sized by its edges and corners ──────────────────────
interface Place { left: number; top: number; width: number; height: number }
const MIN_WIDTH = 480, MIN_HEIGHT = 320
/** What stays in the window, so that the title can always be caught again. */
const KEPT = 80, TITLE = 28
const between = (value: number, least: number, most: number) => Math.max(least, Math.min(Math.max(least, most), value))
const { width: windowWidth, height: windowHeight } = useWindowSize({ window: hostWindow })
/** The size the user chose for a start. */
const FIRST_SIZE = { width: 730, height: 446 }
/** While it is dragged; kept when the button is let go. */
const moving = shallowRef<Place | null>(null)
const movingTree = ref<number | null>(null)
const treeWidth = computed(() => movingTree.value ?? fileExplorerTreeWidth.value)
const card = computed<Place>(() => {
  const stored = moving.value ?? fileExplorerPlace.value
  const place = stored && [stored.left, stored.top, stored.width, stored.height].every(Number.isFinite) ? stored : null
  const width = Math.min(place?.width ?? FIRST_SIZE.width, windowWidth.value - 16), height = Math.min(place?.height ?? FIRST_SIZE.height, windowHeight.value - 16)
  if (!place) return { left: (windowWidth.value - width) / 2, top: (windowHeight.value - height) / 2, width, height }
  return { left: between(place.left, KEPT - width, windowWidth.value - KEPT), top: between(place.top, 0, windowHeight.value - TITLE), width, height }
})
const cardStyle = computed(() => ({ left: `${card.value.left}px`, top: `${card.value.top}px`, width: `${card.value.width}px`, height: `${card.value.height}px` }))
/** The edges a press takes hold of, by the compass. */
const EDGES = ['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se'] as const
type Edge = (typeof EDGES)[number]
let drag: { how: 'move' | 'tree' | Edge; x: number; y: number; from: Place; tree: number; rtl: boolean } | null = null
function startDrag(how: 'move' | 'tree' | 'corner' | Edge, event: PointerEvent) {
  if (event.button !== 0) return
  const rtl = hostWindow.getComputedStyle(root.value!).direction === 'rtl'
  drag = { how: how === 'corner' ? (rtl ? 'sw' : 'se') : how, x: event.clientX, y: event.clientY, from: card.value, tree: treeWidth.value, rtl };
  // Kept while the pointer is over a frame (a PDF, a website) under the dialog.
  (event.currentTarget as Element).setPointerCapture(event.pointerId)
}
useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
  if (!drag) return
  if (!event.buttons) return endDrag()
  const { how, from, rtl } = drag, x = event.clientX - drag.x, y = event.clientY - drag.y
  if (how === 'tree') movingTree.value = between(drag.tree + (rtl ? -x : x), 140, 480)
  else if (how === 'move') moving.value = { ...from, left: from.left + x, top: from.top + y }
  else {
    // The opposite edge stays where it is.
    const west = how.includes('w'), north = how.includes('n')
    const width = between(from.width + (west ? -x : how.includes('e') ? x : 0), MIN_WIDTH, windowWidth.value - 16)
    const height = between(from.height + (north ? -y : how.includes('s') ? y : 0), MIN_HEIGHT, north ? Math.min(from.top + from.height, windowHeight.value - 16) : windowHeight.value - 16)
    moving.value = { left: west ? from.left + from.width - width : from.left, top: north ? from.top + from.height - height : from.top, width, height }
  }
})
function endDrag() {
  drag = null
  if (moving.value) fileExplorerPlace.value = moving.value
  if (movingTree.value !== null) fileExplorerTreeWidth.value = movingTree.value
  moving.value = movingTree.value = null
}
useEventListener(hostWindow, ['pointerup', 'pointercancel'], endDrag)
</script>

<template>
  <Teleport :to="hostWindow.document.body" :disabled="page">
    <!-- The page under it takes no clicks, as under Windows' dialog; it is not dimmed. -->
    <div v-if="!page" class="page-guard app-overlay-area" @contextmenu.prevent />
    <div ref="root" class="open-dialog" :class="{ page, panel: inPanel }" :style="page ? undefined : cardStyle" :role="page ? 'region' : 'dialog'" :aria-modal="page ? undefined : true" :data-modal-dialog="page ? undefined : ''" :aria-label="$t('fileExplorer.dialog.title')" tabindex="-1" :data-explorer-keys="`${!page || canBack ? 'back' : ''} ${!page || canForward ? 'forward' : ''}`" data-testid="open-file-dialog" @contextmenu.prevent.stop @keydown="onKeydown">
      <div v-if="!page" class="title-row" @pointerdown.self="startDrag('move', $event)">
        <img :src="appIconUrl" alt="" /><span>{{ $t('fileExplorer.dialog.title') }}</span>
        <button class="caption" data-testid="place-toggle" :title="$t('fileExplorer.dialog.asPage')" @click="switchPlace"><IconFullScreenMaximize20Regular /></button>
        <button class="caption close" :title="$t('fileExplorer.dialog.close')" @click="emit('close')"><IconDismiss20Regular /></button>
      </div>

      <FileExplorerPanelBar v-if="inPanel" ref="searchField" v-model:query="query" :crumbs="crumbs" @open="openFolder" @keys="onSearchKeydown" />
      <div v-else class="address-line">
        <FileExplorerAddressBar
          ref="addressBar"
          class="address-bar"
          :path="path"
          :crumbs="crumbs"
          :can-back="canBack"
          :can-forward="canForward"
          :can-up="canUp"
          :history="history"
          :at="at"
          :within="page ? null : root"
          @back="back(); focusList()"
          @forward="forward(); focusList()"
          @go-to="explorer.goTo($event); focusList()"
          @up="up(); focusList()"
          @refresh="reload(); focusList()"
          @open="$event ? openAddress($event) : openFolder('')"
          @done="focusListAfterField"
        />
        <div class="field search">
          <input ref="searchField" v-model="query" type="text" :placeholder="$t('fileExplorer.search')" :aria-label="$t('fileExplorer.search')" spellcheck="false" autocomplete="off" @keydown="onSearchKeydown" />
          <button v-if="query" class="in-field" :title="$t('fileExplorer.clearSearch')" @click="query = ''"><IconDismiss16Regular /></button>
          <IconSearch20Regular v-else class="search-icon" />
        </div>
      </div>

      <div class="command-line" @mousedown.prevent>
        <button v-if="!inPanel" class="tool" data-testid="tree-toggle" :class="{ on: fileExplorerTreeOpen }" :title="$t('fileExplorer.tree')" :aria-pressed="fileExplorerTreeOpen" @click="fileExplorerTreeOpen = !fileExplorerTreeOpen"><IconPanelRight20Regular class="dir-icon" /></button>
        <button class="tool" @click="organizeMenu">{{ $t('fileExplorer.dialog.organize') }}<IconChevronDown12Regular /></button>
        <button v-if="!inPanel" class="tool" :disabled="!inFolder" @click="newFolder">{{ $t('fileExplorer.newFolderName') }}</button>
        <span class="space" />
        <button class="tool" data-testid="filter-menu" :class="{ on: kind !== 'all' }" :title="$t('fileExplorer.filter')" @click="kindMenu"><IconFilter20Regular /><span v-if="!inPanel">{{ kind === 'all' ? $t('fileExplorer.filter') : $t(`fileExplorer.kinds.${kind}`) }}</span><IconChevronDown12Regular /></button>
        <button class="tool" data-testid="sort-menu" @click="sortMenu"><IconArrowSort20Regular />{{ $t('fileExplorer.sort') }}<IconChevronDown12Regular /></button>
        <button class="tool" :title="$t('fileExplorer.view')" @click="viewMenu"><component :is="VIEW_ICONS[fileExplorerView]" /><IconChevronDown12Regular /></button>
        <button v-if="!inPanel" class="tool" :class="{ on: fileExplorerPreviewOpen }" :title="$t('fileExplorer.preview')" @click="fileExplorerPreviewOpen = !fileExplorerPreviewOpen"><IconPanelLeft20Regular class="dir-icon" /></button>
        <button v-if="page" class="tool" data-testid="place-toggle" :title="$t('fileExplorer.dialog.asDialog')" @click="switchPlace"><IconFullScreenMinimize20Regular /></button>
      </div>

      <div class="body">
        <template v-if="fileExplorerTreeOpen && !inPanel">
          <div class="tree-pane" :style="{ width: `${treeWidth}px` }"><FileExplorerTree :path="path" @open="openFolder" @open-kept="open" @menu="treeMenu" @drop-on="dropOn" /></div>
          <div class="divider" @pointerdown.prevent="startDrag('tree', $event)" />
        </template>
        <div v-if="searching" class="content">
          <div v-if="folderPath" class="scope" data-testid="search-scope" @mousedown.prevent>
            <button :class="{ on: !fileExplorerSearchFolder }" :aria-pressed="!fileExplorerSearchFolder" @click="fileExplorerSearchFolder = false">{{ $t('fileExplorer.searchIn.computer') }}</button>
            <button :class="{ on: fileExplorerSearchFolder }" :aria-pressed="fileExplorerSearchFolder" :title="path" @click="fileExplorerSearchFolder = true">{{ $t('fileExplorer.searchIn.folder', { name: `\u2068${crumbs[crumbs.length - 1]?.name}\u2069` }) }}</button>
          </div>
          <MessageBanner v-if="errorMessage" class="message" :message="errorMessage" :dismissible="false" />
          <template v-else-if="searchBusy && !results.length">
            <LoadingAnimation v-if="showLoadingAnimation" />
            <p v-if="indexBuilding" class="empty">{{ $t('localFileSearch.pleaseWait') }}</p>
          </template>
          <p v-else-if="!results.length" class="empty">{{ $t('localFileSearch.noResults') }}</p>
          <FileExplorerItems
            v-else
            ref="list"
            :items="[]"
            :found="found.list"
            :view="fileExplorerView"
            :selected="foundSelected"
            :active="found.index"
            :cut="cut"
            :sort-by="found.column"
            :descending="found.descending"
            :renaming="renaming"
            list-key="found"
            :list-number="found.listNumber"
            @press="press"
            @open="pressTwice"
            @new-tab="openNewTab"
            @menu="itemMenu"
            @sort="found.sort"
            @rename="rename"
            @rename-end="endRename"
            @drag-item="dragItem"
          />
        </div>
        <div v-else class="content" @contextmenu.prevent.stop="folderMenu" @click="($event.target as Element).closest('[data-explorer-item], .header') || selection.none()">
          <MessageBanner v-if="error" class="message" :message="$t(`fileExplorer.error.${error}`)" :dismissible="false" />
          <LoadingAnimation v-else-if="loading && !entries.length" />
          <p v-else-if="!shown.length" class="empty">{{ $t('fileExplorer.empty') }}</p>
          <FileExplorerItems
            v-else
            ref="list"
            :items="shown"
            :groups="groups"
            :view="fileExplorerView"
            :selected="selected"
            :active="active"
            :cut="cut"
            :sort-by="sortBy === 'created' || isQuickPage ? null : sortBy"
            :descending="descending"
            :renaming="renaming"
            :list-key="`${path}|${sortBy}|${descending}|${kind}`"
            @press="press"
            @open="pressTwice"
            @new-tab="openNewTab"
            @menu="itemMenu"
            @sort="isQuickPage || sort($event)"
            @rename="rename"
            @rename-end="endRename"
            @drag-item="dragItem"
            @drop-on="dropOn"
          />
        </div>
        <FileExplorerPreview v-if="fileExplorerPreviewOpen && !inPanel" :item="chosen" />
      </div>

      <div v-if="!page" class="bottom">
        <label class="name-label" for="open-file-name">{{ $t('fileExplorer.dialog.fileName') }}</label>
        <div class="field name-field">
          <input id="open-file-name" ref="nameField" v-model="fileName" type="text" dir="auto" spellcheck="false" autocomplete="off" @input="onTyped" @keydown="onNameKeydown" @blur="suggesting = null" />
          <button class="in-field" tabindex="-1" :title="$t('fileExplorer.dialog.recentFiles')" @mousedown.prevent="nameField?.focus()" @click="suggesting = suggesting === 'recent' ? null : 'recent'; pointed = -1"><IconChevronDown16Regular /></button>
          <div v-if="suggestions.length" class="suggestions" @mousedown.prevent>
            <div v-for="(name, i) in suggestions" :key="name" class="suggestion" :class="{ pointed: i === pointed }" :title="name" @click="take(name)"><bdi>{{ name }}</bdi></div>
          </div>
        </div>
        <button class="field kind" :title="patternsOf(kind)" @click="kindMenu"><span>{{ kindName(kind) }}</span><IconChevronDown16Regular /></button>
        <div class="answers">
          <div class="split-button">
            <button class="open" @click="openChosen()">{{ $t('fileExplorer.open') }}</button>
            <button class="open-more" :title="$t('fileExplorer.more')" @click="openMenu"><IconChevronDown12Regular /></button>
          </div>
          <button class="cancel" @click="emit('close')">{{ $t('components.cancel') }}</button>
        </div>
        <span class="grip" @pointerdown.prevent="startDrag('corner', $event)" />
      </div>
    </div>
    <div v-if="!page" class="edges" :style="cardStyle">
      <i v-for="edge in EDGES" :key="edge" :class="edge" @pointerdown.prevent="startDrag(edge, $event)" @contextmenu.prevent.stop />
    </div>
  </Teleport>
  <ContextMenu ref="buttonMenu" :items="buttonItems" :within="page ? null : root" :min-width="menuMinWidth" />
  <AlertDialog v-if="problem" :message="problem" @close="problem = ''; nameField?.focus()" />
  <ConfirmDialog
    v-if="deleting"
    :title="$t('fileExplorer.deleteHidden.title')"
    :desc="$t('fileExplorer.deleteHidden.text')"
    :confirm-label="$t('fileExplorer.delete')"
    enter-action="cancel"
    take-focus
    @confirm="confirmDelete"
    @cancel="deleting = null; focusList()"
  />
</template>

<style scoped>
.page-guard {
  z-index: 900;
}
.open-dialog {
  position: fixed;
  z-index: 901;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);
  /* Over the tab strip too, which is the window's caption: here the pointer is the dialog's. */
  app-region: no-drag;
  outline: none;
  font-size: 12px;
  color: var(--text-primary);
}
/* Mostly outside the frame, as in Windows, so that they do not lie over the scrollbars. */
.scope {
  display: flex;
  flex-shrink: 0;
  gap: 4px;
  padding: 3px 8px;
  border-bottom: 1px solid var(--border-color);
}
.scope button {
  height: 20px;
  min-width: 0;
  padding: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}
.scope button:hover {
  background: var(--hover-bg);
}
.scope button.on {
  background: var(--active-bg);
  color: var(--text-primary);
}
.edges {
  position: fixed;
  z-index: 901;
  pointer-events: none;
}
.edges i {
  position: absolute;
  inset: -6px;
  pointer-events: auto;
  touch-action: none;
  app-region: no-drag;
}
.edges .n,
.edges .s {
  height: 8px;
  cursor: ns-resize;
}
.edges .w,
.edges .e {
  width: 8px;
  cursor: ew-resize;
}
.edges :is(.nw, .ne, .sw, .se) {
  width: 11px;
  height: 11px;
}
.edges :is(.nw, .se) {
  cursor: nwse-resize;
}
.edges :is(.ne, .sw) {
  cursor: nesw-resize;
}
.edges :is(.s, .sw, .se) {
  top: auto;
}
.edges :is(.e, .ne, .se) {
  left: auto;
}
.edges :is(.n, .nw, .ne) {
  bottom: auto;
}
.edges :is(.w, .nw, .sw) {
  right: auto;
}
.open-dialog.page {
  position: relative;
  z-index: auto;
  width: 100%;
  height: 100%;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
.page .address-line {
  padding-top: 3px;
}
.title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  flex-shrink: 0;
  padding-inline-start: 8px;
  background: var(--bg-secondary);
  user-select: none;
}
.title-row > :is(img, span) {
  pointer-events: none;
}
.title-row img {
  width: 16px;
  height: 16px;
}
.caption {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 100%;
  border-radius: 0;
  color: var(--text-primary);
}
.title-row > span + .caption {
  margin-inline-start: auto;
}
/* The buttons touch, as in Windows. */
.close {
  margin-inline-start: -6px;
}
.caption:hover {
  background: var(--hover-bg);
}
.close:hover {
  background: #e81123;
  color: #fff;
}
.address-line {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  padding-bottom: 3px;
  padding-inline-end: 6px;
  background: var(--bg-secondary);
}
.address-bar {
  flex: 1;
  min-width: 0;
  height: 26px;
  padding-block: 0;
  background: none;
}
.field {
  position: relative;
  display: flex;
  align-items: center;
  height: 24px;
  box-sizing: border-box;
  min-width: 0;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--input-bg);
}
.field:focus-within {
  border-color: var(--item-selected-border);
  background: var(--input-bg-focus);
}
.field input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  text-align: -webkit-match-parent;
}
.search {
  width: 24%;
  min-width: 110px;
}
.search-icon {
  width: 16px;
  height: 16px;
  margin-inline: 6px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.in-field {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 100%;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.in-field:hover {
  background: var(--hover-bg);
}
.command-line {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 28px;
  flex-shrink: 0;
  padding: 0 6px;
  border-bottom: 1px solid var(--border-color);
}
.space {
  flex: 1;
}
.tool {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 12px;
  white-space: nowrap;
  color: var(--text-primary);
}
.tool:hover:not(:disabled) {
  background: var(--hover-bg);
}
.tool:disabled {
  opacity: 0.35;
}
.tool.on {
  background: var(--active-bg);
}
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.tree-pane {
  flex-shrink: 0;
  max-width: 45%;
}
.divider {
  position: relative;
  z-index: 2;
  flex-shrink: 0;
  width: 1px;
  background: var(--border-color);
  cursor: col-resize;
}
/* The line is thin and the lists touch it; what the pointer takes hold of is wider, on the side without a scrollbar. */
.divider::before {
  content: '';
  position: absolute;
  inset-block: 0;
  inset-inline: 0 -4px;
}
.content {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.message {
  margin: 12px;
}
.empty {
  margin: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.bottom {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) minmax(120px, 230px);
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 7px 10px 8px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
}
.name-label {
  white-space: nowrap;
}
.suggestions {
  position: absolute;
  z-index: 3;
  inset-inline: -1px;
  bottom: calc(100% + 2px);
  max-height: 230px;
  overflow-y: auto;
  scrollbar-width: thin;
  padding: 3px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.25);
}
.suggestion {
  padding: 4px 8px;
  border-radius: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: default;
}
.suggestion:hover,
.suggestion.pointed {
  background: var(--hover-bg);
}
.kind {
  justify-content: space-between;
  gap: 4px;
  padding-inline: 8px 5px;
  font-size: 12px;
  text-align: start;
  color: var(--text-primary);
}
.kind span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.kind svg {
  flex-shrink: 0;
  color: var(--text-secondary);
}
.answers {
  grid-column: 1 / -1;
  display: flex;
  justify-content: flex-end;
  gap: 6px;
}
.split-button {
  display: flex;
  border: 1px solid var(--item-selected-border);
  border-radius: 4px;
  overflow: hidden;
}
.answers button {
  height: 22px;
  font-size: 12px;
  border-radius: 0;
  color: var(--text-primary);
}
.answers button:hover {
  background: var(--hover-bg);
}
.answers button:focus-visible {
  outline: 2px solid var(--item-selected-border);
  outline-offset: -2px;
}
.open {
  min-width: 64px;
  padding: 0 10px;
}
.open-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  border-inline-start: 1px solid var(--border-color);
}
.answers .cancel {
  min-width: 86px;
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
}
.grip {
  position: absolute;
  inset-block-end: 0;
  inset-inline-end: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  background: radial-gradient(circle, var(--text-secondary) 1px, transparent 1.2px) 0 0 / 4px 4px;
  clip-path: polygon(100% 0, 100% 100%, 0 100%);
  opacity: 0.7;
}
:root[dir='rtl'] .grip {
  cursor: nesw-resize;
  clip-path: polygon(0 0, 100% 100%, 0 100%);
}
</style>
