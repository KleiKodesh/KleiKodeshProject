<script setup lang="ts">
/**
 * The options button of the reading views' search bar (ReadingSearchBar) and its dropdown: the library search's own options
 * panel. The dropdown is drawn in the window's body, so a narrow pane does not clip it, and stays attached to the button.
 */
import { computed, ref, watch } from 'vue'
import { useElementBounding, useWindowSize } from '@vueuse/core'
import { IconOptions20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostBoundingUpdates } from '@/composables/useHostResizeObserver'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { readerQueryWords, type ReaderSearchOptions } from '@/composables/useReaderSearchOptions'
import FullTextSearchOptionsPanel from '@/features/full-text-search/FullTextSearchOptionsPanel.vue'
import { useOptionsPanelBinding } from '@/features/full-text-search/useOptionsPanelBinding'

const props = defineProps<{
  options: ReaderSearchOptions
  /** The bar's text: its words are offered for the per-word options. */
  query: string
  /** The bar is at the view's bottom: the dropdown opens upward. */
  openUp: boolean
}>()

const { maxWordDistance, requireOrdered, allWords, setAllWords, perWord } = props.options
const binding = useOptionsPanelBinding({
  maxWordDistance, requireOrdered, allWords, setAllWords, perWord,
  query: computed(() => readerQueryWords(props.query)),
})

const hostWindow = useHostWindow()
const isOpen = ref(false)
const buttonRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
// The field stays usable beside the open dropdown (its words fill the per-word rows); the syntax help is drawn outside it.
const { justClosed } = useDropdownClose(dropdownRef, () => { isOpen.value = false },
  { toggleButton: buttonRef, ignore: ['.search-inner', '.syntax-popover'], fitToViewport: false })
function toggle() {
  if (!justClosed.value) isOpen.value = !isOpen.value
}

const bounds = useElementBounding(buttonRef)
useHostBoundingUpdates(buttonRef, bounds.update)
const { width: windowWidth, height: windowHeight } = useWindowSize({ window: hostWindow })
// The bar can move the button without resizing it: measured again on open and as the text changes the bar.
watch([isOpen, () => props.query], () => { if (isOpen.value) bounds.update() }, { flush: 'post' })

const WIDTH = 360
const MAX_HEIGHT = 480
const GAP = 6
const MARGIN = 8
const dropdownStyle = computed(() => {
  const width = Math.min(WIDTH, windowWidth.value - 2 * MARGIN)
  const centered = bounds.left.value + bounds.width.value / 2 - width / 2
  const room = props.openUp ? bounds.top.value - GAP - MARGIN : windowHeight.value - bounds.bottom.value - GAP - MARGIN
  return {
    ...(props.openUp ? { bottom: `${windowHeight.value - bounds.top.value + GAP}px` } : { top: `${bounds.bottom.value + GAP}px` }),
    left: `${Math.max(MARGIN, Math.min(centered, windowWidth.value - width - MARGIN))}px`,
    width: `${width}px`,
    '--options-max-height': `${Math.max(0, Math.min(room, MAX_HEIGHT))}px`,
  }
})
</script>

<template>
  <button
    ref="buttonRef"
    class="reading-options-btn"
    :class="{ active: props.options.isActive.value }"
    :title="$t('fullTextSearch.bar.searchOptions')"
    :aria-expanded="isOpen"
    @click="toggle"
  >
    <IconOptions20Regular />
  </button>
  <Teleport :to="hostWindow.document.body">
    <div v-if="isOpen" ref="dropdownRef" class="reading-options-dropdown" :style="dropdownStyle">
      <FullTextSearchOptionsPanel class="reading-options-panel" v-bind="binding.props" hide-context-words v-on="binding.on" @close="isOpen = false" />
    </div>
  </Teleport>
</template>

<style scoped>
.reading-options-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.reading-options-btn svg { width: 16px; height: 16px; }
.reading-options-btn.active { color: var(--accent-color); }

/* Under the panel's own syntax help (z-index 1000). */
.reading-options-dropdown {
  position: fixed;
  z-index: 999;
}
/* The panel's place and size are the dropdown's here, not the search page's. */
.reading-options-dropdown > .options-panel.reading-options-panel {
  position: static;
  width: 100%;
  max-width: none;
  height: auto;
  max-height: var(--options-max-height);
}
</style>
