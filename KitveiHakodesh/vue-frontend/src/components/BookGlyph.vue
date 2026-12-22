<!--
  A book's glyph: the book for the main library, the book with a database badge in its library's colour for a book from an
  extra library (Settings > Library). Every book list uses it, so the two are told apart everywhere. In the notebooks
  catalog every book is a notebook and shows the notebook icon.
-->
<script setup lang="ts">
import IconExtensionLibrary from '@/components/IconExtensionLibrary.vue'
import IconLibraryGradient from '@/components/IconLibraryGradient.vue'
import { extensionLibraryColor, extensionLibrarySlot, isExtensionLibraryId } from '@/utils/extensionLibrary'
import { documentIcon } from '@/utils/documentIcons'
import { useCatalogBooksAsNotebooks } from '@/features/book-catalog/catalogBooksAsNotebooks'

defineProps<{ bookId?: number }>()
const asNotebooks = useCatalogBooksAsNotebooks()
const notebookIcon = documentIcon('notebooks')
</script>

<template>
  <component :is="notebookIcon.icon20" v-if="asNotebooks" :style="{ color: notebookIcon.color }" />
  <IconExtensionLibrary v-else-if="isExtensionLibraryId(bookId)" :badge-color="extensionLibraryColor(extensionLibrarySlot(bookId!))" />
  <IconLibraryGradient v-else />
</template>
