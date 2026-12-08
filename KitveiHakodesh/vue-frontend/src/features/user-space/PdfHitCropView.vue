<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { pageImageWidth, pdfPageImage, type PageImage } from './pdfPageImages'

/**
 * A PDF hit shown as its strip of the page (pdfPageImages): standard height, around the hit's words, which are boxed over it.
 * The service finds the words in the page's text as it draws the strip; a page without text (a scan) is cut around the hit's
 * rough place (`center`, from the index). A loading animation shows until the strip is drawn; only when it cannot be drawn does the slot (the hit's text) show. Mounted only for the rows the
 * windowed scroller shows, so images are drawn on demand.
 */
const props = defineProps<{
  path: string
  /** 1-based; 0 while the hit's snippet has not come. */
  page: number
  center: number
  words: string[]
  failed?: boolean
}>()

const root = ref<HTMLElement | null>(null)
const image = shallowRef<PageImage | null>(null)
const broken = ref(false)
/** When the row mounted (dev timing: how long until its strip shows). */
const mountedAt = performance.now()

/** Asks again once when a shown image breaks (its URL was dropped from the kept pages while this row still held it). */
let retried = false
function load() {
  const el = root.value
  if (!el || props.page < 1 || !seen) return
  const width = pageImageWidth(el.clientWidth || 600, el.ownerDocument.defaultView?.devicePixelRatio ?? 1)
  const asked = `${props.path}|${props.page}`
  void pdfPageImage(props.path, props.page, width, props.words, props.center).then((got) => {
    if (`${props.path}|${props.page}` !== asked) return
    if (!got.url) { broken.value = true; return }
    image.value = got
    if (import.meta.env.DEV) console.debug(`[folder search] strip shown ${Math.round(performance.now() - mountedAt)} ms after its row mounted (page ${props.page})`)
  })
}
function onImageError() {
  image.value = null
  if (retried) { broken.value = true; return }
  retried = true
  load()
}
/** FAST: drawn only once the row is on screen - the scroller's extra rows above and below would otherwise queue ahead of the
 *  visible ones (the service draws one page at a time). See README.md "PDF results". */
let seen = false
let observer: IntersectionObserver | null = null
onMounted(() => {
  const el = root.value
  const View = el?.ownerDocument.defaultView?.IntersectionObserver
  if (!el || !View) { seen = true; load(); return }
  observer = new View((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return
    observer?.disconnect()
    observer = null
    seen = true
    load()
  })
  observer.observe(el)
})
onBeforeUnmount(() => observer?.disconnect())
watch(() => `${props.path}|${props.page}|${props.center}|${props.words.join('')}`, () => { image.value = null; broken.value = false; retried = false; load() })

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
  <div ref="root" class="pdf-hit-crop">
    <slot v-if="failed || broken" />
    <div v-else-if="image" class="strip">
      <img :src="image.url" alt="" draggable="false" @error="onImageError" />
      <span v-for="(box, i) in marks" :key="i" class="mark" :style="box" />
    </div>
    <div v-else class="strip loading"><LoadingAnimation /></div>
  </div>
</template>

<style scoped>
.strip {
  position: relative;
  width: 100%;
  /* every strip as tall (Core PdfiumPageImages.StripHeightOfWidth), loading or drawn: rows never change height */
  aspect-ratio: 1 / 0.3;
  overflow: hidden;
  background: #fff;
  border-radius: 2px;
}
.strip.loading {
  background: none;
}
.strip img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  /* a page shorter than a strip (a wide banner) comes back shorter: shown at its own shape, not stretched */
  object-fit: contain;
  object-position: top;
  user-select: none;
}
.mark {
  position: absolute;
  background: var(--search-match-bg, rgba(255, 213, 0, 0.45));
  mix-blend-mode: multiply;
  pointer-events: none;
}
</style>
