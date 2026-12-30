<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  IconAddCircle20Regular, IconArrowRedo20Regular, IconArrowSort20Regular, IconArrowUndo20Regular, IconAppsList20Regular, IconChevronDown12Regular, IconClipboardPaste20Regular, IconCopy20Regular,
  IconCut20Regular, IconDelete20Regular, IconDismiss16Regular, IconFilter20Regular, IconMoreHorizontal20Regular, IconPanelLeft20Regular,
  IconRename20Regular, IconSearch20Regular, IconShare20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem, type ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { t } from '@/i18n'
import type { FileExplorerView } from '@/stores/settingsStore'
import { SORT_COLUMNS, type SortColumn } from './useExplorerItems'

/** Explorer's command bar, as high as the app's other toolbars. What does not fit goes into the "..." menu. */
export type FileCommand = 'cut' | 'copy' | 'paste' | 'rename' | 'share' | 'delete'

const props = defineProps<{
  /** In a real folder (not This PC): things can be made and pasted here. */
  inFolder: boolean
  selectedCount: number
  view: FileExplorerView
  sortBy: SortColumn
  descending: boolean
  types: string[]
  activeTypes: string[]
  previewOpen: boolean
  treeOpen: boolean
  /** The rail's side panel has neither a tree nor a preview. */
  compact: boolean
  newItems: ContextMenuItem[]
}>()
const emit = defineEmits<{
  command: [FileCommand]
  openNew: [(ready: boolean) => void]
  sort: [SortColumn, boolean]
  view: [FileExplorerView]
  toggleType: [string]
  clearTypes: []
  preview: []
  tree: []
  undo: [redo: boolean]
  selectAll: []
  selectNone: []
  invert: []
  copyPath: []
  properties: []
  searchKeydown: [KeyboardEvent]
}>()
const query = defineModel<string>('query', { required: true })

const bar = ref<HTMLElement | null>(null)
const { width } = useHostElementSize(bar)
const showLabels = computed(() => width.value > 900)
const showCommands = computed(() => width.value > 600)
const showArrange = computed(() => width.value > 400)

const COMMANDS: { id: FileCommand; icon: typeof IconCut20Regular }[] = [
  { id: 'cut', icon: IconCut20Regular }, { id: 'copy', icon: IconCopy20Regular }, { id: 'paste', icon: IconClipboardPaste20Regular },
  { id: 'rename', icon: IconRename20Regular }, { id: 'share', icon: IconShare20Regular }, { id: 'delete', icon: IconDelete20Regular },
]
function canRun(id: FileCommand) {
  if (!props.inFolder) return false
  return id === 'paste' || (id === 'rename' ? props.selectedCount === 1 : props.selectedCount > 0)
}

const VIEWS: FileExplorerView[] = ['large', 'medium', 'list', 'details', 'tiles']
const sortItems = computed<ContextMenuLeafItem[]>(() => [
  ...SORT_COLUMNS.map((column) => ({ type: 'checkbox' as const, label: t(`fileExplorer.${column}`), checked: props.sortBy === column, onChange: () => emit('sort', column, props.descending) })),
  { type: 'separator' },
  { type: 'checkbox', label: t('fileExplorer.ascending'), checked: !props.descending, onChange: () => emit('sort', props.sortBy, false) },
  { type: 'checkbox', label: t('fileExplorer.descending'), checked: props.descending, onChange: () => emit('sort', props.sortBy, true) },
])
const viewItems = computed<ContextMenuLeafItem[]>(() => [
  ...VIEWS.map((view) => ({ type: 'checkbox' as const, label: t(`fileExplorer.views.${view}`), checked: props.view === view, onChange: () => emit('view', view) })),
  ...(props.compact ? [] : [{ type: 'separator' as const }, { type: 'checkbox' as const, label: t('fileExplorer.tree'), checked: props.treeOpen, onChange: () => emit('tree') }]),
])
const filterItems = computed<ContextMenuLeafItem[]>(() => [
  { type: 'checkbox', label: t('fileExplorer.allTypes'), checked: !props.activeTypes.length, onChange: () => emit('clearTypes') },
  { type: 'separator' },
  ...props.types.map((type) => ({ type: 'checkbox' as const, label: type, checked: props.activeTypes.includes(type), onChange: () => emit('toggleType', type) })),
])
const moreItems = computed<ContextMenuItem[]>(() => [
  ...(showCommands.value ? [] : [...COMMANDS.map((c) => ({ label: t(`fileExplorer.${c.id}`), icon: c.icon, disabled: !canRun(c.id), action: () => emit('command', c.id) })), { type: 'separator' as const }]),
  ...(showArrange.value ? [] : [
    { type: 'submenu' as const, label: t('fileExplorer.sort'), icon: IconArrowSort20Regular, items: sortItems.value },
    { type: 'submenu' as const, label: t('fileExplorer.view'), icon: IconAppsList20Regular, items: viewItems.value },
    { type: 'submenu' as const, label: t('fileExplorer.filter'), icon: IconFilter20Regular, items: filterItems.value },
    { type: 'separator' as const },
  ]),
  { label: t('fileExplorer.undo'), icon: IconArrowUndo20Regular, shortcut: 'Ctrl+Z', action: () => emit('undo', false) },
  { label: t('fileExplorer.redo'), icon: IconArrowRedo20Regular, shortcut: 'Ctrl+Y', action: () => emit('undo', true) },
  { type: 'separator' },
  { label: t('fileExplorer.selectAll'), shortcut: 'Ctrl+A', action: () => emit('selectAll') },
  { label: t('fileExplorer.selectNone'), action: () => emit('selectNone') },
  { label: t('fileExplorer.invert'), action: () => emit('invert') },
  { type: 'separator' },
  { label: t('fileExplorer.copyPath'), disabled: !props.selectedCount && !props.inFolder, action: () => emit('copyPath') },
  { label: t('fileExplorer.properties'), disabled: !props.selectedCount && !props.inFolder, action: () => emit('properties') },
])

type MenuName = 'new' | 'sort' | 'view' | 'filter' | 'more'
const openName = ref<MenuName>('more')
const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuItems = computed<ContextMenuItem[]>(() => ({ new: props.newItems, sort: sortItems.value, view: viewItems.value, filter: filterItems.value, more: moreItems.value })[openName.value])
function open(name: MenuName, event: MouseEvent) {
  const button = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const show = () => { openName.value = name; void menu.value?.showAtPosition(button.left, button.bottom + 2, button.right) }
  if (name === 'new') emit('openNew', (ready) => ready && show())
  else show()
}
const searchField = ref<HTMLInputElement | null>(null)
defineExpose({ focusSearch: () => searchField.value?.select() })
</script>

<template>
  <div ref="bar" class="command-bar" @mousedown="($event.target as Element).closest('input') || $event.preventDefault()">
    <button class="tool" :disabled="!inFolder" :title="$t('fileExplorer.new')" @click="open('new', $event)">
      <IconAddCircle20Regular /><span v-if="showLabels">{{ $t('fileExplorer.new') }}</span><IconChevronDown12Regular class="caret" />
    </button>
    <template v-if="showCommands">
      <span class="line" />
      <button v-for="command in COMMANDS" :key="command.id" class="tool" :disabled="!canRun(command.id)" :title="$t(`fileExplorer.${command.id}`)" :data-command="command.id" @click="emit('command', command.id)">
        <component :is="command.icon" />
      </button>
    </template>
    <template v-if="showArrange">
      <span class="line" />
      <button class="tool" :title="$t('fileExplorer.sort')" @click="open('sort', $event)"><IconArrowSort20Regular /><span v-if="showLabels">{{ $t('fileExplorer.sort') }}</span><IconChevronDown12Regular class="caret" /></button>
      <button class="tool" :title="$t('fileExplorer.view')" @click="open('view', $event)"><IconAppsList20Regular /><span v-if="showLabels">{{ $t('fileExplorer.view') }}</span><IconChevronDown12Regular class="caret" /></button>
      <button class="tool" :class="{ on: activeTypes.length }" :disabled="!types.length" :title="$t('fileExplorer.filter')" @click="open('filter', $event)"><IconFilter20Regular /><span v-if="showLabels">{{ $t('fileExplorer.filter') }}</span><IconChevronDown12Regular class="caret" /></button>
      <span class="line" />
    </template>
    <button class="tool" :title="$t('fileExplorer.more')" @click="open('more', $event)"><IconMoreHorizontal20Regular /></button>

    <div class="search">
      <IconSearch20Regular class="search-icon" />
      <input ref="searchField" v-model="query" type="text" class="search-field" :placeholder="$t('fileExplorer.search')" spellcheck="false" autocomplete="off" @keydown="emit('searchKeydown', $event)" />
      <button v-if="query" class="clear" :title="$t('fileExplorer.clearSearch')" @click="query = ''"><IconDismiss16Regular /></button>
    </div>
    <button v-if="!compact" class="tool" :class="{ on: previewOpen }" :title="$t('fileExplorer.preview')" @click="emit('preview')">
      <IconPanelLeft20Regular /><span v-if="showLabels">{{ $t('fileExplorer.preview') }}</span>
    </button>
    <ContextMenu ref="menu" :items="menuItems" />
  </div>
</template>

<style scoped>
.command-bar {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
  box-sizing: content-box;
  height: var(--toolbar-horizontal-height);
  padding: var(--toolbar-horizontal-padding);
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
}
.tool {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 0 4px;
  flex-shrink: 0;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
}
.tool:hover:not(:disabled) {
  background: var(--hover-bg);
}
.tool:disabled {
  opacity: 0.35;
}
.tool.on {
  color: var(--accent-color);
}
.caret {
  opacity: 0.7;
}
.line {
  width: 1px;
  height: 18px;
  margin: 0 4px;
  flex-shrink: 0;
  background: var(--border-color);
}
.search {
  display: flex;
  align-items: center;
  flex: 1 1 200px;
  min-width: 70px;
  max-width: 340px;
  height: 24px;
  margin-inline-start: auto;
  padding-inline: 6px 2px;
  border-radius: 4px;
  background: var(--input-bg);
}
.search:focus-within {
  background: var(--input-bg-focus);
  box-shadow: inset 0 -2px 0 var(--accent-color);
}
.search-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.search-field {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 6px;
  border: none;
  outline: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
}
.clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.clear:hover {
  background: var(--hover-bg);
}
</style>
