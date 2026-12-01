<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import BookCatalogSearchCards from './BookCatalogSearch.Cards.vue'
import BookCatalogSearchTiles from './BookCatalogSearch.Tiles.vue'
import type { FileSearchFsItem, SearchFsItem, TocFsItem } from './useBookCatalogSearch'
import type { BookRow } from '@/webview-host/queries.types'
import { useWindowedListNav } from '@/composables/useWindowedListNav'
import { wantsNewTab, withNewTabHint, OPEN_IN_NEW_TAB_HINT_HE } from '@/composables/useOpenInNewTab'
import type { BooksView } from '@/stores/settingsStore'
import { dotPath } from './dotPath'
import { fileIcon, fileTitle, fileFolder } from './fsItemFileIcon'
import type { LocalFileItem } from './bookCatalogTree'

const props = defineProps<{
  items: SearchFsItem[]
  view: BooksView
  searching: boolean
}>()
const emit = defineEmits<{
  selectBook: [Pick<BookRow, 'id' | 'title'>, boolean?]
  selectToc: [TocFsItem, boolean?]
  /** UserSpace only: a computer file. */
  selectFile: [LocalFileItem, boolean?]
}>()

const isGridView = computed(() => props.view !== 'list')

// Combobox model: focus stays in the page's search input; the page forwards its
// keydown events here (onSearchInputKeydown) and the highlight moves through
// whichever view is active.
const { scroller: windowedScroller, generation, activeIndex: listActiveIndex, onKeydown: onListKeydown } = useWindowedListNav({
  source: () => props.items,
  count: () => (isGridView.value ? 0 : props.items.length),
  onActivate: (i, openInNewTab) => onSelect(props.items[i]!, openInNewTab),
})

// The grid views (cards, tiles) are drop-in swaps for each other: each owns its
// own highlight and keyboard navigation.
const gridRef = ref<InstanceType<typeof BookCatalogSearchCards> | null>(null)
const gridComponent = computed(() =>
  props.view === 'tiles' ? BookCatalogSearchTiles : BookCatalogSearchCards,
)

// Switching view carries the highlight across rather than dropping it. The list
// index lives here for the life of the results, so without this the highlight
// would vanish on the way out and a stale one would reappear on the way back.
// Pre-flush: on the way out the grid is still mounted; on the way in it mounts
// after, so its index is set on the next tick.
watch(
  () => props.view,
  (view, oldView) => {
    if (view !== 'list' && oldView !== 'list') {
      // Grid to grid: the old grid is still mounted, so read its index first.
      const index = gridRef.value?.focusedIndex ?? -1
      nextTick(() => {
        if (gridRef.value) gridRef.value.focusedIndex = index
      })
    } else if (view !== 'list') {
      const index = listActiveIndex.value
      nextTick(() => {
        if (gridRef.value) gridRef.value.focusedIndex = index
      })
    } else listActiveIndex.value = gridRef.value?.focusedIndex ?? -1
  },
)

const itemTitle = (item: SearchFsItem) =>
  item.kind === 'file'
    ? fileTitle(item.file)
    : item.book.title

/** A table-of-contents hit's section path, shown after the title in its own colour. */
const itemToc = (item: SearchFsItem) => (item.kind === 'toc' ? dotPath(item.tocPath) : '')

function itemTooltip(item: SearchFsItem): string {
  if (item.kind === 'file') return withNewTabHint(item.file.path, OPEN_IN_NEW_TAB_HINT_HE)
  // The row as shown, in full, one thing per line: title, the matched section, author, categories.
  const parts = [itemTitle(item), itemToc(item), item.book.authors?.trim(), dotPath(item.book.parentPath)].filter(Boolean)
  return withNewTabHint(parts.join('\n'), OPEN_IN_NEW_TAB_HINT_HE)
}

function onSelect(item: SearchFsItem, openInNewTab = false) {
  if (item.kind === 'file') emit('selectFile', item.file, openInNewTab)
  else if (item.kind === 'toc') emit('selectToc', item, openInNewTab)
  else emit('selectBook', item.book, openInNewTab)
}

/** Second line: the book's author and catalog folder (one dot-separated list), or the file's folder on disk. */
const itemPath = (item: SearchFsItem) =>
  item.kind === 'file'
    ? fileFolder(item.file)
    : [item.book.authors?.trim(), dotPath(item.book.parentPath)].filter(Boolean).join(' · ')

/** The extra library a book comes from, for the badge; '' for the main library, files and the main library's hits. */
const itemLibrary = (item: SearchFsItem) => (item.kind === 'file' ? '' : item.book.library?.trim() ?? '')

defineExpose({
  onSearchInputKeydown: (event: KeyboardEvent) =>
    isGridView.value ? !!gridRef.value?.onSearchInputKeydown(event) : onListKeydown(event),
})

function selectListItem(i: number, event?: MouseEvent) {
  listActiveIndex.value = i
  onSelect(props.items[i]!, wantsNewTab(event))
}
</script>

<template>
  <p v-if="!items.length && !searching" class="empty">{{ $t('bookCatalog.noResults') }}</p>
  <div v-else-if="view === 'list'" class="scroller">
    <!-- Windowed: results are never capped (a one-letter title search is thousands), so only
         the rows near the viewport exist. -->
    <WindowedScroller ref="windowedScroller" :key="generation" :count="items.length" class="windowed">
      <template #row="{ index }">
        <div v-if="items[index]" class="row" data-nav-item :title="itemTooltip(items[index]!)">
          <div
            class="fs-item"
            :class="{ 'is-focused': listActiveIndex === index }"
            @mousedown.prevent
            @click="selectListItem(index, $event)"
            @auxclick.middle="selectListItem(index, $event)"
          >
            <span v-if="items[index]!.kind === 'file'" class="icon file-icon" :style="{ color: fileIcon((items[index] as FileSearchFsItem).file).color }">
              <component :is="fileIcon((items[index] as FileSearchFsItem).file).icon20" />
            </span>
            <span v-else class="icon"><IconLibraryGradient /></span>
            <span class="item-text">
              <span class="item-title">{{ itemTitle(items[index]!) }}<span v-if="itemToc(items[index]!)" class="item-toc"> · {{ itemToc(items[index]!) }}</span></span>
              <span v-if="itemPath(items[index]!) || itemLibrary(items[index]!)" class="item-path"><span v-if="itemLibrary(items[index]!)" class="library-badge">{{ itemLibrary(items[index]!) }}</span>{{ itemPath(items[index]!) }}</span>
            </span>
          </div>
        </div>
      </template>
    </WindowedScroller>
  </div>
  <component
    :is="gridComponent"
    v-else
    ref="gridRef"
    :items="items"
    @select="onSelect"
  />
</template>

<style scoped>
.empty {
  color: var(--text-secondary);
  font-size: 14px;
  text-align: center;
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
}
.scroller {
  height: 100%;
}
.scroller > :deep(.windowed) {
  height: 100%;
}
/* Same row look as the HebrewBooks list: rounded cards inset from the page edge (start side
   lines up with the search field), a small gap from the scrollbar on the end side. */
.row {
  padding-inline: var(--page-gutter, 12px) 6px;
}
.fs-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 5px 10px;
  min-height: 42px;
  cursor: pointer;
  box-sizing: border-box;
  border-radius: 6px;
  transition: background-color 0.12s;
}
.fs-item:hover {
  background: var(--hover-bg);
}
.fs-item:active {
  background: var(--active-bg);
}
/* Keyboard highlight: a neutral grey fill. */
.fs-item.is-focused {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.icon {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  font-size: 20px;
}
.icon svg {
  color: #B5451B;
}
/* The file's own colour is set on the span; the theme pins svg colour, so inherit it. */
.file-icon svg {
  color: inherit;
}
.item-text {
  display: flex;
  flex-direction: column;
  flex: 1;
  gap: 0;
  min-width: 0;
}
.item-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
  flex-shrink: 0;
  max-width: 100%;
}
/* The matched section: same look as the title, just slightly greyed out. */
.item-toc {
  color: color-mix(in srgb, var(--text-primary) 62%, transparent);
}
/* The extra library a book comes from: a small pill before the author and categories (as in the list view). */
.library-badge {
  display: inline-block;
  margin-inline-end: 6px;
  padding: 0 6px;
  border-radius: 8px;
  font-size: 10px;
  line-height: 1.5;
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
}
.item-path {
  font-size: 11px;
  color: var(--text-secondary);
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

</style>
