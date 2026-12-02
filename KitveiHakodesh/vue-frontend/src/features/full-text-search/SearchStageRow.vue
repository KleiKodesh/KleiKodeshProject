<script setup lang="ts">
/** split: two spans, the first at the search bar's side, the second at the filter toggle's side. */
defineProps<{ split?: boolean }>()
</script>

<template>
  <!-- The status line above a search's results - the library's and the folder search's alike.
       Always reserved (fixed height) so the results never jump when the text hides. -->
  <div class="search-stage-row" :class="{ 'search-stage-row--split': split }" aria-live="polite"><slot /></div>
</template>

<style scoped>
.search-stage-row {
  /* Text sits at the left edge (the row is RTL, so `end` = left). */
  text-align: end;
  height: 14px;
  flex-shrink: 0;
  line-height: 14px;
  /* Physical: extra inset on the left nudges the left-aligned text rightward. */
  padding: 0 12px 0 18px;
  font-size: 11px;
  color: var(--text-secondary);
  opacity: 0.75;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.search-stage-row--split {
  display: flex;
  justify-content: space-between;
}
.search-stage-row :slotted(.search-stage-count) {
  unicode-bidi: isolate;
  direction: ltr;
}
.search-stage-row :slotted(span + span) {
  margin-inline-start: 12px;
}
</style>
