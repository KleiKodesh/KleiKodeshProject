<script setup lang="ts">
/**
 * "Report a problem" (issue #400): a short form - what happened, an email for the reply, "attach logs" (on by
 * default). The host zips the logs and sends the report to the relay (Tools/bug-report-relay), which opens a
 * public GitHub issue WITHOUT the email or the logs and answers the user by email. When sending fails the
 * host saves the zip on the Desktop and this dialog says where and whom to email it to.
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import { sendBugReport, type BugReportReply } from '@/webview-host/bridge'
import { useSelfUpdate } from '@/composables/useSelfUpdate'

const emit = defineEmits<{ close: [] }>()
const { t } = useI18n()
const { installedVersion } = useSelfUpdate()

/** Same limits as Core's BugReportSender (MaxDescriptionLength, the email pattern). */
const MAX_DESCRIPTION = 5000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const SUPPORT_EMAIL = 'kleikodeshproject@gmail.com'

const description = ref('')
const email = ref('')
const attachLogs = ref(true)
const sending = ref(false)
/** Shown under the form after a failed check. */
const formError = ref('')
/** The outcome; the form gives way to it. */
const outcome = ref<{ title: string; text: string } | null>(null)

const descriptionTooLong = computed(() => description.value.length > MAX_DESCRIPTION)

function validate(): string {
  if (!description.value.trim()) return t('settings.reportProblem.errorDescription')
  if (descriptionTooLong.value) return t('settings.reportProblem.errorTooLong', { max: MAX_DESCRIPTION })
  const mail = email.value.trim()
  if (mail.length > 254 || !EMAIL_PATTERN.test(mail)) return t('settings.reportProblem.errorEmail')
  return ''
}

function describe(reply: BugReportReply | null): { title: string; text: string } {
  if (!reply) return { title: t('settings.reportProblem.savedTitle'), text: t('settings.reportProblem.noHost') }
  if (reply.sent)
    return {
      title: t('settings.reportProblem.sentTitle'),
      text: reply.issue
        ? t('settings.reportProblem.sentText', { issue: reply.issue })
        : t('settings.reportProblem.sentTextNoIssue'),
    }
  if (reply.failure) console.warn('[bug report] not sent: ' + reply.failure)
  return {
    title: t('settings.reportProblem.savedTitle'),
    text: reply.savedZipPath
      ? t('settings.reportProblem.savedText', { path: reply.savedZipPath, email: SUPPORT_EMAIL })
      : t('settings.reportProblem.failedText', { email: SUPPORT_EMAIL }),
  }
}

async function send() {
  if (sending.value) return
  formError.value = validate()
  if (formError.value) return
  sending.value = true
  try {
    const reply = await sendBugReport({
      description: description.value.trim(),
      email: email.value.trim(),
      attachLogs: attachLogs.value,
      appVersion: installedVersion.value || undefined,
    })
    outcome.value = describe(reply)
  } catch (err) {
    console.error('[bug report] failed', err)
    outcome.value = describe({ sent: false })
  } finally {
    sending.value = false
  }
}
</script>

<template>
  <!-- No closing by a stray click beside the card while the user is typing a report. -->
  <DialogShell width="440px" :close-on-backdrop="false" :aria-label="t('settings.reportProblem.dialogTitle')" @close="!sending && emit('close')">
    <template #title>
      <p class="dlg-title">{{ outcome ? outcome.title : t('settings.reportProblem.dialogTitle') }}</p>
    </template>

    <p v-if="outcome" class="bug-report-outcome" data-testid="bug-report-outcome">{{ outcome.text }}</p>
    <template v-else>
      <label class="bug-report-field">
        <span class="bug-report-label">{{ t('settings.reportProblem.descriptionLabel') }}</span>
        <textarea
          v-model="description"
          class="bug-report-input bug-report-textarea"
          rows="6"
          :maxlength="MAX_DESCRIPTION"
          :placeholder="t('settings.reportProblem.descriptionPlaceholder')"
          :disabled="sending"
          autofocus
          data-testid="bug-report-description"
        />
      </label>
      <p class="bug-report-warning">{{ t('settings.reportProblem.publicWarning') }}</p>
      <label class="bug-report-field">
        <span class="bug-report-label">{{ t('settings.reportProblem.emailLabel') }}</span>
        <input
          v-model="email"
          class="bug-report-input"
          type="email"
          dir="ltr"
          maxlength="254"
          autocomplete="email"
          :disabled="sending"
          data-testid="bug-report-email"
        />
      </label>
      <label class="bug-report-check">
        <input v-model="attachLogs" type="checkbox" :disabled="sending" />
        <span>{{ t('settings.reportProblem.attachLogs') }}</span>
      </label>
      <p class="bug-report-note">{{ t('settings.reportProblem.privacyNote') }}</p>
      <p v-if="formError" class="bug-report-error" role="alert">{{ formError }}</p>
    </template>

    <template #actions>
      <div class="dlg-actions">
        <template v-if="outcome">
          <button class="dlg-btn primary" @click="emit('close')">{{ t('settings.reportProblem.close') }}</button>
        </template>
        <template v-else>
          <button class="dlg-btn" :disabled="sending" @click="emit('close')">{{ t('components.cancel') }}</button>
          <button class="dlg-btn primary" :disabled="sending" data-testid="bug-report-send" @click="send">
            {{ sending ? t('settings.reportProblem.sending') : t('settings.reportProblem.send') }}
          </button>
        </template>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.bug-report-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.bug-report-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.bug-report-input {
  font: inherit;
  font-size: 13px;
  padding: 6px 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-sizing: border-box;
  width: 100%;
}
.bug-report-input:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -1px;
}
.bug-report-textarea {
  resize: vertical;
  min-height: 96px;
}
.bug-report-check {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
}
.bug-report-warning {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--warning-color, #b45f06);
}
.bug-report-note {
  margin: 0;
  font-size: 11px;
  color: var(--text-secondary);
}
.bug-report-error {
  margin: 0;
  font-size: 12px;
  color: var(--danger-color, #c42b1c);
}
.bug-report-outcome {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-primary);
  white-space: pre-line;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
