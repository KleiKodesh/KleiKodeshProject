<script setup lang="ts">
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import type { PdfReadOnlyChoice } from './usePdfReadOnlyPrompt'

/** Asked when Save meets a file marked read-only in Windows. Enter saves a copy: the marked file stays as it is. */
const emit = defineEmits<{ choose: [choice: PdfReadOnlyChoice] }>()
</script>

<template>
  <ConfirmDialog
    :title="$t('pdfReader.readOnly.title')"
    :desc="$t('pdfReader.readOnly.desc')"
    :confirm-label="$t('pdfReader.readOnly.clear')"
    :extra-label="$t('pdfReader.readOnly.saveCopy')"
    enter-action="extra"
    take-focus
    @confirm="emit('choose', 'clear')"
    @extra="emit('choose', 'copy')"
    @cancel="emit('choose', 'cancel')"
  />
</template>
