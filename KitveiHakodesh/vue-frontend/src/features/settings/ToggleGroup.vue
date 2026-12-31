<script setup lang="ts" generic="T extends string | boolean | number">
import { computed } from 'vue'
import { useSettingsCardStyle } from './settingsCardStyle'

const props = defineProps<{ options: { label: string; value: T }[]; modelValue: T }>()
const emit = defineEmits<{ 'update:modelValue': [T] }>()

// On the settings page (Edge-style cards) a plain yes/no choice is an on/off switch and
// any other choice a compact segmented control. Elsewhere (setup wizard) the button grid.
const cardStyle = useSettingsCardStyle()
const isYesNo = computed(
  () =>
    props.options.length === 2 &&
    props.options.some((o) => o.value === true) &&
    props.options.some((o) => o.value === false),
)
const switchLabel = computed(
  () => props.options.find((o) => o.value === props.modelValue)?.label ?? '',
)
function flip() {
  emit('update:modelValue', !props.modelValue as T)
}
</script>

<template>
  <button
    v-if="cardStyle && isYesNo"
    type="button"
    role="switch"
    class="fluent-switch"
    :class="{ on: modelValue === true }"
    :aria-checked="modelValue === true"
    :title="switchLabel"
    @click="flip"
  >
    <span class="switch-knob" />
  </button>

  <div v-else-if="cardStyle" class="segmented" role="radiogroup">
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      type="button"
      role="radio"
      :aria-checked="modelValue === opt.value"
      :class="['segment', { active: modelValue === opt.value }]"
      :title="opt.label"
      @click="emit('update:modelValue', opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>

  <div v-else class="toggle-group">
    <button
      v-for="opt in options"
      :key="String(opt.value)"
      :class="['toggle-btn', { active: modelValue === opt.value }]"
      :title="opt.label"
      @click="emit('update:modelValue', opt.value)"
    >
      {{ opt.label }}
    </button>
  </div>
</template>

<style scoped>
/* ── Toggle switch: 36x20 filled track, 14px light knob; off = mid-grey track,
   on = pale accent track ── */
.fluent-switch {
  position: relative;
  flex-shrink: 0;
  width: 36px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 10px;
  background: color-mix(in srgb, var(--text-primary) 45%, transparent);
  cursor: pointer;
  transition: background-color 150ms ease, border-color 150ms ease;
}
.fluent-switch:hover {
  background: color-mix(in srgb, var(--text-primary) 55%, transparent);
}
.switch-knob {
  position: absolute;
  top: 50%;
  inset-inline-start: 3px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  translate: 0 -50%;
  transition: inset-inline-start 150ms ease, width 150ms ease, background-color 150ms ease;
}
.fluent-switch:hover .switch-knob {
  width: 16px;
}
.fluent-switch.on,
.fluent-switch.on:hover {
  background: var(--accent-color);
}
.fluent-switch.on .switch-knob {
  inset-inline-start: calc(100% - 17px);
  background: #fff;
}
.fluent-switch.on:hover .switch-knob {
  inset-inline-start: calc(100% - 19px);
}
.fluent-switch:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}

/* ── Segmented control: a row of separate soft chips (no outer frame), 4px apart;
   the chosen chip is solid accent with white text, like the full-text search options ── */
.segmented {
  /* no track: each option is its own flat soft chip on the card, all chips as wide as the widest */
  display: inline-grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  max-width: 100%;
  gap: 4px;
}
/* Narrow settings page (side panel, small window): chips that do not fit go to the next line,
   each at its own width, instead of being cut off at the page's edge. */
@container settings-page (max-width: 800px) {
  .segmented {
    display: flex;
    flex-wrap: wrap;
  }
}
/* The full-text search options look (screenshot reference): soft grey chips with no border,
   the chosen one solid accent with white text. */
.segment {
  height: 30px;
  padding: 0 12px;
  border: none;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 9%, transparent);
  color: var(--text-primary);
  font-size: 13px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease;
}
.segment:hover:not(.active) {
  background: color-mix(in srgb, var(--text-primary) 14%, transparent);
}
.segment.active {
  background: var(--accent-color);
  color: #fff;
}
.segment:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}

/* ── Setup wizard: the original button grid ── */
.toggle-group {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(130px, 1fr));
  gap: 4px;
  width: 100%;
}
.toggle-btn {
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  color: var(--text-primary);
  cursor: pointer;
  font-size: 12px;
  border-radius: 4px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.toggle-btn:hover {
  background: var(--hover-bg);
}
.toggle-btn.active {
  background: var(--accent-color);
  color: white;
  border-color: var(--accent-color);
}
</style>
