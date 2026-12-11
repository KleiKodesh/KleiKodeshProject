<script setup lang="ts">
import AlertDialog from '@/components/AlertDialog.vue'
import { errorReportThanksCount, closeErrorReportThanks } from './errorReportThanks'
</script>

<template>
  <AlertDialog
    v-if="errorReportThanksCount !== null"
    :message="$t('bookView.report.thanks', { count: errorReportThanksCount })"
    @close="closeErrorReportThanks"
  />
</template>
