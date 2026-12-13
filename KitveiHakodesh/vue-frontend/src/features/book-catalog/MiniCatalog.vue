<script setup lang="ts">
/**
 * The catalog page in a small list, for pickers inside other pages: a commentary panel's
 * book tab (openBook) and the user space's add-from-catalog dropdown (folderPicker).
 * As wide as its rows (at least --mini-catalog-min-width), compact rows.
 */
import { computed, defineAsyncComponent, ref } from 'vue'
import type { BookRow } from '@/webview-host/queries.types'
import type { CategoryNode } from './bookCatalogTree'

defineProps<{
  openBook?: (book: Pick<BookRow, 'id' | 'title'>, openInNewTab: boolean) => void
  folderPicker?: boolean
}>()

// Loaded only when a picker first opens.
const BookCatalogPage = defineAsyncComponent(() => import('./BookCatalogPage.vue'))
const page = ref<{ path: CategoryNode[] } | null>(null)
/** The open folder chain (empty at the top). */
const path = computed<CategoryNode[]>(() => page.value?.path ?? [])
defineExpose({ path })
</script>

<template>
  <BookCatalogPage ref="page" class="mini-catalog" embedded :open-book="openBook" :folder-picker="folderPicker" />
</template>

<style scoped>
.mini-catalog {
  flex: 1;
  min-height: 0;
  width: max-content;
  min-width: var(--mini-catalog-min-width, 180px);
  max-width: 100%;
}
/* The rows set the width: the search bar (its field has a wide default size) adds none of its own. */
.mini-catalog :deep(.top-search-bar) {
  contain: inline-size;
}
/* Every row counts toward the width, not only the ones drawn so far. */
.mini-catalog :deep(.fs-item) {
  content-visibility: visible;
  min-height: 26px;
  padding-block: 2px;
  /* The tree's depth indent (--level), on the compact scale. */
  padding-inline: calc(6px + var(--level, 0) * 14px) 6px;
  gap: 6px;
  border-radius: 4px;
}
.mini-catalog :deep(.tree-items .fs-item),
.mini-catalog :deep(.sticky-path .fs-item) {
  height: 26px;
}
.mini-catalog :deep(.list-items),
.mini-catalog :deep(.row) {
  padding-inline: 4px;
}
.mini-catalog :deep(.icon) {
  font-size: 16px;
}
.mini-catalog :deep(.title),
.mini-catalog :deep(.item-title) {
  font-size: 12px;
}
.mini-catalog :deep(.info),
.mini-catalog :deep(.item-path) {
  font-size: 10.5px;
  line-height: 1.2;
}
</style>
