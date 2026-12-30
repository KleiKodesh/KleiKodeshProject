<script setup lang="ts">
import { computed, ref } from 'vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import { IconChevronDown16Regular, IconChevronUp16Regular } from '@iconify-prerendered/vue-fluent'
import { useWindowedListNav } from '@/composables/useWindowedListNav'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import FileExplorerIcon from './FileExplorerIcon.vue'
import type { ExplorerItem } from './useFileExplorer'

/** Explorer's details view: name, date, type and size in columns; a click on a heading sorts. Only the rows on screen are drawn. */
const props = defineProps<{ items: ExplorerItem[] }>()
const emit = defineEmits<{ open: [ExplorerItem, boolean] }>()

type Column = 'name' | 'modified' | 'type' | 'size'
const COLUMNS: Column[] = ['name', 'modified', 'type', 'size']
const sortBy = ref<Column>('name')
const descending = ref(false)

// The list comes in Explorer's name order; the others keep it between equals. Folders stay first.
const sorted = computed(() => {
  if (sortBy.value === 'name' && !descending.value) return props.items
  const sign = descending.value ? -1 : 1
  const order = new Map(props.items.map((item, index) => [item, index]))
  const compare: Record<Column, (a: ExplorerItem, b: ExplorerItem) => number> = {
    name: (a, b) => order.get(a)! - order.get(b)!,
    modified: (a, b) => a.modifiedMs - b.modifiedMs,
    type: (a, b) => a.typeName.localeCompare(b.typeName),
    size: (a, b) => a.size - b.size,
  }
  return [...props.items].sort((a, b) => Number(b.isFolder) - Number(a.isFolder) || sign * compare[sortBy.value](a, b) || order.get(a)! - order.get(b)!)
})
function sort(column: Column) {
  descending.value = sortBy.value === column ? !descending.value : false
  sortBy.value = column
}

const { scroller, generation, activeIndex, onKeydown } = useWindowedListNav({
  source: sorted,
  count: () => sorted.value.length,
  onActivate: (index, openInNewTab) => { const item = sorted.value[index]; if (item) emit('open', item, openInNewTab) },
})
function press(index: number, event: MouseEvent) {
  activeIndex.value = index
  emit('open', sorted.value[index]!, wantsNewTab(event))
}

// The computer's own date and number form, as Explorer shows them.
const dates = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const numbers = new Intl.NumberFormat()
const dateOf = (item: ExplorerItem) => (item.modifiedMs ? dates.format(item.modifiedMs) : '')
const kbOf = (item: ExplorerItem) => numbers.format(Math.ceil(item.size / 1024))

defineExpose({ onKeydown: (event: KeyboardEvent): boolean => onKeydown(event) })
</script>

<template>
  <div class="details">
    <div class="columns header">
      <button v-for="column in COLUMNS" :key="column" class="heading" :class="column" @click="sort(column)">
        <span>{{ $t(`fileExplorer.${column}`) }}</span>
        <component :is="descending ? IconChevronDown16Regular : IconChevronUp16Regular" v-if="sortBy === column" class="sort-mark" />
      </button>
    </div>
    <WindowedScroller ref="scroller" :key="generation" :count="sorted.length" class="rows">
      <template #row="{ index }">
        <div
          v-if="sorted[index]"
          class="columns row"
          data-nav-item
          :class="{ 'is-focused': activeIndex === index }"
          :title="sorted[index]!.name"
          @click="press(index, $event)"
          @auxclick.middle="press(index, $event)"
          @mousedown.prevent
        >
          <span class="name"><FileExplorerIcon :path="sorted[index]!.path" :is-folder="sorted[index]!.isFolder" /><bdi>{{ sorted[index]!.name }}</bdi></span>
          <span class="modified"><bdi>{{ dateOf(sorted[index]!) }}</bdi></span>
          <span class="type"><bdi>{{ sorted[index]!.typeName }}</bdi></span>
          <span class="size"><bdi v-if="!sorted[index]!.isFolder" dir="ltr">{{ $t('fileExplorer.kb', { n: kbOf(sorted[index]!) }) }}</bdi></span>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.details {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.columns {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) 140px 150px 90px;
  align-items: center;
  font-size: 12px;
}
.header {
  height: 30px;
  flex-shrink: 0;
  padding: 0 12px;
  border-bottom: 1px solid var(--border-color);
}
.heading {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 100%;
  min-width: 0;
  padding: 0 8px;
  font-size: 12px;
  color: var(--text-secondary);
  border-inline-end: 1px solid var(--border-color);
}
.heading:hover {
  background: var(--hover-bg);
}
.heading:last-child {
  border-inline-end: none;
}
.rows {
  flex: 1;
  min-height: 0;
}
.row {
  height: 32px;
  margin: 0 12px;
  border-radius: 4px;
  color: var(--text-primary);
  cursor: default;
  user-select: none;
}
.row:hover {
  background: var(--hover-bg);
}
.row.is-focused {
  background: var(--active-bg);
}
.row > span {
  min-width: 0;
  padding: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row > .name {
  display: flex;
  align-items: center;
  gap: 8px;
}
.name bdi {
  overflow: hidden;
  text-overflow: ellipsis;
}
.row > .modified,
.row > .type,
.row > .size {
  color: var(--text-secondary);
}
.size {
  text-align: end;
}
/* A narrow place (the side panel) keeps what fits, the name first. */
@container (max-width: 560px) {
  .columns {
    grid-template-columns: minmax(0, 1fr) 130px;
  }
  .type,
  .size {
    display: none;
  }
}
@container (max-width: 340px) {
  .columns {
    grid-template-columns: minmax(0, 1fr);
  }
  .modified {
    display: none;
  }
}
</style>
