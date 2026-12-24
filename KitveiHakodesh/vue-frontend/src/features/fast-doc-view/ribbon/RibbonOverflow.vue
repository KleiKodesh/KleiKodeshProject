<script setup lang="ts">
/**
 * A group's less used controls (ribbonOverflow.ts), in sections (a slot each, a line between them): a section is in its place while
 * the ribbon has room, else behind the one "more" button, in a panel under it. The panel is inside the button's own box, so it moves with it, and inside the ribbon, so presses
 * keep the focus in the text. A command closes it (a control that opens a menu: the pick does; `data-keep-open`: stays, for a double click), so do Esc and a press elsewhere.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import IconWord from './IconWord.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useRibbonLayout, useRibbonStep } from './ribbonOverflow'

const props = defineProps<{
  /** The sections as drawn; the lowest `order` gives up its place first. */
  sections: { id: string; order: number; /** In its place the `start` slot draws it (its `inPlace`). */ own?: boolean }[]
  /** For data-test: the group's id. */
  group: string
}>()
const hostWindow = useHostWindow()
const steps = props.sections.map((section) => ({ id: section.id, own: !!section.own, given: useRibbonStep(section.order) }))
const inPlace = computed(() => steps.filter((step) => !step.own && !step.given.value))
const isInPlace = (id: string) => steps.some((step) => step.id === id && !step.given.value)
const collapsed = computed(() => steps.filter((step) => step.given.value))
const ribbonLayout = useRibbonLayout()
const open = ref(false)
const box = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const shift = ref(0)
const widest = ref(0)
watch(() => collapsed.value.length, () => { open.value = false })

/** Under its button, moved in when it would cross the ribbon's edge. */
async function place() {
  shift.value = 0
  const element = box.value?.closest<HTMLElement>('.fdv-ribbon')
  const ribbon = element?.getBoundingClientRect()
  // the app zoom (CSS zoom) scales the rects, not the panel's own px
  const scale = element && ribbon ? ribbon.width / element.offsetWidth || 1 : 1
  widest.value = Math.max(0, (ribbon?.width ?? 0) / scale - 4) // wider than the ribbon: its sections wrap
  await nextTick()
  const own = panel.value?.getBoundingClientRect()
  if (!ribbon || !own) return
  if (own.left < ribbon.left + 2) shift.value = (ribbon.left + 2 - own.left) / scale
  else if (own.right > ribbon.right - 2) shift.value = (ribbon.right - 2 - own.right) / scale
}
watch([open, ribbonLayout], () => { if (open.value) void place() })

function onPanelClick(event: MouseEvent) {
  const button = (event.target as HTMLElement).closest('button')
  if (button && !button.hasAttribute('aria-haspopup') && !button.hasAttribute('data-keep-open')) open.value = false
}
const menuOpen = () => !!hostWindow.document.querySelector('.context-menu')
const inMenu = (target: EventTarget | null) => !!(target as HTMLElement | null)?.closest?.('.context-menu')
useEventListener(hostWindow, 'pointerdown', (event: PointerEvent) => {
  if (open.value && !box.value?.contains(event.target as Node) && !inMenu(event.target)) open.value = false
}, { capture: true })
useEventListener(hostWindow, 'click', (event: MouseEvent) => { if (open.value && inMenu(event.target)) open.value = false }, { capture: true }) // the menu stops its clicks
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!open.value || event.key !== 'Escape' || event.isComposing || menuOpen()) return // a menu opened from here closes first (useRibbonMenu)
  event.stopPropagation()
  event.preventDefault()
  open.value = false
}, { capture: true })
</script>

<template>
  <slot name="start" :in-place="isInPlace" />
  <slot name="middle" />
  <div v-for="section in inPlace" :key="section.id" class="ribbon-section"><slot :name="section.id" /></div>
  <div v-if="collapsed.length || $slots.above" class="ribbon-overflow-column">
  <!-- a control always shown, over the "more" button (the dialog launcher) -->
  <slot name="above" />
  <div v-if="collapsed.length" ref="box" class="ribbon-overflow">
    <button
      class="ribbon-button" :class="{ open }" :data-test="`ribbon-overflow-${group}`" :title="$t('fastDocView.ribbon.more')"
      aria-haspopup="true" :aria-expanded="open" @click="open = !open"
    ><IconWord name="more" /></button>
    <div v-if="open" ref="panel" class="ribbon-overflow-panel" :style="{ transform: `translateX(${shift}px)`, maxWidth: `${widest}px` }" @click="onPanelClick">
      <div v-for="section in collapsed" :key="section.id" class="ribbon-section"><slot :name="section.id" /></div>
    </div>
  </div>
  </div>
</template>

<style scoped>
.ribbon-section { display: flex; align-items: center; }
.ribbon-section + .ribbon-section { margin-inline-start: 4px; padding-inline-start: 4px; border-inline-start: 1px solid var(--border-color); }
.ribbon-overflow-column { margin-inline-start: 3px; padding-inline-start: 2px; border-inline-start: 1px solid var(--border-color); display: flex; flex-direction: column; justify-content: flex-start; align-self: stretch; gap: 4px; }
.ribbon-overflow { position: relative; display: flex; align-items: center; }
.ribbon-button.open { background: color-mix(in srgb, var(--text-primary) 10%, transparent); }
.ribbon-overflow-panel {
  position: absolute;
  top: calc(100% + 3px);
  inset-inline-start: 0;
  z-index: 20;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  row-gap: 4px;
  box-sizing: border-box;
  width: max-content;
  padding: 3px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12), 0 8px 24px rgba(0, 0, 0, 0.08);
}
</style>
