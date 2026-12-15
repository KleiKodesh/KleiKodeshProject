<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'table', tab: 'insert', order: 20, labelKey: 'fastDocView.tableGroup.title' }
</script>

<script setup lang="ts">
/** Insert > Table, as Word's: the size grid (a table at the caret), and Delete Table for the table the caret is in. */
import { markRaw } from 'vue'
import { IconChevronDown12Regular, IconTable20Regular, IconTableDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu from '@/components/ContextMenu.vue'
import TableSizeGrid from '../TableSizeGrid.vue'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const table = useRibbonContext().table
const { menuRef, menuItems, openMenu } = useRibbonMenu()

function openGrid(event: MouseEvent) {
  if (!table) return
  openMenu(event, [{ type: 'component', component: markRaw(TableSizeGrid), props: { onPick: (rows: number, columns: number) => table.insert(rows, columns) } }])
}
</script>

<template>
  <div v-if="table" class="table-group">
    <button class="ribbon-button insert-table" data-test="ribbon-insert-table" :title="$t('fastDocView.tableGroup.insert')" aria-haspopup="menu" @click="openGrid">
      <IconTable20Regular /><IconChevronDown12Regular class="arrow" />
    </button>
    <button class="ribbon-button" data-test="ribbon-delete-table" :title="$t('fastDocView.tableGroup.delete')" :disabled="!table.isInTable.value" @click="table.command('deleteTable')"><IconTableDismiss20Regular /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.table-group { display: flex; align-items: center; gap: 2px; }
.fdv-ribbon .insert-table { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .insert-table .arrow { width: 10px; height: 10px; opacity: 0.75; }
.ribbon-button:disabled { opacity: 0.4; pointer-events: none; }
</style>
