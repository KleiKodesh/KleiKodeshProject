<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import DialogShell from '@/components/DialogShell.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { isWithdrawn, pageImageWidth, pdfPageImage, type PageImage } from './pdfPageImages'

/**
 * A PDF hit's whole page, in a dialog over the results (the row's eye button): the page drawn by the service like the row's
 * strip (pdfPageImages, `wholePage`), its words boxed. Escape or a click outside closes it. Zoom: Ctrl+wheel / a trackpad pinch,
 * Ctrl + / - / 0; zoomed in, the page scrolls inside the dialog and is drawn again at its new size (sharp, not stretched).
 */
const props = defineProps<{ path: string; page: number; words: string[]; positions?: number[]; title: string }>()
const emit = defineEmits<{ close: [] }>()

const hostWindow = useHostWindow()
const image = shallowRef<PageImage | null>(null)
const failed = ref(false)

/** The page is drawn as wide as it can be shown: most of the window's height at a typical page's shape, within its width. */
const cssWidth = computed(() => Math.round(Math.min(hostWindow.innerWidth * 0.9, hostWindow.innerHeight * 0.88 * 0.7)))

const zoom = ref(1)
const MIN_ZOOM = 0.5
const MAX_ZOOM = 4
function setZoom(next: number) { zoom.value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next)) }

/** The drawing asked last: withdrawn by a newer zoom or the dialog closing, so a closed preview is never drawn. */
let asking: AbortController | null = null
onBeforeUnmount(() => asking?.abort())
function load() {
  const width = pageImageWidth(cssWidth.value * zoom.value, hostWindow.devicePixelRatio || 1)
  const asked = zoom.value
  asking?.abort()
  asking = new AbortController()
  void pdfPageImage(props.path, props.page, width, props.words, NaN, true, props.positions ?? [], false, asking.signal).then((got) => {
    if (isWithdrawn(got)) return
    if (asked !== zoom.value && image.value) return   // zoomed again meanwhile: that drawing is coming
    if (got.url) image.value = got
    else if (!image.value) failed.value = true
  })
}
onMounted(load)
let zoomTimer: ReturnType<typeof setTimeout> | null = null
watch(zoom, () => {
  if (zoomTimer != null) clearTimeout(zoomTimer)
  zoomTimer = setTimeout(() => { zoomTimer = null; load() }, 250)
})
onBeforeUnmount(() => { if (zoomTimer != null) clearTimeout(zoomTimer) })

// Ctrl+wheel and a trackpad pinch (a wheel with ctrlKey) zoom the page, not the app
function onWheel(event: WheelEvent) {
  if (!event.ctrlKey) return
  event.preventDefault()
  event.stopPropagation()
  setZoom(zoom.value * Math.exp(-event.deltaY * 0.0025))
}
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!event.ctrlKey) return
  if (event.key === '+' || event.key === '=') setZoom(zoom.value * 1.2)
  else if (event.key === '-') setZoom(zoom.value / 1.2)
  else if (event.key === '0') setZoom(1)
  else return
  event.preventDefault()
  event.stopPropagation()
}, { capture: true })

const marks = computed(() => {
  const m = image.value?.marks ?? new Float32Array(0)
  const boxes: Record<string, string>[] = []
  for (let i = 0; i + 3 < m.length; i += 4) {
    boxes.push({
      left: `${m[i]! * 100}%`, top: `${m[i + 1]! * 100}%`,
      width: `${(m[i + 2]! - m[i]!) * 100}%`, height: `${(m[i + 3]! - m[i + 1]!) * 100}%`,
    })
  }
  return boxes
})
</script>

<template>
  <DialogShell :width="`${cssWidth}px`" :aria-label="title" :card-style="{ padding: '0', overflow: 'auto', maxHeight: '92vh' }" @close="emit('close')">
    <div class="zoom-area" @wheel="onWheel">
      <div v-if="image" class="page" :style="{ width: `${zoom * 100}%` }">
        <img :src="image.url" alt="" draggable="false" />
        <span v-for="(box, i) in marks" :key="i" class="mark" :style="box" />
      </div>
      <div v-else-if="failed" class="message">{{ $t('userSpace.folderSearchPageFailed') }}</div>
      <div v-else class="loading"><LoadingAnimation /></div>
    </div>
  </DialogShell>
</template>

<style scoped>
.zoom-area {
  min-height: 100%;
}
.page {
  position: relative;
  margin-inline: auto;
  background: #fff;
  line-height: 0;
}
.page img {
  width: 100%;
  height: auto;
  user-select: none;
}
.mark {
  position: absolute;
  background: var(--search-match-bg, rgba(255, 213, 0, 0.45));
  mix-blend-mode: multiply;
  pointer-events: none;
}
.loading {
  aspect-ratio: 0.7;
}
.message {
  padding: 24px;
  color: var(--text-secondary);
}
</style>
