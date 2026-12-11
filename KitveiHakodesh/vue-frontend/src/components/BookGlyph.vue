<!--
  A book's glyph: the book for the main library, a green database for a book from an extra
  library (Settings > Library). Every book list uses it, so the two are told apart everywhere.
-->
<script setup lang="ts">
import IconExtensionLibrary from '@/components/IconExtensionLibrary.vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import { isExtensionLibraryId } from '@/utils/extensionLibrary'

defineProps<{ bookId?: number }>()
</script>

<template>
  <IconExtensionLibrary v-if="isExtensionLibraryId(bookId)" />
  <IconLibraryGradient v-else />
</template>
