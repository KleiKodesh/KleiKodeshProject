<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, toRef, watch } from 'vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconChevronDown16Regular, IconChevronLeft16Regular, IconDesktop20Regular } from '@iconify-prerendered/vue-fluent'
import { t } from '@/i18n'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import CopiedIcon from './CopiedIcon.vue'
import FileExplorerIcon from './FileExplorerIcon.vue'
import { samePath } from './explorerPaths'
import { useFolderTree, type TreeRow } from './useFolderTree'

/** Explorer's navigation pane: the reader's frequent folders, then This PC with the drives and their folders. The arrow unfolds, the name opens. */
const props = defineProps<{ path: string }>()
const emit = defineEmits<{ open: [string, boolean]; menu: [string, string, MouseEvent]; dropOn: [string, DragEvent] }>()
const over = ref<string | null>(null)
function dragOver(row: TreeRow, event: DragEvent) {
  if (!row.path || !event.dataTransfer?.types.includes('application/x-explorer')) return
  event.preventDefault()
  over.value = row.key
}
function drop(row: TreeRow, event: DragEvent) {
  over.value = null
  if (!row.path) return
  event.preventDefault()
  emit('dropOn', row.path, event)
}

const { rows, toggle, start, above } = useFolderTree(toRef(props, 'path'), t('fileExplorer.thisPc'))
onMounted(start)

const scroller = ref<WindowedScrollerApi | null>(null)
// One stretch changes when a folder unfolds or folds: the scroller is told which, so the rows on screen hold still.
watch(rows, (next, previous) => {
  let first = 0, last = 0
  while (first < next.length && first < previous.length && next[first]!.key === previous[first]!.key) first++
  while (last < next.length - first && last < previous.length - first && next[next.length - 1 - last]!.key === previous[previous.length - 1 - last]!.key) last++
  if (next.length !== previous.length) scroller.value?.replaceRows(first, previous.length - first - last, next.length - first - last)
}, { flush: 'sync' })

// The open folder is marked where it stands under its drive; among the frequent ones only while it is not shown there.
const currentKey = computed(() => {
  const here = rows.value.filter((row) => samePath(row.path, props.path))
  return (here.find((row) => row.kind !== 'frequent') ?? here[0])?.key
})
watch(currentKey, () => {
  const index = rows.value.findIndex((row) => row.key === currentKey.value)
  if (index >= 0) scroller.value?.revealIndex(index)
}, { flush: 'post' })

// ── Sticky headers: the folders the top row is in, once their own rows have scrolled away (as TreeView does) ──
const ROW_PX = 28
const sticky = shallowRef<TreeRow[]>([])
function stickyBelow(insetPx: number): TreeRow[] {
  const top = scroller.value?.readFirstVisible(insetPx), edge = scroller.value?.readFirstVisible(0)
  if (!top || !edge) return []
  const firstShowing = edge.offsetWithinRow > 0 ? edge.index + 1 : edge.index
  const path = above(top.index)
  // A row's place is its child's `parent`: those before the first whole row on screen are out of sight.
  return path.filter((_, i) => (path[i + 1] ?? rows.value[top.index]!).parent < firstShowing)
}
function updateSticky() {
  // Read below the header there is; one of another height covers another row, so once more below its own.
  let path = stickyBelow(sticky.value.length * ROW_PX)
  if (path.length !== sticky.value.length) path = stickyBelow(path.length * ROW_PX)
  if (path.length !== sticky.value.length || path.some((row, i) => row !== sticky.value[i])) sticky.value = path
}
watch(rows, () => void nextTick(updateSticky), { flush: 'post' })

const isLastFrequent = (index: number) => rows.value[index]!.kind === 'frequent' && rows.value[index + 1]?.kind !== 'frequent'
const hasArrow = (row: TreeRow) => row.kind !== 'frequent' && !row.empty
</script>

<template>
  <div class="folder-tree">
    <div v-if="sticky.length" class="sticky" data-testid="tree-sticky">
      <div
        v-for="row in sticky"
        :key="row.key"
        class="tree-row"
        :class="{ current: row.key === currentKey, 'drop-target': over === row.key }"
        :style="{ paddingInlineStart: `${row.depth * 12 + 2}px` }"
        :title="row.path || row.name"
        @click="emit('open', row.path, wantsNewTab($event))"
        @auxclick.middle="emit('open', row.path, true)"
        @contextmenu.prevent.stop="emit('menu', row.path, row.name, $event)"
        @dragover="dragOver(row, $event)"
        @dragleave="over = null"
        @drop="drop(row, $event)"
        @mousedown.prevent
      >
        <span class="arrow" :class="{ hidden: !hasArrow(row), loading: row.loading }" @click.stop="hasArrow(row) && toggle(row.path)">
          <CopiedIcon v-if="hasArrow(row)" :class="{ 'dir-icon': !row.expanded }" :icon="row.expanded ? IconChevronDown16Regular : IconChevronLeft16Regular" />
        </span>
        <IconDesktop20Regular v-if="row.kind === 'pc'" class="pc-icon" />
        <FileExplorerIcon v-else :path="row.path" is-folder />
        <bdi class="tree-name">{{ row.name }}</bdi>
      </div>
    </div>
    <WindowedScroller v-if="rows.length" ref="scroller" :count="rows.length" thin class="tree-rows" @move="updateSticky" @opened="updateSticky">
      <template #row="{ index }">
      <div
        v-if="rows[index]"
        class="tree-row"
        :class="{ current: rows[index]!.key === currentKey, 'drop-target': over === rows[index]!.key, 'last-frequent': isLastFrequent(index) }"
        :style="{ paddingInlineStart: `${rows[index]!.depth * 12 + 2}px` }"
        :title="rows[index]!.path || rows[index]!.name"
        @click="emit('open', rows[index]!.path, wantsNewTab($event))"
        @auxclick.middle="emit('open', rows[index]!.path, true)"
        @contextmenu.prevent.stop="emit('menu', rows[index]!.path, rows[index]!.name, $event)"
        @dragover="dragOver(rows[index]!, $event)"
        @dragleave="over = null"
        @drop="drop(rows[index]!, $event)"
        @mousedown.prevent
      >
        <span class="arrow" :class="{ hidden: !hasArrow(rows[index]!), loading: rows[index]!.loading }" @click.stop="hasArrow(rows[index]!) && toggle(rows[index]!.path)">
          <CopiedIcon v-if="hasArrow(rows[index]!)" :class="{ 'dir-icon': !rows[index]!.expanded }" :icon="rows[index]!.expanded ? IconChevronDown16Regular : IconChevronLeft16Regular" />
        </span>
        <IconDesktop20Regular v-if="rows[index]!.kind === 'pc'" class="pc-icon" />
        <FileExplorerIcon v-else :path="rows[index]!.path" is-folder />
        <bdi class="tree-name">{{ rows[index]!.name }}</bdi>
      </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.folder-tree {
  position: relative;
  height: 100%;
}
.tree-rows {
  height: 100%;
}
/* Over the rows, short of the scrollbar. */
.sticky {
  position: absolute;
  z-index: 1;
  inset-block-start: 0;
  inset-inline: 0 10px;
  background: var(--bg-primary);
  border-bottom: 1px solid var(--border-color);
}
.tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  margin: 0 6px;
  padding-inline-end: 6px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: default;
  user-select: none;
}
.tree-row:hover {
  background: var(--hover-bg);
}
.tree-row.current {
  background: var(--active-bg);
}
.tree-row.drop-target {
  background: var(--accent-bg);
}
.tree-row.last-frequent {
  margin-bottom: 9px;
  box-shadow: 0 5px 0 -4px var(--border-color);
}
.arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 24px;
  flex-shrink: 0;
  color: var(--text-secondary);
}
.arrow:hover {
  color: var(--text-primary);
}
.arrow.hidden {
  visibility: hidden;
}
.arrow.loading {
  opacity: 0.4;
}
.pc-icon {
  width: 16px;
  height: 16px;
  flex-shrink: 0;
}
.tree-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
