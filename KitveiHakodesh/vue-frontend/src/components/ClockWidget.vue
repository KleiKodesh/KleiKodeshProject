<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useEventListener } from '@vueuse/core'
import { isFullscreenWindow } from '@/utils/isWindowFullscreen'

const hostWindow = useHostWindow()

const currentTime = ref('')
const isFullscreen = ref(false)

function checkFullscreen() {
  isFullscreen.value = isFullscreenWindow(hostWindow)
}

function updateTime() {
  const now = new Date()
  const hours = String(now.getHours()).padStart(2, '0')
  const minutes = String(now.getMinutes()).padStart(2, '0')
  currentTime.value = `${hours}:${minutes}`
}

let intervalId: ReturnType<typeof setInterval>

useEventListener(hostWindow, 'resize', checkFullscreen)

onMounted(() => {
  checkFullscreen()
  updateTime()
  intervalId = setInterval(updateTime, 10_000)
})

onBeforeUnmount(() => {
  clearInterval(intervalId)
})
</script>

<template>
  <div v-if="isFullscreen" class="clock-widget" aria-live="off" :aria-label="$t('components.clock')">
    {{ currentTime }}
  </div>
</template>

<style scoped>
.clock-widget {
  position: fixed;
  bottom: 5px;
  inset-inline-end: 16px;
  z-index: 200;
  font-family: 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--text-primary);
  background: color-mix(in srgb, var(--bg-primary) 60%, transparent);
  padding: 3px 8px;
  border-radius: 4px;
  pointer-events: none;
  user-select: none;
  letter-spacing: 0.04em;
}
</style>
