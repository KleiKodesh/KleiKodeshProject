<script setup lang="ts">
import { ref, watch, markRaw } from 'vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import HomeSuggestionCard from '@/features/home/HomeSuggestionCard.vue'
import type { HomeSuggestionCard as CardData } from '@/features/home/homeSuggestionCard'
import type { BookCatalogSearchSource, SearchFsItem } from './useBookCatalogSearch'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import WindowedCardGrid from '@/components/WindowedCardGrid.vue'
import { dotPath } from './dotPath'
import { stripCommentaryTarget } from './stripCommentaryTarget'
import { fileIcon, fileTitle, fileFolder } from './fsItemFileIcon'

// Drop-in replacement for BookCatalogSearch.Tiles.vue: same props, emits and
// exposed keyboard hook, rendered with the browse view's card look
// (BookCatalogView.Cards.vue).
const props = defineProps<{ source: BookCatalogSearchSource }>()
const emit = defineEmits<{ select: [SearchFsItem, boolean] }>()

// Windowed: results are never capped, so only the lines of cards near the viewport exist.
const gridRef = ref<InstanceType<typeof WindowedCardGrid> | null>(null)
const BOOK_ICON = markRaw(IconLibraryGradient)

const itemTitle = (item: SearchFsItem) =>
  item.kind === 'file'
    ? fileTitle(item.file)
    : item.kind === 'toc'
    ? `${item.book.title} · ${dotPath(item.tocPath)}`
    : stripCommentaryTarget(item.book.title)

// Same shape as the search list row: author in the title, folder path below. Built per RENDERED
// card, never for all hits: reading a hit's book (title, authors, path) is what asks for its
// details, and results are never capped.
function cardAt(i: number): CardData {
  const item = props.source.itemAt(i)
  if (!item) return { key: `pending-${i}`, title: '', path: '', icon: BOOK_ICON, color: '#B5451B', open: () => {} }
  return {
    key: item.uid,
    title: itemTitle(item),
    // A book's second line (info) is author · categories; its tooltip lists the same once, so path stays empty.
    path: item.kind === 'file' ? fileFolder(item.file) : '',
    info: item.kind === 'file' ? undefined : [item.book.authors?.trim(), dotPath(item.book.parentPath)].filter(Boolean).join(' · ') || undefined,
    tooltipExtra: item.kind === 'file' ? undefined : item.book.library?.trim() || undefined,
    icon: item.kind === 'file' ? markRaw(fileIcon(item.file).icon20) : BOOK_ICON,
    color: item.kind === 'file' ? fileIcon(item.file).color : '#B5451B',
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
      <HomeSuggestionCard :card="cardAt(index)" :class="{ 'is-focused': focusedIndex === index }" />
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
.is-focused :deep(.card) {
  background: color-mix(in srgb, var(--text-primary) 12%, var(--bg-primary));
}
</style>
