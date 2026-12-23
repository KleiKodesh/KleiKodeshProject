<script setup lang="ts">
/**
 * The Line and Page Breaks tab of the text dialog (FastDocViewTextDialog), as Word's Paragraph dialog has it: pagination and the formatting
 * exceptions. Opens on the paragraph's look; `switches` holds only those changed, as the edit names them ('keepNext+').
 */
import { computed, reactive } from 'vue'
import { useI18n } from 'vue-i18n'
import type { FastDocViewParagraphLooks, FastDocViewParagraphSwitch } from '@/webview-host/notebooksApi'

const props = defineProps<{ looks: FastDocViewParagraphLooks }>()
const { t } = useI18n()

const SECTIONS = {
  pagination: ['widowControl', 'keepNext', 'keepLines', 'pageBreakBefore'],
  exceptions: ['suppressLineNumbers', 'suppressAutoHyphens'],
} as const satisfies Record<string, readonly FastDocViewParagraphSwitch[]>
type Shown = typeof SECTIONS[keyof typeof SECTIONS][number]
const NAMES: readonly Shown[] = [...SECTIONS.pagination, ...SECTIONS.exceptions]

const form = reactive(Object.fromEntries(NAMES.map((name) => [name, props.looks.switches.includes(name)])) as Record<Shown, boolean>)
const switches = computed(() => NAMES.filter((name) => form[name] !== props.looks.switches.includes(name)).map((name) => `${name}${form[name] ? '+' : '-'}`))
defineExpose({ switches })
</script>

<template>
  <div class="breaks-dialog" data-test="breaks-dialog">
    <fieldset v-for="(names, section) in SECTIONS" :key="section" class="section">
      <legend>{{ t(`fastDocView.paragraphGroup.breaks.${section}`) }}</legend>
      <label v-for="name in names" :key="name" class="check">
        <input v-model="form[name]" type="checkbox" :data-test="`breaks-${name}`" />{{ t(`fastDocView.paragraphGroup.breaks.${name}`) }}
      </label>
    </fieldset>
  </div>
</template>

<style scoped>
.breaks-dialog { display: flex; flex-direction: column; gap: 8px; font-size: 12px; }
.section { display: flex; flex-direction: column; gap: 6px; border: 1px solid var(--border-color); border-radius: 4px; padding: 4px 8px 8px; }
.check { display: flex; align-items: center; gap: 6px; }
</style>
