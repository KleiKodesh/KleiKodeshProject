<script lang="ts">
let instanceCount = 0
</script>

<script setup lang="ts">
import { documentIcon } from '@/utils/documentIcons'

/** The Websites & add-ins destination: the globe as is, a small filled puzzle piece on top of it. */
const globe = documentIcon('globe')
// One id per instance: url(#id) takes the document's first match, and a hidden copy would leave the others unfilled.
const gradientId = `websites-nav-puzzle-gradient-${++instanceCount}`
</script>

<template>
  <span class="websites-nav-icon">
    <component :is="globe.icon24" />
    <!-- Fluent's filled puzzle piece in the settings icon's gray gradient (fluent-color IconSettings24). -->
    <svg class="websites-nav-icon__puzzle" viewBox="0 0 16 16" aria-hidden="true">
      <defs>
        <linearGradient :id="gradientId" x1="11.1" x2="3.9" y1="14" y2="2.7" gradientUnits="userSpaceOnUse">
          <stop stop-color="#70777D" />
          <stop offset="1" stop-color="#B9C0C7" />
        </linearGradient>
      </defs>
      <path :fill="`url(#${gradientId})`" d="M9 1a2 2 0 0 0-2 2H5.5A1.5 1.5 0 0 0 4 4.5V6a2 2 0 0 0 0 4v1.5A1.5 1.5 0 0 0 5.5 13H7a2 2 0 0 0 4 0h1.5a1.5 1.5 0 0 0 1.5-1.5V9h-1a1 1 0 1 1 0-2h1V4.5A1.5 1.5 0 0 0 12.5 3H11a2 2 0 0 0-2-2" />
    </svg>
  </span>
</template>

<style scoped>
.websites-nav-icon {
  position: relative;
  display: inline-flex;
  flex-shrink: 0;
  /* Parents' scoped `svg` size rules can't reach svgs inside this component: the rail
     passes its glyph size, everywhere else the icon follows font-size like a 1em glyph. */
  width: var(--nav-glyph-size, 1em);
  height: var(--nav-glyph-size, 1em);
}
.websites-nav-icon > svg:first-child {
  width: 100%;
  height: 100%;
  /* The item's colour is set on this wrapper; theme.css's global `svg { color }` would cut the globe off from it. */
  color: inherit;
}
/* Beats the rail's `.nav-btn svg` size rule. */
.websites-nav-icon .websites-nav-icon__puzzle {
  position: absolute;
  /* The globe glyph sits ~2px inside its 24px box: sit partly off its bottom-left and overlap it. */
  left: -12.5%;
  bottom: -12.5%;
  width: 75%;
  height: 75%;
}
</style>
