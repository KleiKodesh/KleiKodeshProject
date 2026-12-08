<!--
  HebrewBooks search: the HebrewBooks glyph (IconHebrewBooks) with Fluent's search magnifier in its
  bottom corner, cut out of the book the way Fluent's own search icons (DocumentSearch, FolderSearch)
  cut theirs: a 5.5 ring around the lens and a gap along the handle. The magnifier path is Fluent's
  DocumentSearch24Filled one, so it matches the other search pages' icons exactly.

  currentColor and attributes only, like IconHebrewBooks (the native-strip rasterizer keeps it).
  The mask id is per instance.
-->
<script setup lang="ts">
import { useId } from 'vue'
const maskId = `hbs-cut-${useId()}`
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 24 24">
    <defs>
      <mask :id="maskId" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <!-- the book (IconHebrewBooks) -->
        <path
          fill="#fff"
          d="M2 4.75A2.25 2.25 0 0 1 4.25 2.5C7 2.5 9.8 3.5 12 6c2.2-2.5 5-3.5 7.75-3.5A2.25 2.25 0 0 1 22 4.75v9.45a1.5 1.5 0 0 1-.66 1.24l-8.49 5.76a1.5 1.5 0 0 1-1.7 0l-8.49-5.76A1.5 1.5 0 0 1 2 14.2z"
        />
        <g fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round">
          <path d="M12 8v11" />
          <path d="M10 8.9C8.4 7.2 6.6 6.2 4.6 5.9" />
          <path d="M14 8.9c1.6-1.7 3.4-2.7 5.4-3" />
          <path d="M10 12.2c-1.6-1.7-3.4-2.7-5.4-3" />
          <path d="M14 12.2c1.6-1.7 3.4-2.7 5.4-3" />
        </g>
        <!-- room for the magnifier: the lens ring and the handle -->
        <circle cx="6.5" cy="16.5" r="5.5" fill="#000" />
        <path d="M8.6 18.6l3.7 3.7" stroke="#000" stroke-width="3" stroke-linecap="round" />
      </mask>
    </defs>
    <rect width="24" height="24" fill="currentColor" :mask="`url(#${maskId})`" />
    <!-- Fluent's magnifier -->
    <path
      fill="currentColor"
      d="M6.5 21a4.5 4.5 0 0 0 2.607-.832l2.613 2.612a.75.75 0 1 0 1.06-1.06l-2.612-2.613A4.5 4.5 0 1 0 6.5 21m0-1.5a3 3 0 1 1 0-6a3 3 0 0 1 0 6"
    />
  </svg>
</template>
