<!--
  The book glyph of a book from an extra library (a database added in Settings > Library): the
  usual book (IconLibraryGradient, in the surrounding book colour) with a small plus badge in
  the library's own colour (one colour per added library), at its bottom-left corner. Everything is attributes and there is exactly one <svg>, which
  the native tab strip's rasterizer (rasterizeTabIcons) reads back.
-->
<script setup lang="ts">
import { EXTENSION_LIBRARY_COLOR } from '@/utils/extensionLibrary'

/** The library's own badge colour (extensionLibraryColor); green when not given. */
withDefaults(defineProps<{ badgeColor?: string }>(), { badgeColor: EXTENSION_LIBRARY_COLOR })
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 36 36">
    <g transform="translate(36 0) scale(-1 1)" fill="currentColor">
      <path d="M10 5.2h18v1.55H10z" />
      <path d="M29 8H9.86A1.89 1.89 0 0 1 8 6a2 2 0 0 1 1.86-2H29a1 1 0 1 0 0-2H9.86A4 4 0 0 0 6 6a4 4 0 0 0 0 .49a1 1 0 0 0 0 .24V30a4 4 0 0 0 3.86 4H29a1 1 0 0 0 1-1V9.07A1.07 1.07 0 0 0 29 8" />
    </g>
    <!-- The badge: a circle in the library's colour with a white plus; the white halo keeps it apart from the book. -->
    <circle cx="8.5" cy="27.5" r="7.5" :fill="badgeColor" stroke="#fff" stroke-width="1.5" />
    <path d="M8.5 23.5v8M4.5 27.5h8" stroke="#fff" stroke-width="2.2" stroke-linecap="round" />
  </svg>
</template>
