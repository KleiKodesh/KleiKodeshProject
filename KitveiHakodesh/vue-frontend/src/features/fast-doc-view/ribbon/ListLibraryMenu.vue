<script setup lang="ts">
/** The list button's menu: the bullet, numbering and multilevel libraries one under the other (Word has a button for each). */
import ParagraphListGallery, { type ListGalleryChoice } from './ParagraphListGallery.vue'

export interface ListLibrary {
  title: string
  choices: ListGalleryChoice[]
  current: string | null
  testId: string
  onPick: (key: string) => void
}
defineProps<{ libraries: ListLibrary[] }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <div class="list-libraries" dir="rtl">
    <section v-for="library in libraries" :key="library.testId" :aria-label="library.title">
      <div class="library-title">{{ library.title }}</div>
      <ParagraphListGallery :choices="library.choices" :current="library.current" :test-id="library.testId" :on-pick="library.onPick" @close="emit('close')" />
    </section>
  </div>
</template>

<style scoped>
.library-title { padding: 4px 6px 0; font-size: 11px; color: var(--text-secondary); }
</style>
