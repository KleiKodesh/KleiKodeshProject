<script setup lang="ts">
// Filter pills: an "all" pill plus one toggle pill per item. Nothing selected = all.
// Wide: each pill is as wide as its text and rows wrap.
// Narrow (container under NARROW_WIDTH): one row; pills that don't fit go behind a "+N"
// pill whose dropdown lists them.
import { useHostResizeObserver, useHostElementSize } from '@/composables/useHostResizeObserver'
import { ref, computed, nextTick, watch } from 'vue'
import { IconCheckmark16Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'

export interface FilterPillItem {
  key: string
  label: string
  title?: string
  /** A placeholder: shows a state (e.g. "files: building the index") and cannot be picked. */
  placeholder?: boolean
  /** With `placeholder`: the state is a failure, drawn in the danger colour. */
  danger?: boolean
}

const props = defineProps<{
  items: FilterPillItem[]
  allLabel: string
  itemTestId?: string
  /** 'small' for tight places (the search dropdowns): lower, smaller-text pills. */
  size?: 'normal' | 'small'
  /** Always one row with a "+N" overflow pill, at any width (not only when narrow). */
  oneRow?: boolean
}>()
const selected = defineModel<string[]>({ required: true })

const NARROW_WIDTH = 480
/** Room kept for the "+N" pill when some pills overflow. */
const MORE_PILL_WIDTH = computed(() => (props.size === 'small' ? 42 : 52))

const rootRef = ref<HTMLElement | null>(null)
const measureRef = ref<HTMLElement | null>(null)
const { width: rootWidth } = useHostElementSize(rootRef)
const isNarrow = computed(() => rootWidth.value > 0 && (props.oneRow || rootWidth.value < NARROW_WIDTH))

// Widths of every pill ("all" first), read from an invisible copy of the full row.
const pillWidths = ref<number[]>([])
function measure() {
  const el = measureRef.value
  if (!el) return
  pillWidths.value = [...el.children].map((c) => (c as HTMLElement).offsetWidth)
}
useHostResizeObserver(measureRef, measure)
watch(() => props.items, () => nextTick(measure), { deep: true })

/**
 * Which items (after "all") sit in the row; the rest go to the dropdown. Packed greedily in
 * order: an item too wide for what is left does not end the row - a later, narrower one that
 * still fits takes the space (the row keeps its order; the dropdown holds what was skipped).
 */
const visibleKeys = computed<Set<string>>(() => {
  const all = new Set(props.items.map((item) => item.key))
  if (!isNarrow.value) return all
  const GAP = props.size === 'small' ? 4 : 6
  const widths = pillWidths.value
  if (widths.length !== props.items.length + 1) return all
  const total = widths.reduce((sum, w) => sum + w + GAP, -GAP)
  if (total <= rootWidth.value) return all
  let used = (widths[0] ?? 0) + GAP + MORE_PILL_WIDTH.value
  const fits = new Set<string>()
  props.items.forEach((item, i) => {
    const width = widths[i + 1] ?? 0
    if (used + width + GAP > rootWidth.value) return
    used += width + GAP
    fits.add(item.key)
  })
  return fits
})
const visibleItems = computed(() => props.items.filter((item) => visibleKeys.value.has(item.key)))
const hiddenItems = computed(() => props.items.filter((item) => !visibleKeys.value.has(item.key)))
const hiddenSelectedCount = computed(
  () => hiddenItems.value.filter((i) => selected.value.includes(i.key)).length,
)

function toggle(key: string) {
  if (props.items.find((item) => item.key === key)?.placeholder) return
  selected.value = selected.value.includes(key)
    ? selected.value.filter((k) => k !== key)
    : [...selected.value, key]
}

const isMoreOpen = ref(false)
const moreButtonRef = ref<HTMLElement | null>(null)
const dropdownRef = ref<HTMLElement | null>(null)
const { justClosed } = useDropdownClose(dropdownRef, () => (isMoreOpen.value = false), {
  toggleButton: moreButtonRef,
})
function toggleMore() {
  if (justClosed.value) return
  isMoreOpen.value = !isMoreOpen.value
}
watch(hiddenItems, (items) => { if (!items.length) isMoreOpen.value = false })
</script>

<template>
  <div ref="rootRef" class="filter-pills" :class="{ narrow: isNarrow, small: size === 'small' }" role="group">
    <button
      class="filter-pill"
      :class="{ active: !selected.length }"
      @mousedown.prevent
      @click="selected = []"
    >{{ allLabel }}</button>
    <button
      v-for="item in visibleItems"
      :key="item.key"
      class="filter-pill"
      :class="{ active: selected.includes(item.key), placeholder: item.placeholder, danger: item.danger }"
      :disabled="item.placeholder"
      :title="item.title ?? item.label"
      :data-testid="itemTestId"
      @mousedown.prevent
      @click="toggle(item.key)"
    >{{ item.label }}</button>
    <div v-if="hiddenItems.length" class="more-host">
      <button
        ref="moreButtonRef"
        class="filter-pill more-pill"
        :class="{ active: hiddenSelectedCount > 0, open: isMoreOpen }"
        aria-haspopup="menu"
        :aria-expanded="isMoreOpen"
        @mousedown.prevent
        @click="toggleMore"
      >+{{ hiddenItems.length }}</button>
      <div v-if="isMoreOpen" ref="dropdownRef" class="more-dropdown" role="menu">
        <button
          v-for="item in hiddenItems"
          :key="item.key"
          class="option-row"
          role="menuitemcheckbox"
          :aria-checked="selected.includes(item.key)"
          :disabled="item.placeholder"
          :title="item.title ?? item.label"
          :data-testid="itemTestId"
          @mousedown.prevent
          @click="toggle(item.key)"
        >
          <IconCheckmark16Regular class="check" :class="{ shown: selected.includes(item.key) }" />
          <span class="option-label">{{ item.label }}</span>
        </button>
      </div>
    </div>

    <!-- Invisible copy of the full row, for measuring pill widths. -->
    <div ref="measureRef" class="measure" aria-hidden="true">
      <span class="filter-pill">{{ allLabel }}</span>
      <span v-for="item in items" :key="item.key" class="filter-pill">{{ item.label }}</span>
    </div>
  </div>
</template>

<style scoped>
.filter-pills {
  position: relative;
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.filter-pills.narrow {
  flex-wrap: nowrap;
}
.filter-pill {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  max-width: 260px;
  height: 28px;
  padding: 0 14px;
  font-size: 13px;
  font-family: inherit;
  line-height: 1;
  border: none;
  border-radius: 999px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: pointer;
}
.filter-pills.small { gap: 4px; }
.filter-pills.small .filter-pill {
  height: 22px;
  padding: 0 10px;
  font-size: 12px;
  max-width: 180px;
}
.filter-pills.small .measure { gap: 4px; }
.filter-pill:hover,
.filter-pill.open { background: var(--hover-bg); color: var(--text-primary); }
/* A state, not a filter: no hover, no pointer, dashed so it never reads as a pickable pill. */
.filter-pill.placeholder,
.filter-pill.placeholder:hover {
  background: transparent;
  color: var(--text-secondary);
  outline: 1px dashed var(--border-color);
  outline-offset: -1px;
  cursor: default;
}
.filter-pill.placeholder.danger,
.filter-pill.placeholder.danger:hover {
  color: var(--status-danger);
}
.option-row:disabled { color: var(--text-secondary); cursor: default; }
.option-row:disabled:hover { background: transparent; }
/* Same active look as the toolbar / commentary-nav toggle buttons. */
.filter-pill.active,
.filter-pill.active:hover {
  background: var(--active-bg);
  color: var(--text-primary);
}

.measure {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
  display: flex;
  gap: 6px;
  inset-inline-start: 0;
  top: 0;
  width: max-content;
}

.more-host {
  position: relative;
  flex-shrink: 0;
}
/* Same size rules as every dropdown: 180-300 wide, up to 320 high, 28 px rows. */
.more-dropdown {
  position: absolute;
  top: calc(100% + 4px);
  inset-inline-end: 0;
  min-width: 180px;
  max-width: 300px;
  max-height: 320px;
  overflow-y: auto;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  z-index: 100;
  padding: 2px 0;
}
.option-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 28px;
  padding: 0 10px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  text-align: start;
  cursor: pointer;
}
.option-row:hover { background: var(--hover-bg); }
.option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.check {
  flex-shrink: 0;
  visibility: hidden;
}
.check.shown { visibility: visible; }
</style>
