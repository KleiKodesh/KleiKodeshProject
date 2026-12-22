<!--
  The badge of an extra library (a database added in Settings > Library): a small database
  cylinder in the library's own colour (one colour per added library, extensionLibraryColor), at
  the bottom-left of a 36x36 icon; the white halo keeps it apart from the icon. Drawn INSIDE the
  icon's own <svg> (IconExtensionLibrary, IconExtensionFolder).
-->
<script setup lang="ts">
defineProps<{ color: string }>()
</script>

<template>
  <g>
    <!-- Body + top as one shape, with a white halo. -->
    <path
      d="M1.5 21c0-1.9 3.1-3.4 7-3.4s7 1.5 7 3.4v10.6c0 1.9-3.1 3.4-7 3.4s-7-1.5-7-3.4z"
      :fill="color"
      stroke="#fff"
      stroke-width="1.5"
    />
    <!-- The top rim and one band, in white. -->
    <path d="M1.9 21c0 1.6 3 2.9 6.6 2.9s6.6-1.3 6.6-2.9M1.9 26.3c0 1.6 3 2.9 6.6 2.9s6.6-1.3 6.6-2.9" fill="none" stroke="#fff" stroke-width="1.2" />
  </g>
</template>
