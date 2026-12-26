<script setup lang="ts">
import type { ZmanRow } from './useNextZman'
import ZmanimDisclaimer from '@/features/hebrew-calendar/ZmanimDisclaimer.vue'
import RoundingMark from '@/features/hebrew-calendar/RoundingMark.vue'

defineProps<{
  rows: ZmanRow[]
  cityName: string
}>()
</script>

<template>
  <div class="zman-popup" role="dialog" :aria-label="$t('home.zmanimTitle')">
    <div class="zp-head">
      <span class="zp-title">{{ $t('home.zmanimTitle') }}</span>
      <span class="zp-city">{{ cityName }}</span>
    </div>
    <div class="zp-grid">
      <template v-for="r in rows" :key="r.key">
        <span class="zp-label" :class="{ special: r.special, next: r.isNext, passed: r.passed }">{{ r.label }}</span>
        <span class="zp-value" :class="{ special: r.special, next: r.isNext, passed: r.passed }" :title="r.missing ? $t('hebrewCalendar.zmanimNotReached') : undefined"><RoundingMark :sign="r.sign">{{ r.time }}</RoundingMark></span>
      </template>
    </div>
    <ZmanimDisclaimer />
  </div>
</template>

<style scoped>
.zman-popup {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 6px 24px rgba(0, 0, 0, 0.28);
  padding: 8px 10px 10px;
  min-width: 220px;
  max-height: inherit;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}
.zp-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px 6px;
  margin-bottom: 4px;
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 50%, transparent);
}
.zp-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-primary);
}
.zp-city {
  font-size: 11px;
  color: var(--text-secondary);
}
.zp-grid {
  display: grid;
  grid-template-columns: 1fr auto;
  column-gap: 16px;
}
.zp-label,
.zp-value {
  font-size: 12px;
  padding: 2px 2px;
  line-height: 1.4;
}
.zp-label {
  color: var(--text-secondary);
}
.zp-value {
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  text-align: end;
}
/* A special time of this day (candle lighting, end of Shabbat, a fast...), as in the calendar's own list. */
.zp-label.special,
.zp-value.special {
  color: var(--status-warning);
  font-weight: 700;
}
.zp-label.passed,
.zp-value.passed {
  opacity: 0.45;
}
.zp-label.next,
.zp-value.next {
  opacity: 1;
  color: var(--accent-color, #0078d4);
  font-weight: 700;
}
</style>
