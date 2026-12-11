<script setup lang="ts">
import { ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import { showToast } from '@/composables/useToast'
import {
  pendingErrorReportList,
  sentErrorReportList,
  sentErrorReportTotal,
  removePendingErrorReport,
  updatePendingErrorReport,
  sendPendingErrorReport,
  clearSentErrorReportHistory,
} from './errorReportService'
import { showErrorReportThanks } from './errorReportThanks'

// "הדיווחים שלך": the saved reports (send now / edit / cancel) and the ones this
// device sent. Device-only: there is no status from the team after sending.

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()

const tab = ref<'pending' | 'sent'>(pendingErrorReportList.value.length ? 'pending' : 'sent')
const editingId = ref<string | null>(null)
const editDetails = ref('')
const editProposed = ref<string | undefined>(undefined)
const busyId = ref<string | null>(null)

function startEdit(reportId: string): void {
  const report = pendingErrorReportList.value.find((p) => p.report_id === reportId)
  if (!report) return
  editingId.value = reportId
  editDetails.value = report.error_details
  editProposed.value = report.correction?.proposed_text ?? undefined
}

function saveEdit(): void {
  if (!editingId.value) return
  if (!editDetails.value.trim()) {
    showToast(t('bookView.report.needDescription'), { variant: 'error' })
    return
  }
  updatePendingErrorReport(editingId.value, {
    errorDetails: editDetails.value.trim(),
    proposedText: editProposed.value,
  })
  editingId.value = null
}

async function sendNow(reportId: string): Promise<void> {
  if (busyId.value) return
  busyId.value = reportId
  try {
    const result = await sendPendingErrorReport(reportId)
    if (!result) return
    if (result.outcome === 'sent' && result.sentTotal) showErrorReportThanks(result.sentTotal)
    else if (result.outcome === 'duplicate') showToast(t('bookView.report.duplicate'), { variant: 'success' })
    else if (result.outcome === 'queued') showToast(t('bookView.report.queuedOffline'))
    else showToast(t('bookView.report.rejected'), { variant: 'error' })
  } finally {
    busyId.value = null
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' })
}
</script>

<template>
  <DialogShell width="520px" :card-style="{ gap: '10px', maxHeight: 'calc(100vh - 64px)' }" @close="emit('close')">
    <template #title>
      <p class="dlg-title">{{ $t('bookView.reports.title') }}</p>
    </template>

    <p class="reports-total">{{ $t('bookView.reports.total', { count: sentErrorReportTotal }) }}</p>

    <div class="reports-tabs" role="tablist">
      <button type="button" role="tab" :class="{ active: tab === 'pending' }" @click="tab = 'pending'">
        {{ $t('bookView.reports.pendingTab', { count: pendingErrorReportList.length }) }}
      </button>
      <button type="button" role="tab" :class="{ active: tab === 'sent' }" @click="tab = 'sent'">
        {{ $t('bookView.reports.sentTab', { count: sentErrorReportList.length }) }}
      </button>
    </div>

    <ul v-if="tab === 'pending'" class="reports-list">
      <li v-if="!pendingErrorReportList.length" class="reports-empty">{{ $t('bookView.reports.noPending') }}</li>
      <li v-for="report in pendingErrorReportList" :key="report.report_id" class="reports-item">
        <div class="reports-head">
          <strong>{{ report.book_title }}</strong> · {{ report.current_ref }}
          <span class="reports-date">{{ formatDate(report.created_at) }}</span>
        </div>
        <p v-if="report.selected_text" class="reports-quote">{{ report.selected_text }}</p>
        <template v-if="editingId === report.report_id">
          <textarea v-model="editDetails" class="reports-textarea" rows="3" :placeholder="$t('bookView.report.descriptionPlaceholder')" />
          <textarea
            v-if="editProposed !== undefined"
            v-model="editProposed"
            class="reports-textarea"
            rows="2"
            :placeholder="$t('bookView.report.suggestedFix')"
          />
          <div class="reports-actions">
            <button class="dlg-btn primary" type="button" @click="saveEdit">{{ $t('bookView.reports.save') }}</button>
            <button class="dlg-btn" type="button" @click="editingId = null">{{ $t('bookView.cancel') }}</button>
          </div>
        </template>
        <template v-else>
          <p class="reports-details">{{ report.error_details }}</p>
          <p v-if="report.correction?.proposed_text" class="reports-proposed">
            {{ $t('bookView.report.correctedText') }}: {{ report.correction.proposed_text }}
          </p>
          <p v-if="report.manualResendOnly" class="reports-note">{{ $t('bookView.reports.refusedOnce') }}</p>
          <div class="reports-actions">
            <button class="dlg-btn primary" type="button" :disabled="busyId !== null" @click="sendNow(report.report_id)">
              {{ busyId === report.report_id ? $t('bookView.report.sending') : $t('bookView.report.sendNow') }}
            </button>
            <button class="dlg-btn" type="button" @click="startEdit(report.report_id)">{{ $t('bookView.reports.edit') }}</button>
            <button class="dlg-btn" type="button" @click="removePendingErrorReport(report.report_id)">{{ $t('bookView.reports.cancelReport') }}</button>
          </div>
        </template>
      </li>
    </ul>

    <ul v-else class="reports-list">
      <li v-if="!sentErrorReportList.length" class="reports-empty">{{ $t('bookView.reports.noSent') }}</li>
      <li v-for="entry in sentErrorReportList" :key="entry.report_id" class="reports-item">
        <div class="reports-head">
          <strong>{{ entry.book_title }}</strong> · {{ entry.current_ref }}
          <span class="reports-date">{{ formatDate(entry.sent_at) }}</span>
        </div>
        <p v-if="entry.selected_text" class="reports-quote">{{ entry.selected_text }}</p>
        <p class="reports-details">{{ entry.error_details }}</p>
        <p v-if="entry.proposed_text" class="reports-proposed">{{ $t('bookView.report.correctedText') }}: {{ entry.proposed_text }}</p>
        <span class="reports-status" :class="entry.status">{{ $t(`bookView.reports.status.${entry.status}`) }}</span>
      </li>
    </ul>

    <template #actions>
      <div class="dlg-actions">
        <button v-if="tab === 'sent' && sentErrorReportList.length" class="dlg-btn" type="button" @click="clearSentErrorReportHistory">
          {{ $t('bookView.reports.clearSent') }}
        </button>
        <button class="dlg-btn primary" type="button" @click="emit('close')">{{ $t('components.ok') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.reports-total { margin: 0; font-size: 13px; color: var(--text-secondary); }
.reports-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--border-color); }
.reports-tabs button {
  background: none; border: none; padding: 6px 10px; cursor: pointer; font: inherit;
  color: var(--text-secondary); border-bottom: 2px solid transparent;
}
.reports-tabs button.active { color: var(--text-primary); border-bottom-color: var(--accent-color); }
.reports-list { list-style: none; margin: 0; padding: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; }
.reports-item { border: 1px solid var(--border-color); border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 4px; font-size: 13px; }
.reports-head { display: flex; gap: 4px; align-items: baseline; flex-wrap: wrap; }
.reports-date { margin-inline-start: auto; font-size: 12px; color: var(--text-secondary); }
.reports-quote { margin: 0; color: var(--text-secondary); max-height: 3.2em; overflow: hidden; }
.reports-details, .reports-proposed, .reports-note { margin: 0; white-space: pre-wrap; }
.reports-note { color: var(--text-secondary); font-size: 12px; }
.reports-textarea { width: 100%; box-sizing: border-box; font: inherit; resize: vertical; }
.reports-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.reports-status { align-self: flex-start; font-size: 12px; color: var(--text-secondary); }
.reports-status.rejected { color: var(--error-color, #c42b1c); }
.reports-empty { color: var(--text-secondary); font-size: 13px; padding: 8px 0; }
</style>
