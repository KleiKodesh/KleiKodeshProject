<script setup lang="ts">
/**
 * The Undo / Redo drop-down's list inside a ContextMenu row, as Word's: the steps, the next one first. The ones from the first
 * to the one under the mouse are lit and their number is told under the list; a click takes them all back (or makes them
 * again) at once. Keeps the focus in the text (mousedown.prevent). Emits close after a pick (ContextMenu hides on it).
 */
import { ref } from 'vue'
import type { FastDocViewEditStep } from '@/webview-host/notebooksApi'
import { stepLabel } from './editHistoryLabel'

defineProps<{ side: 'undo' | 'redo'; steps: FastDocViewEditStep[]; onPick: (steps: number) => void }>()
const emit = defineEmits<{ close: [] }>()
const lit = ref(0)
</script>

<template>
  <div class="edit-history" data-test="ribbon-history" @mousedown.prevent>
    <div v-if="!steps.length" class="edit-history-count">{{ $t('fastDocView.ribbon.history.empty') }}</div>
    <template v-else>
      <div class="edit-history-steps" @mouseleave="lit = 0">
        <button
          v-for="(step, index) in steps" :key="index" class="edit-history-step" :class="{ lit: index < lit }"
          @mouseenter="lit = index + 1" @focus="lit = index + 1" @click="onPick(index + 1); emit('close')"
        ><bdi>{{ stepLabel($t, step) }}</bdi></button>
      </div>
      <div class="edit-history-count">{{ $t(`fastDocView.ribbon.history.${side}Count`, { count: lit || 1 }, lit || 1) }}</div>
    </template>
  </div>
</template>

<style scoped>
.edit-history { width: 200px; font-size: 12px; color: var(--text-primary); }
.edit-history-steps { max-height: 240px; overflow-y: auto; scrollbar-width: thin; }
.edit-history-step {
  display: block;
  width: 100%;
  height: 24px;
  padding: 0 8px;
  overflow: hidden;
  text-align: start;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
}
.edit-history-step.lit { background: color-mix(in srgb, var(--accent-color) 16%, transparent); }
.edit-history-count { padding: 4px 8px; text-align: center; color: var(--text-secondary); }
.edit-history-steps + .edit-history-count { border-top: 1px solid var(--border-color); }
</style>
