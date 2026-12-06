<script setup lang="ts">
import DialogShell from '@/components/DialogShell.vue'

/**
 * Asked before printing when the document has edits not saved in the file: save them and print
 * the file (when it can be saved), or print the file as it is on disk. Only the file is ever printed.
 */
defineProps<{ canSave?: boolean }>()
const emit = defineEmits<{ choose: [choice: 'saveAndPrint' | 'withoutChanges' | 'cancel'] }>()
</script>

<template>
  <DialogShell width="420px" :z-index="10000" :aria-label="$t('pdfReader.printChangesTitle')" @close="emit('choose', 'cancel')">
    <template #title><h3 class="dlg-title">{{ $t('pdfReader.printChangesTitle') }}</h3></template>
    <p class="dlg-text">{{ $t('pdfReader.printChangesText') }}</p>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('choose', 'cancel')">{{ $t('pdfReader.cancel') }}</button>
        <button class="dlg-btn" :class="{ primary: !canSave }" :autofocus="!canSave" @click="emit('choose', 'withoutChanges')">{{ $t('pdfReader.printWithoutChanges') }}</button>
        <button v-if="canSave" class="dlg-btn primary" autofocus @click="emit('choose', 'saveAndPrint')">{{ $t('pdfReader.saveAndPrint') }}</button>
      </div>
    </template>
  </DialogShell>
</template>
