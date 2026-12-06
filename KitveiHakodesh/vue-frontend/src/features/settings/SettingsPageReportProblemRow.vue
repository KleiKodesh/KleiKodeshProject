<script setup lang="ts">
import { ref } from 'vue'
import SettingRow from './SettingRow.vue'
import BugReportDialog from '@/features/about/BugReportDialog.vue'
import { openUrlInSystemBrowser } from '@/webview-host/bridge'
import { useIsGithubReachable } from '@/composables/useIsGithubReachable'

// "Report a problem" row (inside the Updates section): the report form (BugReportDialog: logs sent without a
// GitHub account), then EITHER the GitHub new-issue link (opens in the system browser) OR, when
// GitHub is blocked (common behind content filters), the support email. Both selectable.

const GITHUB_NEW_ISSUE_URL = 'https://github.com/KleiKodesh/KleiKodeshProject/issues/new/choose'
const SUPPORT_EMAIL = 'kleikodeshproject@gmail.com'

const { isGithubReachable } = useIsGithubReachable()
const showReportDialog = ref(false)
</script>

<template>
  <hr class="report-problem-separator" />
  <SettingRow :label="$t('settings.reportProblem.label')">
    <div class="report-problem">
      <button class="report-problem-button" data-testid="report-problem-button" @click="showReportDialog = true">
        {{ $t('settings.reportProblem.button') }}
      </button>
      <a
        v-if="isGithubReachable"
        class="report-problem-link"
        dir="ltr"
        :href="GITHUB_NEW_ISSUE_URL"
        @click.prevent="openUrlInSystemBrowser(GITHUB_NEW_ISSUE_URL)"
      >{{ GITHUB_NEW_ISSUE_URL }}</a>
      <span v-else-if="isGithubReachable === false" class="report-problem-link" dir="ltr">{{ SUPPORT_EMAIL }}</span>
    </div>
  </SettingRow>
  <BugReportDialog v-if="showReportDialog" @close="showReportDialog = false" />
</template>

<style scoped>
.report-problem-separator {
  border: none;
  border-top: 0;
  margin: 8px 0;
}

.report-problem {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.report-problem-button {
  align-self: flex-start;
  height: 28px;
  padding: 0 14px;
  font-size: 13px;
  border: none;
  border-radius: 8px;
  background: var(--accent-color);
  color: #fff;
  cursor: pointer;
}
.report-problem-button:hover {
  background: color-mix(in srgb, var(--accent-color) 88%, #000);
}

.report-problem-link {
  user-select: text;
  font-size: 13px;
  word-break: break-all;
}
</style>
