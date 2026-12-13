<script setup lang="ts" generic="Id extends string">
import SidePanel from '@/components/SidePanel.vue'
import ReaderSideModes from './ReaderSideModes.vue'
import type { ReaderSideMode } from './readerSideBarTypes'

/**
 * The readers' side bar - one component for the PDF view, the book view and FastDocView: the
 * side panel (a dropdown from its toolbar button, SidePanel) with a tab strip on top and the
 * chosen tab's content below (the default slot, given the mode). The page decides when it
 * shows (v-if).
 */
defineProps<{
  modes: readonly ReaderSideMode<Id>[]
  toggleButtonEl?: HTMLElement | null
}>()
const mode = defineModel<Id>('mode', { required: true })
const emit = defineEmits<{ close: [] }>()
defineSlots<{ default(props: { mode: Id }): unknown }>()
</script>

<template>
  <SidePanel :toggle-button-el="toggleButtonEl" @close="emit('close')">
    <div class="reader-side-bar">
      <ReaderSideModes v-model="mode" :modes="modes" @close="emit('close')" />
      <slot :mode="mode" />
    </div>
  </SidePanel>
</template>

<style scoped>
.reader-side-bar {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 170px;
}
</style>
