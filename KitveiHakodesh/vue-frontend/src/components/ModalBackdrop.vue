<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useElementBounding } from '@vueuse/core'
import { forwardCtrlWheel, forwardTouchPinch } from '@/utils/forwardZoomGestures'

/**
 * A backdrop over ONE area of the app (a viewer: the book view, the PDF reader) while a small
 * editor is open over it - that area takes no clicks, and a click (or right-click) on the backdrop
 * asks to close (`dismiss`; a finger: on a tap); Ctrl+wheel, a trackpad pinch and a two-finger
 * touch pinch go through to the viewer under it (its own zoom). Fixed over the area's box, kept on it as the window resizes; its
 * colour is the app's --backdrop-panel. Render it inside the editor's Teleport, before the editor,
 * with a z-index under the editor's.
 */
const props = withDefaults(defineProps<{ area: HTMLElement | null | undefined; zIndex?: number }>(), { zIndex: 999 })
const emit = defineEmits<{ dismiss: [] }>()

// A mouse / pen closes on press; a finger on a TAP (click) - its press may be a pinch's first finger.
let lastPointerType = ''
function onPointerDown(event: PointerEvent) {
  lastPointerType = event.pointerType
  if (event.pointerType !== 'touch') emit('dismiss')
}
function onClick() {
  if (lastPointerType === 'touch') emit('dismiss')
}

const box = useElementBounding(toRef(() => props.area ?? null))
const style = computed(() => ({
  top: `${box.top.value}px`,
  left: `${box.left.value}px`,
  width: `${box.width.value}px`,
  height: `${box.height.value}px`,
  zIndex: String(props.zIndex),
}))
</script>

<template>
  <div
    v-if="area"
    class="modal-backdrop"
    :style="style"
    @pointerdown.prevent.stop="onPointerDown"
    @wheel="forwardCtrlWheel($event, $event.currentTarget as Element)"
    @touchstart="forwardTouchPinch($event, $event.currentTarget as Element)"
    @touchmove="forwardTouchPinch($event, $event.currentTarget as Element)"
    @touchend="forwardTouchPinch($event, $event.currentTarget as Element)"
    @touchcancel="forwardTouchPinch($event, $event.currentTarget as Element)"
    @click.prevent.stop="onClick"
    @contextmenu.prevent.stop="emit('dismiss')"
  />
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  background: var(--backdrop-panel);
}
</style>
