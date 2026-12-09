<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { isWithdrawn, pageImageWidth, pdfPageImage, type PageImage } from './pdfPageImages'

/**
 * A PDF hit shown as its strip of the page (pdfPageImages): standard height, around the hit's words, which are boxed over it.
 * The service finds the words in the page's text as it draws the strip; a page without text (a scan) is cut around the hit's
 * rough place (`center`, from the index). A loading animation shows until the strip is drawn; only when it cannot be drawn does
 * the slot (the hit's text) show, and `broken` tells the list to read that text. Mounted only for the rows the windowed scroller
 * shows, so images are drawn on demand; a row that leaves before its strip is drawn withdraws its ask.
 */
const props = defineProps<{
  path: string
  /** 1-based; 0 while the hit's place (page) has not come. */
  page: number
  center: number
  words: string[]
  /** The hit's matched word positions from the index: those exact words are boxed (`words` only when empty). */
  positions?: number[]
  failed?: boolean
  /** The list's zoom (zoom x text size; 1 = as wide as the row): the strip grows / shrinks with the text. */
  scale?: number
}>()
const emit = defineEmits<{ broken: [] }>()
/** Every strip's height as a share of its width: Core PdfiumPageImages.StripHeightOfWidth. */
const STRIP_HEIGHT_OF_WIDTH = 0.24
const scale = computed(() => Math.min(4, Math.max(0.3, props.scale ?? 1)))

const root = ref<HTMLElement | null>(null)
const image = shallowRef<PageImage | null>(null)
const broken = ref(false)
watch(broken, (now) => { if (now) emit('broken') })
/** When the row mounted (dev timing: how long until its strip shows). */
const mountedAt = performance.now()

/** Asks again once when a shown image breaks (its URL was dropped from the kept pages while this row still held it). */
let retried = false
let lastAsked = ''
/** The ask not yet answered: withdrawn when the row leaves or asks anew (the service then never draws it). */
let pending: AbortController | null = null
onBeforeUnmount(() => pending?.abort())
/** Everything the strip depends on but its width. */
const askKey = computed(() => `${props.path}|${props.page}|${props.center}|${props.words.join(' ')}|${(props.positions ?? []).join(',')}`)
function load() {
  const el = root.value
  if (!el || props.page < 1 || !seen) return
  // drawn at the size shown: a zoomed-in strip is drawn wider (sharp), not stretched
  const width = pageImageWidth((el.clientWidth || 600) * scale.value, el.ownerDocument.defaultView?.devicePixelRatio ?? 1)
  const asked = `${askKey.value}|${width}`
  lastAsked = asked
  pending?.abort()
  const mine = (pending = new AbortController())
  void pdfPageImage(props.path, props.page, width, props.words, props.center, false, props.positions ?? [], false, mine.signal).then((got) => {
    // a newer ask (another page, words, or width after a zoom) owns the row now
    if (lastAsked !== asked || isWithdrawn(got)) return
    if (pending === mine) pending = null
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
// zoomed: drawn again at the new size, the old drawing shown (stretched) until it comes; a wheel zoom's steps settle first
let zoomTimer: ReturnType<typeof setTimeout> | null = null
watch(scale, () => {
  if (zoomTimer != null) clearTimeout(zoomTimer)
  zoomTimer = setTimeout(() => { zoomTimer = null; load() }, 250)
})
onBeforeUnmount(() => { if (zoomTimer != null) clearTimeout(zoomTimer) })
watch(askKey, () => { image.value = null; broken.value = false; retried = false; load() })

/** The strip box: as wide as the row, as tall as the drawn strip at the zoom (so zooming in makes the row taller). */
const boxStyle = computed(() => ({ aspectRatio: `1 / ${STRIP_HEIGHT_OF_WIDTH * scale.value}` }))
/** The drawn strip inside the box: `scale` x the row's width. Zoomed in, it is wider than the row: shifted to keep the words in
 *  view (else its right edge, where Hebrew lines start); zoomed out, it sits at the right. */
const frameStyle = computed(() => {
  const s = scale.value
  let left = 100 - s * 100
  const m = image.value?.marks
  if (s > 1) {
    let center = 1
    if (m && m.length >= 4) {
      let lo = 1, hi = 0
      for (let i = 0; i + 3 < m.length; i += 4) { lo = Math.min(lo, m[i]!); hi = Math.max(hi, m[i + 2]!) }
      center = (lo + hi) / 2
    }
    left = Math.min(0, Math.max(100 - s * 100, 50 - center * s * 100))
  }
  return { width: `${s * 100}%`, left: `${left}%` }
})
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
    <div v-else-if="image" class="strip" :style="boxStyle">
      <div class="frame" :style="frameStyle">
        <img :src="image.url" alt="" draggable="false" @error="onImageError" />
        <span v-for="(box, i) in marks" :key="i" class="mark" :style="box" />
      </div>
    </div>
    <div v-else class="strip loading" :style="boxStyle"><LoadingAnimation /></div>
  </div>
</template>

<style scoped>
.strip {
  position: relative;
  width: 100%;
  /* every strip as tall (Core PdfiumPageImages.StripHeightOfWidth), loading or drawn: rows never change height */
  aspect-ratio: 1 / 0.24;
  overflow: hidden;
  border-radius: 2px;
}
.strip.loading {
  background: none;
}
.frame {
  position: absolute;
  top: 0;
  height: 100%;
  background: #fff;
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
