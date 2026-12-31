<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener } from '@vueuse/core'
import { IconArrowClockwise20Regular, IconArrowUndo20Regular, IconClipboardPaste20Regular, IconCopy20Regular, IconCut20Regular, IconDelete20Regular, IconFolderAdd20Regular, IconOpen20Regular, IconRename20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { openLocalFileInTab } from '@/composables/openLocalFileInTab'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { t } from '@/i18n'
import { copyTextToClipboard } from '@/utils/clipboard'
import { showToast } from '@/composables/useToast'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import LocalFileSearchResultsList from '@/features/local-file-search/LocalFileSearchResultsList.vue'
import { useLocalFileSearch, type LocalFileSearchResult } from '@/features/local-file-search/useLocalFileSearch'
import { explorerHoldsOther, explorerDelete, explorerEntries, explorerNewFolder, explorerPaste, explorerRename, explorerTransfer, explorerUndo, explorerVerb, explorerWatch } from '@/webview-host/fileExplorerApi'
import FileExplorerAddressBar from './FileExplorerAddressBar.vue'
import FileExplorerItems from './FileExplorerItems.vue'
import FileExplorerToolbar, { type FileCommand } from './FileExplorerToolbar.vue'
import FileExplorerTree from './FileExplorerTree.vue'
import { crumbsOf, parentOf, samePath } from './explorerPaths'
import { clearFileIcons } from './useFileIcons'
import { useExplorerArrange, useExplorerSelection } from './useExplorerItems'
import { startExplorerDrag, takeExplorerDrag } from './explorerDrag'
import { reportFailure, THIS_PC, useExplorerMenu } from './useExplorerMenu'
import { useFileExplorer, type ExplorerItem } from './useFileExplorer'

// The document viewer comes with it: loaded only once a preview is shown.
const FileExplorerPreview = defineAsyncComponent(() => import('./FileExplorerPreview.vue'))

// Windows' File Explorer inside the app: its look and commands, the catalog's ways (one click opens, the page returns to where it was).
const pane = usePaneNavigation()
const tabStore = useTabStore()
const { fileExplorerLastPath, fileExplorerTreeWidth, fileExplorerTreeOpen, fileExplorerView, fileExplorerPreviewOpen, fileSearchSortOrder } = storeToRefs(useSettingsStore())
const tabId = pane.activeTabId
const hostWindow = useHostWindow()

const { path, entries, otherFiles, loading, error, crumbs, canBack, canForward, canUp, start, open, back, forward, up, refresh, apply } = useFileExplorer({
  savedPath: pane.activeTab.explorerPath ?? fileExplorerLastPath.value,
  onPath: (folder) => {
    fileExplorerLastPath.value = folder
    tabStore.updateTab(tabId, { explorerPath: folder })
  },
})
onMounted(() => { void start(); focusList() })
// A folder opened here from outside (a home tile, a path in the app's address bar) while the page is on screen.
watch(() => pane.activeTab.explorerPath, (folder) => { if (pane.activeTabId === tabId && folder !== undefined && folder !== path.value) void open(folder) })

const { sortBy, descending, types, activeTypes, allTypes, shown, sort, toggleType } = useExplorerArrange(entries)
const selection = useExplorerSelection(shown)
const { selected, selectedItems, active } = selection
watch(path, () => { types.value = []; selection.none(); renaming.value = null; query.value = '' })

// ── The folder is watched: a change made anywhere shows here ─────────────────
let watching = new AbortController()
onBeforeUnmount(() => watching.abort())
watch(path, async (folder) => {
  watching.abort()
  const { signal } = (watching = new AbortController())
  if (!folder) return
  const here = () => !signal.aborted
  for (let version = 0; here(); ) {
    try {
      const now = await explorerWatch(folder, version, signal)
      // Only what changed; the whole folder when that is not known.
      if (here() && version && now.version !== version && (now.isWhole || !apply(folder, now.names ?? []))) {
        const began = performance.now()
        await refresh()
        // A folder that keeps changing (a download into thousands of files) is not read without a rest.
        const took = performance.now() - began
        if (took > 50) await new Promise((done) => setTimeout(done, Math.min(5000, took * 5)))
      }
      version = now.version
    } catch (err) {
      if (!here()) return
      console.error('[file explorer] watching failed', folder, err)
      await new Promise((done) => setTimeout(done, 5000))
    }
  }
})

// ── Opening ──────────────────────────────────────────────────────────────────
const root = ref<HTMLElement | null>(null)
const list = ref<InstanceType<typeof FileExplorerItems> | null>(null)
function focusList() {
  root.value?.focus({ preventScroll: true })
}
function openFolder(folder: string, inNewTab = false) {
  if (inNewTab) pane.openTab({ route: '/file-explorer', title: t('stores.tabTitle.fileExplorer'), explorerPath: folder })
  else void open(folder)
  focusList()
}
function openItem(item: ExplorerItem, inNewTab = false) {
  if (item.isFolder) openFolder(item.path, inNewTab)
  else void openLocalFileInTab(pane, item, inNewTab).catch(reportFailure)
}
// One click opens; with Ctrl or Shift it selects, as in Explorer's one-click mode.
function press(index: number, event: MouseEvent) {
  focusList()
  if (event.shiftKey) return selection.rangeTo(index)
  if (event.ctrlKey || event.metaKey) return selection.toggle(index)
  selection.only(index)
  openItem(shown.value[index]!)
}
// A box dragged over the items: Ctrl adds to what was chosen before it.
let beforeBox: ReadonlySet<string> = new Set()
function startBox(add: boolean) {
  focusList()
  beforeBox = add ? selected.value : new Set()
  selection.box([], beforeBox)
}
function rest(itemPath: string) {
  const index = shown.value.findIndex((item) => item.path === itemPath)
  if (index < 0) return
  // Several chosen by hand are not lost to a resting pointer.
  if (selected.value.size <= 1 && !renaming.value && !menu.value?.isOpen()) selection.only(index)
}

// ── Commands ─────────────────────────────────────────────────────────────────
/** After a command: these names of the open folder as they are now. */
async function reread(folder: string, names: string[]) {
  if (path.value !== folder) return
  if (!apply(folder, await explorerEntries(folder, names)) && path.value === folder) await refresh()
}
const nameOf = (of: string) => of.slice(of.lastIndexOf('\\') + 1)
const inFolder = computed(() => !!path.value && !error.value && !searching.value)
const renaming = ref<string | null>(null)
/** Asked first, for files not shown here: the delete, or the undo that deletes. */
const deleting = shallowRef<(() => void) | null>(null)

async function verb(name: string, folder: string, paths: string[]) {
  try {
    if (!(await explorerVerb(folder || THIS_PC, paths, name))) showToast(t('fileExplorer.notOffered'))
  } catch (err) { reportFailure(err) }
}
/** To the Recycle Bin, or `forGood` (Shift+Delete), which Windows itself asks about. */
async function askDelete(paths: string[], known: ExplorerItem[], forGood = false) {
  if (!paths.length) return
  try {
    // Files the page does not show would go with their folder: said first.
    if (known.some((item) => item.isFolder) && (await explorerHoldsOther(paths)) !== 'no') { deleting.value = () => void remove(paths, forGood); return }
  } catch (err) { return reportFailure(err) }
  await remove(paths, forGood)
}
async function remove(paths: string[], forGood: boolean) {
  try {
    const folder = path.value
    await explorerDelete(paths, forGood)
    await reread(folder, paths.filter((of) => samePath(parentOf(of), folder)).map(nameOf))
  } catch (err) { reportFailure(err) }
}
function confirmDelete() {
  const what = deleting.value
  deleting.value = null
  what?.()
  focusList()
}
async function paste(folder = path.value) {
  try {
    if ((await explorerPaste(folder)) === 'nothing') showToast(t('fileExplorer.nothingToPaste'))
    else await refresh()
  } catch (err) { reportFailure(err) }
}
/** The last file command taken back, or done again: any window's, as in Explorer. */
async function undo(redo = false, sure = false) {
  try {
    const left = await explorerUndo(redo, sure)
    if (left === 'holdsOther') { deleting.value = () => void undo(redo, true); return }
    if (left === 'nothing' || left === 'cannot') showToast(t(`fileExplorer.${left === 'cannot' ? 'cannotUndo' : redo ? 'nothingToRedo' : 'nothingToUndo'}`))
    else await refresh()
  } catch (err) { reportFailure(err) }
}
function run(command: FileCommand) {
  if (!inFolder.value) return
  const paths = selectedItems.value.map((item) => item.path)
  if (command === 'paste') void paste()
  else if (!paths.length) return
  else if (command === 'rename') renaming.value = paths.length === 1 ? paths[0]! : null
  else if (command === 'delete') void askDelete(paths, selectedItems.value)
  else void verb(command === 'share' ? 'Windows.ModernShare' : command, path.value, paths)
}
async function rename(item: ExplorerItem, name: string) {
  try {
    const folder = path.value
    if (await explorerRename(item.path, name)) await reread(folder, [item.name, name])
  } catch (err) { reportFailure(err) }
}
function endRename() {
  renaming.value = null
  focusList()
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
    renaming.value = shown.value[index]!.path
  } catch (err) { reportFailure(err) }
}
async function copyPaths(paths: string[]) {
  if (await copyTextToClipboard(paths.join('\r\n'))) showToast(t('localFileSearch.pathCopied'))
  else showToast(t('localFileSearch.copyPathFailed'), { variant: 'error' })
}
const chosenOrFolder = () => (selectedItems.value.length ? selectedItems.value.map((item) => item.path) : [path.value])

// ── Windows' menu, on a right-click ──────────────────────────────────────────
const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
const { items: menuItems, load: loadMenu } = useExplorerMenu()

async function showMenu(event: { clientX: number; clientY: number }) {
  await menu.value?.showAtPosition(event.clientX, event.clientY)
  return !!menu.value?.opensUp
}
async function itemMenu(index: number, event: MouseEvent) {
  const item = shown.value[index]
  if (!item) return
  if (!selected.value.has(item.path)) selection.only(index)
  await menuOf(selectedItems.value, event)
}
async function menuOf(items: ExplorerItem[], event: { clientX: number; clientY: number; shiftKey?: boolean }) {
  const one = items.length === 1 ? items[0]! : null
  const paths = items.map((item) => item.path)
  const folder = parentOf(paths[0]!)
  // A drive or a network share is not a thing in a folder: not cut, renamed or deleted.
  const movable = !!folder
  const inList = !!one && shown.value.some((item) => item.path === one.path)
  const own: ContextMenuItem[] = [
    ...(one ? [
      { label: t('fileExplorer.open'), icon: IconOpen20Regular, action: () => openItem(one) },
      { label: t('fileExplorer.openNewTab'), action: () => openItem(one, true) },
      { type: 'separator' as const },
    ] : []),
    { label: t('fileExplorer.cut'), icon: IconCut20Regular, disabled: !movable, action: () => void verb('cut', folder, paths) },
    { label: t('fileExplorer.copy'), icon: IconCopy20Regular, action: () => void verb('copy', folder, paths) },
    ...(one?.isFolder ? [{ label: t('fileExplorer.pasteInto'), icon: IconClipboardPaste20Regular, action: () => void paste(one.path) }] : []),
    ...(inList ? [{ label: t('fileExplorer.rename'), icon: IconRename20Regular, disabled: !movable, action: () => { renaming.value = paths[0]! } }] : []),
    { label: t('fileExplorer.delete'), icon: IconDelete20Regular, disabled: !movable, action: () => void askDelete(paths, items) },
    { type: 'separator' },
    { label: t('fileExplorer.copyPath'), action: () => void copyPaths(paths) },
    { label: t('fileExplorer.properties'), action: () => void verb('properties', folder, paths) },
  ]
  await loadMenu(folder, paths, {
    own,
    extended: event.shiftKey,
    // Opening a folder is the page's own; a file's Windows "open" is its default program.
    hide: one?.isFolder ? ['open'] : [],
    replace: { open: { label: t('fileExplorer.openDefault') } },
    show: () => showMenu(event),
  }).catch(reportFailure)
}
async function folderMenu(event: MouseEvent) {
  if (!inFolder.value) return
  selection.none()
  const folder = path.value
  await loadMenu(folder, [], {
    extended: event.shiftKey,
    own: [
      { label: t('fileExplorer.refresh'), icon: IconArrowClockwise20Regular, action: reload },
      { type: 'separator' },
      { label: t('fileExplorer.paste'), icon: IconClipboardPaste20Regular, action: () => void paste() },
      { label: t('fileExplorer.undo'), icon: IconArrowUndo20Regular, action: () => void undo() },
      { type: 'separator' },
      { label: t('fileExplorer.newFolderName'), icon: IconFolderAdd20Regular, action: () => void newFolder() },
      { label: t('fileExplorer.properties'), action: () => void verb('properties', parentOf(folder), [folder]) },
    ],
    replace: { newfolder: { action: () => void newFolder() } },
    show: () => showMenu(event),
  }).catch(reportFailure)
}
function treeMenu(folder: string, name: string, event: MouseEvent) {
  if (folder) void menuOf([{ name, path: folder, isFolder: true, size: 0, modifiedMs: 0, typeName: '' }], event)
}

// The "New" button: a folder, and what Windows' own "New" menu makes here.
const newItems = shallowRef<ContextMenuItem[]>([])
const newMenu = useExplorerMenu()
async function loadNew(ready: (shown: boolean) => void) {
  const folder: ContextMenuItem = { label: t('fileExplorer.newFolder'), icon: IconFolderAdd20Regular, action: () => void newFolder() }
  newItems.value = [folder]
  ready(true)
  try {
    newItems.value = [folder, ...(await newMenu.newFiles(path.value))]
  } catch (err) { console.error('[file explorer] the New menu failed', err) }
}

// ── Dragging: Explorer's rule - to the same drive moves, to another copies; Ctrl copies, Shift moves ──
function dragItem(index: number, event: DragEvent) {
  const item = shown.value[index]!
  if (!selected.value.has(item.path)) selection.only(index)
  startExplorerDrag(selectedItems.value.map((other) => other.path), event)
}
async function dropOn(folder: string, event: DragEvent) {
  const paths = takeExplorerDrag()
  // Not into itself, nor into where it is.
  if (!paths.length || paths.some((from) => samePath(from, folder) || folder.toLowerCase().startsWith(from.toLowerCase() + '\\') || samePath(parentOf(from), folder))) return
  const driveOf = (of: string) => crumbsOf(of)[0]?.path.toLowerCase()
  const copy = event.ctrlKey || (!event.shiftKey && driveOf(paths[0]!) !== driveOf(folder))
  try {
    await explorerTransfer(paths, folder, copy)
    await refresh()
  } catch (err) { reportFailure(err) }
}

// ── Search: the app's file search, its results in place of the folder ────────
const query = ref('')
const searching = computed(() => !!query.value.trim())
const { results, rowsVersion, loadRow, searching: searchBusy, errorMessage } = useLocalFileSearch(query, fileSearchSortOrder)
const resultsList = ref<InstanceType<typeof LocalFileSearchResultsList> | null>(null)
watch(searching, (on) => { if (on) selection.none() })
function onSearchKeydown(event: KeyboardEvent) {
  event.stopPropagation()
  if (event.code === 'Escape') { event.preventDefault(); query.value = ''; focusList(); return }
  if (resultsList.value?.onSearchInputKeydown(event)) event.preventDefault()
}
function openResult(item: LocalFileSearchResult, inNewTab = false) {
  void openLocalFileInTab(pane, { path: item.fullPath, name: item.fileName, title: item.addinName || item.displayName, isOtzariaAddin: !!item.addinName }, inNewTab).catch(reportFailure)
}

// ── Keys: the page has them, whatever was clicked ────────────────────────────
function reload() {
  clearFileIcons()
  void refresh()
}
function move(to: number, event: KeyboardEvent) {
  const index = Math.min(shown.value.length - 1, Math.max(0, to))
  if (event.shiftKey) selection.rangeTo(index)
  else selection.only(index)
  list.value?.reveal(index)
}
function onKeydown(event: KeyboardEvent) {
  const target = event.target as Element
  // The preview's text has its own copy; a button has its own Enter and Space.
  if (event.defaultPrevented || target.closest('input, textarea, .preview') || (target.closest('button') && ['Enter', 'Space'].includes(event.code))) return
  if (keyAction(event)) { event.preventDefault(); event.stopPropagation() }
}
/** True when the key was the page's. Keys by their place, so a Hebrew keyboard works too. */
function keyAction(event: KeyboardEvent): boolean {
  const { code } = event
  if (event.altKey) {
    if (code === 'ArrowUp' && canUp.value) void up()
    else if (code === 'ArrowLeft' && canBack.value) void back()
    else if (code === 'ArrowRight' && canForward.value) void forward()
    else return false
    return true
  }
  if (code === 'F5') { reload(); return true }
  if (event.ctrlKey && (code === 'KeyZ' || (code === 'KeyY' && !event.shiftKey))) { void undo(code === 'KeyY' || event.shiftKey); return true }
  if (searching.value) return false
  if (event.ctrlKey) {
    const commands: Record<string, () => void> = { KeyA: selection.all, KeyC: () => run('copy'), KeyX: () => run('cut'), KeyV: () => run('paste') }
    if (code === 'Enter' && active.value >= 0) { openItem(shown.value[active.value]!, wantsNewTab(event)); return true }
    if (event.shiftKey || !commands[code]) return false
    commands[code]!()
    return true
  }
  // Rows run right to left in Hebrew: the left arrow goes on; in English the right one.
  const perLine = list.value?.columns ?? 1
  const at = active.value
  const steps: Record<string, number> = { ArrowDown: at < 0 ? 0 : at + perLine, ArrowUp: at < 0 ? 0 : at - perLine, Home: 0, End: shown.value.length - 1, PageDown: at + (list.value?.page() ?? 10), PageUp: at - (list.value?.page() ?? 10) }
  if (perLine > 1) { const on = hostWindow.getComputedStyle(root.value!).direction === 'rtl' ? 1 : -1; steps.ArrowLeft = at + on; steps.ArrowRight = at - on }
  if (steps[code] !== undefined) { if (shown.value.length) move(steps[code]!, event); return true }
  if (code === 'Enter' && at >= 0) openItem(shown.value[at]!)
  else if (code === 'F2') run('rename')
  else if (code === 'Delete' && event.shiftKey) { if (inFolder.value) void askDelete(selectedItems.value.map((item) => item.path), selectedItems.value, true) }
  else if (code === 'Delete') run('delete')
  else if (code === 'Backspace' && canBack.value) void back()
  else if (code === 'Escape' && selected.value.size) selection.none()
  else return false
  return true
}

// ── The side tree and the preview: not in the rail's side panel ──────────────
const compact = useIsInNavSidePanel()
// In a narrow window the files need the room (our choice).
const TREE_FROM_PX = 560
const { width: pageWidth } = useHostElementSize(root)
const showTree = computed(() => !compact && fileExplorerTreeOpen.value && pageWidth.value >= TREE_FROM_PX)
const showPreview = computed(() => !compact && fileExplorerPreviewOpen.value && !searching.value)
const dragging = ref<{ x: number; width: number } | null>(null)
function startDrag(event: PointerEvent) {
  dragging.value = { x: event.clientX, width: fileExplorerTreeWidth.value }
}
useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
  if (!dragging.value) return
  const moved = event.clientX - dragging.value.x
  const rtl = hostWindow.getComputedStyle(root.value!).direction === 'rtl'
  fileExplorerTreeWidth.value = Math.min(480, Math.max(140, dragging.value.width + (rtl ? -moved : moved)))
})
useEventListener(hostWindow, ['pointerup', 'pointercancel'], () => (dragging.value = null))
</script>

<template>
  <div ref="root" class="file-explorer" :class="{ dragging }" tabindex="-1" @keydown="onKeydown">
    <FileExplorerAddressBar
      :path="path"
      :crumbs="crumbs"
      :can-back="canBack"
      :can-forward="canForward"
      :can-up="canUp"
      @back="back(); focusList()"
      @forward="forward(); focusList()"
      @up="up(); focusList()"
      @refresh="reload(); focusList()"
      @open="openFolder($event)"
      @done="focusList"
    />
    <FileExplorerToolbar
      v-model:query="query"
      :in-folder="inFolder"
      :selected-count="selected.size"
      :view="fileExplorerView"
      :sort-by="sortBy"
      :descending="descending"
      :types="allTypes"
      :active-types="activeTypes"
      :preview-open="fileExplorerPreviewOpen"
      :tree-open="fileExplorerTreeOpen"
      :compact="compact"
      :new-items="newItems"
      @command="run"
      @open-new="loadNew"
      @sort="sort"
      @view="fileExplorerView = $event"
      @toggle-type="toggleType"
      @clear-types="types = []"
      @preview="fileExplorerPreviewOpen = !fileExplorerPreviewOpen"
      @tree="fileExplorerTreeOpen = !fileExplorerTreeOpen"
      @undo="undo($event)"
      @select-all="selection.all()"
      @select-none="selection.none()"
      @invert="selection.invert()"
      @copy-path="copyPaths(chosenOrFolder())"
      @properties="verb('properties', selected.size ? path : parentOf(path), chosenOrFolder())"
      @search-keydown="onSearchKeydown"
    />
    <div class="body">
      <template v-if="showTree">
        <div class="tree-pane" :style="{ width: `${fileExplorerTreeWidth}px` }"><FileExplorerTree :path="path" @open="openFolder" @menu="treeMenu" @drop-on="dropOn" /></div>
        <div class="divider" @pointerdown.prevent="startDrag" />
      </template>
      <div v-if="searching" class="content">
        <MessageBanner v-if="errorMessage" class="message" :message="errorMessage" :dismissible="false" />
        <LoadingAnimation v-else-if="searchBusy && !results.length" />
        <p v-else-if="!results.length" class="empty">{{ $t('localFileSearch.noResults') }}</p>
        <LocalFileSearchResultsList v-else ref="resultsList" :items="results" :rows-version="rowsVersion" :load-row="loadRow" :searching="searchBusy" @open-file="openResult" />
      </div>
      <div v-else class="content" @contextmenu.prevent.stop="folderMenu">
        <MessageBanner v-if="error" class="message" :message="$t(`fileExplorer.error.${error}`)" :dismissible="false" />
        <LoadingAnimation v-else-if="loading && !entries.length" />
        <p v-else-if="!shown.length" class="empty">{{ $t('fileExplorer.empty') }}</p>
        <FileExplorerItems
          v-else
          ref="list"
          :items="shown"
          :view="fileExplorerView"
          :selected="selected"
          :active="active"
          :sort-by="sortBy"
          :descending="descending"
          :renaming="renaming"
          :list-key="`${path}|${sortBy}|${descending}|${activeTypes.join()}`"
          @press="press"
          @new-tab="openItem(shown[$event]!, true)"
          @rest="rest"
          @menu="itemMenu"
          @sort="sort"
          @rename="rename"
          @rename-end="endRename"
          @box-start="startBox"
          @box="selection.box($event, beforeBox)"
          @drag-item="dragItem"
          @drop-on="dropOn"
        />
      </div>
      <FileExplorerPreview v-if="showPreview" :item="selectedItems.length === 1 ? selectedItems[0]! : null" />
    </div>
    <div class="status-line">
      <template v-if="!searching">
        <span>{{ $t('fileExplorer.items', { n: shown.length }) }}</span>
        <span v-if="selected.size">{{ $t('fileExplorer.selected', { n: selected.size }) }}</span>
        <span v-if="otherFiles">{{ $t('fileExplorer.otherFiles', { n: otherFiles }) }}</span>
      </template>
      <span v-else>{{ $t('fileExplorer.items', { n: results.length }) }}</span>
    </div>
    <ContextMenu ref="menu" :items="menuItems" :grows="360" />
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
  </div>
</template>

<style scoped>
.file-explorer {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  outline: none;
  background: var(--bg-primary);
}
.file-explorer.dragging {
  cursor: col-resize;
  user-select: none;
}
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
.tree-pane {
  flex-shrink: 0;
  max-width: 60%;
}
.divider {
  flex-shrink: 0;
  width: 5px;
  border-inline-start: 1px solid var(--border-color);
  cursor: col-resize;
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
.status-line {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 24px;
  flex-shrink: 0;
  padding: 0 14px;
  font-size: 12px;
  color: var(--text-secondary);
  border-top: 1px solid var(--border-color);
}
</style>
