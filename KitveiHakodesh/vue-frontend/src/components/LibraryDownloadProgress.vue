<script setup lang="ts">
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import MessageBanner from '@/components/MessageBanner.vue'

// A library being downloaded: how far it is, or why it stopped. The catalog's content while there is no library yet;
// `strip`: one line, above the books when it comes in place of the library in use, and in the settings page.
// The service runs the download (started here, in the setup wizard or by the installer).
defineProps<{ strip?: boolean }>()
const { statusText, percent, hasFailed, start, dismissFailure } = useSeforimLibraryDownload()
</script>

<template>
  <div class="library-download" :class="{ strip }">
    <template v-if="hasFailed">
      <MessageBanner :message="statusText" :dismissible="strip" @dismiss="dismissFailure()" />
      <button class="retry-btn" @click="start()">{{ $t('bookCatalog.retry') }}</button>
    </template>
    <template v-else>
      <div class="status" role="status">{{ statusText }}</div>
      <!-- The bar of the full-text index's progress (FullTextSearchIndexingOverlay). -->
      <div class="progress-track">
        <div class="progress-fill" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" :style="{ width: `${percent}%` }" />
      </div>
    </template>
  </div>
</template>

<style scoped>
.library-download {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  max-width: 420px;
  margin: 0 auto;
  padding: 0 var(--page-gutter, 16px);
  box-sizing: border-box;
}
.library-download.strip {
  height: auto;
  max-width: none;
  gap: 6px;
  padding-block: 8px;
}
.status {
  font-size: 14px;
  color: var(--text-primary);
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.progress-track {
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--text-secondary) 20%, transparent);
}
.progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent-color);
  transition: width 0.4s ease;
}
.retry-btn {
  height: 32px;
  padding: 0 16px;
  font-size: 13px;
  color: var(--text-primary);
  border: 1px solid var(--border-color);
}
</style>
