<script setup lang="ts">
import { ref, watch, markRaw } from 'vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import { extensionLibraryIcon } from '@/components/extensionLibraryIcons'
import { isExtensionLibraryId } from '@/utils/extensionLibrary'
import HomeSuggestionCard from '@/features/home/HomeSuggestionCard.vue'
import type { HomeSuggestionCard as CardData } from '@/features/home/homeSuggestionCard'
import type { BookCatalogSearchSource, SearchFsItem } from './useBookCatalogSearch'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import WindowedCardGrid from '@/components/WindowedCardGrid.vue'
import { dotPath } from './dotPath'
import { bookTagsLine } from './bookTagsLine'
import { fileIcon, fileTitle, fileFolder } from './fsItemFileIcon'
import { fileActions } from './fileActions'
import { formatHebrewDay } from '@/utils/hebrewDateTime'
import { useCatalogBooksAsNotebooks } from './catalogBooksAsNotebooks'
import { documentIcon } from '@/utils/documentIcons'

// Drop-in replacement for BookCatalogSearch.Tiles.vue: same props, emits and
// exposed keyboard hook, rendered with the browse view's card look
// (BookCatalogView.Cards.vue).
const props = defineProps<{ source: BookCatalogSearchSource }>()
const emit = defineEmits<{ select: [SearchFsItem, boolean] }>()

// Windowed: results are never capped, so only the lines of cards near the viewport exist.
const gridRef = ref<InstanceType<typeof WindowedCardGrid> | null>(null)
const asNotebooks = useCatalogBooksAsNotebooks()
const NOTEBOOK = documentIcon('notebooks')
// the notebooks catalog: every book is a notebook
const BOOK_ICON = asNotebooks ? markRaw(NOTEBOOK.icon20) : markRaw(IconLibraryGradient)
const BOOK_COLOR = asNotebooks ? NOTEBOOK.color : '#B5451B'

const itemTitle = (item: SearchFsItem) =>
  item.kind === 'file'
    ? fileTitle(item.file)
    : item.kind === 'toc'
    ? `${item.book.title} · ${dotPath(item.tocPath)}`
    // Full title: in results the " על <book>" tail is often what tells look-alike books apart.
    : item.book.title

// Same shape as the search list row: author in the title, folder path below. Built per RENDERED
// card, never for all hits: reading a hit's book (title, authors, path) is what asks for its
// details, and results are never capped.
function cardAt(i: number): CardData {
  const item = props.source.itemAt(i)
  if (!item) return { key: `pending-${i}`, title: '', path: '', icon: BOOK_ICON, color: BOOK_COLOR, open: () => {} }
  return {
    key: item.uid,
    title: itemTitle(item),
    // A book's second line (info) is TAGS, not its full path: folders + author, minus what the title says (bookTagsLine). Path stays empty.
    path: item.kind === 'file' ? fileFolder(item.file) : '',
    // A file's: its modified date and the folder it is in (the full path is in the tooltip).
    info: item.kind === 'file' ? [formatHebrewDay(item.file.modifiedDate), fileFolder(item.file).split(/[\\/]/).pop()].filter(Boolean).join(' · ') : bookTagsLine(item.book.title, item.book.authors, item.book.parentPath) || undefined,
    tooltipExtra: item.kind === 'file' ? item.file.path : item.book.library?.trim() || undefined,
    icon: item.kind === 'file' ? markRaw(fileIcon(item.file).icon20) : !asNotebooks && isExtensionLibraryId(item.book.id) ? extensionLibraryIcon(item.book.id) : BOOK_ICON,
    color: item.kind === 'file' ? fileIcon(item.file).color : BOOK_COLOR,
    extraActions: item.kind === 'file' ? fileActions(item.file.path) : undefined,
    open: (openInNewTab) => {
      focusedIndex.value = i
      emit('select', item, openInNewTab)
    },
  }
}

// Combobox model: DOM focus stays in the page's search input, which forwards its
// keydown here. Nothing here may take focus.
const { activeIndex: focusedIndex, onKeydown } = useInputListNavigation({
  getCount: () => props.source.count.value,
  onActivate: (i, openInNewTab) => { const item = props.source.itemAt(i); if (item) emit('select', item, openInNewTab) },
  // Most cards have no element: the grid's scroller lands on the highlighted one's line.
  scrollIntoView: (index) => gridRef.value?.revealIndex(index),
  getColumnsPerRow: () => gridRef.value?.columns ?? 1,
})

watch(
  () => props.source.listKey.value,
  () => {
    focusedIndex.value = -1
  },
)

defineExpose({
  onSearchInputKeydown: (event: KeyboardEvent) => onKeydown(event),
  /** Read/written by the parent to carry the highlight across a view switch. */
  focusedIndex,
})
</script>

<template>
  <WindowedCardGrid ref="gridRef" class="catalog-cards" :count="props.source.count.value" view="cards" :list-key="props.source.listKey.value" :ensure-items="props.source.ensureRows" stretch @mousedown.prevent>
    <template #item="{ index }">
      <HomeSuggestionCard :card="cardAt(index)" long-title-takes-info :class="{ 'is-focused': focusedIndex === index }" />
    </template>
  </WindowedCardGrid>
</template>

<style scoped>
/* Title and path each wrap to at most 2 lines, then end with an ellipsis - as the browse cards (BookCatalogView.Cards.vue). */
.catalog-cards :deep(.card-title),
.catalog-cards :deep(.card-path) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  white-space: normal;
  overflow: hidden;
  overflow-wrap: anywhere;
}
/* A long title takes the info line's room: up to 3 lines (HomeSuggestionCard longTitleTakesInfo). */
.catalog-cards :deep(.card-title.is-long) {
  -webkit-line-clamp: 3;
  line-clamp: 3;
}
.is-focused :deep(.card-action) {
  opacity: 1;
  pointer-events: auto;
}
.is-focused :deep(.card) {
  background: color-mix(in srgb, var(--text-primary) 12%, var(--bg-primary));
}
</style>
