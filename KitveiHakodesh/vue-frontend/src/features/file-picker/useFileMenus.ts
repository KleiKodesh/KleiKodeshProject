import { nextTick, ref, shallowRef } from 'vue'
import { storeToRefs } from 'pinia'
import {
  IconArrowClockwise20Regular, IconArrowRedo20Regular, IconArrowUndo20Regular, IconClipboardPaste20Regular, IconCopy20Regular, IconCut20Regular, IconDelete20Regular, IconFolderAdd20Regular,
  IconFolderOpen20Regular, IconInfo20Regular, IconLink20Regular, IconPin20Regular, IconPinOff20Regular, IconRename20Regular,
} from '@iconify-prerendered/vue-fluent'
import type ContextMenu from '@/components/ContextMenu.vue'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { peekFrequentFolders, useFrequentFoldersStore } from '@/stores/frequentFoldersStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { revealFileInFolder } from '@/webview-host/bridge'
import { parentOf, QUICK_ACCESS, samePath } from './explorerPaths'
import { FILE_KINDS, type FileKind } from './fileTypes'
import { EXPLORER_VIEWS, SORT_KEYS, type FolderSortKey, type SortKey } from './useExplorerItems'
import type { FileCommands } from './useFileCommands'
import type { FileOpening } from './useFileOpening'
import type { PickerItems } from './usePickerItems'
import { VIEW_ICONS } from './viewIcons'

/** A right-click's menu is wider than a button's, as in Windows. */
const RIGHT_CLICK_MENU_PX = 220

/** What the menus hold: those under the buttons, and a right-click's. One menu is on screen at a time; the caller draws it (`menu`). */
export function useFileMenus(o: { items: PickerItems; commands: FileCommands; opening: FileOpening; inPanel: boolean }) {
  const { kind, sortBy, descending, sort, ownFolders, isQuickPage, folderPath, selection, renaming, searching, found, itemAt, choose, chosen, inFolder } = o.items
  const { canChange, verb, paste, undo, askDelete, properties, copyPath, newFolder, reload } = o.commands
  const { filePickerTreeOpen, filePickerView, filePickerPreviewOpen } = storeToRefs(useSettingsStore())

  const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
  const menuItems = shallowRef<ContextMenuItem[]>([])
  const menuMinWidth = ref<number>()
  function openBelow(event: MouseEvent, lines: ContextMenuItem[], of = event.currentTarget as HTMLElement) {
    const button = of.getBoundingClientRect()
    menuItems.value = lines
    menuMinWidth.value = undefined
    void nextTick(() => menu.value?.showAtPosition(button.left, button.bottom + 2, button.right))
  }
  function openAt(event: MouseEvent, lines: ContextMenuItem[]) {
    menuItems.value = lines
    menuMinWidth.value = RIGHT_CLICK_MENU_PX
    void nextTick(() => menu.value?.showAtPosition(event.clientX, event.clientY))
  }

  // ── Lines that several menus share ──
  /** The commands on the chosen item or the folder: under Organize, with what the window shows (`layout`), and on a right-click. */
  function commandLines(layout: ContextMenuItem[] = []): ContextMenuItem[] {
    const item = chosen.value, movable = !!item && canChange(item)
    return [
      { label: t('filePicker.cut'), icon: IconCut20Regular, disabled: !movable, action: () => void verb('cut', parentOf(item!.path), [item!.path]) },
      { label: t('filePicker.copy'), icon: IconCopy20Regular, disabled: !item, action: () => void verb('copy', parentOf(item!.path), [item!.path]) },
      { label: t('filePicker.paste'), icon: IconClipboardPaste20Regular, disabled: !inFolder.value, action: () => void paste() },
      { label: t('filePicker.undo'), icon: IconArrowUndo20Regular, action: () => void undo() },
      { label: t('filePicker.redo'), icon: IconArrowRedo20Regular, action: () => void undo(true) },
      { type: 'separator' },
      ...layout,
      { label: t('filePicker.delete'), icon: IconDelete20Regular, disabled: !movable, action: () => void askDelete(item!) },
      { label: t('filePicker.rename'), icon: IconRename20Regular, disabled: !movable, action: () => { renaming.value = item!.path } },
      { label: t('filePicker.properties'), icon: IconInfo20Regular, disabled: !item && !inFolder.value, action: properties },
    ]
  }
  const placeLines = (of: string): ContextMenuItem[] => [
    { label: t('localFileSearch.openFileLocation'), icon: IconFolderOpen20Regular, action: () => void revealFileInFolder(of) },
    { label: t('filePicker.copyPath'), icon: IconLink20Regular, action: () => void copyPath(of) },
  ]
  /** Quick access takes any folder the reader pins. */
  const frequentFolders = useFrequentFoldersStore()
  function pinLine(folder: string): ContextMenuItem[] {
    if (!folder || ownFolders.value.some((own) => samePath(own.path, folder))) return []
    const pinned = !!peekFrequentFolders()?.some((entry) => entry.pinned && samePath(entry.path, folder))
    return [{ label: t(`filePicker.${pinned ? 'unpin' : 'pin'}`), icon: pinned ? IconPinOff20Regular : IconPin20Regular, action: () => void frequentFolders.setFolderPin(folder, !pinned).then((done) => { if (!done) showToast(t('filePicker.tooManyPins')) }) }]
  }

  // ── Under the buttons ──
  const organizeMenu = (event: MouseEvent) => openBelow(event, commandLines(o.inPanel ? [] : [
    { type: 'submenu', label: t('filePicker.dialog.layout'), items: [
      { type: 'checkbox', label: t('filePicker.tree'), checked: filePickerTreeOpen.value, onChange: () => { filePickerTreeOpen.value = !filePickerTreeOpen.value } },
      { type: 'checkbox', label: t('filePicker.preview'), checked: filePickerPreviewOpen.value, onChange: () => { filePickerPreviewOpen.value = !filePickerPreviewOpen.value } },
    ] },
    { type: 'separator' },
  ]))
  const viewMenu = (event: MouseEvent) => openBelow(event, EXPLORER_VIEWS.map((view) => ({ type: 'checkbox', icon: VIEW_ICONS[view], tick: true, label: t(`filePicker.views.${view}`), checked: filePickerView.value === view, onChange: () => { filePickerView.value = view; menu.value?.hide() } })))
  /** Explorer's orders and the file search's in one menu, for the folder or for what was found; one that does not apply there is grey. */
  function sortMenu(event: MouseEvent) {
    const by: SortKey = searching.value ? found.sortBy : sortBy.value, down = searching.value ? found.descending : descending.value
    const canSort = (key: SortKey) => (searching.value ? found.canSort(key) : key !== 'relevance' && key !== 'path' && !isQuickPage.value)
    const set = (key: SortKey, to: boolean) => {
      if (searching.value) found.sort(key, to)
      else sort(key as FolderSortKey, to)
      menu.value?.hide()
    }
    const direction = (to: boolean): ContextMenuItem => ({ type: 'checkbox', label: t(`filePicker.${to ? 'descending' : 'ascending'}`), checked: by !== 'relevance' && down === to, disabled: by === 'relevance' || !canSort(by), onChange: () => set(by, to) })
    openBelow(event, [
      ...SORT_KEYS.map((key): ContextMenuItem => ({ type: 'checkbox', label: t(`filePicker.sortBy.${key}`), checked: by === key && canSort(key), disabled: !canSort(key), onChange: () => set(key, key === by || by === 'relevance' ? key === 'modified' || key === 'created' || (key === by && down) : down) })),
      { type: 'separator' },
      direction(false),
      direction(true),
    ])
  }
  const kindMenu = (event: MouseEvent) => openBelow(event, (Object.keys(FILE_KINDS) as FileKind[]).map((of) => ({ type: 'checkbox', label: t(`filePicker.kinds.${of}`), checked: kind.value === of, onChange: () => { kind.value = of; menu.value?.hide() } })))
  const openMenu = (event: MouseEvent) => openBelow(event, [
    { label: t('filePicker.open'), action: () => void o.opening.openChosen() },
    { label: t('filePicker.openNewTab'), action: () => void o.opening.openChosen(true) },
  ], (event.currentTarget as HTMLElement).parentElement!)

  // ── On a right-click ──
  function itemMenu(index: number, event: MouseEvent) {
    choose(index)
    const item = itemAt(index)
    if (item) openAt(event, [
      ...(item.isFolder ? pinLine(item.path) : []),
      ...placeLines(item.path),
      { type: 'separator' },
      ...commandLines(),
    ])
  }
  function folderMenu(event: MouseEvent) {
    selection.none()
    openAt(event, [
      { label: t('filePicker.newFolderName'), icon: IconFolderAdd20Regular, disabled: !inFolder.value, action: () => void newFolder() },
      { label: t('filePicker.refresh'), icon: IconArrowClockwise20Regular, action: reload },
      ...pinLine(folderPath.value),
      ...(folderPath.value ? placeLines(folderPath.value) : []),
      { type: 'separator' },
      ...commandLines(),
    ])
  }
  function treeMenu(folder: string, _name: string, event: MouseEvent) {
    if (folder && folder !== QUICK_ACCESS) openAt(event, [
      ...pinLine(folder),
      ...placeLines(folder),
      { label: t('filePicker.properties'), icon: IconInfo20Regular, action: () => void verb('properties', parentOf(folder), [folder]) },
    ])
  }

  return { menu, menuItems, menuMinWidth, organizeMenu, viewMenu, sortMenu, kindMenu, openMenu, itemMenu, folderMenu, treeMenu }
}
