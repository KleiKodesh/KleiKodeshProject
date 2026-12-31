<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useElementBounding } from '@vueuse/core'
import { useHostBoundingUpdates } from '@/composables/useHostResizeObserver'
import PageCard from '@/components/PageCard.vue'
import FullTextSearchOptionsPanel from './FullTextSearchOptionsPanel.vue'
import FullTextSearchCardFilterButton from './FullTextSearchCardFilterButton.vue'
import type { useOptionsPanelBinding } from './useOptionsPanelBinding'

/**
 * The full-text search page's frame: the bar dock at the top, the clean-page options card,
 * and the results. Every page that searches with this UI (the library search, the
 * user-space search) fills the same frame through its slots, so the layout lives once.
 *
 * The frame draws the search options itself (the dropdown under the bar and the clean-page card's
 * copy, both from `optionsBinding`) and the card's filter button, so the pages do not repeat them.
 * Slots: `bar` (the search bar - moved into the card while it shows), `results` (the results
 * column), `filter` (the filter dropdown under the bar - it travels with the bar), `overlay`
 * (anything over the whole page).
 */
const props = defineProps<{
  /** Clean page: the bar and the options show as a centered card. */
  showOptionsCard: boolean
  isOptionsOpen: boolean
  isFilterOpen: boolean
  /** Unique per page instance - names the card's slot the bar is teleported into. */
  instanceKey: string
  /** What FullTextSearchOptionsPanel is bound to (useOptionsPanelBinding). */
  optionsBinding: ReturnType<typeof useOptionsPanelBinding>
  /** The card's own filter button (the filter dropdown hangs from it in the card). */
  cardFilterLabel: string
  cardFilterActive?: boolean
  /** Also show that filter button (with its caption) beside the bar once the card is gone. */
  dockFilterButton?: boolean
  /** The dock button's own highlight (the bar's toggle also lit for a checked count); defaults to the card's. */
  dockFilterActive?: boolean
  /** A third tab in the options panel (its content: slot "options-extra"). */
  optionsExtraTabLabel?: string
  /** The clean-page card first shows that third tab. */
  cardStartsOnExtraTab?: boolean
  /** The page has no filter: the card shows no filter button. */
  noFilter?: boolean
}>()

const emit = defineEmits<{ closeOptions: []; toggleFilter: []; barInCard: [] }>()

const optionsPanel = ref<InstanceType<typeof FullTextSearchOptionsPanel> | null>(null)
const cardFilterBtn = ref<InstanceType<typeof FullTextSearchCardFilterButton> | null>(null)
const cardFilterAnchor = computed<HTMLElement | null>(() => cardFilterBtn.value?.el ?? null)
// The pages close the panels on an outside click (useFullTextSearchPanelsClose) and need these.
const dockFilterBtn = ref<InstanceType<typeof FullTextSearchCardFilterButton> | null>(null)
const dockFilterEl = computed<HTMLElement | null>(() => dockFilterBtn.value?.el ?? null)
defineExpose({ optionsPanel, cardFilterEl: cardFilterAnchor, dockFilterEl })

const cardBarSlotId = `fts-card-bar-${props.instanceKey.replace(/[^\w-]/g, '_')}`

// The options and filter dropdowns fill the whole height under the bar, i.e. the results area's.
const resultsAreaRef = ref<HTMLElement | null>(null)
const { height: resultsAreaHeight, bottom: resultsAreaBottom, top: resultsAreaTop, left: resultsAreaLeft, width: resultsAreaWidth, update: updateResultsArea } = useElementBounding(resultsAreaRef)
// VueUse's own observer is the page window's; this one is the app window's (useHostResizeObserver)
useHostBoundingUpdates(resultsAreaRef, updateResultsArea)

// Inside the clean-page card the filter dropdown starts under the bar wherever the card
// puts it, so its height is what is left from there to the bottom of the results area.
const cardBarSlotRef = ref<HTMLElement | null>(null)
const dockBarSlotRef = ref<HTMLElement | null>(null)
// Moving a node blurs it (Chromium), so focus given before the bar reaches the card is lost:
// tell the page once the bar is in the card (after the DOM move) so it can focus it then.
// Never take focus from another text field the user is in; a button (the home card or nav
// item that opened the page) still holding focus must not block it.
watch(() => props.showOptionsCard && !!cardBarSlotRef.value, (inCard) => {
  const active = cardBarSlotRef.value?.ownerDocument.activeElement as HTMLElement | null | undefined
  // Nor from a frame or an open dialog/menu (focus there belongs to it).
  const busy = !!active && (active.isContentEditable
    || active.matches('input, textarea, select, iframe, [role=textbox], [role=combobox]')
    || !!active.closest('dialog, [role=dialog], [role=menu]'))
  if (inCard && !busy) emit('barInCard')
}, { flush: 'post', immediate: true })
const { bottom: cardBarSlotBottom, update: updateCardBarSlot } = useElementBounding(cardBarSlotRef)
useHostBoundingUpdates(cardBarSlotRef, updateCardBarSlot)
const CARD_BAR_SLOT_PADDING = 4
const FILTER_BOTTOM_GAP = 8
// The dropdown never reaches below the card's bottom edge (nor the results area's).
const cardRef = ref<InstanceType<typeof PageCard> | null>(null)
// The visible card (inside PageCard's padded outer wrapper), not the wrapper.
const cardEl = computed<HTMLElement | null>(() =>
  ((cardRef.value?.$el as HTMLElement | undefined)?.querySelector('.page-card') as HTMLElement | null) ?? null)
const { bottom: cardBottom, update: updateCard } = useElementBounding(cardEl)
useHostBoundingUpdates(cardEl, updateCard)
const filterLimitBottom = computed(() => Math.min(resultsAreaBottom.value, cardBottom.value))
const cardFilterHeight = computed(() =>
  Math.max(0, filterLimitBottom.value - (cardBarSlotBottom.value - CARD_BAR_SLOT_PADDING) - FILTER_BOTTOM_GAP))

// With a card filter button, the dropdown hangs from it instead: its left edge at the
// button's, its top at the button's bottom (offsets in the results area, its containing block).
const anchorRef = cardFilterAnchor
const anchor = useElementBounding(anchorRef)
useHostBoundingUpdates(anchorRef, anchor.update)
// Measured afresh on every open: the card was hidden (v-show) when the bounds were first
// read, and a button that never resizes would keep those stale zeros.
watch(() => [props.isFilterOpen, props.showOptionsCard, cardFilterAnchor.value], () => {
  anchor.update()
  updateResultsArea()
  updateCard()
}, { flush: 'post' })
const cardFilterStyle = computed(() => {
  if (!props.isFilterOpen || !props.showOptionsCard) return undefined
  if (!cardFilterAnchor.value) return { '--card-filter-height': `${cardFilterHeight.value}px` }
  return {
    '--card-filter-top': `${anchor.bottom.value - resultsAreaTop.value + 2}px`,
    // Kept on screen: never past the results area's right edge (8px gap), never left of it.
    '--card-filter-left': `${Math.max(8, Math.min(anchor.left.value - resultsAreaLeft.value, resultsAreaWidth.value - 8 - Math.min(260, resultsAreaWidth.value - 16)))}px`,
    '--card-filter-height': `${Math.max(0, filterLimitBottom.value - anchor.bottom.value - 2 - FILTER_BOTTOM_GAP)}px`,
  }
})

// Out of the card (dock button): the dropdown hangs from the dock button the same way. Its containing
// block is the dock here, so the top is measured from the dock's top; the left edge is the same width as the results area's.
const dockRef = ref<HTMLElement | null>(null)
const { top: dockTop, width: dockWidth, update: updateDock } = useElementBounding(dockRef)
// A narrow dock (the side panel) shows the filter button as just its icon, leaving the room to the search field.
const DOCK_FILTER_ICON_ONLY_BELOW_PX = 360
const dockFilterIconOnly = computed(() => dockWidth.value > 0 && dockWidth.value < DOCK_FILTER_ICON_ONLY_BELOW_PX)
useHostBoundingUpdates(dockRef, updateDock)
const dockAnchor = useElementBounding(dockFilterEl)
useHostBoundingUpdates(dockFilterEl, dockAnchor.update)
watch(() => [props.isFilterOpen, props.showOptionsCard, dockFilterEl.value], () => {
  dockAnchor.update()
  updateDock()
  updateResultsArea()
}, { flush: 'post' })
const dockFilterStyle = computed(() => {
  if (!props.isFilterOpen || props.showOptionsCard || !dockFilterEl.value) return undefined
  return {
    '--dock-filter-top': `${dockAnchor.bottom.value - dockTop.value + 2}px`,
    '--dock-filter-left': `${Math.max(8, Math.min(dockAnchor.left.value - resultsAreaLeft.value, resultsAreaWidth.value - 8 - Math.min(260, resultsAreaWidth.value - 16)))}px`,
    '--dock-filter-height': `${Math.max(0, resultsAreaBottom.value - dockAnchor.bottom.value - 2 - FILTER_BOTTOM_GAP)}px`,
  }
})
</script>

<template>
  <div class="search-page">
    <!-- Hidden while the clean-page card holds the bar, so the empty dock takes no room. -->
    <!-- Height bound only while the dropdown is open: otherwise every resize frame re-rendered the page for it. -->
    <div ref="dockRef" v-show="!showOptionsCard" class="search-bar-dock" :style="isOptionsOpen || isFilterOpen ? { '--options-panel-height': `${resultsAreaHeight}px` } : undefined">
      <!-- On the clean page the bar lives inside the centered card; Teleport moves the SAME
           instance (no remount), so typing, focus and refs survive the hop back to the top.
           The filter dropdown hangs from the bar, so it moves with it. -->
      <div class="dock-bar-row">
        <div ref="dockBarSlotRef" class="dock-bar-slot" :class="{ 'filter-anchored': !!dockFilterStyle }" :style="dockFilterStyle">
          <!-- The target is the element itself, not an "#id" selector: a selector is looked up in the
               global document, but the app draws this page in other windows' documents. -->
          <Teleport :to="cardBarSlotRef ?? dockBarSlotRef ?? 'body'" :disabled="!showOptionsCard || !cardBarSlotRef">
            <slot name="bar" />
            <slot v-if="isFilterOpen" name="filter" />
          </Teleport>
        </div>
        <!-- Out of the card the filter button (with its caption) stays beside the bar, as in the card. -->
        <FullTextSearchCardFilterButton
          v-if="dockFilterButton"
          ref="dockFilterBtn"
          :icon-only="dockFilterIconOnly"
          :label="cardFilterLabel"
          :active="dockFilterActive ?? cardFilterActive"
          :expanded="isFilterOpen"
          @toggle="emit('toggleFilter')"
        />
      </div>
      <FullTextSearchOptionsPanel
        v-if="isOptionsOpen"
        ref="optionsPanel"
        v-bind="optionsBinding.props"
        v-on="optionsBinding.on"
        :extra-tab-label="optionsExtraTabLabel"
        @close="emit('closeOptions')"
      >
        <template v-if="$slots['options-extra']" #extra><slot name="options-extra" /></template>
      </FullTextSearchOptionsPanel>
    </div>

    <div ref="resultsAreaRef" class="results-area">
      <!-- v-show, not v-if: the Teleport target must stay in the DOM while the bar moves out. -->
      <PageCard ref="cardRef" v-show="showOptionsCard">
        <!-- The bar and, beside it, the card's own controls (the library page's filter dropdown). -->
        <div class="card-bar-row">
          <!-- Height bound only while the dropdown is open, like the dock's. -->
          <div
            :id="cardBarSlotId"
            ref="cardBarSlotRef"
            class="card-bar-slot"
            :class="{ 'filter-anchored': !!cardFilterAnchor }"
            :style="cardFilterStyle"
          />
          <FullTextSearchCardFilterButton
            v-if="!noFilter"
            ref="cardFilterBtn"
            :label="cardFilterLabel"
            :active="cardFilterActive"
            :expanded="isFilterOpen"
            @toggle="emit('toggleFilter')"
          />
        </div>
        <FullTextSearchOptionsPanel as-card v-bind="optionsBinding.props" v-on="optionsBinding.on" :extra-tab-label="optionsExtraTabLabel" :start-on-extra-tab="cardStartsOnExtraTab">
          <template v-if="$slots['options-extra']" #extra><slot name="options-extra" /></template>
        </FullTextSearchOptionsPanel>
      </PageCard>
      <div v-if="!showOptionsCard" class="results-list-wrap">
        <slot name="results" />
      </div>
    </div>

    <slot name="overlay" />
  </div>
</template>

<style scoped>
.search-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  position: relative;
  background: var(--bg-primary);
}
.results-area {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}
/* Anchor for the options panel: on wide screens it floats as a popup below
   the search bar, so it needs the bar's bottom edge as its containing block. */
.dock-bar-row {
  display: flex;
  align-items: flex-start;
}
.dock-bar-slot {
  flex: 1;
  min-width: 0;
}
/* Hung from the dock's filter button (offsets measured above; the dock is the containing block). */
.dock-bar-slot.filter-anchored :deep(.panel) {
  top: var(--dock-filter-top);
  left: var(--dock-filter-left);
  right: auto;
  inset-inline-start: auto;
  margin-inline-start: 0;
  height: var(--dock-filter-height);
}
.search-bar-dock {
  position: relative;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  /* Above the results area, so the dock's popups (options panel, filter and sort
     dropdowns) paint over the results list. */
  z-index: 11;
}
/* Inside the clean-page card the filter dropdown has no dock to hang from. With no
   offsets at all it starts where it sits in flow, right under the bar, and its
   containing block stays the results area (the nearest positioned ancestor, outside the
   card), so the card's own clipping does not cut it. The height is measured above. */
.card-bar-slot :deep(.panel) {
  /* Over the card's options and tab row, not under them. */
  z-index: 30;
  top: auto;
  inset-inline-start: auto;
  margin-inline-start: 8px;
  height: var(--card-filter-height, 60vh);
}
/* Hung from the card's filter button (offsets measured above). */
.card-bar-slot.filter-anchored :deep(.panel) {
  top: var(--card-filter-top);
  left: var(--card-filter-left);
  right: auto;
  margin-inline-start: 0;
}
/* Room around the bar inside the card (TopSearchBar's own 8px/6px is tuned for the
   page edge, too tight in the card). */
.card-bar-row {
  display: flex;
  align-items: center;
  flex-shrink: 0;
}
.card-bar-slot {
  flex: 1;
  min-width: 0;
  padding: 4px 0;
}
/* The card owns the frame; the panel inside is just its lower section. */
.results-area :deep(.options-panel.as-card) {
  width: 100%;
  max-width: 100%;
  min-height: 0;
  flex: 1 1 auto;
  border: none;
  border-radius: 0;
  box-shadow: none;
}
/* The card paints the one fill; the panel must not paint its own bg-secondary over it
   (else the panel and the bar's strip show two shades). */
.results-area :deep(.options-panel.as-card),
.results-area :deep(.options-panel.as-card .panel-header) {
  background: none;
}
.results-list-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
</style>
