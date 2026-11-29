<script setup lang="ts">
// `gap` is the spacing between everything in the pill. It is a prop rather than a
// per-caller CSS override because it is the ONLY spacing inside the pill: nothing
// in here carries a margin, so one value keeps the contents evenly spaced however
// many controls a page slots in. Pages with a control at each end want it tighter
// than the default.
withDefaults(defineProps<{ gap?: string }>(), { gap: '6px' })
</script>

<template>
  <div class="top-search-bar">
    <div class="search-inner" :class="{ 'has-left': $slots.left, 'has-right': $slots.right }" :style="{ gap }">
      <div v-if="$slots.left" class="slot-left"><slot name="left" /></div>
      <slot />
      <div v-if="$slots.right" class="slot-right"><slot name="right" /></div>
    </div>
  </div>
</template>

<style scoped>
.top-search-bar {
  /* Spacing and border follow the PDF side panel's search box
     (PdfReaderSearchResults .search-box / .search-field). */
  padding: var(--page-bar-padding, 10px 12px 4px);
  /* No toolbar band and no divider: the bar sits directly on the page surface and
     the search field's own pill is the only chrome. */
  flex-shrink: 0;
}
/* The pill shape/fill/border come from the global `.search-inner` rule (main.css):
   the field keeps its standard --input-bg fill so it reads as a distinct control
   against the page behind it (theme-aware, matching the app's other search
   fields). With the bar itself now transparent,
   this pill is what makes the control visible. Scoped, so the other search bars
   (home, TOC, commentary, filters) are untouched. */
.search-inner {
  /* gap comes from the `gap` prop (inline), so a caller can tighten it without
     restating any of the rest. */
  padding: 0 8px;
  border-radius: 8px;
  /* The fill of a hovered button (the rail's, main.css button:hover), not the input fill. */
  background: var(--hover-bg);
  /* Fill only, like the button: an outline made it read a size larger than the button beside it. */
  border-color: transparent;
  /* The bar owns its height, so every page that uses it gets the same one. Without
     this the pill just took the height of its tallest child, which differs per page
     — a page with 20px icon buttons in its slots came out taller than one with only
     an input. Callers should not need to restate this. */
  /* --page-search-height / --page-search-font: a host may set them to shrink the bar (none does now). */
  height: var(--page-search-height, 28px);
}
/* Also the bar's, not the page's: the field's type size is part of the control.
   Fill/border/outline/placeholder colors come from the global `.search-inner input`
   rule in main.css, so a caller's slotted input needs no styling of its own beyond
   `flex: 1` and its text direction. */
.search-inner :slotted(input) {
  font-size: var(--page-search-font, 13px);
}
/* A button at an end sits near the edge: the pill's padding would add to its own empty space. */
.search-inner.has-left {
  padding-inline-start: 3px;
}
.search-inner.has-right {
  padding-inline-end: 3px;
}
.slot-left {
  display: flex;
  align-items: center;
  gap: inherit;
  flex-shrink: 0;
}
/* Same gap as the pill's, so buttons in an end slot sit exactly as far apart as
   everything else in the bar — one spacing value for the whole control, not one
   between the slots and a tighter one inside them. */
.slot-right {
  display: flex;
  align-items: center;
  gap: inherit;
  flex-shrink: 0;
}
</style>
