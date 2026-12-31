<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconChevronDown16Regular, IconChevronUp16Regular } from '@iconify-prerendered/vue-fluent'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import type { FileExplorerView } from '@/stores/settingsStore'
import FileExplorerIcon from './FileExplorerIcon.vue'
import type { ExplorerItem } from './useFileExplorer'
import { SORT_COLUMNS, type SortColumn } from './useExplorerItems'

/**
 * The folder's items in Explorer's views. All go through one WindowedScroller, a row of it being one line of items (one item in
 * details), so only the lines on screen are drawn. It draws and reports; what is selected and what a press does is the page's.
 */
const props = defineProps<{
  items: ExplorerItem[]
  view: FileExplorerView
  selected: ReadonlySet<string>
  active: number
  sortBy: SortColumn
  descending: boolean
  /** The item whose name is being edited. */
  renaming: string | null
  /** A new folder (or order) starts at the top; the same one, read again, stays where it is. */
  listKey: string
}>()
const emit = defineEmits<{
  press: [number, MouseEvent]
  newTab: [number]
  rest: [string]
  menu: [number, MouseEvent]
  sort: [SortColumn]
  rename: [ExplorerItem, string]
  renameEnd: []
  boxStart: [boolean]
  box: [number[]]
  dragItem: [number, DragEvent]
  dropOn: [string, DragEvent]
}>()

const CELLS: Record<Exclude<FileExplorerView, 'details'>, { width: number; icon: number }> = {
  list: { width: 240, icon: 16 }, tiles: { width: 250, icon: 48 }, medium: { width: 112, icon: 48 }, large: { width: 156, icon: 96 },
}
const box = ref<HTMLElement | null>(null)
const { width } = useHostElementSize(box)
const icon = computed(() => (props.view === 'details' ? 16 : CELLS[props.view].icon))
const columns = computed(() => (props.view === 'details' ? 1 : Math.max(1, Math.floor((width.value - 34) / CELLS[props.view].width))))
const lines = computed(() => Math.ceil(props.items.length / columns.value))
const lineItems = (line: number) => props.items.slice(line * columns.value, (line + 1) * columns.value)

const scroller = ref<WindowedScrollerApi | null>(null)
// Read again after a change: the scroller is told which lines came or went, so the reader's place holds.
watch(() => props.items, (next, previous) => {
  if (columns.value !== 1 || next.length === previous.length) return
  let first = 0, last = 0
  while (first < next.length && first < previous.length && next[first]!.path === previous[first]!.path) first++
  while (last < next.length - first && last < previous.length - first && next[next.length - 1 - last]!.path === previous[previous.length - 1 - last]!.path) last++
  scroller.value?.replaceRows(first, previous.length - first - last, next.length - first - last)
}, { flush: 'sync' })

// ── Resting the pointer on an item selects it (Explorer's one-click mode) ──
const REST_MS = 400
let resting: ReturnType<typeof setTimeout> | undefined
const stopResting = () => clearTimeout(resting)
let last = { x: -1, y: -1 }
function startResting(path: string, event: MouseEvent) {
  stopResting()
  // The rows moved under a pointer that did not.
  const moved = event.screenX !== last.x || event.screenY !== last.y
  last = { x: event.screenX, y: event.screenY }
  if (!moved) return
  if (from || event.buttons || event.ctrlKey || event.shiftKey) return
  resting = setTimeout(() => emit('rest', path), REST_MS)
}
onBeforeUnmount(stopResting)

// ── A box dragged from an empty place (in details also from the other columns) selects what it covers, as in Explorer ──
const DRAG_PX = 4
type Place = { line: number; column: number }
let from: { place: Place; x: number; y: number; scrollTop: number; add: boolean } | null = null
let pointer = { x: 0, y: 0 }
let scrolling: number | undefined
const boxStyle = ref<Record<string, string> | null>(null)
const hostWindow = useHostWindow()

/** The line and column under a point: beyond the last ones when it is past them. */
function placeAt(x: number, y: number): Place {
  let line = lines.value
  for (const el of box.value!.querySelectorAll<HTMLElement>('.line')) {
    if (y < el.getBoundingClientRect().bottom) { line = Number(el.dataset.line); break }
  }
  if (props.view === 'details') return { line, column: 0 }
  const area = box.value!.getBoundingClientRect()
  const rtl = hostWindow.getComputedStyle(box.value!).direction === 'rtl'
  return { line, column: Math.floor(((rtl ? area.right - x : x - area.left) - 12) / CELLS[props.view].width) }
}
function startBox(event: PointerEvent) {
  const target = event.target as Element
  if (event.button !== 0 || event.pointerType === 'touch' || target.closest('.name, .header, input') || !target.closest('.rows')) return
  if (props.view !== 'details' && target.closest('[data-explorer-item]')) return
  const viewport = scroller.value?.scrollerElement
  // The scrollbar is not an empty place.
  if (!viewport?.contains(target)) return
  from = { place: placeAt(event.clientX, event.clientY), x: event.clientX, y: event.clientY, scrollTop: viewport.scrollTop, add: event.ctrlKey }
}
function drawBox() {
  const viewport = scroller.value?.scrollerElement
  if (!from || !viewport) return
  const area = viewport.getBoundingClientRect()
  const startY = from.y - (viewport.scrollTop - from.scrollTop)
  const top = Math.max(area.top, Math.min(startY, pointer.y)), bottom = Math.min(area.bottom, Math.max(startY, pointer.y))
  const left = Math.max(area.left, Math.min(from.x, pointer.x)), right = Math.min(area.right, Math.max(from.x, pointer.x))
  boxStyle.value = { top: `${top}px`, left: `${left}px`, width: `${right - left}px`, height: `${Math.max(0, bottom - top)}px` }
  const to = placeAt(pointer.x, Math.max(area.top, Math.min(area.bottom - 1, pointer.y)))
  const covered: number[] = []
  const firstColumn = Math.max(0, Math.min(from.place.column, to.column)), lastColumn = Math.min(columns.value - 1, Math.max(from.place.column, to.column))
  for (let line = Math.min(from.place.line, to.line); line <= Math.min(lines.value - 1, Math.max(from.place.line, to.line)); line++)
    for (let column = firstColumn; column <= lastColumn; column++) if (line * columns.value + column < props.items.length) covered.push(line * columns.value + column)
  emit('box', covered)
}
/** Past the top or bottom edge the list scrolls on, the box with it. */
function scrollOn() {
  const viewport = scroller.value?.scrollerElement
  if (!from || !boxStyle.value || !viewport) { scrolling = undefined; return }
  const area = viewport.getBoundingClientRect()
  const past = pointer.y < area.top ? pointer.y - area.top : pointer.y > area.bottom ? pointer.y - area.bottom : 0
  if (past) { viewport.scrollTop += Math.max(-40, Math.min(40, past / 2)); drawBox() }
  scrolling = hostWindow.requestAnimationFrame(scrollOn)
}
useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
  if (!from) return
  if (!event.buttons) return endBox()
  pointer = { x: event.clientX, y: event.clientY }
  if (!boxStyle.value) {
    if (Math.abs(event.clientX - from.x) < DRAG_PX && Math.abs(event.clientY - from.y) < DRAG_PX) return
    stopResting()
    emit('boxStart', from.add)
    scrolling = hostWindow.requestAnimationFrame(scrollOn)
  }
  drawBox()
})
function endBox() {
  const drew = !!boxStyle.value
  from = null
  boxStyle.value = null
  if (scrolling !== undefined) hostWindow.cancelAnimationFrame(scrolling)
  scrolling = undefined
  // The click that follows the release is the box's end, not a press on an item.
  if (drew) hostWindow.addEventListener('click', (event) => event.stopPropagation(), { capture: true, once: true, signal: AbortSignal.timeout(50) })
}
useEventListener(hostWindow, ['pointerup', 'pointercancel'], () => { if (from) endBox() })
onBeforeUnmount(() => { if (from) endBox() })

// ── Renaming in place ──
const field = ref<HTMLInputElement | null>(null)
/** The name as typed: kept apart from the item, which is read again while its folder changes. */
const typed = ref('')
watch(() => props.renaming, (path) => { typed.value = props.items.find((item) => item.path === path)?.name ?? '' }, { flush: 'sync' })
const setField = (el: unknown) => { field.value = el as HTMLInputElement | null }
let ended = false
watch(() => props.renaming, async (path) => {
  if (!path) return
  ended = false
  await nextTick()
  const item = props.items.find((other) => other.path === path)
  field.value?.focus()
  // The name without its extension, as Explorer selects it.
  const dot = item && !item.isFolder ? item.name.lastIndexOf('.') : -1
  field.value?.setSelectionRange(0, dot > 0 ? dot : item?.name.length ?? 0)
}, { flush: 'post' })
function endRename(item: ExplorerItem, keep: boolean) {
  if (ended) return
  ended = true
  const name = typed.value.trim()
  if (keep && name && name !== item.name) emit('rename', item, name)
  emit('renameEnd')
}

const canDrag = (item: ExplorerItem) => props.renaming !== item.path && !!item.modifiedMs

// ── Dropping on a folder ──
const over = ref<string | null>(null)
function dragOver(item: ExplorerItem, event: DragEvent) {
  if (!item.isFolder || !event.dataTransfer?.types.includes('application/x-explorer')) return
  event.preventDefault()
  over.value = item.path
}
function drop(item: ExplorerItem, event: DragEvent) {
  over.value = null
  if (!item.isFolder) return
  event.preventDefault()
  emit('dropOn', item.path, event)
}

// The computer's own date and number form, as Explorer shows them.
const dates = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
const numbers = new Intl.NumberFormat()
const dateOf = (item: ExplorerItem) => (item.modifiedMs ? dates.format(item.modifiedMs) : '')
const kbOf = (item: ExplorerItem) => numbers.format(Math.ceil(item.size / 1024))

defineExpose({
  columns,
  reveal: (index: number) => scroller.value?.revealIndex(Math.floor(index / columns.value)),
  /** Items in a screenful, for Page Up / Down. */
  page: () => Math.max(1, (scroller.value?.scrollerElement?.clientHeight ?? 300) / (props.view === 'details' ? 28 : 100) | 0) * columns.value,
})
</script>

<template>
  <div ref="box" class="items" :class="view" @pointerdown="startBox">
    <div v-if="boxStyle" class="select-box" :style="boxStyle" />
    <div v-if="view === 'details'" class="columns header">
      <button v-for="column in SORT_COLUMNS" :key="column" class="heading" :class="column" @click="emit('sort', column)">
        <span>{{ $t(`fileExplorer.${column}`) }}</span>
        <component :is="descending ? IconChevronDown16Regular : IconChevronUp16Regular" v-if="sortBy === column" />
      </button>
    </div>
    <WindowedScroller v-if="width" ref="scroller" :key="`${listKey}|${view}|${columns}`" :count="lines" class="rows">
      <template #row="{ index: line }">
        <div class="line" :data-line="line">
          <div
            v-for="(item, offset) in lineItems(line)"
            :key="item.path"
            class="item"
            :class="{ columns: view === 'details', selected: selected.has(item.path), active: active === line * columns + offset, 'drop-target': over === item.path }"
            :style="view === 'details' ? undefined : { width: `${CELLS[view].width}px` }"
            :title="item.name"
            data-explorer-item
            :draggable="view !== 'details' && canDrag(item)"
            @click="renaming === item.path || emit('press', line * columns + offset, $event)"
            @auxclick.middle="emit('newTab', line * columns + offset)"
            @contextmenu.prevent.stop="stopResting(); emit('menu', line * columns + offset, $event)"
            @mouseenter="startResting(item.path, $event)"
            @mousemove="last = { x: $event.screenX, y: $event.screenY }"
            @mouseleave="stopResting"
            @dragstart="stopResting(); emit('dragItem', line * columns + offset, $event)"
            @dragover="dragOver(item, $event)"
            @dragleave="over = null"
            @drop="drop(item, $event)"
          >
            <span class="name" :draggable="view === 'details' && canDrag(item)">
              <FileExplorerIcon :path="item.path" :is-folder="item.isFolder" :size="icon" />
              <input
                v-if="renaming === item.path"
                :ref="setField"
                class="rename"
                dir="auto"
                v-model="typed"
                spellcheck="false"
                @click.stop
                @keydown.stop
                @keydown.enter.prevent="endRename(item, true)"
                @keydown.esc.prevent="endRename(item, false)"
                @blur="endRename(item, true)"
              />
              <span v-else class="label">
                <bdi>{{ item.name }}</bdi>
                <bdi v-if="view === 'tiles'" class="second">{{ item.typeName }}</bdi>
              </span>
            </span>
            <template v-if="view === 'details'">
              <span class="modified"><bdi>{{ dateOf(item) }}</bdi></span>
              <span class="type"><bdi>{{ item.typeName }}</bdi></span>
              <span class="size"><bdi v-if="!item.isFolder" dir="ltr">{{ $t('fileExplorer.kb', { n: kbOf(item) }) }}</bdi></span>
            </template>
          </div>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.items {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.rows {
  flex: 1;
  min-height: 0;
}
.columns {
  display: grid;
  grid-template-columns: minmax(140px, 1fr) 140px 150px 90px;
  align-items: center;
}
.header {
  height: 28px;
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
  border-radius: 0;
  font-size: 12px;
  color: var(--text-secondary);
  border-inline-end: 1px solid var(--border-color);
}
.heading:hover {
  background: var(--hover-bg);
}
.select-box {
  position: fixed;
  z-index: 2;
  pointer-events: none;
  border: 1px solid var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 18%, transparent);
}
.line {
  display: flex;
  padding: 0 12px;
}
.item {
  min-width: 0;
  border: 1px solid transparent;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: default;
  user-select: none;
}
.item:hover {
  background: var(--hover-bg);
}
.item.selected {
  background: var(--item-selected-bg);
}
.item.active {
  border-color: var(--item-selected-border);
}
.item.drop-target {
  background: var(--accent-bg);
}
.details .item {
  flex: 1;
  height: 28px;
}
.details .item > span {
  min-width: 0;
  padding: 0 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.item > .name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.label {
  display: flex;
  flex-direction: column;
  /* A name stands at the app's side, also one in the other direction. */
  align-items: flex-start;
  flex: 1;
  min-width: 0;
}
.label bdi {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.second,
.modified,
.type,
.size {
  color: var(--text-secondary);
}
.size {
  text-align: end;
}
.list .item {
  height: 26px;
  padding: 0 6px;
}
.list .name {
  height: 100%;
}
.tiles .item {
  padding: 6px;
}
.medium .item,
.large .item {
  padding: 6px;
}
.item:is(.medium *, .large *) > .name {
  flex-direction: column;
  gap: 4px;
  text-align: center;
}
.label:is(.medium *, .large *) {
  align-items: stretch;
  width: 100%;
  height: 32px;
}
.label:is(.medium *, .large *) bdi {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  white-space: normal;
  overflow-wrap: anywhere;
  line-height: 16px;
}
.rename {
  flex: 1;
  min-width: 0;
  width: 100%;
  text-align: -webkit-match-parent;
  height: 22px;
  padding: 0 4px;
  border: 1px solid var(--accent-color);
  outline: none;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12px;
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
