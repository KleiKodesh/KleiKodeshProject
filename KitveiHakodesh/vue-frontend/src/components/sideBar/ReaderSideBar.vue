<script setup lang="ts" generic="Id extends string">
import { useAttrs } from 'vue'
import SidePanel from '@/components/SidePanel.vue'
import ReaderSideModes from './ReaderSideModes.vue'
import type { ReaderSideMode } from './readerSideBarTypes'

/**
 * The readers' side bar - one component for the PDF view, the book view and FastDocView: the
 * side panel (inline or floating, SidePanel) with a tab strip on top and the chosen tab's content
 * below (the default slot, given the mode). The page keeps the sash beside it and decides when
 * it shows (v-if), as with SidePanel.
 */
defineOptions({ inheritAttrs: false })
defineProps<{
  modes: readonly ReaderSideMode<Id>[]
  isOverlay: boolean
  toggleButtonEl?: HTMLElement | null
}>()
const mode = defineModel<Id>('mode', { required: true })
const emit = defineEmits<{ close: [] }>()
defineSlots<{ default(props: { mode: Id }): unknown }>()
const attrs = useAttrs()
</script>

<template>
  <SidePanel v-bind="attrs" :toggle-button-el="toggleButtonEl" :is-overlay="isOverlay" @close="emit('close')">
    <div class="reader-side-bar">
      <ReaderSideModes v-model="mode" :modes="modes" />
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
