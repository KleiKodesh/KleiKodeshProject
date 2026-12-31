<script setup lang="ts">
import { computed, nextTick, onMounted, ref, shallowRef, toRef, watch } from 'vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconChevronDown16Regular, IconChevronLeft16Regular, IconDesktop20Regular, IconPin16Regular, IconStar20Regular } from '@iconify-prerendered/vue-fluent'
import { t } from '@/i18n'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import CopiedIcon from './CopiedIcon.vue'
import FileExplorerIcon from './FileExplorerIcon.vue'
import { samePath } from './explorerPaths'
import { useDriveWatch } from './useDriveWatch'
import { useFolderTree, type TreeRow } from './useFolderTree'

/** Explorer's navigation pane: the reader's own and frequent folders, then This PC with the drives and their folders. The arrow unfolds, the name opens. */
const props = defineProps<{ path: string }>()
const emit = defineEmits<{ open: [string]; /** By a key: the keys stay in the tree. */ openKept: [string]; menu: [string, string, MouseEvent]; dropOn: [string, DragEvent] }>()
const hostWindow = useHostWindow()
const over = ref<string | null>(null)
function dragOver(row: TreeRow, event: DragEvent) {
  if (!row.path || row.kind === 'home' || !event.dataTransfer?.types.includes('application/x-explorer')) return
  event.preventDefault()
  over.value = row.key
}
function drop(row: TreeRow, event: DragEvent) {
  over.value = null
  if (!row.path || row.kind === 'home') return
  event.preventDefault()
  emit('dropOn', row.path, event)
}

const { rows, toggle, togglePin, start, above, readDrives } = useFolderTree(toRef(props, 'path'), t('fileExplorer.thisPc'), t('fileExplorer.quickAccess'))
onMounted(start)
useDriveWatch(() => void readDrives())

const scroller = ref<WindowedScrollerApi | null>(null)
// One stretch changes when a folder unfolds or folds: the scroller is told which, so the rows on screen hold still.
watch(rows, (next, previous) => {
  let first = 0, last = 0
  while (first < next.length && first < previous.length && next[first]!.key === previous[first]!.key) first++
  while (last < next.length - first && last < previous.length - first && next[next.length - 1 - last]!.key === previous[previous.length - 1 - last]!.key) last++
  if (next.length !== previous.length) scroller.value?.replaceRows(first, previous.length - first - last, next.length - first - last)
}, { flush: 'sync' })

// The open folder is marked where it stands under its drive; at the top only while it is not shown there.
const isTop = (row: TreeRow) => row.kind === 'home' || row.kind === 'own' || row.kind === 'frequent'
const currentKey = computed(() => {
  const here = rows.value.filter((row) => samePath(row.path, props.path))
  return (here.find((row) => !isTop(row)) ?? here[0])?.key
})
watch(currentKey, () => {
  const index = rows.value.findIndex((row) => row.key === currentKey.value)
  if (index >= 0) scroller.value?.revealIndex(index)
}, { flush: 'post' })

// ── Sticky headers: the folders the top row is in, once their own rows have scrolled away (as TreeView does) ──
const ROW_PX = 24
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

// ── By keyboard, as in Explorer: up and down, the arrow towards what is inside unfolds, the other folds or goes to the folder above, Enter opens ──
const tree = ref<HTMLElement | null>(null)
const focusedKey = ref<string | null>(null)
/** Kept by its key: rows come and go above it. */
const focusedRow = computed(() => Math.max(0, rows.value.findIndex((row) => row.key === (focusedKey.value ?? currentKey.value))))
const isKeyboard = ref(false)
function goTo(index: number) {
  const to = Math.min(rows.value.length - 1, Math.max(0, index))
  focusedKey.value = rows.value[to]?.key ?? null
  scroller.value?.revealIndex(to)
}
function onKeydown(event: KeyboardEvent) {
  const at = focusedRow.value, row = rows.value[at]
  if (!row || event.ctrlKey || event.altKey || event.metaKey) return
  const inward = hostWindow.getComputedStyle(tree.value!).direction === 'rtl' ? 'ArrowLeft' : 'ArrowRight'
  const page = Math.max(1, Math.floor((tree.value?.clientHeight ?? 0) / ROW_PX) - 1)
  const steps: Record<string, number> = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: rows.value.length - 1, PageUp: at - page, PageDown: at + page }
  if (steps[event.code] !== undefined) goTo(steps[event.code]!)
  else if (event.code === 'ArrowLeft' || event.code === 'ArrowRight') {
    if (event.code === inward) { if (hasArrow(row) && !row.expanded) void toggle(row.path); else if (row.expanded && rows.value[at + 1]?.parent === at) goTo(at + 1) }
    else if (row.expanded) void toggle(row.path)
    else if (row.parent >= 0) goTo(row.parent)
  }
  else if (event.code === 'Enter' || event.code === 'NumpadEnter' || event.code === 'Space') emit('openKept', row.path)
  else if (event.key.length === 1) {
    const letter = event.key.toLowerCase(), count = rows.value.length
    for (let i = 1; i <= count; i++) if (rows.value[(at + i) % count]!.name.toLowerCase().startsWith(letter)) { goTo((at + i) % count); break }
  } else return
  event.preventDefault()
  event.stopPropagation()
}

const isLastTop = (index: number) => isTop(rows.value[index]!) && !(rows.value[index + 1] && isTop(rows.value[index + 1]!))
const hasArrow = (row: TreeRow) => !isTop(row) && !row.empty
</script>

<template>
  <div ref="tree" class="folder-tree" role="tree" tabindex="0" :aria-label="$t('fileExplorer.tree')" :aria-activedescendant="isKeyboard ? 'explorer-tree-focused' : undefined" @focus="isKeyboard = true; focusedKey = null" @blur="isKeyboard = false" @keydown="onKeydown">
    <div v-if="sticky.length" class="sticky" data-testid="tree-sticky">
      <div
        v-for="row in sticky"
        :key="row.key"
        class="tree-row"
        :class="{ current: row.key === currentKey, 'drop-target': over === row.key }"
        :style="{ paddingInlineStart: `${row.depth * 12 + 2}px` }"
        :title="row.path || row.name"
        @click="emit('open', row.path)"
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
        :id="isKeyboard && index === focusedRow ? 'explorer-tree-focused' : undefined"
        role="treeitem"
        :aria-level="rows[index]!.depth + 1"
        :aria-expanded="hasArrow(rows[index]!) ? rows[index]!.expanded : undefined"
        :aria-selected="rows[index]!.key === currentKey"
        class="tree-row"
        :class="{ current: rows[index]!.key === currentKey, focused: isKeyboard && index === focusedRow, 'drop-target': over === rows[index]!.key, 'last-top': isLastTop(index) }"
        :style="{ paddingInlineStart: `${rows[index]!.depth * 12 + 2}px` }"
        :title="rows[index]!.kind === 'home' ? rows[index]!.name : rows[index]!.path || rows[index]!.name"
        @click="emit('open', rows[index]!.path)"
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
        <IconStar20Regular v-else-if="rows[index]!.kind === 'home'" class="pc-icon" />
        <FileExplorerIcon v-else :path="rows[index]!.path" is-folder />
        <bdi class="tree-name">{{ rows[index]!.name }}</bdi>
        <button v-if="rows[index]!.kind === 'frequent'" tabindex="-1" class="pin" :class="{ pinned: rows[index]!.pinned }" :title="$t(rows[index]!.pinned ? 'fileExplorer.unpin' : 'fileExplorer.pin')" @click.stop="togglePin(rows[index]!.path)"><IconPin16Regular /></button>
      </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.folder-tree {
  position: relative;
  outline: none;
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
  gap: 5px;
  height: 24px;
  margin: 0 4px;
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
.tree-row.focused {
  box-shadow: inset 0 0 0 1px var(--text-secondary);
}
.tree-row.drop-target {
  background: var(--accent-bg);
}
.tree-row.last-top {
  margin-bottom: 9px;
  box-shadow: 0 5px 0 -4px var(--border-color);
}
.arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 22px;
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
/* As in Windows: always on a pinned folder; on the others when pointed at. */
.pin {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  margin-inline-start: auto;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.pin:not(.pinned) {
  opacity: 0;
}
.tree-row:hover .pin {
  opacity: 0.6;
}
.pin.pinned,
.pin:hover {
  opacity: 1 !important;
}
.pin:hover {
  background: var(--hover-bg);
}
.tree-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
