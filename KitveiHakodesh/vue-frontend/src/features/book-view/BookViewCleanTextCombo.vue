<script setup lang="ts">
/**
 * The clean-text dropdown button in the BookView toolbar (Ctrl+D pauses / resumes the cleaning;
 * while paused an "Enable cleaning" row tops the list): five toggle switches,
 * each cleaning on its own - nikkud, teamim, remove all punctuation, remove only modern
 * punctuation (with the dibbur hamatchil dash), quotes. No switch on = nothing cleaned.
 * The two punctuation options exclude each other; "all" already removes quotes.
 * The choice is per book (useBookCleanTextOptions), saved with the book's position.
 */
import { computed, ref } from 'vue'
import { useCleanTextChoices } from './useCleanTextChoices'
import { IconEraser20Regular, IconEraser20Filled } from '@iconify-prerendered/vue-fluent'
import { submenuRow } from '@/composables/useToolbarMoreMenu'
import type { ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { useI18n } from 'vue-i18n'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import { CLEAN_TEXT } from '@/utils/hebrewTextProcessing'

const { t } = useI18n()
const dropdownRef = ref<InstanceType<typeof ToolbarSplitDropdown> | null>(null)
// This book's own choice (global last choice in FastDocView); saved with the book's position.
const { cleanTextOptions, paused, removeAll, removeModern, removeQuotes, toggleFlag, toggleAll, toggleModern, toggleQuotes } = useCleanTextChoices()
/** Cleaning in force: some switch on and not paused (Ctrl+D). Drives the button's colour and icon. */
const cleaningActive = computed(() => cleanTextOptions.value !== 0 && !paused.value)

/**
 * This control as a row of the toolbar's "more" menu: "Enable cleaning" first while paused, then the
 * five options. They are independent toggles, so the menu stays open while you flip several.
 */
function moreMenuRow() {
  const items: ContextMenuLeafItem[] = [
    ...(paused.value && cleanTextOptions.value !== 0
      ? [{ label: t('bookView.toolbar.cleanResume'), shortcut: 'Ctrl+D', action: resume }]
      : []),
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuNikkud'), checked: (cleanTextOptions.value & CLEAN_TEXT.NIKKUD) !== 0, disabled: paused.value, onChange: () => toggleFlag(CLEAN_TEXT.NIKKUD) },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuTeamim'), checked: (cleanTextOptions.value & CLEAN_TEXT.TEAMIM) !== 0, disabled: paused.value, onChange: () => toggleFlag(CLEAN_TEXT.TEAMIM) },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuAllPunctuation'), checked: removeAll.value, disabled: paused.value, onChange: toggleAll },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuModernPunctuation'), checked: removeModern.value, disabled: paused.value, onChange: toggleModern },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuQuotes'), checked: removeAll.value || removeQuotes.value, disabled: paused.value || removeAll.value, onChange: toggleQuotes },
  ]
  return submenuRow(t('bookView.toolbar.cleanText'), cleaningActive.value ? IconEraser20Filled : IconEraser20Regular, items)
}
/** The eraser button: opens / closes the options dropdown. */
function toggleDropdown() {
  dropdownRef.value?.toggleOpen()
}
function resume() {
  paused.value = false
}
/**
 * Ctrl+D: pauses the cleaning the switches set (text shows raw, switches keep their choice; session
 * only), or resumes it. With no switch on there is nothing to pause, so the options open instead.
 */
function toggleCleaning() {
  if (cleanTextOptions.value === 0) toggleDropdown()
  else paused.value = !paused.value
}
defineExpose({ moreMenuRow, toggleCleaning, open: toggleDropdown })
</script>

<template>
  <ToolbarSplitDropdown position="top"
    ref="dropdownRef"
    class="clean-text-combo"
    single
    :active="cleaningActive"
    :main-title="`${$t('bookView.toolbar.cleanTextOptions')} (Ctrl+D)`"
    :options-title="$t('bookView.toolbar.cleanTextOptions')"
    @toggle="toggleDropdown()"
  >
    <template #icon>
      <IconEraser20Filled v-if="cleaningActive" />
      <IconEraser20Regular v-else />
    </template>
    <template #label>{{ $t('bookView.toolbar.cleanText') }}</template>
    <button v-if="paused && cleanTextOptions !== 0" type="button" class="option-row resume-row" @click="resume">
      <span class="option-label">{{ $t('bookView.toolbar.cleanResume') }} (Ctrl+D)</span>
    </button>
    <label class="option-row">
      <input type="checkbox" role="switch" class="switch" :checked="(cleanTextOptions & CLEAN_TEXT.NIKKUD) !== 0" :disabled="paused" @change="toggleFlag(CLEAN_TEXT.NIKKUD)" />
      <span class="option-label">{{ $t('bookView.toolbar.cleanNikkud') }}</span>
    </label>
    <label class="option-row">
      <input type="checkbox" role="switch" class="switch" :checked="(cleanTextOptions & CLEAN_TEXT.TEAMIM) !== 0" :disabled="paused" @change="toggleFlag(CLEAN_TEXT.TEAMIM)" />
      <span class="option-label">{{ $t('bookView.toolbar.cleanTeamim') }}</span>
    </label>
    <label class="option-row">
      <input type="checkbox" role="switch" class="switch" :checked="removeAll" :disabled="paused" @change="toggleAll" />
      <span class="option-label">{{ $t('bookView.toolbar.cleanAllPunctuation') }}</span>
    </label>
    <label class="option-row">
      <input type="checkbox" role="switch" class="switch" :checked="removeModern" :disabled="paused" @change="toggleModern" />
      <span class="option-label">{{ $t('bookView.toolbar.cleanModernPunctuation') }}</span>
    </label>
    <label class="option-row">
      <input type="checkbox" role="switch" class="switch" :checked="removeAll || removeQuotes" :disabled="paused || removeAll" @change="toggleQuotes" />
      <span class="option-label">{{ $t('bookView.toolbar.cleanQuotes') }}</span>
    </label>
  </ToolbarSplitDropdown>
</template>

<style scoped>
.option-label { flex: 1; }
.resume-row {
  width: 100%;
  border: none;
  background: none;
  color: var(--accent-color);
  font: inherit;
  text-align: start;
  cursor: pointer;
}
.switch {
  appearance: none;
  flex: none;
  order: 1;
  position: relative;
  width: 28px;
  height: 16px;
  margin: 0;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-primary) 30%, transparent);
  transition: background 0.15s;
}
.switch::after {
  content: '';
  position: absolute;
  top: 2px;
  inset-inline-start: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  transition: inset-inline-start 0.15s;
}
/* main.css has a global `input:focus { background: none !important }` - it blanked the track of the clicked switch. */
.switch:focus { background: color-mix(in srgb, var(--text-primary) 30%, transparent) !important; }
.switch:checked,
.switch:checked:focus { background: var(--accent-color) !important; }
.switch:checked::after { inset-inline-start: 14px; }
.switch:disabled { opacity: 0.5; cursor: default; }
</style>
