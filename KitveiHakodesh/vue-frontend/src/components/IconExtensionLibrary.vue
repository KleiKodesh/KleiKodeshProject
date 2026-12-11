<!--
  The book glyph of a book from an extra library (a database added in Settings > Library): the
  usual book (IconLibraryGradient, in the surrounding book colour) with a small green database
  badge at its bottom-left corner. Everything is attributes and there is exactly one <svg>, which
  the native tab strip's rasterizer (rasterizeTabIcons) reads back.
-->
<script setup lang="ts">
import { EXTENSION_LIBRARY_COLOR } from '@/utils/extensionLibrary'
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 36 36">
    <g transform="translate(36 0) scale(-1 1)" fill="currentColor">
      <path d="M10 5.2h18v1.55H10z" />
      <path d="M29 8H9.86A1.89 1.89 0 0 1 8 6a2 2 0 0 1 1.86-2H29a1 1 0 1 0 0-2H9.86A4 4 0 0 0 6 6a4 4 0 0 0 0 .49a1 1 0 0 0 0 .24V30a4 4 0 0 0 3.86 4H29a1 1 0 0 0 1-1V9.07A1.07 1.07 0 0 0 29 8" />
    </g>
    <!-- The database badge: a white halo keeps it apart from the book under it. -->
    <g :fill="EXTENSION_LIBRARY_COLOR" stroke="#fff" stroke-width="1.5" paint-order="stroke">
      <path d="M1 21.5v10c0 2.2 3.4 3.8 7.5 3.8s7.5-1.6 7.5-3.8v-10z" />
      <ellipse cx="8.5" cy="21.5" rx="7.5" ry="3.2" />
    </g>
    <path d="M1.8 26.5c0 1.9 3 3.3 6.7 3.3s6.7-1.4 6.7-3.3" fill="none" stroke="#fff" stroke-width="1.1" />
  </svg>
</template>
