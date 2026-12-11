<script setup lang="ts">
import { ref } from 'vue'
import SettingRow from './SettingRow.vue'
import ErrorReportsManagementDialog from '@/features/book-view/errorReport/ErrorReportsManagementDialog.vue'
import {
  pendingErrorReportCount,
  sentErrorReportTotal,
} from '@/features/book-view/errorReport/errorReportService'

// Opens "הדיווחים שלך": saved reports to send/edit/cancel, and the sent history (this device only).
const isOpen = ref(false)
</script>

<template>
  <SettingRow
    id="nav-error-reports"
    :data-nav-label="$t('settings.errorReports.label')"
    :label="$t('settings.errorReports.label')"
    :hint="$t('settings.errorReports.hint', { pending: pendingErrorReportCount, sent: sentErrorReportTotal })"
  >
    <button class="settings-btn" type="button" @click="isOpen = true">{{ $t('settings.errorReports.open') }}</button>
  </SettingRow>
  <ErrorReportsManagementDialog v-if="isOpen" @close="isOpen = false" />
</template>
