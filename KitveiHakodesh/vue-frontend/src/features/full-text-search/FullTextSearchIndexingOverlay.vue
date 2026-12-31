<script setup lang="ts">
import type { IndexingState } from './useFullTextSearchIndexingStatus'
import { timeLeftText } from './indexActivityText'
defineProps<{ state: IndexingState }>()
// Slots `message` and `count` replace the library index's wording (the user-space folder indexes' progress reuses the bar).
</script>

<template>
  <div class="indexing-banner">
    <div class="banner-top">
      <span class="status-message">
        <slot name="message">
        <template v-if="state.isMerging">{{ $t('fullTextSearch.overlay.finishing') }}</template>
        <template v-else-if="state.percentage >= 100">{{ $t('fullTextSearch.overlay.finishing') }}</template>
        <template v-else-if="!state.isReady">{{ $t('fullTextSearch.overlay.pleaseWait') }}</template>
        <template v-else>{{ $t('fullTextSearch.overlay.partial') }}</template>
        </slot>
      </span>
      <span class="percentage">
        <slot name="count">
        <template v-if="state.isMerging">
          <template v-if="state.mergePassesDone > 0 && state.mergePassesExpected > 0">{{ state.mergePassesDone }}/{{ state.mergePassesExpected }}</template>
        </template>
        <template v-else>
          {{ Math.round(state.percentage) }}%
          <template v-if="state.processedChunks > 0"> · {{ state.processedChunks.toLocaleString('he-IL') }}</template>
          <template v-if="state.etaSeconds != null"> · {{ timeLeftText(state.etaSeconds) }}</template>
        </template>
        </slot>
      </span>
    </div>
    <div class="progress-track">
      <div
        class="progress-fill"
        :class="{ merging: state.isMerging }"
        :style="state.isMerging ? undefined : { width: `${state.percentage}%` }"
      />
    </div>
  </div>
</template>

<style scoped>
.indexing-banner {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 12px 5px;
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  flex-shrink: 0;
}
.banner-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.status-message {
  font-size: 11px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.percentage {
  font-size: 10px;
  color: var(--text-secondary);
  white-space: nowrap;
  flex-shrink: 0;
}
.progress-track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--text-secondary) 20%, transparent);
  overflow: visible;
  direction: ltr;
}
.progress-fill {
  height: 100%;
  border-radius: 2px;
  background: var(--accent-color);
  transition: width 0.4s ease;
  margin-inline-start: auto;
}
.progress-fill.merging {
  width: 100%;
  transition: none;
  background-image: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--bg-secondary) 55%, transparent) 50%,
    transparent 100%
  );
  background-size: 40% 100%;
  background-repeat: no-repeat;
  animation: merging-sheen 1.4s linear infinite;
}
@keyframes merging-sheen {
  from {
    background-position: 140% 0;
  }
  to {
    background-position: -40% 0;
  }
}
</style>
