<script setup lang="ts">
/**
 * The organizer's option dialogs, a real modal in the organizer's window:
 * export as images (format, resolution, which pages) and split (every N pages / at the selection).
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import DialogShell from '@/components/DialogShell.vue'
import DialogCard from '@/components/DialogCard.vue'
import AppSelect from '@/components/AppSelect.vue'
import SettingRow from '@/features/settings/SettingRow.vue'
import ToggleGroup from '@/features/settings/ToggleGroup.vue'
import type { ImageFormat } from './pageImages'

export type ImagesOptions = { format: ImageFormat; dpi: number; selectedOnly: boolean }
export type SplitOptions = { mode: 'every' | 'selection'; every: number }

const props = defineProps<{ kind: 'images' | 'split'; hasSelection: boolean }>()
const emit = defineEmits<{ cancel: []; images: [ImagesOptions]; split: [SplitOptions] }>()
const hostWindow = useHostWindow()
const { t } = useI18n()

const DPI_CHOICES = [72, 96, 150, 200, 300, 600]
const format = ref<ImageFormat>('png')
const dpi = ref(150)
const selectedOnly = ref(props.hasSelection)
const splitMode = ref<'every' | 'selection'>(props.hasSelection ? 'selection' : 'every')
const every = ref(1)

// The drop-down lists take string values: the resolution and the scope are converted at the edge.
const formatOptions: { value: ImageFormat; label: string }[] = [{ value: 'png', label: 'PNG' }, { value: 'jpeg', label: 'JPEG' }]
const dpiOptions = DPI_CHOICES.map(d => ({ value: String(d), label: `${d} DPI` }))
const scopeOptions = computed(() => [
  ...(props.hasSelection ? [{ value: 'selected', label: t('pdfOrganizer.scopeSelected') }] : []),
  { value: 'all', label: t('pdfOrganizer.scopeAll') },
])
const splitOptions = computed(() => [
  { value: 'every' as const, label: t('pdfOrganizer.split.every') },
  ...(props.hasSelection ? [{ value: 'selection' as const, label: t('pdfOrganizer.split.atSelection') }] : []),
])

function confirm() {
  if (props.kind === 'images') emit('images', { format: format.value, dpi: dpi.value, selectedOnly: selectedOnly.value })
  else emit('split', { mode: splitMode.value, every: Math.max(1, Math.floor(every.value || 1)) })
}

useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); confirm() }
}, { capture: true })
</script>

<template>
  <DialogShell width="380px" @close="emit('cancel')">
    <template #title>
      <p class="dlg-title">{{ kind === 'images' ? $t('pdfOrganizer.images.title') : $t('pdfOrganizer.split.title') }}</p>
    </template>
    <DialogCard v-if="kind === 'images'">
      <SettingRow :label="$t('pdfOrganizer.images.format')"><AppSelect v-model="format" :options="formatOptions" /></SettingRow>
      <SettingRow :label="$t('pdfOrganizer.images.resolution')">
        <AppSelect :model-value="String(dpi)" :options="dpiOptions" @update:model-value="dpi = Number($event)" />
      </SettingRow>
      <SettingRow :label="$t('pdfOrganizer.scope')">
        <AppSelect :model-value="selectedOnly ? 'selected' : 'all'" :options="scopeOptions" @update:model-value="selectedOnly = $event === 'selected'" />
      </SettingRow>
    </DialogCard>
    <template v-else>
      <DialogCard>
        <SettingRow><ToggleGroup v-model="splitMode" :options="splitOptions" /></SettingRow>
        <SettingRow v-if="splitMode === 'every'" :label="$t('pdfOrganizer.split.every')">
          <input v-model.number="every" class="opt-number" type="number" min="1" />
        </SettingRow>
      </DialogCard>
      <p class="dlg-text opt-hint">{{ $t('pdfOrganizer.split.hint') }}</p>
    </template>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('cancel')">{{ $t('components.cancel') }}</button>
        <button class="dlg-btn primary" @click="confirm">{{ kind === 'images' ? $t('pdfOrganizer.images.save') : $t('pdfOrganizer.chooseFolder') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.opt-number {
  width: 64px;
  height: 28px;
  box-sizing: border-box;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: inherit;
}
.opt-hint {
  color: var(--text-secondary);
}
</style>
