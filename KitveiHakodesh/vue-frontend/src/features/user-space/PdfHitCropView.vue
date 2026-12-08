<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { pageImageWidth, pdfPageImage } from './pdfPageImages'
import type { PdfHitCrop } from './folderSearchResults'

/**
 * A PDF hit shown as its strip of the page: the page's one image (shared by every hit on that page, pdfPageImages) cut to the
 * strip with CSS, the matched words boxed over it. Until the image comes, or when it cannot be drawn, the slot (the hit's
 * text) shows. Mounted only for the rows the windowed scroller shows, so images are drawn on demand.
 */
const props = defineProps<{ path: string; page: number; crop: PdfHitCrop }>()

const root = ref<HTMLElement | null>(null)
const url = ref('')
const aspect = ref(0)

/** Asks again once when a shown image breaks (its URL was dropped from the kept pages while this row still held it). */
let retried = false
function load() {
  const el = root.value
  if (!el) return
  const width = pageImageWidth(el.clientWidth || 600, el.ownerDocument.defaultView?.devicePixelRatio ?? 1)
  const asked = `${props.path}|${props.page}`
  void pdfPageImage(props.path, props.page, width).then((got) => {
    if (`${props.path}|${props.page}` !== asked || !got) return
    // the page's proportions, read from the image itself (no page size on the wire); made in the row's own window
    const img = el.ownerDocument.createElement('img')
    img.onload = () => {
      if (`${props.path}|${props.page}` !== asked) return
      aspect.value = img.naturalHeight / img.naturalWidth
      url.value = got
    }
    img.onerror = onImageError
    img.src = got
  })
}
function onImageError() {
  url.value = ''
  if (retried) return
  retried = true
  load()
}
onMounted(load)
watch(() => [props.path, props.page], () => { url.value = ''; retried = false; load() })

const span = computed(() => Math.max(0.01, props.crop.bottom - props.crop.top))
const boxStyle = computed(() => ({ aspectRatio: `1 / ${aspect.value * span.value}` }))
const imageStyle = computed(() => ({ top: `${(-props.crop.top / span.value) * 100}%`, height: `${100 / span.value}%` }))
const marks = computed(() => {
  const m = props.crop.marks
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
    <div v-if="url" class="strip" :style="boxStyle">
      <img :src="url" alt="" draggable="false" :style="imageStyle" @error="onImageError" />
      <span v-for="(box, i) in marks" :key="i" class="mark" :style="box" />
    </div>
    <slot v-else />
  </div>
</template>

<style scoped>
.strip {
  position: relative;
  width: 100%;
  overflow: hidden;
  background: #fff;
  border-radius: 2px;
}
.strip img {
  position: absolute;
  left: 0;
  width: 100%;
  user-select: none;
}
.mark {
  position: absolute;
  background: var(--search-match-bg, rgba(255, 213, 0, 0.45));
  mix-blend-mode: multiply;
  pointer-events: none;
}
</style>
