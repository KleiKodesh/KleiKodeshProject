<script setup lang="ts">
/**
 * One "rebuild this index" action, placed in the section that owns the index (search index,
 * local file search): an Edge-style clickable row (title, grey description, chevron) that asks
 * first in a confirm dialog, runs the reset, then confirms with a toast.
 */
import { ref } from 'vue'
import { IconChevronLeft20Regular } from '@iconify-prerendered/vue-fluent'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { showToast } from '@/composables/useToast'
import { logError } from '@/utils/errorLog'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  label: string
  desc: string
  confirmDesc: string
  successMessage: string
  action: () => Promise<void> | void
}>()

const { t } = useI18n()
const confirming = ref(false)

async function run() {
  confirming.value = false
  try {
    await props.action()
  } catch (e) {
    logError(`settings: ${props.label}`, e)
    showToast(t('settings.reset.indexFailed'), { variant: 'error' })
    return
  }
  showToast(props.successMessage, { variant: 'success' })
}
</script>

<template>
  <button type="button" class="setting-row-item index-reset-row" @click="confirming = true">
    <span class="index-reset-text">
      <span class="index-reset-title">{{ label }}</span>
      <span class="index-reset-desc" data-search-ignore>{{ desc }}</span>
    </span>
    <IconChevronLeft20Regular class="index-reset-chevron" />
  </button>

  <ConfirmDialog
    v-if="confirming"
    :title="label"
    :desc="confirmDesc"
    @confirm="run"
    @cancel="confirming = false"
  />
</template>

<style scoped>
/* A full-width clickable row, the same size as the reset page's other rows. */
.index-reset-row {
  display: flex;
  align-items: center;
  gap: 16px;
  width: 100%;
  min-height: 60px;
  padding: 10px 24px;
  box-sizing: border-box;
  text-align: start;
  background: transparent;
  border: none;
  border-radius: 0;
  cursor: pointer;
  color: var(--text-primary);
  transition: background-color 100ms ease;
}
/* One line, chevron at the far edge: officeControls.css stacks every settings row in a column
   (the doubled class outweighs it). */
.index-reset-row.setting-row-item {
  flex-direction: row;
  flex-wrap: nowrap;
  align-items: center;
  gap: 16px;
  min-height: 60px;
}
.index-reset-row:hover {
  background: color-mix(in srgb, var(--text-primary) 4%, transparent);
}
.index-reset-row:active {
  background: color-mix(in srgb, var(--text-primary) 2%, transparent);
}
.index-reset-row:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
.index-reset-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.index-reset-title {
  font-size: 14px;
  line-height: 20px;
}
.index-reset-desc {
  font-size: 12px;
  line-height: 16px;
  color: var(--text-secondary);
}
.index-reset-chevron {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--text-secondary);
}
.index-reset-chevron:dir(ltr) {
  scale: -1 1;
}
</style>
