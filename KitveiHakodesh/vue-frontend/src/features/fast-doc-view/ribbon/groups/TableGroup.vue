<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'table', tab: 'insert', order: 20, labelKey: 'fastDocView.tableGroup.title' }
</script>

<script setup lang="ts">
/** Insert > Table, as Word's: the size grid (a table at the caret) over Delete Table; for the table the caret is in, its rows over its columns, Merge Cells over Split Cells (these, then the columns, go behind "more" in a narrow window). */
import { markRaw } from 'vue'
import { createReusableTemplate } from '@vueuse/core'
import { IconChevronDown12Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu from '@/components/ContextMenu.vue'
import RibbonOverflow from '../RibbonOverflow.vue'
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

const [DefineColumnButtons, ColumnButtons] = createReusableTemplate()
const [DefineCellButtons, CellButtons] = createReusableTemplate()
const overflowSections = [{ id: 'cells', order: 10, own: true }, { id: 'columns', order: 20, own: true }]

function openGrid(event: MouseEvent, isSplit: boolean) {
  if (!table) return
  openMenu(event, [{ type: 'component', component: markRaw(TableSizeGrid), props: { isSplit, onPick: isSplit ? table.split : table.insert } }])
}
</script>

<template>
  <div v-if="table" class="table-group">
    <DefineColumnButtons>
      <button
        v-for="one in columnEdits" :key="one.id" class="ribbon-button" :data-test="`ribbon-table-${one.id}`" :title="$t(one.label)"
        :disabled="!table.isInTable.value" @click="one.run()"
      ><IconWord :name="one.icon" /></button>
    </DefineColumnButtons>
    <DefineCellButtons>
      <button
        class="ribbon-button" data-test="ribbon-table-merge-cells" :title="$t('fastDocView.tableGroup.merge')"
        :disabled="!table.isOverCells.value" @click="table.command('mergeCells')"
      ><IconWord name="mergeCells" /></button>
      <button
        class="ribbon-button with-arrow" data-test="ribbon-table-split-cell" :title="$t('fastDocView.tableGroup.split')" aria-haspopup="menu"
        :disabled="!table.isInTable.value" @click="openGrid($event, true)"
      ><IconWord name="splitCell" /><IconChevronDown12Regular class="arrow" /></button>
    </DefineCellButtons>
    <RibbonOverflow group="table" :sections="overflowSections">
      <template #start="{ inPlace }">
        <div class="table-rows">
          <button class="ribbon-button with-arrow" data-test="ribbon-insert-table" :title="$t('fastDocView.tableGroup.insert')" aria-haspopup="menu" @click="openGrid($event, false)">
            <IconWord name="table" /><IconChevronDown12Regular class="arrow" />
          </button>
          <button class="ribbon-button" data-test="ribbon-delete-table" :title="$t('fastDocView.tableGroup.delete')" :disabled="!table.isInTable.value" @click="table.command('deleteTable')"><IconWord name="deleteTable" /></button>
        </div>
        <div class="table-rows">
          <div class="table-row">
            <button
              v-for="one in rowEdits" :key="one.id" class="ribbon-button" :data-test="`ribbon-table-${one.id}`" :title="$t(one.label)"
              :disabled="!table.isInTable.value" @click="one.run()"
            ><IconWord :name="one.icon" /></button>
          </div>
          <div v-if="inPlace('columns')" class="table-row"><ColumnButtons /></div>
        </div>
        <div v-if="inPlace('cells')" class="table-rows"><CellButtons /></div>
      </template>
      <template #columns><ColumnButtons /></template>
      <template #cells><CellButtons /></template>
    </RibbonOverflow>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.table-group { display: flex; align-items: center; }
/* the ribbon's two rows; one after the other in the single-line ribbon (ribbon.css) */
.table-rows { display: flex; flex-direction: column; align-self: stretch; align-items: flex-start; gap: 4px; }
.table-rows + .table-rows { margin-inline-start: 4px; padding-inline-start: 4px; border-inline-start: 1px solid var(--border-color); }
.table-row { display: flex; align-items: center; }
.fdv-ribbon .with-arrow { width: auto; padding: 0 4px; gap: 2px; }
.fdv-ribbon .arrow { width: 10px; height: 10px; opacity: 0.75; }
.ribbon-button:disabled { opacity: 0.4; pointer-events: none; }
</style>
