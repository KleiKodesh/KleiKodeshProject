<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useElementBounding } from '@vueuse/core'

/**
 * A backdrop over ONE area of the app (a viewer: the book view, the PDF reader) while a small
 * editor is open over it - that area takes no clicks, and a click (or right-click) on the backdrop
 * asks to close (`dismiss`). Fixed over the area's box, kept on it as the window resizes; its
 * colour is the app's --backdrop-panel. Render it inside the editor's Teleport, before the editor,
 * with a z-index under the editor's.
 */
const props = withDefaults(defineProps<{ area: HTMLElement | null | undefined; zIndex?: number }>(), { zIndex: 999 })
const emit = defineEmits<{ dismiss: [] }>()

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
    @pointerdown.prevent.stop="emit('dismiss')"
    @click.prevent.stop
    @contextmenu.prevent.stop="emit('dismiss')"
  />
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  background: var(--backdrop-panel);
}
</style>
