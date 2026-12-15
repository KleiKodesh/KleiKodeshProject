<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'table', tab: 'insert', order: 20, labelKey: 'fastDocView.tableGroup.title' }
</script>

<script setup lang="ts">
/** Insert > Table, as Word's: the size grid (a table at the caret) over Delete Table; for the table the caret is in, its rows over its columns, Merge Cells over Split Cells. */
import { markRaw } from 'vue'
import { IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu from '@/components/ContextMenu.vue'
import IconWord, { type WordIconName } from '../IconWord.vue'
import TableSizeGrid from '../TableSizeGrid.vue'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const table = useRibbonContext().table
const { menuRef, menuItems, openMenu } = useRibbonMenu()

type TableEdit = { id: string; icon: WordIconName; label: string; run: () => void }
const rowEdits: TableEdit[] = table ? [
  { id: 'row-above', icon: 'rowAbove', label: 'fastDocView.tableGroup.rowAbove', run: () => table.command('insertRowsAbove') },
  { id: 'row-below', icon: 'rowBelow', label: 'fastDocView.tableGroup.rowBelow', run: () => table.command('insertRowsBelow') },
  { id: 'delete-row', icon: 'deleteRow', label: 'fastDocView.tableGroup.deleteRow', run: () => table.command('deleteRows') },
] : []
const columnEdits: TableEdit[] = table ? [
  { id: 'column-right', icon: 'columnRight', label: 'fastDocView.tableGroup.columnRight', run: () => table.insertColumn('right') },
  { id: 'column-left', icon: 'columnLeft', label: 'fastDocView.tableGroup.columnLeft', run: () => table.insertColumn('left') },
  { id: 'delete-column', icon: 'deleteColumn', label: 'fastDocView.tableGroup.deleteColumn', run: () => table.command('deleteColumns') },
] : []

function openGrid(event: MouseEvent, isSplit: boolean) {
  if (!table) return
  openMenu(event, [{ type: 'component', component: markRaw(TableSizeGrid), props: { isSplit, onPick: isSplit ? table.split : table.insert } }])
}
</script>

<template>
  <div v-if="table" class="table-group">
    <button class="ribbon-button insert-table" data-test="ribbon-insert-table" :title="$t('fastDocView.tableGroup.insert')" aria-haspopup="menu" @click="openGrid($event, false)">
      <IconWord name="table" /><IconChevronDown12Regular class="arrow" />
    </button>
    <span class="group-line" />
    <button
      v-for="one in rowEdits" :key="one.id" class="ribbon-button" :data-test="`ribbon-table-${one.id}`" :title="$t(one.label)"
      :disabled="!table.isInTable.value" @click="one.run()"
    ><IconWord :name="one.icon" /></button>
    <span class="group-line" />
    <button
      class="ribbon-button" data-test="ribbon-table-merge-cells" :title="$t('fastDocView.tableGroup.merge')"
      :disabled="!table.isOverCells.value" @click="table.command('mergeCells')"
    ><IconWord name="mergeCells" /></button>
    <button class="ribbon-button" data-test="ribbon-delete-table" :title="$t('fastDocView.tableGroup.delete')" :disabled="!table.isInTable.value" @click="table.command('deleteTable')"><IconWord name="deleteTable" /></button>
    <span class="group-line" />
    <button
      v-for="one in columnEdits" :key="one.id" class="ribbon-button" :data-test="`ribbon-table-${one.id}`" :title="$t(one.label)"
      :disabled="!table.isInTable.value" @click="one.run()"
    ><IconWord :name="one.icon" /></button>
    <span class="group-line" />
    <button
      class="ribbon-button split-cell" data-test="ribbon-table-split-cell" :title="$t('fastDocView.tableGroup.split')" aria-haspopup="menu"
      :disabled="!table.isInTable.value" @click="openGrid($event, true)"
    ><IconWord name="splitCell" /><IconChevronDown12Regular class="arrow" /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
/* the ribbon's two rows (FastDocViewRibbon.vue .two-rows) */
.table-group { display: grid; grid-template: repeat(2, 26px) / repeat(7, auto); row-gap: 4px; align-items: center; justify-items: start; }
.fdv-ribbon .insert-table, .fdv-ribbon .split-cell { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
.ribbon-button:disabled { opacity: 0.4; pointer-events: none; }
</style>
