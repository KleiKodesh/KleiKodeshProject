<script setup lang="ts">
import { ref, watch } from 'vue'

/** The page box between the page buttons (as the PDF toolbar's): "27 / 112", only the number is typed. Enter jumps, Escape discards. */
const props = defineProps<{ page: number; count: number; label: string }>()
const emit = defineEmits<{ go: [page: number] }>()

const draft = ref(String(props.page))
watch(() => props.page, () => (draft.value = String(props.page)))

const input = ref<HTMLInputElement | null>(null)
/** A click on the count puts the caret in the number. */
function focusInput(event: MouseEvent) {
  if (event.target === input.value) return
  event.preventDefault()
  input.value?.focus()
  input.value?.select()
}
function commit() {
  const n = Number.parseInt(draft.value, 10)
  if (Number.isFinite(n) && n >= 1 && n !== props.page) emit('go', Math.min(n, Math.max(1, props.count)))
  draft.value = String(props.page)
}
function discard(event: KeyboardEvent) {
  draft.value = String(props.page)
  ;(event.target as HTMLInputElement).blur()
}
</script>

<template>
  <span class="page-box" @mousedown="focusInput">
    <input
      ref="input"
      v-model="draft"
      class="page-box-input"
      inputmode="numeric"
      :aria-label="label"
      :title="label"
      @keydown.enter="commit"
      @keydown.esc.stop="discard"
      @blur="commit"
    />
    <span class="page-box-count">/ {{ count }}</span>
  </span>
</template>

<style scoped>
.page-box {
  display: flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  flex-shrink: 0;
  height: 22px;
  padding-inline: 2px 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: text;
}
.page-box:focus-within {
  border-color: var(--accent-color);
}
.page-box-input {
  width: 3.5em;
  height: 100%;
  padding: 0;
  text-align: center;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
}
.toolbar-left .page-box,
.toolbar-right .page-box {
  box-sizing: border-box;
  width: var(--toolbar-button-size);
  max-width: 100%;
  height: auto;
  padding: 2px 0;
  flex-direction: column;
}
.toolbar-left .page-box-input,
.toolbar-right .page-box-input {
  width: 100%;
  min-width: 0;
  font-size: 11px;
}
</style>
