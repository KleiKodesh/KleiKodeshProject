<script setup lang="ts">
import { nextTick, onMounted, ref, watch } from 'vue'
import DialogShell from '@/components/DialogShell.vue'

/**
 * Asks for a protected PDF's password (PDF.js's password_prompt.js): OK hands it to the loading
 * task, Cancel stops the open. `incorrect`: the last password was wrong - ask again.
 */
const props = defineProps<{ incorrect: boolean }>()
const emit = defineEmits<{ submit: [password: string]; cancel: [] }>()
const password = ref('')
const input = ref<HTMLInputElement | null>(null)

function focusInput() {
  void nextTick(() => {
    input.value?.focus()
    input.value?.select()
  })
}
onMounted(focusInput)
watch(() => props.incorrect, focusInput)

function submit() {
  if (password.value) emit('submit', password.value)
}
</script>

<template>
  <!-- A click beside the card does not cancel: the open waits on this answer. -->
  <DialogShell :z-index="10000" :close-on-backdrop="false" :aria-label="$t('pdfReader.password.title')" @close="emit('cancel')">
    <form class="pw-form" @submit.prevent="submit">
      <h3 class="dlg-title">{{ $t('pdfReader.password.title') }}</h3>
      <p class="dlg-text" :class="{ error: incorrect }">
        {{ incorrect ? $t('pdfReader.password.incorrect') : $t('pdfReader.password.prompt') }}
      </p>
      <input
        ref="input"
        v-model="password"
        class="pw-input"
        type="password"
        autocomplete="off"
        :aria-label="$t('pdfReader.password.label')"
        :placeholder="$t('pdfReader.password.label')"
      />
      <div class="dlg-actions">
        <button type="submit" class="dlg-btn primary" :disabled="!password">{{ $t('pdfReader.password.ok') }}</button>
        <button type="button" class="dlg-btn" @click="emit('cancel')">{{ $t('pdfReader.cancel') }}</button>
      </div>
    </form>
  </DialogShell>
</template>

<style scoped>
.pw-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dlg-text.error {
  color: var(--status-danger);
}
.pw-input {
  height: 30px;
  padding: 0 8px;
  font-size: 13px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--control-bg);
  color: var(--text-primary);
}
</style>
