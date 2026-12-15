<script setup lang="ts">
/**
 * Insert > Table's size grid inside a ContextMenu row, as Word's: the cells from the first (the start side: right in Hebrew) to
 * the one under the mouse are lit and their size is named; a click inserts that table. Keeps the focus in the text
 * (mousedown.prevent). Split Cells picks its rows and columns with it too. Emits close after a pick (ContextMenu hides on it).
 */
import { ref } from 'vue'

/** `isSplit`: the cells to make of one (Split Cells), else a new table's. */
const props = defineProps<{ onPick: (rows: number, columns: number) => void; isSplit?: boolean }>()
const sizeLabel = props.isSplit ? 'fastDocView.tableGroup.splitSize' : 'fastDocView.tableGroup.size'
const emit = defineEmits<{ close: [] }>()

/** Word's grid: ten columns, eight rows. */
const COLUMNS = 10, ROWS = 8
const over = ref({ rows: 0, columns: 0 })
</script>

<template>
  <div class="table-size" data-test="ribbon-table-grid" @mousedown.prevent>
    <div class="table-size-label">
      {{ over.rows ? $t(sizeLabel, { columns: over.columns, rows: over.rows }) : $t(isSplit ? 'fastDocView.tableGroup.split' : 'fastDocView.tableGroup.insert') }}
    </div>
    <div class="table-size-grid" @mouseleave="over = { rows: 0, columns: 0 }">
      <template v-for="row in ROWS" :key="row">
        <button
          v-for="column in COLUMNS" :key="column" class="table-size-cell" :class="{ lit: row <= over.rows && column <= over.columns }"
          :aria-label="$t(sizeLabel, { columns: column, rows: row })" :data-test="`ribbon-table-${row}x${column}`"
          @mouseenter="over = { rows: row, columns: column }" @focus="over = { rows: row, columns: column }"
          @click="onPick(row, column); emit('close')"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
.table-size { padding: 4px; }
.table-size-label { padding-bottom: 4px; font-size: 12px; color: var(--text-primary); }
.table-size-grid { display: grid; grid-template-columns: repeat(10, 16px); gap: 2px; }
.table-size-cell {
  width: 16px;
  height: 16px;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 2px;
  background: var(--bg-primary);
}
.table-size-cell.lit {
  border-color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 22%, transparent);
}
</style>
