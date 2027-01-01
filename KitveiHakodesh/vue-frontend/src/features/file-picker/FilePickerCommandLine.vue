<script setup lang="ts">
import { IconArrowSort20Regular, IconChevronDown12Regular, IconFilter20Regular, IconPanelLeft20Regular, IconPanelRight20Regular } from '@iconify-prerendered/vue-fluent'
import PaneWindowGlyph from '@/components/PaneWindowGlyph.vue'
import type { FilePickerView } from '@/stores/settingsStore'
import type { FileKind } from './fileTypes'
import { VIEW_ICONS } from './viewIcons'

/** The row of buttons over the list. Narrow in the side panel: without the tree, the preview and the new folder. The last one moves the dialog out to its own window and back in, with the icons of Word's panes. */
defineProps<{ page?: boolean; inPanel: boolean; kind: FileKind; view: FilePickerView; canAddFolder: boolean }>()
const emit = defineEmits<{ organize: [MouseEvent]; newFolder: []; kindMenu: [MouseEvent]; sortMenu: [MouseEvent]; viewMenu: [MouseEvent]; switchPlace: [] }>()
const treeOpen = defineModel<boolean>('treeOpen', { required: true })
const previewOpen = defineModel<boolean>('previewOpen', { required: true })
</script>

<template>
  <div class="command-line" @mousedown.prevent>
    <button v-if="!inPanel" class="tool" data-testid="tree-toggle" :class="{ on: treeOpen }" :title="$t('filePicker.tree')" :aria-pressed="treeOpen" @click="treeOpen = !treeOpen"><IconPanelRight20Regular class="dir-icon" /></button>
    <button class="tool" @click="emit('organize', $event)">{{ $t('filePicker.dialog.organize') }}<IconChevronDown12Regular /></button>
    <button v-if="!inPanel" class="tool" :disabled="!canAddFolder" @click="emit('newFolder')">{{ $t('filePicker.newFolderName') }}</button>
    <span class="space" />
    <button class="tool" data-testid="filter-menu" :class="{ on: kind !== 'all' }" :title="$t('filePicker.filter')" @click="emit('kindMenu', $event)"><IconFilter20Regular /><span v-if="!inPanel">{{ kind === 'all' ? $t('filePicker.filter') : $t(`filePicker.kinds.${kind}`) }}</span><IconChevronDown12Regular /></button>
    <button class="tool" data-testid="sort-menu" @click="emit('sortMenu', $event)"><IconArrowSort20Regular />{{ $t('filePicker.sort') }}<IconChevronDown12Regular /></button>
    <button class="tool" :title="$t('filePicker.view')" @click="emit('viewMenu', $event)"><component :is="VIEW_ICONS[view]" /><IconChevronDown12Regular /></button>
    <button v-if="!inPanel" class="tool" :class="{ on: previewOpen }" :title="$t('filePicker.preview')" @click="previewOpen = !previewOpen"><IconPanelLeft20Regular class="dir-icon" /></button>
    <button class="tool" data-testid="place-toggle" :title="page ? $t('filePicker.dialog.asDialog') : $t('filePicker.dialog.asPage')" @click="emit('switchPlace')"><PaneWindowGlyph :kind="page ? 'pop-out' : 'pop-in'" /></button>
  </div>
</template>

<style scoped>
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
</style>
