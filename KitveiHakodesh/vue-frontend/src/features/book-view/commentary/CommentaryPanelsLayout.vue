<script setup lang="ts">
/**
 * The commentary panels around a reading view - the shell the book view, the PDF viewer and
 * FastDocView share. One nested layout, always: each side panel is a column beside the
 * text, the bottom panel a row beneath it, so any combination can be open. RTL: the 'side'
 * column is physically right, 'side-left' left.
 *
 * Draws what useCommentaryColumns decides: the columns and their dividers, the bottom split,
 * the bottom panel's filter dropdown (it runs the full height of the layout, so it is drawn
 * here and not in the bottom panel, which clips), and the panels moved to a window of their
 * own. The reading view goes in the default slot; `#column-top` sits above it in the text's
 * column (a toolbar docked to the text only).
 *
 * The root is the positioning box of the bottom dropdown: give it the room the panels and
 * the text share.
 */
import { computed, nextTick, ref, shallowReactive, watch, type HTMLAttributes } from 'vue'
import { useI18n } from 'vue-i18n'
import SplitPane from '@/components/SplitPane.vue'
import DetachedWindow from '@/components/DetachedWindow.vue'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { showToast } from '@/composables/useToast'
import CommentaryPanelHost from './CommentaryPanelHost.vue'
import CommentaryFilterTabs from './CommentaryFilterTabs.vue'
import { MIN_TEXT_FRACTION, type CommentaryColumns } from './useCommentaryColumns'
import type { CommentaryPanel } from './useCommentaryPanelSlot'
import type { CommentarySlot } from '../bookViewTypes'

type PanelHost = InstanceType<typeof CommentaryPanelHost>
/** What every panel host takes that is not per panel (the panel and its search state are). */
export type CommentaryHostSharedProps = Omit<PanelHost['$props'], 'panel' | 'searchActive'>

const props = defineProps<{
  panels: Record<CommentarySlot, CommentaryPanel>
  columns: CommentaryColumns
  /** Everything a panel host takes that is not per panel (bookId, annotations, ...): v-bind on every host. */
  sharedProps: CommentaryHostSharedProps
  /** The panel the view's search bar is aimed at (in its place), or null. */
  searchSlot: CommentarySlot | null
  /** A detached panel's window title. */
  detachedTitle: string
  /** The view has no search bar of its own: each panel in its place has its own find bar (as in its own window). */
  ownFindBar?: boolean
  /** Classes of the text's column (the book view's reading frame). */
  columnClass?: HTMLAttributes['class']
  /** Classes of the body under `#column-top` that holds the bottom split. */
  bodyClass?: HTMLAttributes['class']
}>()

const emit = defineEmits<{
  'navigate-section': [slot: CommentarySlot, direction: 'next' | 'prev', commentaryBookId: number]
  'toggle-search': [slot: CommentarySlot]
  'open-book': [bookId: number, lineIndex: number]
}>()

const { t } = useI18n()

const hostRefs = shallowReactive<Record<CommentarySlot, PanelHost | null>>({ bottom: null, side: null, 'side-left': null })
const detachedHostRefs = shallowReactive<Record<CommentarySlot, PanelHost | null>>({ bottom: null, side: null, 'side-left': null })
/** A panel's view (CommentaryView, or SingleCommentaryView in single mode), wherever it is drawn: its own window while it is there. */
function view(slot: CommentarySlot) {
  return (detachedHostRefs[slot] ?? hostRefs[slot])?.view ?? null
}
defineExpose({ view })

function onDetachBlocked(slot: CommentarySlot) {
  props.panels[slot].detachment.attach()
  showToast(t('bookView.commentary.detachBlocked'), { variant: 'error' })
}

// ── The bottom panel's filter dropdown ──────────────────────────────────────
// Floats over the layout and never reflows it; it fills the layout's height rather than
// stopping at the bottom panel. Aligned to the start edge of the bottom panel, which an open
// side column pushes inward, so that edge is measured.
const root = ref<HTMLElement | null>(null)
const rootWidth = useHostElementSize(root).width
const bottomFilterRef = ref<HTMLElement | null>(null)
const bottomFilterButtonEl = computed(() => hostRefs.bottom?.view?.getFilterButtonEl?.() ?? null)
const { justClosed: bottomFilterJustClosed } = useDropdownClose(bottomFilterRef, () => props.panels.bottom.closeFilter(), {
  toggleButton: bottomFilterButtonEl,
  // The tree holds a search input; focus moving into a WebView iframe must not shut it mid-typing.
  closeOnBlur: false,
  // The filter rows' menus are teleported out of the popup (CommentaryScopePills).
  ignore: ['.commentary-scope-menu'],
})
function onToggleBottomFilter() {
  if (bottomFilterJustClosed.value) return
  props.panels.bottom.toggleFilter()
}
const bottomFilterInlineStart = ref(0)
function measureBottomFilterOffset() {
  const panel = hostRefs.bottom?.$el as HTMLElement | undefined
  const container = root.value
  if (!panel?.getBoundingClientRect || !container) return
  // RTL: inline-start is the physical RIGHT edge. +6px leaves the corners free to round.
  bottomFilterInlineStart.value = Math.max(0, container.getBoundingClientRect().right - panel.getBoundingClientRect().right) + 6
}
watch(
  [
    () => props.panels.bottom.filterOpen.value,
    () => props.columns.sideColumnsKey.value,
    () => props.panels.side.fraction.value,
    () => props.panels['side-left'].fraction.value,
    rootWidth,
  ],
  async ([open]) => {
    if (!open) return
    await nextTick()
    measureBottomFilterOffset()
  },
  { immediate: true },
)

// ── Divider drag: the side columns ──────────────────────────────────────────
// The dragging slot decides which edge the width is measured from (RTL: 'side' hugs the right edge).
const splitContainer = ref<HTMLElement | null>(null)
const draggingSideSlot = ref<CommentarySlot | null>(null)
function onDividerPointerDown(e: PointerEvent, slot: CommentarySlot) {
  draggingSideSlot.value = slot
  ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
}
function onPointerMove(e: PointerEvent) {
  const slot = draggingSideSlot.value
  if (!slot || !splitContainer.value) return
  const rect = splitContainer.value.getBoundingClientRect()
  const distance = slot === 'side' ? rect.right - e.clientX : e.clientX - rect.left
  // With both columns open the text keeps at least MIN_TEXT_FRACTION of the row.
  const otherSlot: CommentarySlot = slot === 'side' ? 'side-left' : 'side'
  const otherOpen = otherSlot === 'side' ? props.columns.sideOpen.value : props.columns.sideLeftOpen.value
  const max = otherOpen ? 1 - MIN_TEXT_FRACTION - props.panels[otherSlot].fraction.value : 0.9
  props.panels[slot].fraction.value = Math.min(max, Math.max(0.1, distance / rect.width))
}
function onPointerUp() {
  draggingSideSlot.value = null
}
</script>

<template>
  <div ref="root" class="commentary-layout">
    <div ref="splitContainer" class="side-by-side" @pointermove="onPointerMove" @pointerup="onPointerUp">
      <template v-if="columns.sideOpen.value">
        <div class="side-commentary" :style="{ width: `${panels.side.fraction.value * 100}%` }">
          <CommentaryPanelHost
            :ref="(host) => { hostRefs.side = host as PanelHost | null }"
            :panel="panels.side"
            v-bind="sharedProps"
            :own-find-bar="ownFindBar"
            :search-active="searchSlot === 'side'"
            @close="panels.side.visible.value = false"
            @navigate-section="(direction, id) => emit('navigate-section', 'side', direction, id)"
            @toggle-filter-panel="panels.side.toggleFilter()"
            @toggle-search="emit('toggle-search', 'side')"
            @open-book="(id, lineIndex) => emit('open-book', id, lineIndex)"
          />
        </div>
        <div class="sash sash-v" @pointerdown="onDividerPointerDown($event, 'side')" />
      </template>

      <div class="text-column" :class="columnClass">
        <slot name="column-top" />
        <div class="text-column-body" :class="bodyClass">
          <!-- Beside the text, under the toolbar (the readers' side panel when it is docked). -->
          <slot name="body-side" />
          <SplitPane v-model="panels.bottom.fraction.value" :bottom-visible="columns.bottomOpen.value">
            <template #top>
              <slot />
            </template>
            <template #bottom>
              <CommentaryPanelHost
                :ref="(host) => { hostRefs.bottom = host as PanelHost | null }"
                :panel="panels.bottom"
                v-bind="sharedProps"
                :own-find-bar="ownFindBar"
            :search-active="searchSlot === 'bottom'"
                @close="panels.bottom.visible.value = false"
                @navigate-section="(direction, id) => emit('navigate-section', 'bottom', direction, id)"
                @toggle-filter-panel="onToggleBottomFilter()"
                @toggle-search="emit('toggle-search', 'bottom')"
                @open-book="(id, lineIndex) => emit('open-book', id, lineIndex)"
              />
            </template>
          </SplitPane>
        </div>
      </div>

      <!-- RTL: last child sits physically left, opposite the 'side' column. -->
      <template v-if="columns.sideLeftOpen.value">
        <div class="sash sash-v" @pointerdown="onDividerPointerDown($event, 'side-left')" />
        <div class="side-commentary" :style="{ width: `${panels['side-left'].fraction.value * 100}%` }">
          <CommentaryPanelHost
            :ref="(host) => { hostRefs['side-left'] = host as PanelHost | null }"
            :panel="panels['side-left']"
            v-bind="sharedProps"
            :own-find-bar="ownFindBar"
            :search-active="searchSlot === 'side-left'"
            @close="panels['side-left'].visible.value = false"
            @navigate-section="(direction, id) => emit('navigate-section', 'side-left', direction, id)"
            @toggle-filter-panel="panels['side-left'].toggleFilter()"
            @toggle-search="emit('toggle-search', 'side-left')"
            @open-book="(id, lineIndex) => emit('open-book', id, lineIndex)"
          />
        </div>
      </template>
    </div>

    <div
      v-if="panels.bottom.filterOpen.value && columns.bottomOpen.value"
      ref="bottomFilterRef"
      class="bottom-filter-dropdown"
      :style="{ insetInlineStart: `${bottomFilterInlineStart}px`, '--bottom-filter-offset': `${bottomFilterInlineStart}px` }"
    >
      <CommentaryFilterTabs
        :panel="panels.bottom"
        :groups="panels.bottom.source.data.filterGroups.value"
        :scroll-to-book="(id: number) => hostRefs.bottom?.view?.scrollToGroup(id)"
      />
    </div>

    <!-- Panels the reader moved to their own window. -->
    <DetachedWindow
      v-for="slot in columns.detachedSlots.value"
      :key="slot"
      :name="`commentary-1-${slot}`"
      :title="detachedTitle"
      @closed="panels[slot].detachment.attach()"
      @blocked="onDetachBlocked(slot)"
    >
      <CommentaryPanelHost
        :ref="(host) => { detachedHostRefs[slot] = host as PanelHost | null }"
        :panel="panels[slot]"
        v-bind="sharedProps"
        :search-active="false"
        @close="panels[slot].visible.value = false"
        @navigate-section="(direction, id) => emit('navigate-section', slot, direction, id)"
        @open-book="(id, lineIndex) => emit('open-book', id, lineIndex)"
      />
    </DetachedWindow>
  </div>
</template>

<style scoped>
.commentary-layout {
  position: relative;
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.side-by-side {
  display: flex;
  flex-direction: row;
  flex: 1;
  overflow: hidden;
  min-height: 0;
}
.side-commentary {
  flex-shrink: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.text-column {
  position: relative;
  flex: 1;
  /* Visible: a toolbar's own dropdowns open past the column's edge. The body clips its content. */
  overflow: visible;
  min-width: 0;
}
/* A reading frame lays out its toolbar and body itself (a grid, readingToolbar.css). */
.text-column:not(.reading-frame) {
  display: flex;
  flex-direction: column;
}
.text-column-body {
  position: relative;
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: row;
  min-width: 0;
  min-height: 0;
}
/* The app's floating-panel chrome: 1px border, 8px radius, soft shadow; inset from the edges. */
.bottom-filter-dropdown {
  position: absolute;
  top: 6px;
  bottom: 6px;
  z-index: 60;
  display: flex;
  /* At most two thirds of the commentary panel's width. */
  max-width: min(calc(100% - var(--bottom-filter-offset, 0px) - 12px), calc(100% * 2 / 3));
  overflow: hidden;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 24%);
  --tree-bg: var(--bg-secondary);
}
.text-column-body > .split-pane {
  min-width: 0;
}
</style>
