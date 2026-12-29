<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingRow from './SettingRow.vue'
import { openUrlInSystemBrowser, saveProblemLog } from '@/webview-host/bridge'
import { useIsGithubReachable } from '@/composables/useIsGithubReachable'
import { useSelfUpdate } from '@/composables/useSelfUpdate'
import { logError } from '@/utils/errorLog'

// "Report a problem" row: GitHub's bug and suggestion forms (left out when GitHub is blocked, common behind content filters),
// a new Gmail message to the reports address, and the logs saved as one text file to attach to either.
// Nothing is sent from the app itself.

const GITHUB_NEW_ISSUE_URL = 'https://github.com/KleiKodesh/KleiKodeshProject/issues/new'
// The file names in .github/ISSUE_TEMPLATE: renaming one there breaks its button here.
const GITHUB_FORMS = {
  he: { bug: '1-he-bug.yml', suggestion: '2-he-feature.yml' },
  en: { bug: '4-en-bug.yml', suggestion: '5-en-feature.yml' },
}
const REPORT_EMAIL = 'kleikodeshproject+report@gmail.com'

const { t, locale } = useI18n()
const { isGithubReachable } = useIsGithubReachable()
const { installedVersion, loadUpdateStatus } = useSelfUpdate()
onMounted(() => void loadUpdateStatus())

const isSaving = ref(false)
const logMessage = ref('')

/** Opens the form in the app's language. GitHub fills the form's field whose id is `version` from the address. */
function openGithubForm(kind: 'bug' | 'suggestion') {
  const query = new URLSearchParams({ template: GITHUB_FORMS[locale.value === 'en' ? 'en' : 'he'][kind] })
  if (kind === 'bug' && installedVersion.value) query.set('version', installedVersion.value)
  void openUrlInSystemBrowser(`${GITHUB_NEW_ISSUE_URL}?${query}`)
}

function writeEmail() {
  const query = new URLSearchParams({
    view: 'cm',
    fs: '1',
    to: REPORT_EMAIL,
    su: t('settings.reportProblem.mailSubject'),
    body: t('settings.reportProblem.mailBody', { version: installedVersion.value || '?' }),
  })
  void openUrlInSystemBrowser(`https://mail.google.com/mail/?${query}`)
}

async function createLog() {
  isSaving.value = true
  logMessage.value = ''
  try {
    const path = await saveProblemLog(installedVersion.value || undefined)
    if (path) logMessage.value = t('settings.reportProblem.logSaved', { path: `\u2068${path}\u2069` })
  } catch (err) {
    logError('save problem log', err)
    logMessage.value = t('settings.reportProblem.logFailed')
  } finally {
    isSaving.value = false
  }
}
</script>

<template>
  <SettingRow :label="$t('settings.reportProblem.label')">
    <div class="report-problem">
      <template v-if="isGithubReachable">
        <button class="settings-btn" type="button" data-testid="report-problem-github-bug" @click="openGithubForm('bug')">
          {{ $t('settings.reportProblem.githubBug') }}
        </button>
        <button class="settings-btn" type="button" data-testid="report-problem-github-suggestion" @click="openGithubForm('suggestion')">
          {{ $t('settings.reportProblem.githubSuggestion') }}
        </button>
      </template>
      <button class="settings-btn" type="button" :title="REPORT_EMAIL" data-testid="report-problem-email" @click="writeEmail">
        {{ $t('settings.reportProblem.email') }}
      </button>
      <button
        class="settings-btn"
        type="button"
        :title="$t('settings.reportProblem.logHint')"
        :disabled="isSaving"
        data-testid="report-problem-log"
        @click="createLog"
      >{{ $t('settings.reportProblem.createLog') }}</button>
    </div>
  </SettingRow>
  <p v-if="logMessage" class="report-problem-note" role="status">{{ logMessage }}</p>
</template>

<style scoped>
/* The buttons on one line, each as wide as its text: settingsCards.css puts buttons in a grid of equal cells
   (the doubled class outweighs it). */
.report-problem.report-problem {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.report-problem .settings-btn {
  min-width: 0;
}

.report-problem-note {
  margin: 0;
  padding: 0 16px 10px;
  font-size: 12px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
