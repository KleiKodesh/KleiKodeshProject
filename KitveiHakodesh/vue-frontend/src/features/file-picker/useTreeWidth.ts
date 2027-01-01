import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener } from '@vueuse/core'
import { useSettingsStore } from '@/stores/settingsStore'

const LEAST_PX = 140, MOST_PX = 480

/** The tree's width, dragged by the line beside it; kept for the next time when the button is let go. */
export function useTreeWidth(hostWindow: Window, isRtl: () => boolean) {
  const { filePickerTreeWidth } = storeToRefs(useSettingsStore())
  const moving = ref<number | null>(null)
  const treeWidth = computed(() => moving.value ?? filePickerTreeWidth.value)

  let drag: { x: number; from: number; rtl: boolean } | null = null
  function startDrag(event: PointerEvent) {
    if (event.button !== 0) return
    drag = { x: event.clientX, from: treeWidth.value, rtl: isRtl() };
    // Kept while the pointer is over a frame (a PDF, a website).
    (event.currentTarget as Element).setPointerCapture(event.pointerId)
  }
  useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
    if (!drag) return
    if (!event.buttons) return endDrag()
    const by = event.clientX - drag.x
    moving.value = Math.max(LEAST_PX, Math.min(MOST_PX, drag.from + (drag.rtl ? -by : by)))
  })
  function endDrag() {
    drag = null
    if (moving.value !== null) filePickerTreeWidth.value = moving.value
    moving.value = null
  }
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], endDrag)

  return { treeWidth, startDrag }
}
