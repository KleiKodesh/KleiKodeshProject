<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import {
  IconChevronDown16Regular,
  IconChevronLeft16Regular,
  IconFolder20Filled,
  IconFolderOpen20Filled,
  IconDelete16Regular,
  IconArrowMove20Regular,
} from '@iconify-prerendered/vue-fluent'
import { useFolderReorder } from './useFolderReorder'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import type { CategoryNode, LocalFileItem } from '@/features/book-catalog/bookCatalogTree'
import { fileIcon, fileTitle } from './fsItemFileIcon'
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
  /** UserSpace only: a root dragged onto another root's place. */
  moveFolder: [CategoryNode, CategoryNode]
}>()
const reorder = useFolderReorder(() => props.canRemove, (from, to) => emit('moveFolder', from, to))

type TreeRow =
  | { uid: string; kind: 'folder'; node: CategoryNode; level: number; expanded: boolean }
  | { uid: string; kind: 'book'; book: BookRow; level: number }
  | { uid: string; kind: 'file'; file: LocalFileItem; level: number }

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
  const walk = (node: CategoryNode, level: number) => {
    for (const child of node.children) {
      const isOpen = expanded.value.has(child.id)
      out.push({ uid: `f-${child.id}`, kind: 'folder', node: child, level, expanded: isOpen })
      if (isOpen) walk(child, level + 1)
    }
    for (const book of node.books) out.push({ uid: `b-${book.id}`, kind: 'book', book, level })
    for (const file of node.files ?? []) out.push({ uid: `p-${file.path}`, kind: 'file', file, level })
  }
  walk(props.root, 0)
  return out
})

function activateIndex(index: number, openInNewTab = false) {
  const row = rows.value[index]
  if (!row) return
  if (row.kind === 'folder') toggle(row.node)
  else if (row.kind === 'file') emit('selectFile', row.file, openInNewTab)
  else emit('selectBook', row.book, openInNewTab)
}

function getTitle(row: TreeRow) {
  if (row.kind === 'file') return fileTitle(row.file)
  return row.kind === 'folder' ? row.node.title : titleWithAuthor(row.book.title, row.book.authors)
}
function getTooltip(row: TreeRow) {
  if (row.kind === 'file') return withNewTabHint(row.file.path, OPEN_IN_NEW_TAB_HINT_HE)
  return row.kind === 'folder' ? row.node.title : withNewTabHint(row.book.title, OPEN_IN_NEW_TAB_HINT_HE)
}

// Combobox model (see useInputListNavigation): DOM focus stays in the page's
// search input, which forwards its keydown here. Enter on a folder unfolds it,
// Enter on a book opens it. Nothing here may take focus.
const { activeIndex: focusedIndex, onKeydown } = useInputListNavigation({
  getCount: () => rows.value.length,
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
    if (rows.value.length) focusedIndex.value = 0
  },
  /** Folds every shelf back up and returns to the top — the bar's home button. */
  reset: () => {
    expanded.value = new Set()
    focusedIndex.value = -1
    if (scrollEl.value) scrollEl.value.scrollTop = 0
  },
})

function selectRow(index: number, event?: MouseEvent) {
  focusedIndex.value = index
  activateIndex(index, wantsNewTab(event))
}
</script>

<template>
  <p v-if="!rows.length" class="empty">{{ $t('bookCatalog.noItems') }}</p>
  <div v-else ref="scrollEl" class="scroller">
    <div class="tree-items">
      <div
        v-for="(row, index) in rows"
        :key="row.uid"
        class="fs-item"
        data-nav-item
        :data-testid="`tree-${row.kind}`"
        :class="{ 'is-focused': focusedIndex === index, 'is-drop-target': row.kind === 'folder' && reorder.over.value === row.node }"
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
          <template v-if="row.kind === 'folder'">
            <IconChevronDown16Regular v-if="row.expanded" />
            <IconChevronLeft16Regular v-else class="dir-icon" />
          </template>
        </span>
        <span v-if="row.kind === 'file'" class="icon file-icon" :style="{ color: fileIcon(row.file).color }">
          <component :is="fileIcon(row.file).icon20" />
        </span>
        <span v-else class="icon" :class="row.kind === 'folder' ? 'folder-icon' : 'book-icon'">
          <template v-if="row.kind === 'folder'">
            <IconFolderOpen20Filled v-if="row.expanded" />
            <IconFolder20Filled v-else />
          </template>
          <IconLibraryGradient v-else />
        </span>
        <span class="title" data-testid="tree-title">{{ getTitle(row) }}</span>
        <span
          v-if="row.kind === 'folder' && canRemove?.(row.node)"
          class="row-move"
          data-testid="tree-move"
          :title="$t('userSpace.moveRoot')"
          v-on="reorder.handleEvents(row.node)"
        >
          <IconArrowMove20Regular />
        </span>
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
.row-move + .row-remove {
  margin-inline-start: 0;
}
.row-move:hover {
  background: var(--hover-bg);
}
.fs-item.is-drop-target {
  box-shadow: inset 0 0 0 2px var(--accent-color);
}
.fs-item:hover .row-move,
.fs-item.is-focused .row-move,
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
</style>
