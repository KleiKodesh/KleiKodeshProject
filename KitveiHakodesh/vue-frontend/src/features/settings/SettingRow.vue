<script setup lang="ts">
import HintIcon from '@/components/HintIcon.vue'
import { useSettingsCardStyle } from './settingsCardStyle'
defineProps<{ label?: string; wrap?: boolean; hint?: string }>()

// Settings page: Edge-style row - label with its hint as grey text under it, control at
// the far end. Setup wizard: label above control, hint behind an icon.
const cardStyle = useSettingsCardStyle()
</script>

<template>
  <div v-if="cardStyle" class="setting-row-item card-row" :class="{ wrap }">
    <div v-if="label || hint" class="card-row-text">
      <span v-if="label" class="setting-label">{{ label }}</span>
      <span v-if="hint" class="card-row-hint">{{ hint }}</span>
    </div>
    <div class="setting-control">
      <slot />
    </div>
  </div>

  <div v-else class="setting-row setting-row-item" :class="{ wrap }">
    <span v-if="label" class="setting-label">
      {{ label }}<HintIcon v-if="hint" :hint="hint" />
    </span>
    <div class="setting-control">
      <slot />
      <!-- A row whose control speaks for itself needs no label, but may still
           carry a hint — keep it reachable next to the control. Absolutely
           positioned so it takes no width: otherwise this row's control is
           ~20px narrower than its siblings' and its toggle grid resolves to
           different track sizes than theirs. -->
      <HintIcon v-if="hint && !label" class="control-hint" :hint="hint" />
    </div>
  </div>
</template>

<style scoped>
/* ── Settings page (Edge-style card row) ── */
.card-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 24px;
}
.card-row-text {
  flex: 1 1 240px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.card-row .setting-label {
  font-size: 14px;
  line-height: 20px;
  color: var(--text-primary);
  cursor: default;
}
.card-row-hint {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.card-row .setting-control {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex: 0 1 auto;
  /* may shrink below its content's natural width, so wide pickers (city: 3 selects)
     narrow with the pane instead of running past its edge */
  min-width: 0;
  max-width: 100%;
}
.card-row .setting-control > * {
  min-width: 0;
  max-width: 100%;
}
/* No text: the control has the row to itself. */
.card-row:not(:has(> .card-row-text)) .setting-control {
  flex: 1 1 100%;
  justify-content: flex-start;
}
.card-row.wrap .setting-control {
  flex-wrap: wrap;
}
/* Narrow page: a wide control wraps under its label, so it starts where the label starts. */
@container settings-page (max-width: 540px) {
  .card-row .setting-control {
    justify-content: flex-start;
  }
}

/* ── Setup wizard ── */
.setting-row {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 16px;
}
:where(.setting-row .setting-label) {
  font-size: 11px;
  color: var(--text-secondary);
}
.setting-row .setting-label {
  display: flex;
  align-items: center;
  gap: 4px;
  cursor: default;
}
.setting-row .setting-control {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: nowrap;
  width: 100%;
  position: relative;
}
.control-hint {
  position: absolute;
  inset-inline-end: 0;
  top: 50%;
  translate: 0 -50%;
  margin: 0;
}
.setting-row.wrap .setting-control {
  flex-wrap: wrap;
}
</style>
