<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useEventListener } from '@vueuse/core'
import DialogShell from '@/components/DialogShell.vue'

const hostWindow = useHostWindow()

defineProps<{
  message: string
}>()

const emit = defineEmits<{ close: [] }>()

// Escape and a click beside the card close through DialogShell; Enter closes here.
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.code === 'Enter') {
    e.preventDefault()
    emit('close')
  }
})
</script>

<template>
  <DialogShell role="alertdialog" width="280px" :z-index="10000" @close="emit('close')">
    <p class="alert-message">{{ message }}</p>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn primary" autofocus @click="emit('close')">{{ $t('components.ok') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.alert-message {
  margin: 0;
  font-size: 13px;
  color: var(--text-primary);
  line-height: 1.6;
}
</style>
