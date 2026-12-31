<script setup lang="ts">
import { ref, watch } from 'vue'
import { IconDelete16Regular, IconArrowMove20Regular } from '@iconify-prerendered/vue-fluent'
import BookGlyph from '@/components/BookGlyph.vue'
import FolderGlyph from '@/components/FolderGlyph.vue'
import AddGlyph from '@/components/AddGlyph.vue'
import { documentIcon } from '@/utils/documentIcons'
import type { FsItem } from './useBookCatalog'
import type { CategoryNode, LocalFileItem } from '@/features/book-catalog/bookCatalogTree'
import { fileIcon, fileTitle, fileFolder, fileTooltip } from './fsItemFileIcon'
import FileRowSide from './FileRowSide.vue'
import { dotPath } from './dotPath'
import { bookTagsLine } from './bookTagsLine'
import type { BookRow } from '@/webview-host/queries.types'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { wantsNewTab, withNewTabHint, OPEN_IN_NEW_TAB_HINT_HE } from '@/composables/useOpenInNewTab'
import { useFolderReorder } from './useFolderReorder'

const props = defineProps<{
  items: FsItem[]
  /** UserSpace only: which folders carry a remove action (its roots). */
  canRemove?: (node: CategoryNode) => boolean
  /** Which folders can be dragged to another place (UserSpace's roots, the catalog's top shelves). */
  canMove?: (node: CategoryNode) => boolean
  /** UserSpace only: which folders offer to be indexed for content search. */
  canIndex?: (node: CategoryNode) => boolean
  /** UserSpace's top level only: a last item that adds a folder, with this title and tooltip. */
  addItem?: { title: string; tooltip: string }
}>()
const emit = defineEmits<{
  selectBook: [BookRow, boolean?]
  enterFolder: [CategoryNode]
  /** UserSpace only: a file from a computer folder. */
  selectFile: [LocalFileItem, boolean?]
  /** UserSpace only: the remove action on a folder that canRemove allows. */
  removeFolder: [CategoryNode]
  /** UserSpace only: the index action on a folder that canIndex allows. */
  indexFolder: [CategoryNode]
  /** A folder that canMove allows, dragged onto another one's place. */
  moveFolder: [CategoryNode, CategoryNode]
  /** UserSpace only: the add item was chosen. */
  addFolder: []
}>()
const reorder = useFolderReorder(() => props.canMove, (from, to) => emit('moveFolder', from, to))
/** The side bar's own icon of the personal files' text search. */
const INDEX_ICON = documentIcon('userSpaceSearch').icon20

const scrollEl = ref<HTMLElement | null>(null)

// The add item stands after the last item, so its index is items.length.
const itemCount = () => props.items.length + (props.addItem ? 1 : 0)

function activateIndex(index: number, openInNewTab = false) {
  if (props.addItem && index === props.items.length) return emit('addFolder')
  const item = props.items[index]
  if (!item) return
  if (item.kind === 'folder') emit('enterFolder', item.node)
  else if (item.kind === 'file') emit('selectFile', item.file, openInNewTab)
  else emit('selectBook', item.book, openInNewTab)
}

function getTitle(item: FsItem) {
  if (item.kind === 'file') return fileTitle(item.file)
  return item.kind === 'folder' ? item.node.title : item.book.title
}

/** Second line: a book's tags (bookTagsLine: tags, not the full path); a file's folder on disk. */
function getInfo(item: FsItem): string {
  if (item.kind === 'file') return fileFolder(item.file)
  if (item.kind !== 'book') return ''
  return bookTagsLine(item.book.title, item.book.authors, item.book.parentPath)
}

/** The extra library a book comes from, for the tooltip only; '' for the main library, folders and files. */
function getLibrary(item: FsItem): string {
  return item.kind === 'book' ? item.book.library?.trim() ?? '' : ''
}

// Books open in a tab (so they get the new-tab hint); folders just navigate in.
function getTooltip(item: FsItem) {
  if (item.kind === 'file') return fileTooltip(item.file)
  if (item.kind === 'folder') return item.node.title
  // The title, then everything the row's second line shows - in full, not cut off, one per line.
  const lines = [item.book.title, item.book.authors?.trim(), dotPath(item.book.parentPath), getLibrary(item)].filter(Boolean)
  return withNewTabHint(lines.join('\n'), OPEN_IN_NEW_TAB_HINT_HE)
}

// Combobox model (see useInputListNavigation): DOM focus stays in the page's
// search input, which forwards its keydown here to move a highlight through this
// list. Nothing here may take focus, or the caret leaves the field mid-type.
const { activeIndex: focusedIndex, onKeydown } = useInputListNavigation({
  getCount: itemCount,
  onActivate: activateIndex,
  containerElement: scrollEl,
})

// Required by useInputListNavigation's contract: a new item list leaves the old
// highlight pointing at a different item, and one past the new end sends the next
// ArrowDown to the LAST item, since moveTo clamps.
watch(
  () => props.items,
  () => {
    focusedIndex.value = -1
  },
)

defineExpose({
  onSearchInputKeydown: (event: KeyboardEvent) => onKeydown(event),
  /** Highlights the first item — the page calls it after a keyboard drill-down. */
  highlightFirst: () => {
    if (itemCount()) focusedIndex.value = 0
  },
})

function selectItem(index: number, event?: MouseEvent) {
  focusedIndex.value = index
  activateIndex(index, wantsNewTab(event))
}
</script>

<template>
  <p v-if="!items.length && !addItem" class="empty">{{ $t('bookCatalog.noItems') }}</p>
  <div v-else ref="scrollEl" class="scroller">
    <div class="list-items">
      <div
        v-for="(item, index) in items"
        :key="item.uid"
        class="fs-item"
        data-nav-item
        :class="{ 'file-row': item.kind === 'file', 'is-focused': focusedIndex === index, 'is-drop-target': item.kind === 'folder' && reorder.over.value === item.node, 'is-offline': item.kind === 'folder' && item.node.offline }"
        :title="getTooltip(item)"
        v-bind="item.kind === 'folder' ? reorder.targetAttrs(item.node) : {}"
        @mousedown.prevent
        @click="selectItem(index, $event)"
        @auxclick.middle="selectItem(index, $event)"
      >
        <span v-if="item.kind === 'file'" class="icon file-icon" :style="{ color: fileIcon(item.file).color }">
          <component :is="fileIcon(item.file).icon20" />
        </span>
        <span v-else class="icon" :class="item.kind === 'folder' ? 'folder-icon' : 'book-icon'">
          <FolderGlyph v-if="item.kind === 'folder'" :folder-id="item.node.id" />
          <BookGlyph v-else :book-id="item.book.id" />
        </span>
        <span class="item-text">
          <span class="title">{{ getTitle(item) }}</span>
          <span v-if="getInfo(item)" class="info">{{ getInfo(item) }}</span>
        </span>
        <FileRowSide v-if="item.kind === 'file'" :file="item.file" :active="focusedIndex === index" />
        <span
          v-if="item.kind === 'folder' && canMove?.(item.node)"
          class="row-move"
          :title="$t('userSpace.moveRoot')"
          v-on="reorder.handleEvents(item.node)"
        >
          <IconArrowMove20Regular />
        </span>
        <button
          v-if="item.kind === 'folder' && canIndex?.(item.node)"
          type="button"
          class="row-index"
          data-testid="index-folder"
          tabindex="-1"
          :title="$t('userSpace.folderIndex.activate')"
          @mousedown.prevent
          @click.stop="emit('indexFolder', item.node)"
        >
          <component :is="INDEX_ICON" />
        </button>
        <button
          v-if="item.kind === 'folder' && canRemove?.(item.node)"
          type="button"
          class="row-remove"
          tabindex="-1"
          :title="$t('userSpace.removeRoot')"
          @mousedown.prevent
          @click.stop="emit('removeFolder', item.node)"
        >
          <IconDelete16Regular />
        </button>
      </div>
      <div
        v-if="addItem"
        class="fs-item"
        data-nav-item
        data-testid="add-folder-item"
        :class="{ 'is-focused': focusedIndex === items.length }"
        :title="addItem.tooltip"
        @mousedown.prevent
        @click="selectItem(items.length)"
      >
        <span class="icon"><AddGlyph /></span>
        <span class="item-text"><span class="title">{{ addItem.title }}</span></span>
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
/* Same row look as the HebrewBooks list: rounded cards inset from the page edge (start side
   lines up with the search field), a small gap from the scrollbar on the end side. */
.list-items {
  min-height: 100%;
  padding-inline: var(--page-gutter, 12px) 6px;
}
.fs-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--item-gap);
  padding: 5px 10px;
  min-height: 42px;
  cursor: pointer;
  box-sizing: border-box;
  border-radius: 6px;
  transition: background-color 0.12s;
  /* Off-screen rows skip rendering — big folders without a virtualizer. */
  content-visibility: auto;
  contain-intrinsic-size: auto 42px;
}
.fs-item:hover {
  background: var(--hover-bg);
}
/* Keyboard highlight: a neutral grey fill. */
.fs-item.is-focused {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.fs-item:active {
  background: var(--active-bg);
}
.icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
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
.row-move + .row-remove,
.row-index + .row-remove {
  margin-inline-start: 0;
}
.row-remove {
  margin-inline-start: auto;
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
.item-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
/* Second line, like the HebrewBooks info line: author and categories, small and grey. */
.info {
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.title {
  font-size: var(--item-title);
  font-weight: 600;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  flex-shrink: 0;
  max-width: 100%;
}
/* UserSpace: a root whose drive is not connected (shown, greyed, removable; it opens again when the drive is back) */
.is-offline {
  opacity: 0.55;
}
</style>
