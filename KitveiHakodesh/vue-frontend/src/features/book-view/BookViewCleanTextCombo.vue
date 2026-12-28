<script setup lang="ts">
/**
 * The clean-text dropdown button in the BookView toolbar (Ctrl+Shift+D pauses / resumes the cleaning;
 * while paused an "Enable cleaning" row tops the list): five toggle switches,
 * each cleaning on its own - nikkud, teamim, remove all punctuation, remove only modern
 * punctuation (with the dibbur hamatchil dash), quotes. No switch on = nothing cleaned.
 * The two punctuation options exclude each other; "all" already removes quotes.
 * The choice is per book (useBookCleanTextOptions), saved with the book's position.
 */
import { computed, ref, type Component } from 'vue'
import { useCleanTextChoices } from './useCleanTextChoices'
import { IconEraser20Regular, IconEraser20Filled } from '@iconify-prerendered/vue-fluent'
import { submenuRow } from '@/composables/useToolbarMoreMenu'
import type { ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { useI18n } from 'vue-i18n'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import { CLEAN_TEXT } from '@/utils/hebrewTextProcessing'

/** The button's icon in place of the eraser (the notebook ribbon's set). */
const props = defineProps<{ icon?: Component }>()
const { t } = useI18n()
const dropdownRef = ref<InstanceType<typeof ToolbarSplitDropdown> | null>(null)
// This book's own choice (global last choice in FastDocView); saved with the book's position.
const { cleanTextOptions, paused, removeAll, removeModern, removeQuotes, toggleFlag, toggleAll, toggleModern, toggleQuotes } = useCleanTextChoices()
/** Cleaning in force: some switch on and not paused (Ctrl+Shift+D). Drives the button's colour and icon. */
const cleaningActive = computed(() => cleanTextOptions.value !== 0 && !paused.value)

/**
 * This control as a row of the toolbar's "more" menu: "Enable cleaning" first while paused, then the
 * five options. They are independent toggles, so the menu stays open while you flip several.
 */
function moreMenuRow() {
  const items: ContextMenuLeafItem[] = [
    ...(paused.value && cleanTextOptions.value !== 0
      ? [{ label: t('bookView.toolbar.cleanResume'), shortcut: 'Ctrl+Shift+D', action: resume }]
      : []),
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuNikkud'), checked: (cleanTextOptions.value & CLEAN_TEXT.NIKKUD) !== 0, disabled: paused.value, onChange: () => toggleFlag(CLEAN_TEXT.NIKKUD) },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuTeamim'), checked: (cleanTextOptions.value & CLEAN_TEXT.TEAMIM) !== 0, disabled: paused.value, onChange: () => toggleFlag(CLEAN_TEXT.TEAMIM) },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuAllPunctuation'), checked: removeAll.value, disabled: paused.value, onChange: toggleAll },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuModernPunctuation'), checked: removeModern.value, disabled: paused.value, onChange: toggleModern },
    { type: 'checkbox', label: t('bookView.toolbar.cleanMenuQuotes'), checked: removeAll.value || removeQuotes.value, disabled: paused.value || removeAll.value, onChange: toggleQuotes },
  ]
  return submenuRow(t('bookView.toolbar.cleanText'), props.icon ?? (cleaningActive.value ? IconEraser20Filled : IconEraser20Regular), items)
}
/** The eraser button: opens / closes the options dropdown. */
function toggleDropdown() {
  dropdownRef.value?.toggleOpen()
}
function resume() {
  paused.value = false
}
/**
 * Ctrl+Shift+D: pauses the cleaning the switches set (text shows raw, switches keep their choice; session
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
    :main-title="`${$t('bookView.toolbar.cleanTextOptions')} (Ctrl+Shift+D)`"
    :options-title="$t('bookView.toolbar.cleanTextOptions')"
    @toggle="toggleDropdown()"
  >
    <template #icon>
      <component :is="icon" v-if="icon" />
      <IconEraser20Filled v-else-if="cleaningActive" />
      <IconEraser20Regular v-else />
    </template>
    <template #label>{{ $t('bookView.toolbar.cleanText') }}</template>
    <button v-if="paused && cleanTextOptions !== 0" type="button" class="option-row resume-row" @click="resume">
      <span class="option-label">{{ $t('bookView.toolbar.cleanResume') }} (Ctrl+Shift+D)</span>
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
</style>
