<script setup lang="ts">
import { nextTick, onMounted, ref } from 'vue'
import { onClickOutside, useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useI18n } from 'vue-i18n'

/**
 * Names a new bookmark: a speech bubble whose arrow points at the bookmark's place in the text
 * (`locate`), so the reader sees where it goes. Its box is the side panel search bar's size, empty
 * with a placeholder. `done(name, keep)`:
 *   - Enter: keep, with the typed name (empty: the suggested one - the reader confirmed it);
 *   - a click anywhere outside: closes - keep with the typed name, or DISCARD the bookmark
 *     when the box is empty;
 *   - Esc: discard.
 * Above the point, or below it when there is no room; it FOLLOWS the point (read again on every
 * scroll / resize, once a frame). When the point is scrolled out of the text area (`fallback`),
 * the bubble sticks to that area's top or bottom edge, its arrow pointing the way to its place
 * ("I belong up there / down there"). Without a point at the start, the top centre of `fallback`.
 */
const props = defineProps<{ locate: () => DOMRect | null; fallback: HTMLElement | null }>()
const emit = defineEmits<{ done: [name: string | null, keep: boolean] }>()
const hostWindow = useHostWindow()
/** The box's direction while empty: the app's language (Hebrew: right to left); typed text sets its own. */
const { locale } = useI18n()
const uiDir = () => (locale.value.startsWith('he') ? 'rtl' : 'ltr')

const name = ref('')
const popup = ref<HTMLElement | null>(null)
const input = ref<HTMLInputElement | null>(null)
const style = ref<Record<string, string>>({})
/** The bubble's side of the point: its arrow points down at it (above) or up at it (below). */
const below = ref(false)
/** Whether the bubble points at the bookmark (false: the fallback place, no arrow). */
const pointed = ref(false)


const BUBBLE_HEIGHT = 34
const ARROW = 7

/** Which edge the point last went out by (its row may then be undrawn: no rect to tell). */
let lastSide: 'above' | 'below' | null = null
function place() {
  const point = props.locate()
  const area = props.fallback?.getBoundingClientRect()
  const side = point && area
    ? (point.bottom < area.top ? 'above' : point.top > area.bottom ? 'below' : null)
    : point ? null : lastSide
  if (point || side) lastSide = side
  if (side && area) {
    // Stuck to the edge its place is beyond, the arrow pointing that way.
    pointed.value = true
    below.value = side === 'above'
    const top = side === 'above' ? area.top + ARROW + 2 : area.bottom - BUBBLE_HEIGHT - ARROW - 2
    // Across: the point's x, else where the bubble already was, else the area's centre.
    const left = point?.left ?? (style.value.left ? parseFloat(style.value.left) : area.left + area.width / 2)
    style.value = { top: `${top}px`, left: `${left}px` }
  } else if (point) {
    pointed.value = true
    below.value = point.top - BUBBLE_HEIGHT - ARROW < (area?.top ?? 0) + 4
    const top = below.value ? point.bottom + ARROW : point.top - BUBBLE_HEIGHT - ARROW
    style.value = { top: `${top}px`, left: `${point.left}px` }
  } else if (pointed.value) {
    // Undrawn with no side known: stays where it was.
  } else {
    const rect = props.fallback?.getBoundingClientRect()
    if (rect) style.value = { top: `${rect.top + 12}px`, left: `${rect.left + rect.width / 2}px` }
  }
}
let framePending = false
function placeNextFrame() {
  if (framePending) return
  framePending = true
  hostWindow.requestAnimationFrame(() => {
    framePending = false
    place()
  })
}
// Capture: the reader's scroller scrolls, not the window.
useEventListener(hostWindow, 'scroll', placeNextFrame, { capture: true, passive: true })
useEventListener(hostWindow, 'resize', placeNextFrame, { passive: true })

onMounted(() => {
  place()
  void nextTick(() => input.value?.focus())
})

let finished = false
function finish(how: 'enter' | 'away' | 'cancel') {
  if (finished) return
  finished = true
  const typed = name.value.trim()
  if (how === 'enter') emit('done', typed || null, true)
  else if (how === 'away') emit('done', typed || null, !!typed)
  else emit('done', null, false)
}
onClickOutside(popup, () => finish('away'))
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div
      ref="popup"
      class="bookmark-name-popup"
      :class="{ below, pointed }"
      :style="style"
      role="dialog"
      :aria-label="$t('components.sideBar.bookmarkNamePlaceholder')"
      :dir="uiDir()"
    >
      <input
        ref="input"
        v-model="name"
        class="name-input"
        :dir="name ? 'auto' : uiDir()"
        :placeholder="$t('components.sideBar.bookmarkNamePlaceholder')"
        @keydown.enter.prevent="finish('enter')"
        @keydown.esc.stop.prevent="finish('cancel')"
      />
    </div>
  </Teleport>
</template>

<style scoped>
.bookmark-name-popup {
  position: fixed;
  z-index: 1000;
  /* Centred on the point (or the fallback's centre). */
  transform: translateX(-50%);
  box-sizing: border-box;
  height: 34px;
  padding: 5px;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.16);
}
/* The speech bubble's arrow, at the point: a bordered triangle (outer = border, inner = fill). */
.bookmark-name-popup.pointed::before,
.bookmark-name-popup.pointed::after {
  content: '';
  position: absolute;
  left: 50%;
  transform: translateX(-50%);
  border: 7px solid transparent;
}
.bookmark-name-popup.pointed::before {
  top: 100%;
  border-top-color: var(--border-color);
}
.bookmark-name-popup.pointed::after {
  top: calc(100% - 1px);
  border-top-color: var(--bg-primary);
}
.bookmark-name-popup.pointed.below::before {
  top: auto;
  bottom: 100%;
  border-top-color: transparent;
  border-bottom-color: var(--border-color);
}
.bookmark-name-popup.pointed.below::after {
  top: auto;
  bottom: calc(100% - 1px);
  border-top-color: transparent;
  border-bottom-color: var(--bg-primary);
}
/* The side panel search bar's size and look (SidePanelSearchBar). */
.name-input {
  width: 190px;
  box-sizing: border-box;
  height: 24px;
  padding: 0 8px;
  font-size: 11.5px;
  color: var(--text-primary);
  background: var(--hover-bg);
  border: 1px solid transparent;
  border-radius: 8px;
  outline: none;
}
</style>
