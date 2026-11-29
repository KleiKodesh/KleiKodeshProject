<script setup lang="ts">
/**
 * The side panels' search bar (book view / FastDocView / PDF TOC, PDF search tab): on top of
 * the panel, no separator. Its own component, apart from the pages' TopSearchBar, so the two
 * designs can differ. Slot the input in the default slot (flex: 1), pill buttons
 * (class="pill-btn", main.css) in #right.
 */
</script>

<template>
  <div class="side-panel-search-bar">
    <div class="search-inner">
      <slot />
      <div v-if="$slots.right" class="slot-right"><slot name="right" /></div>
    </div>
  </div>
</template>

<style scoped>
.side-panel-search-bar {
  flex-shrink: 0;
  padding: 5px 8px;
}
/* Pill buttons: soft corners, like the pill's. */
.slot-right :slotted(.pill-btn) {
  width: 19px;
  height: 19px;
  border-radius: 5px;
}
/* Shape/fill base: the global .search-inner rule (main.css). */
.search-inner {
  gap: 6px;
  height: 25px;
  box-sizing: border-box;
  padding: 0 3px 0 9px;
  border-radius: 8px;
  background: var(--hover-bg);
  border-color: transparent;
}
.search-inner :slotted(input) {
  font-size: 12px;
}
.slot-right {
  display: flex;
  align-items: center;
  gap: inherit;
  flex-shrink: 0;
}
</style>
