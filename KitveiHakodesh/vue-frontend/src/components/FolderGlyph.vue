<!--
  A catalog folder's glyph: the plain folder, or the folder with a database badge in its library's
  colour when the folder exists only in an extra library (Settings > Library). A folder the main
  library also has keeps the main library's id, so it stays plain. The books' twin is BookGlyph.
-->
<script setup lang="ts">
import { IconFolder20Filled, IconFolderOpen20Filled } from '@iconify-prerendered/vue-fluent'
import IconExtensionFolder from '@/components/IconExtensionFolder.vue'
import { extensionLibraryColor, extensionLibrarySlot, isExtensionLibraryId } from '@/utils/extensionLibrary'

defineProps<{ folderId: number; open?: boolean }>()
</script>

<template>
  <IconExtensionFolder v-if="isExtensionLibraryId(folderId)" :badge-color="extensionLibraryColor(extensionLibrarySlot(folderId))" :open="open" />
  <IconFolderOpen20Filled v-else-if="open" />
  <IconFolder20Filled v-else />
</template>
