<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
/**
 * The recent-searches popup: the list of previously-run queries that drops under a
 * search input. Draws what `useRecentSearches` holds — this component owns no state.
 *
 * This is the app's own dropdown, not a native <datalist> and not browser autofill
 * (see useRecentSearches for why neither is available here). Styled as a rounded,
 * soft-shadowed Fluent surface with a connector notch pointing at the field, a header
 * with a close button, medium rows, a filled active row, and the un-typed completion
 * of each match in bold.
 *
 * Teleported to <body> and fixed-positioned so it escapes any overflow/stacking
 * context. Flips above the input when there isn't room below (e.g. the FTS bar
 * is docked at the bottom of the page); the notch flips to keep facing the field.
 *
 * <RecentSearchesDropdown :controller="recents" />
 */
import { computed, watch, nextTick, ref } from 'vue'
import { useElementBounding, useWindowSize, onClickOutside } from '@vueuse/core'
import { useHostBoundingUpdates } from '@/composables/useHostResizeObserver'
import { onNativeChromePressed } from '@/webview-host/nativeChromePress'
import { IconDismiss12Regular, IconFolder16Filled } from '@iconify-prerendered/vue-fluent'
import type { RecentSearchesController } from '@/composables/useRecentSearches'

const props = defineProps<{
  controller: RecentSearchesController
  /** Header text; absent = "recent searches". */
  title?: string
  /** The typed text each suggestion completes (drawn normal, the rest bold); absent = the whole query. */
  typed?: string
  /** Suggestions that name a folder (a category), drawn with a folder icon; absent = none. */
  isFolder?: (item: string) => boolean
}>()
const recents = props.controller

const inputElRef = computed(() => recents.inputEl.value)
const { top, left, width, height, update: updateInputBounds } = useElementBounding(inputElRef)
// VueUse's own observer is the page window's; this one is the app window's (useHostResizeObserver)
useHostBoundingUpdates(inputElRef, updateInputBounds)
const { width: winW, height: winH } = useWindowSize({ window: useHostWindow() })

// The FTS input is flex:1 (fills the whole bar), so matching its width makes the
// bubble absurdly wide. Instead size to content with a cap, anchored to the
// field's leading (RTL: right) edge.
const MAX_WIDTH = 460

const bubbleRef = ref<HTMLElement | null>(null)
const listRef = ref<HTMLElement | null>(null)

const GAP = 9 // leaves room for the ~6px notch to almost touch the field
const MARGIN = 8
const MAX_HEIGHT = 200 // ~5 rows, then scroll

const spaceBelow = computed(() => winH.value - (top.value + height.value) - GAP - MARGIN)
const spaceAbove = computed(() => top.value - GAP - MARGIN)
const openUp = computed(() => spaceBelow.value < MAX_HEIGHT && spaceAbove.value > spaceBelow.value)
const listMaxHeight = computed(() =>
  Math.max(80, Math.min(MAX_HEIGHT, openUp.value ? spaceAbove.value : spaceBelow.value)),
)

const style = computed(() => {
  // Anchor the bubble's right edge to the input's right edge (RTL start); width
  // is content-driven (see CSS) but never wider than the field or MAX_WIDTH.
  const base = {
    position: 'fixed' as const,
    right: `${Math.max(0, winW.value - (left.value + width.value))}px`,
    maxWidth: `${Math.min(width.value, MAX_WIDTH)}px`,
  }
  return openUp.value
    ? { ...base, bottom: `${winH.value - top.value + GAP}px` }
    : { ...base, top: `${top.value + height.value + GAP}px` }
})

// Bold the un-typed completion: prefix (what you typed) normal, remainder bold.
const typedLen = computed(() => (props.typed ?? recents.query.value.trim()).length)
function head(item: string) {
  return typedLen.value ? item.slice(0, typedLen.value) : item
}
function tail(item: string) {
  return typedLen.value ? item.slice(typedLen.value) : ''
}

onClickOutside(bubbleRef, () => recents.onBlur(), { ignore: [inputElRef], window: useHostWindow() })

// Pressing the native chrome (tab strip / title bar) produces no DOM event, so the
// outside-click handler above cannot see it — the host pushes it to us instead.
onNativeChromePressed(() => recents.onBlur())

watch(
  () => recents.activeIndex.value,
  async (i) => {
    if (i < 0) return
    await nextTick()
    listRef.value
      ?.querySelectorAll<HTMLElement>('.recents-item')[i]
      ?.scrollIntoView({ block: 'nearest' })
  },
)
// The window this is drawn in: its menus and dialogs open there (hostWindow.ts).
const hostWindow = useHostWindow()
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div
      v-if="recents.open.value && recents.suggestions.value.length"
      ref="bubbleRef"
      class="recents-bubble"
      :class="openUp ? 'up' : 'down'"
      :style="style"
    >
      <div class="recents-header">
        <span class="recents-title">{{ title ?? $t('components.recentSearches') }}</span>
        <button
          class="recents-close"
          type="button"
          tabindex="-1"
          :title="$t('components.close')"
          :aria-label="$t('components.close')"
          @mousedown.prevent.stop
          @click.stop="recents.onBlur()"
        >
          <IconDismiss12Regular />
        </button>
      </div>
      <ul ref="listRef" class="recents-list" :style="{ maxHeight: `${listMaxHeight}px` }" role="listbox">
        <li
          v-for="(item, i) in recents.suggestions.value"
          :key="item"
          class="recents-item"
          :class="{ active: i === recents.activeIndex.value }"
          role="option"
          :aria-selected="i === recents.activeIndex.value"
          @mousedown.prevent="recents.commit(item)"
          @mouseenter="recents.setActive(i)"
        >
          <IconFolder16Filled v-if="isFolder?.(item)" class="recents-folder" aria-hidden="true" /><span class="af-head">{{ head(item) }}</span><span class="af-tail">{{ tail(item) }}</span>
        </li>
      </ul>
      <span class="recents-notch" aria-hidden="true" />
    </div>
  </Teleport>
</template>

<style scoped>
.recents-bubble {
  z-index: 10000;
  width: max-content; /* size to the longest suggestion, capped by inline max-width */
  min-width: 200px;
  /* Padding here (not on the list) insets the scroll list — and its scrollbar —
     from the rounded corners, so the scrollbar track isn't clipped by the radius.
     The notch side gets extra padding so no row sits under the notch. */
  padding: 6px;
  overflow: visible; /* let the notch stick out */
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 14px;
  box-shadow:
    0 10px 30px rgba(0, 0, 0, 0.34),
    0 2px 8px rgba(0, 0, 0, 0.2);
}
.recents-list {
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  /* Standard properties only — ::-webkit-scrollbar-* rules are dead since
     Chrome 121 when these are set, and would defeat the hidden-scrollbars
     tinting (see main.css) if they ever came back to life. */
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--text-secondary) 30%, transparent) transparent;
}
.recents-item {
  display: block;
  height: 26px;
  line-height: 26px;
  padding: 0 12px;
  border-radius: 8px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: default;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.recents-item + .recents-item {
  margin-top: 1px;
}
.recents-item.active {
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
}
.recents-folder {
  width: 14px;
  height: 14px;
  margin-inline-end: 6px;
  vertical-align: -2px;
  color: var(--text-secondary);
}
.af-head {
  opacity: 0.85;
}
.af-tail {
  font-weight: 700;
}

/* Header — a title on the leading (RTL: right) side and a close button on the
   trailing side, with a separator line beneath it before the list. */
.recents-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  /* The separator is the header's bottom border, so the header's own bottom
     padding is the gap between the title and the line. Without it the title
     sits right on top of the rule. */
  padding: 2px 8px 7px 4px;
  margin-bottom: 5px;
  border-bottom: 1px solid var(--border-color);
}
.recents-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.recents-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border: none;
  background: none;
  border-radius: 4px;
  color: var(--text-secondary);
  cursor: pointer;
  opacity: 0.7;
}
.recents-close:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--text-primary) 12%, transparent);
  color: var(--text-primary);
}
.recents-close svg {
  width: 12px;
  height: 12px;
}

/* Reserve room on the notch side so no row ever sits under the notch's
   inner half (which paints bubble-bg and would otherwise cover the row). */
.recents-bubble.up {
  padding-bottom: 13px;
}
.recents-bubble.down {
  padding-top: 13px;
}

/* Connector notch — a rotated square that reads as a triangle, with the two
   outward-facing edges bordered to blend into the bubble outline. */
.recents-notch {
  position: absolute;
  z-index: 1; /* paint above the list */
  width: 12px;
  height: 12px;
  inset-inline-start: 20px;
  background: var(--bg-secondary);
  transform: rotate(45deg);
}
.recents-bubble.up .recents-notch {
  bottom: -6px;
  border-inline-start: 1px solid var(--border-color);
  border-bottom: 1px solid var(--border-color);
}
.recents-bubble.down .recents-notch {
  top: -6px;
  border-inline-end: 1px solid var(--border-color);
  border-top: 1px solid var(--border-color);
}
</style>
