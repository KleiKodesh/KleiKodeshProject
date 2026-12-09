<script setup lang="ts">
/**
 * The top of a PDF result's page (its running head: the title line that tells where in the book the page is), shown in a
 * tooltip-style bubble under the row's button. Drawn on demand by the service (pdfPageImages `pageTop`, PDFium), only when the
 * reader asks; closes on a click outside, Escape or the button again.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { onClickOutside, onKeyStroke, useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { logError } from '@/utils/errorLog'
import { isWithdrawn, pageImageWidth, pdfPageImage } from './pdfPageImages'

const props = defineProps<{ path: string; page: number; anchor: DOMRect; ignore?: HTMLElement | null }>()
const emit = defineEmits<{ close: [] }>()

const hostWindow = useHostWindow()
const MARGIN = 8
const width = computed(() => Math.min(560, hostWindow.innerWidth - MARGIN * 2))
const style = computed(() => {
  const left = Math.min(Math.max(MARGIN, props.anchor.right - width.value), hostWindow.innerWidth - width.value - MARGIN)
  return { left: `${left}px`, top: `${props.anchor.bottom + 4}px`, width: `${width.value}px` }
})

const url = ref<string | null>(null)
const failed = ref(false)
/** Withdrawn when the bubble closes before its image came (it is then never drawn). */
const asking = new AbortController()
onBeforeUnmount(() => asking.abort())
onMounted(() => {
  pdfPageImage(props.path, props.page, pageImageWidth(width.value, hostWindow.devicePixelRatio || 1), [], NaN, false, [], true, asking.signal)
    .then((got) => { if (isWithdrawn(got)) return; if (got.url) url.value = got.url; else failed.value = true })
    .catch((e) => { failed.value = true; logError(`folder search: the top of page ${props.page} of ${props.path}`, e) })
})

const bubble = ref<HTMLElement | null>(null)
onClickOutside(bubble, () => emit('close'), { ignore: props.ignore ? [props.ignore] : [], window: hostWindow })
onKeyStroke('Escape', () => emit('close'), { target: hostWindow })
// placed once under its button: when the list scrolls or the window resizes it closes rather than float away from it
useEventListener(hostWindow, 'scroll', () => emit('close'), { capture: true, passive: true })
useEventListener(hostWindow, 'resize', () => emit('close'))
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div ref="bubble" class="page-top-tip" :style="style" @click.stop>
      <img v-if="url" :src="url" alt="" draggable="false" />
      <div v-else-if="failed" class="failed">{{ $t('userSpace.folderSearchPageFailed') }}</div>
      <div v-else class="loading"><LoadingAnimation /></div>
    </div>
  </Teleport>
</template>

<style scoped>
.page-top-tip {
  position: fixed;
  z-index: 9998;
  background: var(--bg-primary, #fff);
  border: 1px solid var(--border-color, #ccc);
  border-radius: 6px;
  box-shadow: 0 4px 16px rgb(0 0 0 / 18%);
  padding: 4px;
  overflow: hidden;
}
.page-top-tip img {
  display: block;
  width: 100%;
  height: auto;
}
.loading,
.failed {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 60px;
  color: var(--text-secondary, #666);
}
</style>
