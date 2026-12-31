<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconChevronDown16Regular, IconChevronUp16Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useSettingsStore, type FileExplorerView } from '@/stores/settingsStore'
import { t } from '@/i18n'
import { formatHebrewDay } from '@/utils/hebrewDateTime'
import { layOutColumns, moveEdge, type SideWidths } from './columnWidths'
import { explorerKey } from './explorerKeys'
import { sizeParts } from './fileTypes'
import FileExplorerIcon from './FileExplorerIcon.vue'
import type { ExplorerItem } from './useFileExplorer'
import type { SortColumn } from './useExplorerItems'
import type { FoundList } from './useFoundItems'

/**
 * The folder's items in Explorer's views. All go through one WindowedScroller, a row of it being one line of items (one item in
 * details), so only the lines on screen are drawn. It draws and reports; what is selected and what a press does is the dialog's.
 */
const props = defineProps<{
  items: ExplorerItem[]
  /** What a search found, in place of `items`: up to every file there is, of which only the drawn rows are asked for. */
  found?: FoundList
  /** The items one group after another (they add up to all): each starts a line of its own, under its heading if it has one. */
  groups?: { count: number; label?: string }[]
  view: FileExplorerView
  selected: ReadonlySet<string>
  active: number
  /** Paths (in small letters) that were cut: dim until they are pasted. */
  cut?: ReadonlySet<string>
  /** The title the arrow stands over; none for an order without a column. */
  sortBy: SortColumn | null
  descending: boolean
  /** The item whose name is being edited. */
  renaming: string | null
  /** A new folder (or order) starts at the top; the same one, read again, stays where it is. */
  listKey: string
  /** With `found`: another number is another search. The rows stay and only what differs is drawn, so typing does not make the list flicker. */
  listNumber?: number
}>()
const emit = defineEmits<{
  press: [number, MouseEvent]
  open: [number]
  newTab: [number]
  menu: [number, MouseEvent]
  sort: [SortColumn]
  rename: [ExplorerItem, string]
  renameEnd: []
  dragItem: [number, DragEvent]
  dropOn: [string, DragEvent]
}>()

const CELLS: Record<Exclude<FileExplorerView, 'details' | 'content'>, { width: number; icon: number }> = {
  extraLarge: { width: 284, icon: 256 }, large: { width: 156, icon: 96 }, medium: { width: 112, icon: 48 }, small: { width: 240, icon: 16 }, list: { width: 240, icon: 16 }, tiles: { width: 250, icon: 48 },
}
const ROW_PX = 24, CONTENT_PX = 46
/** The widths the reader gave the columns, in every list. */
const { fileExplorerColumns } = storeToRefs(useSettingsStore())
/** While an edge is dragged; kept when it is let go. */
const moving = shallowRef<Partial<SideWidths> | null>(null)
const draggedWidths = computed(() => moving.value ?? (Object.fromEntries(Object.entries(fileExplorerColumns.value).filter(([, width]) => Number.isFinite(width))) as Partial<SideWidths>))
const box = ref<HTMLElement | null>(null)
const hostWindow = useHostWindow()
const { width, height } = useHostElementSize(box)
const cell = computed(() => (props.view === 'details' || props.view === 'content' ? null : CELLS[props.view]))
const icon = computed(() => cell.value?.icon ?? (props.view === 'content' ? 32 : 16))
/** Windows' list runs down in columns and scrolls sideways: a line of it is a column. */
const sideways = computed(() => props.view === 'list')
/** Items in a line. */
const columns = computed(() => (sideways.value ? Math.max(1, Math.floor((height.value - 12) / ROW_PX)) : cell.value ? Math.max(1, Math.floor((width.value - 18) / cell.value.width)) : 1))
const count = computed(() => props.found?.count ?? props.items.length)
/** Each group's first item and first line. */
const parts = computed(() => {
  let item = 0, line = 0
  return (props.groups ?? [{ count: count.value }]).map((group) => {
    const part = { label: group.label, item, line, count: group.count }
    item += group.count
    line += Math.ceil(group.count / columns.value)
    return part
  })
})
const lines = computed(() => parts.value.reduce((sum, part) => sum + Math.ceil(part.count / columns.value), 0))
const partOf = (line: number) => parts.value.filter((part) => part.line <= line).pop()!
const startOf = (line: number) => { const part = partOf(line); return part.item + (line - part.line) * columns.value }
const lineOf = (index: number) => { const part = parts.value.filter((one) => one.item <= index).pop()!; return part.line + Math.floor((index - part.item) / columns.value) }
/** The group that begins at this line. */
const beginning = (line: number) => (props.groups ? parts.value.find((part) => part.line === line && part.count) : undefined)
const HEADING_PX = 32
const headings = computed(() => (props.groups?.filter((group) => group.label && group.count).length ?? 0) * HEADING_PX)
function lineItems(line: number): (ExplorerItem | undefined)[] {
  const part = partOf(line), from = startOf(line), to = Math.min(part.item + part.count, from + columns.value), found = props.found
  return found ? Array.from({ length: Math.max(0, to - from) }, (_, i) => found.itemAt(from + i)) : props.items.slice(from, to)
}

const scroller = ref<WindowedScrollerApi | null>(null)
// Read again after a change: the scroller is told which lines came or went, so the reader's place holds.
watch(() => props.items, (next, previous) => {
  if (columns.value !== 1 || next.length === previous.length) return
  let first = 0, last = 0
  while (first < next.length && first < previous.length && next[first]!.path === previous[first]!.path) first++
  while (last < next.length - first && last < previous.length - first && next[next.length - 1 - last]!.path === previous[previous.length - 1 - last]!.path) last++
  scroller.value?.replaceRows(first, previous.length - first - last, next.length - first - last)
}, { flush: 'sync' })

watch(() => props.listNumber, () => { const area = scroller.value?.scrollerElement; if (area) { area.scrollTop = 0; area.scrollLeft = 0 } }, { flush: 'post' })

// ── Renaming in place ──
const field = ref<HTMLInputElement | null>(null)
/** The name as typed: kept apart from the item, which is read again while its folder changes. */
const typed = ref('')
/** What was found is renamed at the row the keys are on. */
const renamed = (path: string | null) => (props.found ? props.found.itemAt(props.active) : props.items.find((item) => item.path === path))
watch(() => props.renaming, (path) => { typed.value = renamed(path)?.name ?? '' }, { flush: 'sync' })
const setField = (el: unknown) => { field.value = el as HTMLInputElement | null }
let ended = false
watch(() => props.renaming, async (path) => {
  if (!path) return
  ended = false
  await nextTick()
  const item = renamed(path)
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

// The Hebrew date, as on files elsewhere in the app, with the time; numbers in the computer's own form.
const times = new Intl.DateTimeFormat('he-IL', { hour: '2-digit', minute: '2-digit' })
const dateText = (ms: number) => `${formatHebrewDay(ms)}, ${times.format(ms)}`
const numbers = [0, 1, 2].map((digits) => new Intl.NumberFormat(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }))
const dateOf = (item: ExplorerItem) => (item.modifiedMs ? dateText(item.modifiedMs) : '')
function sizeOf(item: ExplorerItem) {
  const { value, unit, decimals } = sizeParts(item.size)
  return t(`fileExplorer.${unit}`, { n: numbers[decimals]!.format(value) })
}

// ── The columns of the details view: as wide as what is in them, or as the reader dragged them ──
const CELL_PADDING = 18
const { width: rowsWidth } = useHostElementSize(computed(() => scroller.value?.scrollerElement ?? null))
/** Everything is on screen: no scrollbar, and its place goes to the columns. */
const allFit = computed(() => (sideways.value ? lines.value * CELLS.list.width + 8 <= width.value : props.view === 'content' ? count.value * CONTENT_PX + headings.value <= height.value : props.view === 'details' && (count.value + 1) * ROW_PX + headings.value <= height.value))
/** The 28th, a long number, of every month of a leap year (5787): the longest dates there are. */
const LONG_DATES = Array.from({ length: 13 }, (_, month) => new Date(2026, 9, 9 + Math.round(month * 29.53), 22, 58).getTime())
const typeNames = computed(() => props.found?.typeNames ?? [...new Set(props.items.map((item) => item.typeName))])
const fitting = computed<SideWidths>(() => {
  const ruler = hostWindow.document.createElement('canvas').getContext('2d')!
  ruler.font = `12px ${box.value ? hostWindow.getComputedStyle(box.value).fontFamily : 'sans-serif'}`
  const widest = (texts: string[], most = Infinity) => Math.min(most, Math.ceil(Math.max(...texts.map((text) => ruler.measureText(text).width))) + CELL_PADDING)
  return {
    modified: widest([t('fileExplorer.modified'), ...LONG_DATES.map(dateText)]),
    type: widest([t('fileExplorer.type'), ...typeNames.value], 260),
    size: widest([t('fileExplorer.size'), t('fileExplorer.mb', { n: numbers[1]!.format(88.8) }), t('fileExplorer.bytes', { n: 888 })]),
  }
})
const detailsWidth = computed(() => rowsWidth.value || width.value)
const sideColumns = computed(() => layOutColumns(detailsWidth.value - 2, { ...fitting.value, ...draggedWidths.value }))
const shownColumns = computed<SortColumn[]>(() => ['name', ...sideColumns.value.map((one) => one.column)])
const columnsStyle = computed(() => ({ gridTemplateColumns: ['minmax(0, 1fr)', ...sideColumns.value.map((one) => `${one.width}px`)].join(' ') }))
const has = (column: SortColumn) => shownColumns.value.includes(column)

let edge: { column: SortColumn; x: number; from: typeof sideColumns.value; sign: number } | null = null
function startEdge(column: SortColumn, event: PointerEvent) {
  if (event.button !== 0) return
  edge = { column, x: event.clientX, from: sideColumns.value, sign: hostWindow.getComputedStyle(box.value!).direction === 'rtl' ? -1 : 1 };
  (event.currentTarget as Element).setPointerCapture(event.pointerId)
}
function dragEdge(event: PointerEvent) {
  if (edge) moving.value = { ...draggedWidths.value, ...moveEdge(detailsWidth.value - 2, edge.from, edge.column, (event.clientX - edge.x) * edge.sign) }
}
function endEdge() {
  edge = null
  if (moving.value) fileExplorerColumns.value = moving.value
  moving.value = null
}
/** A double click on an edge: the two columns beside it as wide as what is in them. */
function fitEdge(column: SortColumn) {
  const next = shownColumns.value[shownColumns.value.indexOf(column) + 1]
  fileExplorerColumns.value = Object.fromEntries(Object.entries(draggedWidths.value).filter(([one]) => one !== column && one !== next))
}

defineExpose({
  columns,
  sideways,
  /** The item so many lines on, in the same place of its line (or the last there): a group's last line may be short. */
  step: (from: number, by: number) => {
    const line = lineOf(from), to = Math.max(0, Math.min(lines.value - 1, line + by)), part = partOf(to)
    return to === line ? from : Math.min(part.item + part.count - 1, startOf(to) + from - startOf(line))
  },
  reveal: (index: number) => scroller.value?.revealIndex(lineOf(index)),
  /** Items in a screenful, for Page Up / Down. */
  page: () => {
    const area = scroller.value?.scrollerElement
    if (sideways.value) return Math.max(1, Math.floor((area?.clientWidth ?? 300) / CELLS.list.width)) * columns.value
    const line = props.view === 'details' || props.view === 'small' ? ROW_PX : props.view === 'content' ? CONTENT_PX : props.view === 'tiles' ? 62 : icon.value + 50
    return Math.max(1, Math.floor((area?.clientHeight ?? 300) / line)) * columns.value
  },
})
</script>

<template>
  <div ref="box" class="items" :class="[view, { 'all-fit': allFit && !found, 'bar-unused': allFit && !!found, icons: ['extraLarge', 'large', 'medium'].includes(view) }]">
    <div v-if="view === 'details'" class="columns header" :style="{ ...columnsStyle, paddingInlineEnd: `${rowsWidth ? Math.max(0, width - rowsWidth) + 1 : 1}px` }">
      <button v-for="(column, i) in shownColumns" :key="column" class="heading" :class="column" :style="{ zIndex: shownColumns.length - i }" @click="emit('sort', column)">
        <span>{{ $t(`fileExplorer.${column}`) }}</span>
        <component :is="descending ? IconChevronDown16Regular : IconChevronUp16Regular" v-if="sortBy === column" />
        <i v-if="i < shownColumns.length - 1" class="edge" @pointerdown.stop.prevent="startEdge(column, $event)" @pointermove="dragEdge" @pointerup="endEdge" @pointercancel="endEdge" @click.stop @dblclick.stop="fitEdge(column)" />
      </button>
    </div>
    <WindowedScroller v-if="width" ref="scroller" :key="`${listKey}|${view}|${columns}`" :count="lines" :axis="sideways ? 'horizontal' : 'vertical'" thin class="rows">
      <template #row="{ index: line }">
        <div v-if="!sideways && beginning(line)?.label" class="group-heading">{{ beginning(line)!.label }}</div>
        <div class="line" :class="{ 'group-first': sideways && line > 0 && beginning(line) }" :data-line="line">
          <template v-for="(item, offset) in lineItems(line)" :key="item?.path ?? offset">
          <!-- Not here yet: its place is kept. -->
          <div v-if="!item" class="item" :style="view === 'details' ? undefined : cell ? { width: `${cell.width}px` } : undefined">
            <span class="name"><span :style="{ width: `${icon}px`, height: `${icon}px` }" /><span class="label"><bdi>&nbsp;</bdi><bdi v-if="view === 'tiles' || view === 'content'">&nbsp;</bdi></span></span>
          </div>
          <div
            v-else
            class="item"
            :class="{ columns: view === 'details', selected: selected.has(item.path), active: active === startOf(line) + offset, 'drop-target': over === item.path, cut: cut?.has(item.path.toLowerCase()) }"
            :style="view === 'details' ? columnsStyle : cell ? { width: `${cell.width}px` } : undefined"
            :title="found || groups ? item.path : item.name"
            data-explorer-item
            :draggable="!!cell && canDrag(item)"
            @click="renaming === item.path || emit('press', startOf(line) + offset, $event)"
            @dblclick="renaming === item.path || emit('open', startOf(line) + offset)"
            @auxclick.middle="emit('newTab', startOf(line) + offset)"
            @contextmenu.prevent.stop="emit('menu', startOf(line) + offset, $event)"
            @dragstart="emit('dragItem', startOf(line) + offset, $event)"
            @dragover="dragOver(item, $event)"
            @dragleave="over = null"
            @drop="drop(item, $event)"
          >
            <span class="name" :draggable="!cell && canDrag(item)">
              <FileExplorerIcon :path="item.path" :is-folder="item.isFolder" :size="icon" />
              <input
                v-if="renaming === item.path"
                :ref="setField"
                class="rename"
                dir="auto"
                v-model="typed"
                spellcheck="false"
                @click.stop
                @keydown="explorerKey($event) || $event.stopPropagation()"
                @keydown.enter.prevent="endRename(item, true)"
                @keydown.esc.prevent="endRename(item, false)"
                @blur="endRename(item, true)"
              />
              <span v-else class="label">
                <bdi>{{ item.name }}</bdi>
                <bdi v-if="view === 'tiles' || view === 'content'" class="second">{{ item.typeName }}</bdi>
              </span>
            </span>
            <span v-if="view === 'content'" class="facts"><bdi>{{ dateOf(item) }}</bdi><bdi v-if="!item.isFolder && item.size >= 0">{{ sizeOf(item) }}</bdi></span>
            <template v-if="view === 'details'">
              <span v-if="has('modified')" class="modified"><bdi>{{ dateOf(item) }}</bdi></span>
              <span v-if="has('size')" class="size"><bdi v-if="!item.isFolder && item.size >= 0" dir="ltr">{{ sizeOf(item) }}</bdi></span>
              <span v-if="has('type')" class="type"><bdi>{{ item.typeName }}</bdi></span>
            </template>
          </div>
          </template>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.items {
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
  align-items: center;
}
.header {
  height: 24px;
  flex-shrink: 0;
  box-sizing: border-box;
  /* As the rows' border. */
  padding: 0 1px;
  border-bottom: 1px solid var(--border-color);
}
.heading {
  position: relative;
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
/* The list's own edge closes the last one. */
.heading:last-child {
  border-inline-end: none;
}
/* The order's arrow stands over the name, as in Windows. */
.heading svg {
  position: absolute;
  top: -4px;
  inset-inline-start: calc(50% - 6px);
  width: 12px;
}
.edge {
  position: absolute;
  z-index: 1;
  inset-block: 0;
  inset-inline-end: -5px;
  width: 9px;
  cursor: col-resize;
  touch-action: none;
}
.all-fit :deep(.windowed-scroller-main-bar) {
  display: none;
}
/* While typing a search the count goes up and down: the bar's place stays, so that the columns do. */
.bar-unused :deep(.windowed-scroller-main-bar) {
  visibility: hidden;
}
.heading:hover {
  background: var(--hover-bg);
}
.line {
  display: flex;
  padding: 0 4px;
}
.group-heading {
  box-sizing: border-box;
  height: 32px;
  padding: 8px 8px 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.line.group-first {
  border-inline-start: 1px solid var(--border-color);
}
.details .line {
  padding: 0;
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
.item.cut > .name {
  opacity: 0.5;
}
.item.drop-target {
  background: var(--accent-bg);
}
.details .item {
  flex: 1;
  height: 24px;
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
.modified bdi,
.type bdi {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  vertical-align: bottom;
}
.second,
.modified,
.type,
.size {
  color: var(--text-secondary);
}
.list .line {
  flex-direction: column;
  padding: 0 2px;
}
.list .item,
.small .item {
  box-sizing: border-box;
  height: 24px;
  padding: 0 6px;
}
.items.content .line {
  padding: 0;
}
.items.content .item {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  box-sizing: border-box;
  height: 46px;
  padding: 0 8px;
  border-bottom-color: var(--border-color);
  border-radius: 0;
}
.items.content .name {
  flex: 1;
}
.facts {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  align-items: flex-end;
  color: var(--text-secondary);
}
.list .name,
.small .name {
  height: 100%;
}
.tiles .item {
  padding: 6px;
}
.icons .item {
  padding: 6px;
}
.icons .item > .name {
  flex-direction: column;
  gap: 4px;
  text-align: center;
}
.icons .label {
  align-items: stretch;
  width: 100%;
  height: 32px;
}
.icons .label bdi {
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
  border: 1px solid var(--item-selected-border);
  outline: none;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12px;
}
</style>
