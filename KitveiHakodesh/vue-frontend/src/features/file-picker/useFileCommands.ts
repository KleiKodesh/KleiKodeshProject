import { nextTick, shallowRef } from 'vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { copyTextToClipboard } from '@/utils/clipboard'
import { explorerDelete, explorerEntries, explorerHoldsOther, explorerNewFolder, explorerPaste, explorerRename, explorerTransfer, explorerUndo, explorerVerb } from '@/webview-host/filePickerApi'
import { startExplorerDrag, takeExplorerDrag } from './explorerDrag'
import { crumbsOf, parentOf, samePath, THIS_PC } from './explorerPaths'
import { reportFailure } from './reportFailure'
import { useCutItems } from './useCutItems'
import { clearFileIcons } from './useFileIcons'
import type { ExplorerItem } from './useFilePicker'
import type { FoundItem } from './useFoundItems'
import type { PickerItems } from './usePickerItems'

export type FileCommands = ReturnType<typeof useFileCommands>

const nameOf = (of: string) => of.slice(of.lastIndexOf('\\') + 1)

/** What is done to files and folders: cut, copy, paste, delete, rename, new folder, undo, dragging into a folder. */
export function useFileCommands(o: {
  items: PickerItems
  /** Brings an item of the list into sight. */
  reveal: (index: number) => void
  focusList: () => void
  focusListAfterField: () => void
}) {
  const { folder: { path, refresh, apply }, shown, selection, renaming, searching, found, chosen, choose, itemAt, inFolder, showsQuick, readRecent } = o.items

  /** After a command: these names of the open folder as they are now. */
  async function reread(folder: string, names: string[]) {
    if (path.value !== folder) return
    if (!apply(folder, await explorerEntries(folder, names)) && path.value === folder) await refresh()
  }
  function reload() {
    clearFileIcons()
    if (showsQuick.value) void readRecent()
    void refresh()
  }
  /** Not a drive, nor quick access; nor a book or an add-in found by its Hebrew name: what is written is not the name of the file that would go. */
  const canChange = (item: ExplorerItem) => !!parentOf(item.path) && (inFolder.value || searching.value) && !('hit' in item && ((item as FoundItem).hit.addinName || (item as FoundItem).hit.displayName))

  const { cut, readCut } = useCutItems()
  async function verb(name: string, folder: string, paths: string[]) {
    try {
      if (!(await explorerVerb(folder || THIS_PC, paths, name))) showToast(t('filePicker.notOffered'))
      else if (name === 'cut' || name === 'copy') await readCut()
    } catch (err) { reportFailure(err) }
  }
  function properties() {
    const target = chosen.value?.path ?? (inFolder.value ? path.value : '')
    if (target) void verb('properties', parentOf(target), [target])
  }
  async function copyPath(of: string) {
    if (await copyTextToClipboard(of)) { showToast(t('localFileSearch.pathCopied')); void readCut() }
    else showToast(t('localFileSearch.copyPathFailed'), { variant: 'error' })
  }
  async function paste() {
    try {
      if ((await explorerPaste(path.value)) === 'nothing') showToast(t('filePicker.nothingToPaste'))
      else await refresh()
    } catch (err) { reportFailure(err) }
    void readCut()
  }

  // ── Delete, and undo ──
  /** Asked first, for files not shown here: the delete, or the undo that deletes. */
  const deleting = shallowRef<(() => void) | null>(null)
  /** The found row of this file, when results are shown. */
  const foundNow = (of: string) => (searching.value && found.chosen?.path === of ? found.chosen : null)
  /** To the Recycle Bin, or `forGood` (Shift+Delete), which Windows itself asks about. */
  async function askDelete(item: ExplorerItem, forGood = false) {
    try {
      // Files not shown would go with their folder: said first.
      if (item.isFolder && (await explorerHoldsOther([item.path])) !== 'no') { deleting.value = () => void remove(item.path, forGood); return }
    } catch (err) { return reportFailure(err) }
    await remove(item.path, forGood)
  }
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
    o.focusList()
  }
  function cancelDelete() {
    deleting.value = null
    o.focusList()
  }
  async function undo(redo = false, sure = false) {
    try {
      const left = await explorerUndo(redo, sure)
      if (left === 'holdsOther') { deleting.value = () => void undo(redo, true); return }
      if (left === 'nothing' || left === 'cannot') showToast(t(`filePicker.${left === 'cannot' ? 'cannotUndo' : redo ? 'nothingToRedo' : 'nothingToUndo'}`))
      else await Promise.all([refresh(), found.recheck()])
    } catch (err) { reportFailure(err) }
  }

  // ── Names ──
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
    o.focusListAfterField()
  }
  async function newFolder() {
    const folder = path.value
    try {
      const made = await explorerNewFolder(folder, t('filePicker.newFolderName'))
      if (!made || path.value !== folder) return
      await reread(folder, [nameOf(made)])
      const index = shown.value.findIndex((item) => samePath(item.path, made))
      if (index < 0) return
      selection.only(index)
      o.reveal(index)
      await nextTick()
      renaming.value = shown.value.find((item) => samePath(item.path, made))?.path ?? null
    } catch (err) { reportFailure(err) }
  }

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

  return { cut, canChange, reload, verb, properties, copyPath, paste, deleting, askDelete, confirmDelete, cancelDelete, undo, rename, endRename, newFolder, dragItem, dropOn }
}
