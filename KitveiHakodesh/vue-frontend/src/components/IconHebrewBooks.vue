<!--
  HebrewBooks: a Fluent Filled glyph drawn from scratch on Fluent's own 24 grid (2..22 frame,
  rounded corners, 1.5 cut lines), after the site's favicon (public/images/HebrewBooks.png):
  an open book with rounded top corners, page tops curving down into the spine, the covers
  narrowing to a softened point. The spine and two page edges per side are cut out by a mask,
  so the cuts are real holes on any background.

  currentColor, so it takes its palette colour; everything is attributes (not CSS) so the
  native-strip rasterizer keeps it. The mask id is per instance: a shared id breaks once the
  first copy on the page is hidden.
-->
<script setup lang="ts">
import { useId } from 'vue'
const maskId = `hb-cut-${useId()}`
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 24 24">
    <defs>
      <mask :id="maskId" maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <!-- the book -->
        <path
          fill="#fff"
          d="M2 4.75A2.25 2.25 0 0 1 4.25 2.5C7 2.5 9.8 3.5 12 6c2.2-2.5 5-3.5 7.75-3.5A2.25 2.25 0 0 1 22 4.75v9.45a1.5 1.5 0 0 1-.66 1.24l-8.49 5.76a1.5 1.5 0 0 1-1.7 0l-8.49-5.76A1.5 1.5 0 0 1 2 14.2z"
        />
        <g fill="none" stroke="#000" stroke-width="1.5" stroke-linecap="round">
          <!-- spine -->
          <path d="M12 8v11" />
          <!-- page edges, following the top curves -->
          <path d="M10 8.9C8.4 7.2 6.6 6.2 4.6 5.9" />
          <path d="M14 8.9c1.6-1.7 3.4-2.7 5.4-3" />
          <path d="M10 12.2c-1.6-1.7-3.4-2.7-5.4-3" />
          <path d="M14 12.2c1.6-1.7 3.4-2.7 5.4-3" />
        </g>
      </mask>
    </defs>
    <rect width="24" height="24" fill="currentColor" :mask="`url(#${maskId})`" />
  </svg>
</template>
