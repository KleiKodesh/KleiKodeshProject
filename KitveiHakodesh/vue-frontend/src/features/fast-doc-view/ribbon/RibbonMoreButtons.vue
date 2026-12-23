<script setup lang="ts">
/**
 * Home's least used buttons, the first section behind "more" in a narrow window: Show / Hide ¶ (Ctrl+Shift+8), Sort, Shading, Borders. The actions are useFastDocViewFormatting's and useFastDocViewParagraph's. The menu
 * is the group's: these buttons may sit in the overflow panel, which closes on a pick.
 */
import { markRaw } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconChevronDown12Regular,
} from '@iconify-prerendered/vue-fluent'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import FastDocViewSwatchGrid from '../FastDocViewSwatchGrid.vue'
import { colorChoices } from '../fastDocViewFontChoices'
import IconWord, { type WordIconName } from './IconWord.vue'
import { wordIcon } from './wordIcon'
import type { BorderChoice } from '../useFastDocViewParagraph'
import { useRibbonContext } from './fastDocViewRibbon'

const { t } = useI18n()
const { formatting, paragraph } = useRibbonContext()
const emit = defineEmits<{ menu: [event: MouseEvent, items: ContextMenuItem[]] }>()
const openMenu = (event: MouseEvent, items: ContextMenuItem[]) => emit('menu', event, items)

function openSort(event: MouseEvent) {
  if (!paragraph) return
  openMenu(event, [
    { label: t('fastDocView.paragraphGroup.sortAscending'), icon: wordIcon('sort'), action: () => paragraph.sort(false) },
    { label: t('fastDocView.paragraphGroup.sortDescending'), icon: wordIcon('sortDescending'), action: () => paragraph.sort(true) },
  ])
}
function openShading(event: MouseEvent) {
  if (!paragraph) return
  const choices = colorChoices(t).map((choice) => choice.value === 'auto' ? { ...choice, value: '', label: t('fastDocView.paragraphGroup.noColor') } : choice)
  openMenu(event, [{ type: 'component', component: markRaw(FastDocViewSwatchGrid), props: { choices, current: paragraph.looks.value?.shading ?? '', onPick: (value: string) => paragraph.shade(value) } }])
}
const BORDERS: BorderChoice[] = ['bottom', 'top', 'left', 'right', 'none', 'all', 'outside', 'inside']
const borderIcon = (choice: BorderChoice) => `border${choice[0]!.toUpperCase()}${choice.slice(1)}` as WordIconName
function openBorders(event: MouseEvent) {
  if (!paragraph) return
  openMenu(event, [
    ...BORDERS.map((choice): ContextMenuItem => ({
      type: 'checkbox', label: t(`fastDocView.paragraphGroup.borders.${choice}`), checked: paragraph.borderLit(choice), icon: wordIcon(borderIcon(choice)),
      onChange: () => paragraph.border(choice),
    })),
    { label: t('fastDocView.paragraphGroup.borderLines.more'), action: () => void paragraph.openDialog('borders') },
  ])
}
</script>

<template>
  <div class="more-buttons">
    <template v-if="paragraph">
      <button
        class="ribbon-button" data-test="ribbon-show-marks" :class="{ active: paragraph.showMarks.value }" :aria-pressed="paragraph.showMarks.value"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.showMarks'), 'doc.para.showMarks')" @click="paragraph.showMarks.value = !paragraph.showMarks.value"
      ><IconWord name="showMarks" /></button>
    </template>
    <template v-if="paragraph">
      <button class="ribbon-button" data-test="ribbon-sort" :title="$t('fastDocView.paragraphGroup.sort')" aria-haspopup="menu" @click="openSort"><IconWord name="sort" /></button>
      <div class="ribbon-split">
        <button class="ribbon-split-main color-main" data-test="ribbon-shading" :title="$t('fastDocView.paragraphGroup.shading')" @click="paragraph.shade(paragraph.lastShading.value)">
          <IconWord name="shading" /><span class="color-bar" :style="{ background: `#${paragraph.lastShading.value}` }" />
        </button>
        <button class="ribbon-split-arrow" data-test="ribbon-shading-menu" :title="$t('fastDocView.paragraphGroup.shadingColors')" aria-haspopup="listbox" @click="openShading"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-borders" :title="$t(`fastDocView.paragraphGroup.borders.${paragraph.lastBorder.value}`)" @click="paragraph.border(paragraph.lastBorder.value)"><IconWord :name="borderIcon(paragraph.lastBorder.value)" /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-borders-menu" :title="$t('fastDocView.paragraphGroup.bordersMenu')" aria-haspopup="menu" @click="openBorders"><IconChevronDown12Regular /></button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.more-buttons { display: grid; grid-auto-flow: column; grid-template-rows: repeat(2, 26px); justify-items: start; gap: 4px 1px; }
.color-main { flex-direction: column; gap: 1px; }
.color-main svg { height: 14px !important; }
.color-bar {
  width: 14px;
  height: 4px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
</style>
