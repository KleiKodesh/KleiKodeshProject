<script setup lang="ts">
import { ref } from 'vue'
import { IconFilter20Regular } from '@iconify-prerendered/vue-fluent'

/**
 * The filter button beside the search bar on a search page's empty card (library search, personal
 * files search). The page opens its filter panel on `toggle`; `el` is what the panel hangs from.
 */
defineProps<{ label: string; active?: boolean; expanded?: boolean; iconOnly?: boolean }>()
const emit = defineEmits<{ toggle: [] }>()
const el = ref<HTMLElement | null>(null)
defineExpose({ el })
</script>

<template>
  <button
    ref="el"
    class="card-filter-btn c-pointer hover-bg"
    :class="{ 'filter-active': active }"
    :aria-expanded="expanded"
    :title="label"
    @click.stop="emit('toggle')"
  >
    <IconFilter20Regular />
    <span v-if="!iconOnly" class="card-filter-label">{{ label }}</span>
  </button>
</template>

<style scoped>
.card-filter-btn {
  display: flex;
  /* The icon on the left, the label after it (the page is RTL). */
  flex-direction: row-reverse;
  align-items: center;
  align-self: center;
  gap: 6px;
  /* Same size as the search bar's pill (TopSearchBar). */
  height: var(--page-search-height, 28px);
  /* The bar's padding is 10px above, 4px below: its pill sits 3px under the row's middle. */
  /* The side panel's bar padding is 4px above, 6px below (--page-bar-padding): there the pill sits 1px above the middle. */
  margin-top: var(--page-filter-btn-margin-top, 6px);
  /* Outer edge lines up with the search bar's pill (TopSearchBar's 12px inline padding). */
  margin-inline: 0 12px;
  padding: 0 8px;
  box-sizing: border-box;
  /* The search bar's pill (TopSearchBar): same fill, no outline, same corners. */
  background: var(--hover-bg);
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: var(--page-search-font, 13px);
  color: var(--text-primary);
  white-space: nowrap;
  cursor: pointer;
  /* Shrinks beside the bar (the label ellipsizes) instead of running off the card. */
  flex: 0 1 auto;
  min-width: 0;
  max-width: 40%;
  overflow: hidden;
}
.card-filter-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.card-filter-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-filter-btn :deep(svg) {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--text-secondary);
}
.card-filter-btn.filter-active :deep(svg:first-child) {
  color: var(--accent-color);
}
</style>
