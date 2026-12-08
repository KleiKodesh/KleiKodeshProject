<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import DialogShell from '@/components/DialogShell.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { pageImageWidth, pdfPageImage, type PageImage } from './pdfPageImages'

/**
 * A PDF hit's whole page, in a dialog over the results (the row's eye button): the page drawn by the service like the row's
 * strip (pdfPageImages, `wholePage`), its words boxed. Escape or a click outside closes it.
 */
const props = defineProps<{ path: string; page: number; words: string[]; title: string }>()
const emit = defineEmits<{ close: [] }>()

const hostWindow = useHostWindow()
const image = shallowRef<PageImage | null>(null)
const failed = ref(false)

/** The page is drawn as wide as it can be shown: most of the window's height at a typical page's shape, within its width. */
const cssWidth = computed(() => Math.round(Math.min(hostWindow.innerWidth * 0.9, hostWindow.innerHeight * 0.88 * 0.7)))

onMounted(() => {
  const width = pageImageWidth(cssWidth.value, hostWindow.devicePixelRatio || 1)
  void pdfPageImage(props.path, props.page, width, props.words, NaN, true).then((got) => {
    if (got.url) image.value = got
    else failed.value = true
  })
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
  <DialogShell :width="`${cssWidth}px`" :aria-label="title" :card-style="{ padding: '0', overflow: 'auto', maxHeight: '92vh' }" @close="emit('close')">
    <div v-if="image" class="page">
      <img :src="image.url" alt="" draggable="false" />
      <span v-for="(box, i) in marks" :key="i" class="mark" :style="box" />
    </div>
    <div v-else-if="failed" class="message">{{ $t('userSpace.folderSearchPageFailed') }}</div>
    <div v-else class="loading"><LoadingAnimation /></div>
  </DialogShell>
</template>

<style scoped>
.page {
  position: relative;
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
