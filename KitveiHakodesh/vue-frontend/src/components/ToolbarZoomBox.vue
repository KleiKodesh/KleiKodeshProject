<script setup lang="ts">
import { ref, watch } from 'vue'
import { ZOOM_CONFIG } from '@/composables/useZoom'

/** The zoom percentage box between the zoom buttons (as the PDF toolbar's): type a number, Enter applies, Escape discards. */
const props = defineProps<{ value: number; label: string; min?: number }>()
const emit = defineEmits<{ set: [percent: number] }>()

const shown = () => String(Math.round(props.value))
const draft = ref(shown())
watch(() => props.value, () => (draft.value = shown()))

function commit() {
  const n = Number.parseFloat(draft.value)
  // nothing typed (a click in and out, or Escape): leave the zooms as they are
  if (Number.isFinite(n) && n > 0 && n !== Math.round(props.value)) emit('set', Math.max(props.min ?? ZOOM_CONFIG.MIN, Math.min(ZOOM_CONFIG.MAX, n)))
  draft.value = shown()
}
function discard(event: KeyboardEvent) {
  draft.value = shown()
  ;(event.target as HTMLInputElement).blur()
}
</script>

<template>
  <span class="zoom-box">
    <input
      v-model="draft"
      class="zoom-input"
      inputmode="decimal"
      :aria-label="label"
      :title="label"
      @keydown.enter="commit"
      @keydown.esc.stop="discard"
      @blur="commit"
    />
  </span>
</template>

<style scoped>
.zoom-box {
  display: flex;
  align-items: center;
  font-size: 12px;
  flex-shrink: 0;
  height: 22px;
  padding-inline: 2px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: text;
}
.zoom-box:focus-within {
  border-color: var(--accent-color);
}
.zoom-input {
  width: 3.5em;
  height: 100%;
  padding: 0;
  text-align: center;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
}
/* Side toolbar: the box is one button wide. */
.toolbar-left .zoom-box,
.toolbar-right .zoom-box {
  box-sizing: border-box;
  width: var(--toolbar-button-size);
  max-width: 100%;
  height: auto;
  padding: 2px 0;
}
.toolbar-left .zoom-input,
.toolbar-right .zoom-input {
  width: 100%;
  min-width: 0;
  font-size: 11px;
}
</style>
