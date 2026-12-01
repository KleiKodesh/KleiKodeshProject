<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconAdd20Regular, IconDelete20Regular } from '@iconify-prerendered/vue-fluent'
import { pickLocalFilePath } from '@/webview-host/bridge'
import {
  listAdditionalLibraries,
  addAdditionalLibrary,
  removeAdditionalLibrary,
  type AdditionalLibrary,
} from '@/webview-host/seforimApi'
import MessageBanner from '@/components/MessageBanner.vue'
import DialogShell from '@/components/DialogShell.vue'

const { t } = useI18n()

// The extra book libraries (database files like the main seforim.db). The service keeps the list;
// every change here is saved at once, so there is no OK/Cancel - only Close.

const emit = defineEmits<{
  close: []
}>()

const libraries = ref<AdditionalLibrary[]>([])
const selectedSlot = ref<number | null>(null)
const isLoading = ref(true)
const isBusy = ref(false)
const errorMessage = ref('')

onMounted(async () => {
  try {
    libraries.value = await listAdditionalLibraries()
  } catch (error) {
    console.error('[settings] listAdditionalLibraries failed:', error)
    errorMessage.value = error instanceof Error ? error.message : t('libraries.listFailed')
  } finally {
    isLoading.value = false
  }
})

async function addLibrary() {
  const picked = await pickLocalFilePath()
  if (!picked) return
  isBusy.value = true
  errorMessage.value = ''
  try {
    const label = picked.fileName.replace(/\.[^.]+$/, '')
    libraries.value = await addAdditionalLibrary(picked.filePath, label)
  } catch (error) {
    console.error('[settings] addAdditionalLibrary failed:', error)
    errorMessage.value = error instanceof Error ? error.message : t('libraries.pickFailed')
  } finally {
    isBusy.value = false
  }
}

async function removeSelected() {
  if (selectedSlot.value === null) return
  isBusy.value = true
  errorMessage.value = ''
  try {
    libraries.value = await removeAdditionalLibrary(selectedSlot.value)
    selectedSlot.value = null
  } catch (error) {
    console.error('[settings] removeAdditionalLibrary failed:', error)
    errorMessage.value = error instanceof Error ? error.message : t('libraries.pickFailed')
  } finally {
    isBusy.value = false
  }
}
</script>

<template>
  <DialogShell width="520px" :aria-label="$t('libraries.title')" @close="emit('close')">
    <p class="dlg-title">{{ $t('libraries.title') }}</p>
    <p class="libraries-description">{{ $t('libraries.desc') }}</p>

    <div class="libraries-list">
      <p v-if="isLoading" class="libraries-empty">{{ $t('settings.loading') }}</p>
      <p v-else-if="libraries.length === 0" class="libraries-empty">{{ $t('libraries.empty') }}</p>
      <div
        v-for="library in libraries"
        :key="library.slot"
        class="libraries-item"
        :class="{ selected: library.slot === selectedSlot }"
        role="option"
        :aria-selected="library.slot === selectedSlot"
        @click="selectedSlot = library.slot"
      >
        <span class="libraries-label">{{ library.label }}</span>
        <span class="libraries-path">{{ library.path }}</span>
        <span v-if="library.problem" class="libraries-problem">{{ library.problem }}</span>
      </div>
    </div>

    <p class="libraries-note">{{ $t('libraries.restartHint') }}</p>
    <MessageBanner v-if="errorMessage" :message="errorMessage" @dismiss="errorMessage = ''" />

    <div class="libraries-actions">
      <button class="libraries-close-button" @click="emit('close')">{{ $t('libraries.close') }}</button>
      <div class="libraries-actions-spacer" />
      <button class="libraries-add-button" :disabled="isBusy" @click="addLibrary">
        <IconAdd20Regular />
        <span>{{ $t('libraries.add') }}</span>
      </button>
      <button class="libraries-remove-button" :disabled="isBusy || selectedSlot === null" @click="removeSelected">
        <IconDelete20Regular />
        <span>{{ $t('libraries.remove') }}</span>
      </button>
    </div>
  </DialogShell>
</template>

<style scoped>
.libraries-description,
.libraries-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.6;
}

.libraries-list {
  height: 180px;
  overflow-y: auto;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

.libraries-empty {
  margin: 0;
  padding: 8px 6px;
  font-size: 12px;
  color: var(--text-secondary);
}

.libraries-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px 6px;
  font-size: 12px;
  color: var(--text-primary);
  border-radius: 3px;
}
.libraries-item:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
.libraries-item.selected {
  background: color-mix(in srgb, var(--accent-color) 22%, transparent);
}

.libraries-label {
  font-weight: 600;
}

.libraries-path {
  direction: ltr;
  text-align: end;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--text-secondary);
}

.libraries-problem {
  color: var(--status-danger);
}

.libraries-actions {
  display: flex;
  flex-direction: row-reverse;
  align-items: center;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--border-color);
}

.libraries-actions-spacer {
  flex: 1;
}

.libraries-actions button {
  height: 30px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 14px;
  font-size: 12px;
  border-radius: 4px;
}

.libraries-actions button svg {
  width: 16px;
  height: 16px;
  flex: none;
  color: inherit;
}

.libraries-actions button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.libraries-close-button,
.libraries-add-button {
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
}
.libraries-close-button:hover,
.libraries-add-button:hover:not(:disabled) {
  background: var(--control-bg-hover);
}

.libraries-remove-button {
  border: 1px solid color-mix(in srgb, var(--status-danger) 40%, transparent);
  background: color-mix(in srgb, var(--status-danger) 8%, transparent);
  color: var(--status-danger);
}
.libraries-remove-button:hover:not(:disabled) {
  background: color-mix(in srgb, var(--status-danger) 16%, transparent);
}
</style>
