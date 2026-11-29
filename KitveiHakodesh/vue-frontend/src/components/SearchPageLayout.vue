<script setup lang="ts">
/**
 * The search-page frame: a search bar on top, the page's content filling the rest.
 * Catalog, HebrewBooks, file search, personal area and websites all use it (home does not).
 *
 * Spacing comes from two tokens, so a cramped host (the rail's side panel) tightens every
 * page at once by redefining them:
 *   --page-bar-padding  the bar's padding (TopSearchBar)
 *   --page-gutter       the content's side gutter (lists, grids, empty states)
 * The bar slot holds the page's TopSearchBar (or a bar built on it); the default slot is
 * the content, which keeps its own element (refs, scrolling) and takes the rest of the height.
 */
</script>

<template>
  <div class="search-page-layout">
    <slot name="bar" />
    <slot />
  </div>
</template>

<style scoped>
.search-page-layout {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--bg-primary);
}
</style>
