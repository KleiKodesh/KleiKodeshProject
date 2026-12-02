<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useTabStore } from '@/stores/tabStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useAppWindowKey } from '@/composables/appWindow'
import { forgetHtmlFrame, htmlFrameLoaded, htmlFrames, setHtmlFrameElement, type HtmlFrame } from './htmlFrames'
import { useHtmlPageFilter } from './htmlPageFilter'

/**
 * Every live local HTML page iframe of this app window, mounted ONCE here and never moved (moving an iframe reloads
 * it); see htmlFrames.ts. Each is positioned over its tab's placeholder with CSS anchor positioning and hidden with
 * visibility when its tab is not shown. Rendered after the panes (an anchor must come first in the document).
 */
const tabStore = useTabStore()
const hostWindow = useHostWindow()
const appWindowKey = useAppWindowKey()
const isMainLayer = appWindowKey === ''
const filter = useHtmlPageFilter(() => hostWindow.document)

// A page tab moved to another window reloads there (an iframe cannot cross documents).
const liveFrames = computed(() => [...htmlFrames.values()].filter((f) =>
  (tabStore.tabs.find((t) => t.id === f.tabId)?.windowKey ?? '') === appWindowKey))

// A closed tab: its iframe goes (the main layer alone does this page-wide work).
watch(
  () => tabStore.tabs.map((tab) => tab.id).join('|'),
  () => {
    if (!isMainLayer) return
    const tabIds = new Set(tabStore.tabs.map((tab) => tab.id))
    for (const tabId of [...htmlFrames.keys()]) if (!tabIds.has(tabId)) forgetHtmlFrame(tabId)
  },
)

function frameStyle(frame: HtmlFrame): string {
  return [
    `position-anchor: ${frame.anchor}`,
    'top: anchor(top)', 'left: anchor(left)', 'width: anchor-size(width)', 'height: anchor-size(height)',
    `visibility: ${frame.shown ? 'visible' : 'hidden'}`,
    `filter: ${filter.value}`,
  ].join('; ')
}

// A split divider drag must not lose its pointer to a frame under it.
const dragging = ref(false)
useEventListener(hostWindow.document, 'pointerdown', (e: PointerEvent) => {
  if ((e.target as Element | null)?.closest?.('[data-split-divider]')) dragging.value = true
}, { capture: true })
useEventListener(hostWindow.document, ['pointerup', 'pointercancel'], () => (dragging.value = false), { capture: true })
useEventListener(hostWindow, 'blur', () => (dragging.value = false))
</script>

<template>
  <div class="html-frame-layer">
    <!-- sandbox and name before src, and a new frame per address: both must be in place before the first navigation
         (the host keeps a "khs-page" frame on its own origin: AppViewerPopup.WatchLocalHtmlPageFrame). -->
    <iframe
      v-for="frame in liveFrames"
      :key="`${frame.tabId}:${frame.src}`"
      :ref="(el) => setHtmlFrameElement(frame.tabId, el as HTMLIFrameElement | null, frame.src)"
      class="html-frame"
      :class="{ 'html-frame--dragging': dragging }"
      :sandbox="frame.sandbox"
      :name="frame.sandbox ? 'khs-page' : undefined"
      :src="frame.src"
      :style="frameStyle(frame)"
      @load="htmlFrameLoaded(frame.tabId)"
    />
  </div>
</template>

<style scoped>
.html-frame {
  position: fixed;
  box-sizing: border-box;
  border: 0;
  background: #fff;
  /* Above the page it covers, below menus, dialogs and the toast. */
  z-index: 1;
}
.html-frame--dragging {
  pointer-events: none;
}
</style>
