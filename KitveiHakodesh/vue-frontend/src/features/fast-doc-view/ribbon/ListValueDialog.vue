<script setup lang="ts">
/** Word's Set Numbering Value: the number the list item and those after it count from (w:startOverride: 0 to 32767). */
import { computed, onMounted, ref } from 'vue'
import DialogShell from '@/components/DialogShell.vue'

const emit = defineEmits<{ set: [value: number]; close: [] }>()
const value = ref('1')
const field = ref<HTMLInputElement | null>(null)
const wanted = computed(() => /^\d{1,5}$/.test(value.value.trim()) ? Number(value.value.trim()) : NaN)
const ready = computed(() => wanted.value <= 32767)
onMounted(() => { field.value?.focus(); field.value?.select() })
function set() { if (ready.value) emit('set', wanted.value) }
</script>

<template>
  <DialogShell width="260px" :aria-label="$t('fastDocView.paragraphGroup.setNumberingValue')" @close="emit('close')">
    <template #title><p class="dlg-title">{{ $t('fastDocView.paragraphGroup.setNumberingValue') }}</p></template>
    <label>{{ $t('fastDocView.paragraphGroup.numberingValue') }}
      <input ref="field" v-model="value" class="list-value-field" inputmode="numeric" maxlength="5" data-test="list-value" :aria-invalid="!ready" @keydown.stop @keydown.enter.prevent="set()" />
    </label>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('close')">{{ $t('components.cancel') }}</button>
        <button class="dlg-btn primary" :disabled="!ready" data-test="list-value-ok" @click="set">{{ $t('fastDocView.font.ok') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.list-value-field {
  width: 100%;
  height: 30px;
  box-sizing: border-box;
  padding: 0 8px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 13px;
  outline: none;
}
.list-value-field:focus { border-color: var(--accent-color); }
</style>
