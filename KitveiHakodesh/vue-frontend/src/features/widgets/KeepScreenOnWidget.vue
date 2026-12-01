<script setup lang="ts">
import { storeToRefs } from 'pinia'
import { useSettingsStore, type KeepScreenOnMode } from '@/stores/settingsStore'

const { keepScreenOnMode, keepScreenOnIdleMinutes } = storeToRefs(useSettingsStore())

const modes: KeepScreenOnMode[] = ['off', 'reading', 'fullscreen', 'always']
const idleChoices = [5, 10, 30, 60, 0]
</script>

<template>
  <div class="ks-widget">
    <div class="ks-head">
      <div class="ks-title">{{ $t('settings.keepScreenOn.question') }}</div>
      <div class="ks-note">{{ $t('settings.keepScreenOn.note') }}</div>
    </div>

    <div class="ks-list" role="radiogroup">
      <button
        v-for="m in modes"
        :key="m"
        class="ks-option"
        :class="{ selected: keepScreenOnMode === m }"
        role="radio"
        :aria-checked="keepScreenOnMode === m"
        @click="keepScreenOnMode = m"
      >
        <span class="ks-radio" aria-hidden="true" />
        <span class="ks-option-title">{{ $t(`settings.keepScreenOn.${m}`) }}</span>
        <span class="ks-option-sub">{{ $t(`settings.keepScreenOn.${m}Hint`) }}</span>
      </button>
    </div>

    <label class="ks-idle" :class="{ disabled: keepScreenOnMode === 'off' }">
      <span>{{ $t('settings.keepScreenOn.idleLabel') }}</span>
      <select v-model.number="keepScreenOnIdleMinutes" :disabled="keepScreenOnMode === 'off'">
        <option v-for="n in idleChoices" :key="n" :value="n">
          {{ n === 0 ? $t('settings.keepScreenOn.never') : $t('settings.keepScreenOn.minutes', { n }) }}
        </option>
      </select>
    </label>
  </div>
</template>

<style scoped>
.ks-widget { display: flex; flex-direction: column; gap: 10px; padding: 12px 14px; }
.ks-title { font-size: 14px; font-weight: 600; color: var(--text-primary); }
.ks-list { display: flex; flex-direction: column; gap: 2px; }
.ks-option {
  display: flex; align-items: center; gap: 10px; padding: 7px 10px; font: inherit; text-align: start;
  color: var(--text-primary); cursor: pointer; background: transparent;
  border: 1px solid transparent; border-radius: 6px;
}
.ks-option:hover { background: var(--hover-bg); }
.ks-option.selected { background: var(--bg-secondary); border-color: var(--accent-color); }
.ks-radio { flex: none; width: 14px; height: 14px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid var(--text-secondary); }
.ks-option.selected .ks-radio { border: 4.5px solid var(--accent-color); }
.ks-option-title { font-size: 13px; white-space: nowrap; }
.ks-option-sub { font-size: 11px; color: var(--text-secondary); margin-inline-start: auto; text-align: end; }
.ks-idle {
  display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px 0;
  border-top: 1px solid var(--border-color); font-size: 12px; color: var(--text-primary);
}
.ks-idle.disabled { opacity: .45; }
.ks-idle select {
  font: inherit; padding: 3px 6px; color: var(--text-primary);
  background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px;
}
.ks-head { display: flex; flex-direction: column; gap: 2px; }
.ks-note { font-size: 11px; color: var(--text-secondary); }
</style>
