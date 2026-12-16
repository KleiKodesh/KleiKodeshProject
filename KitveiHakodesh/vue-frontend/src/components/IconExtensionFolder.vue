<!--
  The folder glyph of a category that comes from an extra library: the usual folder (Fluent
  Folder20Filled / FolderOpen20Filled, in the surrounding folder colour) with the library's badge.
-->
<script setup lang="ts">
import ExtensionLibraryBadge from '@/components/ExtensionLibraryBadge.vue'

defineProps<{ badgeColor: string; open?: boolean }>()
</script>

<template>
  <svg aria-hidden="true" role="img" width="1em" height="1em" viewBox="0 0 36 36">
    <!-- The Fluent paths are drawn on a 20x20 grid. -->
    <g transform="scale(1.8)" fill="currentColor">
      <path v-if="open" d="M4.5 3A2.5 2.5 0 0 0 2 5.5v6.971l1.568-2.716A3.5 3.5 0 0 1 6.6 8.005H16V7.5A2.5 2.5 0 0 0 13.5 5H9.707l-1.56-1.56A1.5 1.5 0 0 0 7.085 3zm-.066 7.255A2.5 2.5 0 0 1 6.6 9.005h10.396c1.54 0 2.502 1.666 1.732 3l-2.162 3.745A2.5 2.5 0 0 1 14.4 17H4.004c-1.54 0-2.502-1.667-1.732-3z" />
      <path v-else d="M2 5.5A2.5 2.5 0 0 1 4.5 3h2.482c.464 0 .91.184 1.238.513l1.28 1.28l-2.06 2.06A.5.5 0 0 1 7.085 7H2zM2 8v6.5A2.5 2.5 0 0 0 4.5 17h11a2.5 2.5 0 0 0 2.5-2.5v-7A2.5 2.5 0 0 0 15.5 5h-4.793l-2.56 2.56A1.5 1.5 0 0 1 7.085 8z" />
    </g>
    <ExtensionLibraryBadge :color="badgeColor" />
  </svg>
</template>
