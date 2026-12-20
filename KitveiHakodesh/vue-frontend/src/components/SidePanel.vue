<script setup lang="ts">
import { ref, computed, onMounted, watch, nextTick } from 'vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostResizeObserver, useHostElementSize } from '@/composables/useHostResizeObserver'

/**
 * The readers' side panel (book view, FastDocView, PDF view, through ReaderSideBar). The page
 * decides when it shows (v-if). It must be a child of the page's flex row that holds the text.
 *   - wide area (DOCK_MIN_WIDTH and up): docked - a column beside the text that pushes it aside,
 *     on the side of its toolbar button, and stays open until its button or X closes it;
 *   - narrow area: a dropdown from its toolbar button floating over the page; a click outside
 *     closes it.
 */
const props = defineProps<{
  toggleButtonEl?: HTMLElement | null
}>()

const emit = defineEmits<{ close: [] }>()

const panelRef = ref<HTMLElement | null>(null)
const shellRef = ref<HTMLElement | null>(null)

const DOCK_MIN_WIDTH = 900
const areaEl = computed(() => shellRef.value?.parentElement ?? null)
const { width: areaWidth } = useHostElementSize(areaEl, undefined, { box: 'border-box' })
// Measured once on mount too: the observer reports only after the first paint, and the panel
// must not flash as a dropdown before it docks.
const mountedWidth = ref(0)
onMounted(() => { mountedWidth.value = shellRef.value?.parentElement?.getBoundingClientRect().width ?? 0 })
const docked = computed(() => (areaWidth.value || mountedWidth.value) >= DOCK_MIN_WIDTH)

// A click outside closes the dropdown (never the docked panel). A menu opened from the panel (teleported to the body) is part of
// it: choosing an item there does not close the panel.
useDropdownClose(
  panelRef,
  () => emit('close'),
  { toggleButton: computed(() => props.toggleButtonEl ?? null), fitToViewport: false, ignore: ['.context-menu'], enabled: () => !docked.value },
)

// The dropdown opens from its toolbar button without covering the toolbar:
//   - a toolbar row on top: under it, start edge lined up with the button's;
//   - a toolbar row at the bottom: on top of it, the same way;
//   - a toolbar column on the right or left: beside it, top lined up with the button's.
// Physical left/right, so a side toolbar works in both directions. Placed again whenever the
// page area resizes (window, toolbar moved).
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
/** Docked: before (-1) or after (1) the text in the row, so it sits on its button's side. */
const dockOrder = ref(-1)
function placePanel() {
  const shell = shellRef.value
  const button = props.toggleButtonEl
  if (!shell || !button?.isConnected) return      // its toolbar is not drawn now (a ribbon tab left): the panel stays where it is
  const b = button.getBoundingClientRect()
  const area = shell.parentElement?.getBoundingClientRect()
  if (area) {
    const view = shell.ownerDocument.defaultView
    const rowStyle = shell.parentElement ? view?.getComputedStyle(shell.parentElement) : undefined
    const rtl = rowStyle?.direction === 'rtl'
    const reversed = rowStyle?.flexDirection === 'row-reverse'
    const buttonOnRight = b.left + b.width / 2 > area.left + area.width / 2
    const startIsRight = rtl !== reversed
    dockOrder.value = buttonOnRight === startIsRight ? -1 : 1
  }
  const s = shell.getBoundingClientRect()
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
useHostResizeObserver([shellRef, areaEl], placePanel)
// The toolbar can move to another side without the row changing size: follow the button too.
useHostResizeObserver(computed(() => props.toggleButtonEl ?? null), placePanel)
watch(() => props.toggleButtonEl, () => nextTick(placePanel))
// Esc closes the panel (docked or dropdown) when focus is inside it, unless something else
// already took the key (a menu, a search box clearing itself).
useEventListener(useHostWindow(), 'keydown', (e: KeyboardEvent) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return
  if (!panelRef.value?.contains(e.target as Node)) return
  e.preventDefault()
  emit('close')
})
</script>

<template>
  <!-- The shell only lays the dropdown out: it takes no pointer events, so the text under it
       keeps its wheel, pinch and clicks (a click outside closes the panel). -->
  <div ref="shellRef" class="side-panel-shell" :class="{ docked, 'dock-end': docked && dockOrder > 0 }" :style="docked ? { order: dockOrder } : undefined">
    <div ref="panelRef" class="side-panel" :style="docked ? undefined : panelPlace">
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
  /* ...but never narrower than the side bar's own floor (170px + border), which wins over the
     40% share in a narrow window; else the bar was cut at the far edge (issue #446). */
  min-width: min(172px, 100%);
}

/* Docked: a flat pane in the page's row, beside the text: full height, no gap, frame, corners or
   shadow; one divider on the text's side. */
.side-panel-shell.docked {
  position: relative;
  inset: auto;
  z-index: auto;
  flex: none;
  display: flex;
  min-height: 0;
}
.side-panel-shell.docked .side-panel {
  position: static;
  max-width: 240px;
  border: none;
  border-inline-end: 1px solid var(--border-color);
  border-radius: 0;
  box-shadow: none;
}
.side-panel-shell.docked.dock-end .side-panel {
  border-inline-end: none;
  border-inline-start: 1px solid var(--border-color);
}
</style>
