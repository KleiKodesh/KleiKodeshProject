<script setup lang="ts">
/**
 * The options button of the reading views' search bar (ReadingSearchBar) and its dropdown: the library search's own options
 * panel. The dropdown looks like the bar grown longer; it is drawn in the window's body, so a low pane does not clip it.
 */
import { computed, ref, watch } from 'vue'
import { useElementBounding, useWindowSize } from '@vueuse/core'
import { IconOptions20Filled, IconOptions20Regular } from '@iconify-prerendered/vue-fluent'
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
  /** The bar the dropdown continues. */
  bar: HTMLElement | null
}>()
/** Open: the bar drops its corners and border on the dropdown's side. */
const isOpen = defineModel<boolean>('open', { required: true })
const emit = defineEmits<{
  /** A press in the dropdown: the bar keeps the caret in its field. */
  press: [MouseEvent]
  /** Enter or Escape in the dropdown's own field: back to the search field. */
  done: []
}>()
/** Enter in the number field; on a button it presses the button. */
function onEnter(event: KeyboardEvent) {
  if ((event.target as Element).matches('input')) emit('done')
}
function close() {
  isOpen.value = false
  emit('done')
}

const { maxWordDistance, requireOrdered, allWords, setAllWords, perWord } = props.options
const binding = useOptionsPanelBinding({
  maxWordDistance, requireOrdered, allWords, setAllWords, perWord,
  query: computed(() => readerQueryWords(props.query)),
})

const hostWindow = useHostWindow()
const buttonRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
// The field stays usable beside the open dropdown (its words fill the per-word rows); the syntax help is drawn outside it.
const { justClosed } = useDropdownClose(dropdownRef, () => { isOpen.value = false },
  { toggleButton: buttonRef, ignore: ['.search-inner', '.syntax-popover'], fitToViewport: false })
function toggle() {
  if (!justClosed.value) isOpen.value = !isOpen.value
}

// The dropdown continues the bar: its edges, its width, no gap between them.
const bar = () => props.bar
const bounds = useElementBounding(bar)
useHostBoundingUpdates(bar, bounds.update)
const { width: windowWidth, height: windowHeight } = useWindowSize({ window: hostWindow })
// The bar can move without being resized: measured again on open and as the text changes it.
watch([isOpen, () => props.query], () => { if (isOpen.value) bounds.update() }, { flush: 'post' })

const MAX_HEIGHT = 480
const MARGIN = 8
/** The bar's border, which the dropdown covers. */
const OVERLAP = 1
const dropdownStyle = computed(() => {
  const room = (props.openUp ? bounds.top.value : windowHeight.value - bounds.bottom.value) - MARGIN
  return {
    ...(props.openUp ? { bottom: `${windowHeight.value - bounds.top.value - OVERLAP}px` } : { top: `${bounds.bottom.value - OVERLAP}px` }),
    left: `${Math.max(0, Math.min(bounds.left.value, windowWidth.value - bounds.width.value))}px`,
    width: `${bounds.width.value}px`,
    '--bar-height': `${bounds.height.value - OVERLAP}px`,
    '--options-max-height': `${Math.max(0, Math.min(room, MAX_HEIGHT))}px`,
  }
})
</script>

<template>
  <button
    ref="buttonRef"
    class="reading-options-btn"
    :class="{ active: props.options.isActive.value }"
    :title="$t(isOpen ? 'bookView.search.hideOptions' : 'bookView.search.showOptions')"
    :aria-expanded="isOpen"
    @click="toggle"
  >
    <IconOptions20Filled v-if="isOpen" />
    <IconOptions20Regular v-else />
  </button>
  <Teleport :to="hostWindow.document.body">
    <div v-if="isOpen" ref="dropdownRef" class="reading-options-dropdown" :class="{ 'open-up': props.openUp }" :style="dropdownStyle" @mousedown="emit('press', $event)" @keydown.enter="onEnter">
      <FullTextSearchOptionsPanel class="reading-options-panel" v-bind="binding.props" in-reader v-on="binding.on" @close="close" />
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
/* One shadow around the bar and the dropdown together: two shadows leave a notch where they meet. */
.reading-options-dropdown::before {
  content: '';
  position: absolute;
  inset: calc(-1 * var(--bar-height)) 0 0;
  border-radius: 8px;
  pointer-events: none;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4), 0 1px 3px rgba(0, 0, 0, 0.25);
}
.reading-options-dropdown.open-up::before { inset: 0 0 calc(-1 * var(--bar-height)); }
/* The panel's place and size are the dropdown's here, not the search page's. */
.reading-options-dropdown > .options-panel.reading-options-panel {
  position: relative;
  inset: auto;
  z-index: auto;
  overflow-y: auto;
  scrollbar-width: thin;
  width: 100%;
  max-width: none;
  height: auto;
  max-height: var(--options-max-height);
  /* as narrow as the bar: the labels need the room */
  --control-width: 62px;
  border-top: none;
  border-radius: 0 0 8px 8px;
  box-shadow: none;
}
.reading-options-dropdown.open-up > .options-panel.reading-options-panel {
  border-top: 1px solid var(--border-color);
  border-bottom: none;
  border-radius: 8px 8px 0 0;
}
.reading-options-panel :deep(.toggle-btn) { padding: 0 4px; }
/* No caption: the panel's own separator under the bar, then the rows. */
.reading-options-panel::before {
  content: '';
  position: absolute;
  inset-inline: 12px;
  top: 0;
  height: 1px;
  background: var(--border-color);
  transform: scaleY(0.5);
  opacity: 0.7;
}
.open-up > .reading-options-panel::before { display: none; }
.open-up > .reading-options-panel::after {
  content: '';
  position: absolute;
  inset-inline: 12px;
  bottom: 0;
  height: 1px;
  background: var(--border-color);
  transform: scaleY(0.5);
  opacity: 0.7;
}
.reading-options-panel :deep(.tabs) { display: none; }
/* What is left of the header, the syntax help: the last row, under a separator of its own. */
.reading-options-panel :deep(.panel-header) {
  order: 1;
  position: relative;
  height: auto;
  padding: 5px 8px;
  border-bottom: none;
}
.reading-options-panel :deep(.panel-header)::before {
  content: '';
  position: absolute;
  inset-inline: 12px;
  top: 0;
  height: 1px;
  background: var(--border-color);
  transform: scaleY(0.5);
  opacity: 0.7;
}
.reading-options-panel :deep(.syntax-info) {
  flex: 1;
  padding: 0;
}
.reading-options-panel :deep(.info-btn) {
  width: 100%;
  height: 28px;
  justify-content: flex-start;
  gap: 6px;
  padding: 0 4px;
  font-size: 13px;
}
/* The whole panel scrolls (not the rows alone). */
.reading-options-panel :deep(.panel-body) {
  flex: none;
  overflow: visible;
}
/* The bar's own X is right above; the options button closes the dropdown. */
.reading-options-panel :deep(.panel-header > .close-btn) { display: none; }
</style>
