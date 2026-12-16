<!--
  The badge of an extra library (a database added in Settings > Library): a circle in the library's
  colour with a white plus, at the bottom-left of a 36x36 icon; the white halo keeps it apart from
  the icon. Drawn INSIDE the icon's own <svg> (IconExtensionLibrary, IconExtensionFolder).
-->
<script setup lang="ts">
defineProps<{ color: string }>()
</script>

<template>
  <g>
    <circle cx="8.5" cy="27.5" r="7.5" :fill="color" stroke="#fff" stroke-width="1.5" />
    <path d="M8.5 23.5v8M4.5 27.5h8" stroke="#fff" stroke-width="2.2" stroke-linecap="round" />
  </g>
</template>
