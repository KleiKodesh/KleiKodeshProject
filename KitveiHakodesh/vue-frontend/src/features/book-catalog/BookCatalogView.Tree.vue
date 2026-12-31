<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import {
  IconChevronDown16Regular,
  IconChevronLeft16Regular,
  IconDelete16Regular,
  IconArrowMove20Regular,
} from '@iconify-prerendered/vue-fluent'
import { useResizeObserver } from '@vueuse/core'
import { useFolderReorder } from './useFolderReorder'
import BookGlyph from '@/components/BookGlyph.vue'
import FolderGlyph from '@/components/FolderGlyph.vue'
import AddGlyph from '@/components/AddGlyph.vue'
import { documentIcon } from '@/utils/documentIcons'
import type { CategoryNode, LocalFileItem } from '@/features/book-catalog/bookCatalogTree'
import { fileIcon, fileTitle, fileTooltip } from './fsItemFileIcon'
import FileRowSide from './FileRowSide.vue'
import type { BookRow } from '@/webview-host/queries.types'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { wantsNewTab, withNewTabHint, OPEN_IN_NEW_TAB_HINT_HE } from '@/composables/useOpenInNewTab'
import { titleWithAuthor } from './titleWithAuthor'

// The whole catalog as one tree, the way Otzaria's library browser shows it: every
// shelf is a node that unfolds in place — subfolders first, then its books — rather
// than a folder you enter. The rows, icons and highlight are the catalog list's
// own, so switching between the two views changes the shape, not the look.
const props = defineProps<{
  /** The browsed root (hidden categories already removed). */
  root: CategoryNode
  /** The page's path. Arriving at a folder (home card, crumb) unfolds the tree to it. */
  path: CategoryNode[]
  /** UserSpace only: which folders carry a remove action (its roots). */
  canRemove?: (node: CategoryNode) => boolean
  /** Which folders can be dragged to another place (UserSpace's roots, the catalog's top shelves). */
  canMove?: (node: CategoryNode) => boolean
  /** UserSpace only: which folders offer to be indexed for content search. */
  canIndex?: (node: CategoryNode) => boolean
  /** UserSpace's top level only: a last item that adds a folder, with this title and tooltip. */
  addItem?: { title: string; tooltip: string }
  /** Folder picker: folders only, and a click on one also picks it (pickFolder). */
  foldersOnly?: boolean
}>()
const emit = defineEmits<{
  selectBook: [BookRow, boolean?]
  /** UserSpace only: a file from a computer folder. */
  selectFile: [LocalFileItem, boolean?]
  /** A folder was unfolded - UserSpace loads a computer folder's contents on it. */
  expandFolder: [CategoryNode]
  /** A folder was folded up - UserSpace drops a computer folder's contents on it. */
  collapseFolder: [CategoryNode]
  /** UserSpace only: the remove action on a folder that canRemove allows. */
  removeFolder: [CategoryNode]
  /** UserSpace only: the index action on a folder that canIndex allows. */
  indexFolder: [CategoryNode]
  /** A folder that canMove allows, dragged onto another one's place. */
  moveFolder: [CategoryNode, CategoryNode]
  /** UserSpace only: the add item was chosen. */
  addFolder: []
  /** foldersOnly: the clicked folder's chain from the root (root first). */
  pickFolder: [CategoryNode[]]
}>()
const reorder = useFolderReorder(() => props.canMove, (from, to) => emit('moveFolder', from, to))
/** The side bar's own icon of the personal files' text search. */
const INDEX_ICON = documentIcon('userSpaceSearch').icon20

// parent = the index of the row's folder row (-1 at the top), for the sticky path headers.
type TreeRow = { uid: string; level: number; parent: number } & (
  | { kind: 'folder'; node: CategoryNode; expanded: boolean }
  | { kind: 'book'; book: BookRow }
  | { kind: 'file'; file: LocalFileItem }
)

const scrollEl = ref<HTMLElement | null>(null)
// Category ids that are open. A fresh Set on every change so the rows recompute.
const expanded = shallowRef<Set<number>>(new Set())

function setExpanded(id: number, open: boolean) {
  const next = new Set(expanded.value)
  open ? next.add(id) : next.delete(id)
  expanded.value = next
}
function toggle(node: CategoryNode) {
  const open = !expanded.value.has(node.id)
  setExpanded(node.id, open)
  if (open) emit('expandFolder', node)
  else emit('collapseFolder', node)
}

// Only the open branches are flattened, so a collapsed catalog is a few dozen rows
// however many thousand books it holds.
const rows = computed((): TreeRow[] => {
  const out: TreeRow[] = []
  const walk = (node: CategoryNode, level: number, parent: number) => {
    for (const child of node.children) {
      const isOpen = expanded.value.has(child.id)
      const at = out.length
      out.push({ uid: `f-${child.id}`, kind: 'folder', node: child, level, parent, expanded: isOpen })
      if (isOpen) walk(child, level + 1, at)
    }
    if (props.foldersOnly) return
    for (const book of node.books) out.push({ uid: `b-${book.id}`, kind: 'book', book, level, parent })
    for (const file of node.files ?? []) out.push({ uid: `p-${file.path}`, kind: 'file', file, level, parent })
  }
  walk(props.root, 0, -1)
  return out
})

// The add item stands after the last row, so its index is rows.length.
const itemCount = () => rows.value.length + (props.addItem ? 1 : 0)

function activateIndex(index: number, openInNewTab = false) {
  if (props.addItem && index === rows.value.length) return emit('addFolder')
  const row = rows.value[index]
  if (!row) return
  if (row.kind === 'folder') {
    if (canUnfold(row.node)) toggle(row.node)
    if (props.foldersOnly) pickFolder(row.node)
  } else if (row.kind === 'file') emit('selectFile', row.file, openInNewTab)
  else emit('selectBook', row.book, openInNewTab)
}

// The folder picker unfolds only folders with subfolders (Core's hasSubfolders; unknown = yes).
function canUnfold(node: CategoryNode) {
  return !props.foldersOnly || node.hasSubfolders !== false || node.children.length > 0
}

// The folder this tree picked itself: its path change must not unfold it again (a click may fold it).
let selfPickedId: number | undefined
function pickFolder(node: CategoryNode) {
  const find = (from: CategoryNode, chain: CategoryNode[]): CategoryNode[] | undefined => {
    for (const child of from.children) {
      const next = [...chain, child]
      if (child === node) return next
      if (expanded.value.has(child.id)) {
        const hit = find(child, next)
        if (hit) return hit
      }
    }
  }
  const chain = find(props.root, [props.root])
  if (!chain) return
  selfPickedId = node.id
  emit('pickFolder', chain)
}

// Sticky path: the open folders above the top visible row stay pinned at the top, so the
// whole path shows while scrolling. Rows are one fixed height, so the top row is arithmetic.
const scrollTop = ref(0)
const rowHeight = ref(0)
function onScroll() {
  const el = scrollEl.value
  if (!el) return
  scrollTop.value = el.scrollTop
  if (!rowHeight.value) rowHeight.value = el.querySelector<HTMLElement>('[data-nav-item]')?.offsetHeight ?? 0
}
// A zoom or font change resizes the rows: measure again at the next scroll.
useResizeObserver(scrollEl, () => (rowHeight.value = 0))
function ancestors(index: number): number[] {
  const out: number[] = []
  for (let i = rows.value[index]?.parent ?? -1; i >= 0; i = rows.value[i]!.parent) out.unshift(i)
  return out
}
const stuck = computed((): number[] => {
  const h = rowHeight.value
  if (!h || !scrollTop.value) return []
  // The pinned rows cover the top of the list, so the row under them decides the path.
  let chain: number[] = []
  for (let pass = 0; pass < 3; pass++) {
    const top = Math.min(rows.value.length - 1, Math.floor((scrollTop.value + chain.length * h) / h))
    const row = rows.value[top]
    const next = row?.kind === 'folder' && row.expanded ? [...ancestors(top), top] : ancestors(top)
    const settled = next.length === chain.length
    chain = next
    if (settled) break
  }
  return chain
})

function getTitle(row: TreeRow) {
  if (row.kind === 'file') return fileTitle(row.file)
  return row.kind === 'folder' ? row.node.title : titleWithAuthor(row.book.title, row.book.authors)
}
function getTooltip(row: TreeRow) {
  if (row.kind === 'file') return fileTooltip(row.file)
  return row.kind === 'folder' ? row.node.title : withNewTabHint(row.book.title, OPEN_IN_NEW_TAB_HINT_HE)
}

// Combobox model (see useInputListNavigation): DOM focus stays in the page's
// search input, which forwards its keydown here. Enter on a folder unfolds it,
// Enter on a book opens it. Nothing here may take focus.
const { activeIndex: focusedIndex, onKeydown } = useInputListNavigation({
  getCount: itemCount,
  onActivate: activateIndex,
  containerElement: scrollEl,
})

// A reloaded catalog (new root) leaves the highlight pointing at a different row.
watch(
  () => props.root,
  () => {
    focusedIndex.value = -1
  },
)

// The path is the page's idea of "where you are". A folder reached from outside
// the tree (a home card, a breadcrumb) opens along the whole chain and lands the
// highlight on it; the root alone means nothing to unfold.
watch(
  () => props.path,
  (path) => {
    const chain = path.slice(1)
    if (!chain.length) return
    if (chain[chain.length - 1]!.id === selfPickedId) {
      selfPickedId = undefined
      return
    }
    const next = new Set(expanded.value)
    for (const node of chain) {
      next.add(node.id)
      emit('expandFolder', node)
    }
    expanded.value = next
    const target = chain[chain.length - 1]!
    const index = rows.value.findIndex((r) => r.kind === 'folder' && r.node.id === target.id)
    focusedIndex.value = index
    // A direct index write skips the composable's scrolling; land the row ourselves.
    void nextTick(() =>
      scrollEl.value?.querySelectorAll('[data-nav-item]')[index]?.scrollIntoView({ block: 'nearest' }),
    )
  },
  { immediate: true },
)

defineExpose({
  onSearchInputKeydown: (event: KeyboardEvent) => onKeydown(event),
  highlightFirst: () => {
    if (itemCount()) focusedIndex.value = 0
  },
  /** Folds every shelf back up and returns to the top — the bar's home button. */
  reset: () => {
    expanded.value = new Set()
    focusedIndex.value = -1
    if (scrollEl.value) scrollEl.value.scrollTop = 0
  },
})

// A pinned folder: scroll back to it and highlight it (the picker also picks it), never fold it.
function onStuckClick(index: number) {
  focusedIndex.value = index
  const row = rows.value[index]
  if (props.foldersOnly && row?.kind === 'folder') pickFolder(row.node)
  if (scrollEl.value) scrollEl.value.scrollTop = Math.max(0, index - ancestors(index).length) * rowHeight.value
}
function selectRow(index: number, event?: MouseEvent) {
  focusedIndex.value = index
  activateIndex(index, wantsNewTab(event))
}
</script>

<template>
  <p v-if="!rows.length && !addItem" class="empty">{{ $t('bookCatalog.noItems') }}</p>
  <div v-else ref="scrollEl" class="scroller" @scroll.passive="onScroll">
    <div v-if="stuck.length" class="sticky-path" :style="{ marginBottom: `-${stuck.length * rowHeight}px` }">
      <div
        v-for="index in stuck"
        :key="rows[index]!.uid"
        class="fs-item is-stuck"
        :class="{ 'is-focused': focusedIndex === index }"
        :style="{ '--level': rows[index]!.level }"
        :title="getTooltip(rows[index]!)"
        @mousedown.prevent
        @click="onStuckClick(index)"
      >
        <span class="chevron"><IconChevronDown16Regular /></span>
        <span class="icon folder-icon"><FolderGlyph v-if="rows[index]!.kind === 'folder'" :folder-id="(rows[index] as { node: CategoryNode }).node.id" open /></span>
        <span class="title">{{ getTitle(rows[index]!) }}</span>
      </div>
    </div>
    <div class="tree-items">
      <div
        v-for="(row, index) in rows"
        :key="row.uid"
        class="fs-item"
        data-nav-item
        :data-testid="`tree-${row.kind}`"
        :class="{ 'file-row': row.kind === 'file', 'is-focused': focusedIndex === index, 'is-drop-target': row.kind === 'folder' && reorder.over.value === row.node, 'is-offline': row.kind === 'folder' && row.node.offline }"
        :style="{ '--level': row.level }"
        :title="getTooltip(row)"
        v-bind="row.kind === 'folder' ? reorder.targetAttrs(row.node) : {}"
        @mousedown.prevent
        @click="selectRow(index, $event)"
        @auxclick.middle="selectRow(index, $event)"
      >
        <!-- Folders carry a chevron; books an empty slot of the same width, so the
             icons of a folder and the books inside it line up one level apart. -->
        <span class="chevron">
          <template v-if="row.kind === 'folder' && canUnfold(row.node)">
            <IconChevronDown16Regular v-if="row.expanded" />
            <IconChevronLeft16Regular v-else class="dir-icon" />
          </template>
        </span>
        <span v-if="row.kind === 'file'" class="icon file-icon" :style="{ color: fileIcon(row.file).color }">
          <component :is="fileIcon(row.file).icon20" />
        </span>
        <span v-else class="icon" :class="row.kind === 'folder' ? 'folder-icon' : 'book-icon'">
          <FolderGlyph v-if="row.kind === 'folder'" :folder-id="row.node.id" :open="row.expanded" />
          <BookGlyph v-else :book-id="row.book.id" />
        </span>
        <span class="title" data-testid="tree-title">{{ getTitle(row) }}</span>
        <FileRowSide v-if="row.kind === 'file'" :file="row.file" :active="focusedIndex === index" />
        <span
          v-if="row.kind === 'folder' && canMove?.(row.node)"
          class="row-move"
          data-testid="tree-move"
          :title="$t('userSpace.moveRoot')"
          v-on="reorder.handleEvents(row.node)"
        >
          <IconArrowMove20Regular />
        </span>
        <button
          v-if="row.kind === 'folder' && canIndex?.(row.node)"
          type="button"
          class="row-index"
          data-testid="index-folder"
          tabindex="-1"
          :title="$t('userSpace.folderIndex.activate')"
          @mousedown.prevent
          @click.stop="emit('indexFolder', row.node)"
        >
          <component :is="INDEX_ICON" />
        </button>
        <button
          v-if="row.kind === 'folder' && canRemove?.(row.node)"
          type="button"
          class="row-remove"
          data-testid="tree-remove"
          tabindex="-1"
          :title="$t('userSpace.removeRoot')"
          @mousedown.prevent
          @click.stop="emit('removeFolder', row.node)"
        >
          <IconDelete16Regular />
        </button>
      </div>
      <div
        v-if="addItem"
        class="fs-item"
        data-nav-item
        data-testid="add-folder-item"
        :class="{ 'is-focused': focusedIndex === rows.length }"
        :title="addItem.tooltip"
        @mousedown.prevent
        @click="selectRow(rows.length)"
      >
        <span class="chevron" />
        <span class="icon"><AddGlyph /></span>
        <span class="title">{{ addItem.title }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.empty {
  padding: 24px 16px;
  color: var(--text-secondary);
  font-size: 14px;
  text-align: center;
}
.scroller {
  height: 100%;
  overflow-y: auto;
  scrollbar-width: thin;
}
.tree-items {
  min-height: 100%;
}
.sticky-path {
  position: sticky;
  top: 0;
  z-index: 1;
  background: var(--tree-sticky-bg, var(--bg-primary));
  box-shadow: 0 1px 0 var(--border-color);
}
.fs-item.is-stuck {
  content-visibility: visible;
}
/* The list view's row, indented by depth. */
.fs-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding-inline: calc(8px + var(--level, 0) * 18px) 12px;
  height: var(--catalog-row-height, 38px);
  cursor: pointer;
  box-sizing: border-box;
  transition: background 0.1s;
  content-visibility: auto;
  contain-intrinsic-size: auto var(--catalog-row-height, 38px);
}
.fs-item:hover {
  background: var(--hover-bg);
}
.fs-item:active {
  background: var(--active-bg);
}
.chevron {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
}
.icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  /* Same as the list (main.css --item-*). */
  font-size: var(--item-icon);
}
.folder-icon svg {
  color: #E3AC2A; /* documentIcons 'folder', as on the home page */
}
.book-icon svg {
  color: #B5451B;
}
/* The file's own colour is set on the span; the theme pins svg colour, so inherit it. */
.file-icon svg {
  color: inherit;
}
/* UserSpace roots: move and remove, shown on hover or keyboard highlight. */
.row-move,
.row-index,
.row-remove {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 22px;
  height: 22px;
  padding: 0;
  border-radius: 4px;
  color: var(--text-secondary);
  opacity: 0;
  pointer-events: none;
}
.row-move {
  margin-inline-start: auto;
  cursor: grab;
  touch-action: none;
}
.row-remove {
  margin-inline-start: auto;
}
.row-move + .row-remove,
.row-index + .row-remove {
  margin-inline-start: 0;
}
.row-move:hover,
.row-index:hover {
  background: var(--hover-bg);
}
.fs-item.is-drop-target {
  box-shadow: inset 0 0 0 2px var(--accent-color);
}
.fs-item:hover .row-move,
.fs-item.is-focused .row-move,
.fs-item:hover .row-index,
.fs-item.is-focused .row-index,
.fs-item:hover .row-remove,
.fs-item.is-focused .row-remove {
  opacity: 1;
  pointer-events: auto;
}
.row-remove:hover {
  color: var(--status-danger);
  background: var(--hover-bg);
}
.title {
  font-size: var(--item-title);
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
/* UserSpace: a root whose drive is not connected (shown, greyed, removable; it opens again when the drive is back) */
.is-offline {
  opacity: 0.55;
}
</style>
