<script setup lang="ts">
import { ref, computed } from 'vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'

/**
 * The readers' side panel (book view, FastDocView, PDF view, through ReaderSideBar): a dropdown
 * from its toolbar button, floating over the page. The page decides when it shows (v-if).
 */
const props = defineProps<{
  toggleButtonEl?: HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const panelRef = ref<HTMLElement | null>(null)

// A click outside closes it. A menu opened from the panel (teleported to the body) is part of
// it: choosing an item there does not close the panel.
useDropdownClose(
  panelRef,
  () => emit('close'),
  { toggleButton: computed(() => props.toggleButtonEl ?? null), fitToViewport: false, ignore: ['.context-menu'] },
)

// The dropdown opens from its toolbar button without covering the toolbar:
//   - a toolbar row on top: under it, start edge lined up with the button's;
//   - a toolbar row at the bottom: on top of it, the same way;
//   - a toolbar column on the right or left: beside it, top lined up with the button's.
// Physical left/right, so a side toolbar works in both directions. Placed again whenever the
// page area resizes (window, toolbar moved).
const shellRef = ref<HTMLElement | null>(null)
const panelPlace = ref<Record<string, string>>({ top: '6px', insetInlineStart: '6px' })
const GAP = 6
/** The toolbar the button sits in: the first ancestor clearly longer than the button one way. */
function toolbarOf(button: HTMLElement) {
  const b = button.getBoundingClientRect()
  for (let el = button.parentElement; el; el = el.parentElement) {
    const r = el.getBoundingClientRect()
    if (r.width > b.width * 3 || r.height > b.height * 3) return r
  }
  return b
}
function placePanel() {
  const shell = shellRef.value
  const button = props.toggleButtonEl
  if (!shell || !button) return
  const s = shell.getBoundingClientRect()
  const b = button.getBoundingClientRect()
  const bar = toolbarOf(button)
  const vertical = bar.height > bar.width
  if (vertical) {
    const top = `${Math.max(GAP, b.top - s.top)}px`
    const bottom = `${GAP}px`
    const onRight = bar.left + bar.width / 2 > s.left + s.width / 2
    panelPlace.value = onRight
      ? { top, bottom, right: `${Math.max(GAP, s.right - bar.left + GAP)}px`, left: 'auto' }
      : { top, bottom, left: `${Math.max(GAP, bar.right - s.left + GAP)}px`, right: 'auto' }
  } else {
    // A toolbar at the bottom: the dropdown stands on top of it instead of hanging under it.
    const atBottom = bar.top + bar.height / 2 > s.top + s.height / 2
    const span = atBottom
      ? { top: `${GAP}px`, bottom: `${Math.max(GAP, s.bottom - b.top + 3)}px` }
      : { top: `${Math.max(GAP, b.bottom - s.top + 3)}px`, bottom: `${GAP}px` }
    const rtl = shell.ownerDocument.defaultView?.getComputedStyle(shell).direction === 'rtl'
    panelPlace.value = rtl
      ? { ...span, right: `${Math.max(GAP, s.right - b.right)}px`, left: 'auto' }
      : { ...span, left: `${Math.max(GAP, b.left - s.left)}px`, right: 'auto' }
  }
}
useHostResizeObserver(shellRef, placePanel)
</script>

<template>
  <!-- The shell only lays the dropdown out: it takes no pointer events, so the text under it
       keeps its wheel, pinch and clicks (a click outside closes the panel). -->
  <div ref="shellRef" class="side-panel-shell">
    <div ref="panelRef" class="side-panel" :style="panelPlace">
      <slot />
    </div>
  </div>
</template>

<style scoped>
.side-panel-shell {
  position: absolute;
  inset: 0;
  z-index: 100;
  pointer-events: none;
}

/* The dropdown's frame, as the commentary panels' filter dropdown: a border, rounded
   corners, a soft shadow. */
.side-panel {
  position: absolute;
  top: 6px;
  bottom: 6px;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  width: fit-content;
  /* Same surface as the page toolbar. */
  background: var(--bg-toolbar);
  overflow: hidden;
  --tree-bg: var(--bg-toolbar);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
  /* Long titles wrap instead of widening the panel without limit: the share keeps it narrow
     in a small window, the pixel cap stops it growing past a normal panel width in a wide one. */
  max-width: min(40%, 240px);
}
</style>
