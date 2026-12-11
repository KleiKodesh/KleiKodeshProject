<script setup lang="ts">
import { ref, computed, useAttrs } from 'vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'

const props = defineProps<{
  toggleButtonEl?: HTMLElement | null
  isOverlay: boolean
}>()

const emit = defineEmits<{ close: [] }>()

// Fragment root — attrs cannot be inherited automatically.
defineOptions({ inheritAttrs: false })
const attrs = useAttrs()

const panelRef = ref<HTMLElement | null>(null)

// Click-outside close only applies in overlay mode. A menu opened from the panel (teleported
// to the body) is part of it: choosing an item there does not close the panel.
useDropdownClose(
  panelRef,
  () => { if (props.isOverlay) emit('close') },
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
  <!-- Overlay mode: a dropdown. The shell only lays it out: it takes no pointer events, so
       the text under it keeps its wheel, pinch and clicks (a click outside closes the panel). -->
  <template v-if="isOverlay">
    <div ref="shellRef" class="side-panel-shell">
      <div ref="panelRef" class="side-panel side-panel-overlay" :style="panelPlace">
        <slot />
      </div>
    </div>
  </template>

  <!-- Inline mode: plain column, no backdrop. Accepts attrs (e.g. :style width from parent). -->
  <template v-else>
    <div ref="panelRef" v-bind="attrs" class="side-panel side-panel-inline">
      <slot />
    </div>
  </template>
</template>

<style scoped>
/* ── Overlay mode ──────────────────────────────────────────────────────────── */
.side-panel-shell {
  position: absolute;
  top: 0;
  bottom: 0;
  inset-inline-end: 0;
  inset-inline-start: 0;
  z-index: 100;
  /* A dropdown, not a modal: no dimming, and the text beside it stays live (wheel, clicks;
     a click outside still closes it - useDropdownClose). */
  pointer-events: none;
}

/* The dropdown's frame, as the commentary panels' filter dropdown: inset from the body's
   edges so every corner rounds, a border, rounded corners, a soft shadow. */
.side-panel-overlay {
  position: absolute;
  top: 6px;
  bottom: 6px;
  pointer-events: auto;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
}

/* ── Shared panel styles ───────────────────────────────────────────────────── */
.side-panel {
  display: flex;
  flex-direction: column;
  width: fit-content;
  /* Same surface as the page toolbar beside it. */
  background: var(--bg-toolbar);
  overflow: hidden;
  --tree-bg: var(--bg-toolbar);
  /* Cap in both modes: long titles wrap instead of widening the panel without limit.
     The share keeps it narrow in a small window; the pixel cap stops it growing past a
     normal panel width in a wide one. A dragged inline width (useSidePanelLayout,
     0.1..0.5) lifts it. */
  max-width: min(40%, 240px);
}

/* ── Inline mode ───────────────────────────────────────────────────────────── */
/* No edge border: inline mode is followed by a resize sash, which draws the line.
   Painting one here too stacked a 1px border against the 1px sash - a 2px line that
   read as the old thick separator, and hovering lit only half of it. */
.side-panel-inline {
  height: 100%;
  flex-shrink: 0;
}

</style>
