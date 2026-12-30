<script setup lang="ts">
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useSettingsStore, type KeepScreenOnMode, type KeepScreenOnUnit } from '@/stores/settingsStore'

const {
  keepScreenOnMode, keepScreenOnIdleMinutes, keepScreenOnUntil, keepScreenOnForAmount, keepScreenOnForUnit,
} = storeToRefs(useSettingsStore())

const modes: KeepScreenOnMode[] = ['off', 'reading', 'fullscreen', 'always']
const idleChoices = [5, 10, 30, 60, 0]

// "Right now": over the mode below, which comes back when it ends.
const UNIT_MINUTES: Record<KeepScreenOnUnit, number> = { minutes: 1, hours: 60 }
const MAX_MINUTES = 24 * 60
// What is typed; saved only once used, so an empty or wrong number is never kept.
const amount = ref<number | ''>(keepScreenOnForAmount.value)
const unit = ref<KeepScreenOnUnit>(keepScreenOnForUnit.value)
const maxAmount = computed(() => MAX_MINUTES / UNIT_MINUTES[unit.value])
const amountValid = computed(() => amount.value !== '' && amount.value > 0 && amount.value <= maxAmount.value)

const isUntilStopped = computed(() => keepScreenOnUntil.value === Infinity)
const isTimed = computed(() => keepScreenOnUntil.value !== null && !isUntilStopped.value)
const endTime = computed(() => isTimed.value
  ? new Date(keepScreenOnUntil.value!).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit', hour12: false })
  : '')

function toggleUntilStopped() {
  keepScreenOnUntil.value = isUntilStopped.value ? null : Infinity
}
function toggleTimed() {
  if (isTimed.value) {
    keepScreenOnUntil.value = null
    return
  }
  if (amount.value === '' || !amountValid.value) return
  keepScreenOnForAmount.value = amount.value
  keepScreenOnForUnit.value = unit.value
  keepScreenOnUntil.value = Date.now() + amount.value * UNIT_MINUTES[unit.value] * 60_000
}
</script>

<template>
  <div class="ks-widget">
    <div class="ks-head">
      <div class="ks-title">{{ $t('settings.keepScreenOn.question') }}</div>
      <div class="ks-note">{{ $t('settings.keepScreenOn.note') }}</div>
    </div>

    <div class="ks-now">
      <div class="ks-now-title">{{ $t('settings.keepScreenOn.nowTitle') }}</div>
      <div class="ks-now-row">
        <button class="ks-now-btn" :class="{ selected: isUntilStopped }" :aria-pressed="isUntilStopped" @click="toggleUntilStopped">
          {{ $t('settings.keepScreenOn.nowUntilStopped') }}
        </button>
        <button class="ks-now-btn" :class="{ selected: isTimed }" :aria-pressed="isTimed" :disabled="!isTimed && !amountValid" @click="toggleTimed">
          {{ $t('settings.keepScreenOn.nowFor') }}
        </button>
        <input
          v-model.number="amount" type="number" min="1" :max="maxAmount" :disabled="isTimed"
          :aria-label="$t('settings.keepScreenOn.nowAmount')" @keydown.enter="toggleTimed"
        >
        <select v-model="unit" :disabled="isTimed" :aria-label="$t('settings.keepScreenOn.nowAmount')">
          <option value="minutes">{{ $t('settings.keepScreenOn.unitMinutes') }}</option>
          <option value="hours">{{ $t('settings.keepScreenOn.unitHours') }}</option>
        </select>
      </div>
      <div v-if="keepScreenOnUntil !== null" class="ks-now-status">
        <span>{{ isTimed ? $t('settings.keepScreenOn.nowOnUntil', { time: endTime }) : $t('settings.keepScreenOn.nowOn') }}</span>
        <button class="ks-now-stop" @click="keepScreenOnUntil = null">{{ $t('settings.keepScreenOn.nowStop') }}</button>
      </div>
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
.ks-now {
  display: flex; flex-direction: column; gap: 6px; padding: 0 10px 10px;
  border-bottom: 1px solid var(--border-color); font-size: 12px; color: var(--text-primary);
}
.ks-now-title { font-size: 13px; }
.ks-now-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ks-now-btn {
  font: inherit; padding: 4px 10px; color: var(--text-primary); cursor: pointer;
  background: transparent; border: 1px solid var(--border-color); border-radius: 4px;
}
.ks-now-btn:hover:not(:disabled) { background: var(--hover-bg); }
.ks-now-btn.selected { background: var(--bg-secondary); border-color: var(--accent-color); }
.ks-now :disabled:not(.selected) { opacity: .45; cursor: default; }
.ks-now input { width: 56px; box-sizing: border-box; }
.ks-now-status { display: flex; align-items: center; gap: 10px; color: var(--text-secondary); }
.ks-now-stop { font: inherit; padding: 0; color: var(--accent-color); cursor: pointer; background: none; border: none; }
.ks-now-stop:hover { text-decoration: underline; }
.ks-now input, .ks-now select, .ks-idle select {
  font: inherit; padding: 3px 6px; color: var(--text-primary);
  background: var(--bg-primary); border: 1px solid var(--border-color); border-radius: 4px;
}
.ks-head { display: flex; flex-direction: column; gap: 2px; }
.ks-note { font-size: 11px; color: var(--text-secondary); }
</style>
