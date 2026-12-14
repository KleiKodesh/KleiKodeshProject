<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'editing', tab: 'home', order: 50, labelKey: 'fastDocView.editingGroup.title' }
</script>

<script setup lang="ts">
/** Home > Editing, as Word's: Find, Replace, Select all (the page's find bar and the editor's select all). */
import { IconSearch20Regular, IconArrowSwap20Regular, IconSelectAllOn20Regular } from '@iconify-prerendered/vue-fluent'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { useRibbonContext } from '../fastDocViewRibbon'

const editing = useRibbonContext().editing
const shortcuts = useShortcutsStore()
function withKeys(label: string, id?: 'doc.find' | 'doc.replace') {
  const keys = id ? shortcuts.textFor(id) : 'Ctrl+A'
  return keys ? `${label} (${keys})` : label
}
</script>

<template>
  <template v-if="editing">
    <button class="ribbon-button" data-test="ribbon-find" :title="withKeys($t('fastDocView.editingGroup.find'), 'doc.find')" @click="editing.find()"><IconSearch20Regular /></button>
    <button class="ribbon-button" data-test="ribbon-replace" :title="withKeys($t('fastDocView.editingGroup.replace'), 'doc.replace')" @click="editing.replace()"><IconArrowSwap20Regular /></button>
    <button class="ribbon-button" data-test="ribbon-select-all" :title="withKeys($t('fastDocView.editingGroup.selectAll'))" @click="editing.selectAll()"><IconSelectAllOn20Regular /></button>
  </template>
</template>
