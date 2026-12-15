<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'paragraph', tab: 'home', order: 30, labelKey: 'fastDocView.paragraphGroup.title' }
</script>

<script setup lang="ts">
/**
 * Home > Paragraph, as Word's: Bullets and Numbering (split buttons with their libraries, Hebrew numbering among them),
 * Multilevel List, Decrease / Increase Indent, Sort, Show / Hide ¶ (Ctrl+Shift+8); Align Left / Center / Right / Justify
 * (Ctrl+L / E / R / J, visual as Word's buttons), Right-to-Left / Left-to-Right (Ctrl + Right / Left Shift), Line and Paragraph
 * Spacing, Shading, Borders, and the launcher - the Paragraph dialog. The actions are useFastDocViewParagraph's: each an edit of
 * the paragraphs the selection touches (a caret: its paragraph), one undo step.
 */
import { computed, markRaw } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconTextBulletListRtl20Regular, IconTextNumberListRtl20Regular, IconTextBulletListTree20Regular, IconTextIndentDecreaseRtl20Regular,
  IconTextIndentIncreaseRtl20Regular, IconTextSortAscending20Regular, IconTextSortDescending20Regular, IconTextParagraph20Regular,
  IconTextAlignLeft20Regular, IconTextAlignCenter20Regular, IconTextAlignRight20Regular, IconTextAlignJustify20Regular,
  IconTextParagraphDirectionLeft20Regular, IconTextParagraphDirectionRight20Regular, IconTextLineSpacing20Regular, IconPaintBucket20Regular,
  IconBorderBottom20Regular, IconBorderTop20Regular, IconBorderLeft20Regular, IconBorderRight20Regular, IconBorderNone20Regular,
  IconBorderAll20Regular, IconBorderOutside20Regular, IconBorderInside20Regular, IconChevronDown12Regular, IconArrowExpand20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import FastDocViewSwatchGrid from '../../FastDocViewSwatchGrid.vue'
import ParagraphListGallery, { type ListGalleryChoice } from '../ParagraphListGallery.vue'
import { colorChoices } from '../../fastDocViewFontChoices'
import { BULLET_LIBRARY, LINE_SPACINGS, MULTILEVEL_LIBRARY, NUMBER_LIBRARY, type BorderChoice, type VisualAlignment } from '../../useFastDocViewParagraph'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const paragraph = useRibbonContext().paragraph
const { t } = useI18n()
const { menuRef, menuItems, openMenu } = useRibbonMenu()

const component = (comp: object, props: Record<string, unknown>): ContextMenuItem => ({ type: 'component', component: markRaw(comp), props })
const looks = computed(() => paragraph?.looks.value ?? null)

function openBullets(event: MouseEvent) {
  if (!paragraph) return
  const choices: ListGalleryChoice[] = [
    { key: 'none', sample: null, label: t('fastDocView.paragraphGroup.none') },
    ...BULLET_LIBRARY.map((bullet) => ({ key: bullet, sample: [bullet, bullet, bullet], label: bullet })),
  ]
  const current = looks.value?.listKind === 'bullet' ? looks.value.listText : looks.value?.listKind ? null : 'none'
  openMenu(event, [component(ParagraphListGallery, { choices, current, testId: 'ribbon-bullet-library', onPick: (key: string) => paragraph.applyBullet(key === 'none' ? null : key) })])
}
function openNumbering(event: MouseEvent) {
  if (!paragraph) return
  const choices: ListGalleryChoice[] = [
    { key: 'none', sample: null, label: t('fastDocView.paragraphGroup.none') },
    ...NUMBER_LIBRARY.map((choice) => ({ key: `${choice.format}:${choice.text}`, sample: choice.sample, label: t(`fastDocView.paragraphGroup.numberFormats.${choice.format}`) + ` (${choice.sample[0]})` })),
  ]
  const look = looks.value
  const current = look?.listKind === 'number' ? `${look.listFormat}:${look.listText}` : look?.listKind ? null : 'none'
  openMenu(event, [component(ParagraphListGallery, {
    choices, current, testId: 'ribbon-number-library',
    onPick: (key: string) => {
      if (key === 'none') return paragraph.applyNumbering(null)
      const colon = key.indexOf(':')
      paragraph.applyNumbering({ format: key.slice(0, colon), text: key.slice(colon + 1) })
    },
  })])
}
function openMultilevel(event: MouseEvent) {
  if (!paragraph) return
  const choices: ListGalleryChoice[] = [
    { key: 'none', sample: null, label: t('fastDocView.paragraphGroup.none') },
    ...MULTILEVEL_LIBRARY.map((choice) => ({ key: choice.scheme, sample: choice.sample, label: t(`fastDocView.paragraphGroup.multilevel.${choice.scheme}`) })),
  ]
  openMenu(event, [component(ParagraphListGallery, {
    choices, current: null, testId: 'ribbon-multilevel-library',
    onPick: (key: string) => key === 'none' ? paragraph.applyNumbering(null) : paragraph.applyMultilevel(key),
  })])
}
function openSort(event: MouseEvent) {
  if (!paragraph) return
  openMenu(event, [
    { label: t('fastDocView.paragraphGroup.sortAscending'), icon: markRaw(IconTextSortAscending20Regular), action: () => paragraph.sort(false) },
    { label: t('fastDocView.paragraphGroup.sortDescending'), icon: markRaw(IconTextSortDescending20Regular), action: () => paragraph.sort(true) },
  ])
}
function openSpacing(event: MouseEvent) {
  if (!paragraph) return
  const look = looks.value
  const current = look?.lineRule === 'auto' ? look.line / 240 : null
  openMenu(event, [
    ...LINE_SPACINGS.map((multiple): ContextMenuItem => ({
      type: 'checkbox', label: multiple.toFixed(multiple === 1.15 ? 2 : 1), checked: current !== null && Math.abs(current - multiple) < 0.01,
      onChange: () => paragraph.lineSpacing(multiple),
    })),
    { type: 'separator' },
    { label: t('fastDocView.paragraphGroup.lineOptions'), action: () => { void paragraph.openDialog() } },
    { type: 'separator' },
    { label: t((look?.spaceBefore ?? 0) > 0 ? 'fastDocView.paragraphGroup.removeSpaceBefore' : 'fastDocView.paragraphGroup.addSpaceBefore'), action: () => paragraph.toggleSpace('before') },
    { label: t((look?.spaceAfter ?? 0) > 0 ? 'fastDocView.paragraphGroup.removeSpaceAfter' : 'fastDocView.paragraphGroup.addSpaceAfter'), action: () => paragraph.toggleSpace('after') },
  ])
}
function openShading(event: MouseEvent) {
  if (!paragraph) return
  const choices = colorChoices(t).map((choice) => choice.value === 'auto' ? { ...choice, value: '', label: t('fastDocView.paragraphGroup.noColor') } : choice)
  openMenu(event, [component(FastDocViewSwatchGrid, { choices, current: looks.value?.shading ?? '', onPick: (value: string) => paragraph.shade(value) })])
}
const BORDERS: { choice: BorderChoice; icon: object }[] = [
  { choice: 'bottom', icon: IconBorderBottom20Regular }, { choice: 'top', icon: IconBorderTop20Regular },
  { choice: 'left', icon: IconBorderLeft20Regular }, { choice: 'right', icon: IconBorderRight20Regular },
  { choice: 'none', icon: IconBorderNone20Regular }, { choice: 'all', icon: IconBorderAll20Regular },
  { choice: 'outside', icon: IconBorderOutside20Regular }, { choice: 'inside', icon: IconBorderInside20Regular },
]
const borderIcon = computed(() => BORDERS.find((entry) => entry.choice === paragraph?.lastBorder.value)?.icon ?? IconBorderBottom20Regular)
function openBorders(event: MouseEvent) {
  if (!paragraph) return
  openMenu(event, BORDERS.map(({ choice, icon }): ContextMenuItem => ({
    type: 'checkbox', label: t(`fastDocView.paragraphGroup.borders.${choice}`), checked: paragraph.borderLit(choice), icon: markRaw(icon),
    onChange: () => paragraph.border(choice),
  })))
}

const ALIGNMENTS: { visual: VisualAlignment; icon: object; key: 'doc.para.alignLeft' | 'doc.para.alignCenter' | 'doc.para.alignRight' | 'doc.para.justify' }[] = [
  { visual: 'right', icon: IconTextAlignRight20Regular, key: 'doc.para.alignRight' },
  { visual: 'center', icon: IconTextAlignCenter20Regular, key: 'doc.para.alignCenter' },
  { visual: 'left', icon: IconTextAlignLeft20Regular, key: 'doc.para.alignLeft' },
  { visual: 'justify', icon: IconTextAlignJustify20Regular, key: 'doc.para.justify' },
]
const alignment = computed(() => (looks.value && paragraph?.visualAlignment()) ?? null)
</script>

<template>
  <div v-if="paragraph" class="paragraph-group">
    <div class="paragraph-row">
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-bullets" :class="{ active: looks?.listKind === 'bullet' }" :aria-pressed="looks?.listKind === 'bullet'" :title="$t('fastDocView.paragraphGroup.bullets')" @click="paragraph.toggleBullets()"><IconTextBulletListRtl20Regular /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-bullets-menu" :title="$t('fastDocView.paragraphGroup.bulletLibrary')" aria-haspopup="menu" @click="openBullets"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-numbering" :class="{ active: looks?.listKind === 'number' }" :aria-pressed="looks?.listKind === 'number'" :title="$t('fastDocView.paragraphGroup.numbering')" @click="paragraph.toggleNumbering()"><IconTextNumberListRtl20Regular /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-numbering-menu" :title="$t('fastDocView.paragraphGroup.numberLibrary')" aria-haspopup="menu" @click="openNumbering"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-multilevel" :title="$t('fastDocView.paragraphGroup.multilevelList')" aria-haspopup="menu" @click="openMultilevel"><IconTextBulletListTree20Regular /></button>
      </div>
      <button class="ribbon-button" data-test="ribbon-outdent" :title="paragraph.withKeys($t('fastDocView.paragraphGroup.decreaseIndent'), 'doc.para.outdent')" @click="paragraph.indent(-1)"><IconTextIndentDecreaseRtl20Regular /></button>
      <button class="ribbon-button" data-test="ribbon-indent" :title="paragraph.withKeys($t('fastDocView.paragraphGroup.increaseIndent'), 'doc.para.indent')" @click="paragraph.indent(1)"><IconTextIndentIncreaseRtl20Regular /></button>
      <button class="ribbon-button" data-test="ribbon-sort" :title="$t('fastDocView.paragraphGroup.sort')" aria-haspopup="menu" @click="openSort"><IconTextSortAscending20Regular /></button>
      <button
        class="ribbon-button" data-test="ribbon-show-marks" :class="{ active: paragraph.showMarks.value }" :aria-pressed="paragraph.showMarks.value"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.showMarks'), 'doc.para.showMarks')" @click="paragraph.showMarks.value = !paragraph.showMarks.value"
      ><IconTextParagraph20Regular /></button>
    </div>
    <div class="paragraph-row">
      <button
        v-for="entry in ALIGNMENTS" :key="entry.visual" class="ribbon-button" :data-test="`ribbon-align-${entry.visual}`" :class="{ active: alignment === entry.visual }"
        :aria-pressed="alignment === entry.visual" :title="paragraph.withKeys($t(`fastDocView.paragraphGroup.align.${entry.visual}`), entry.key)" @click="paragraph.align(entry.visual)"
      ><component :is="entry.icon" /></button>
      <button
        class="ribbon-button" data-test="ribbon-rtl" :class="{ active: looks?.rightToLeft === true }" :aria-pressed="looks?.rightToLeft === true"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.rtl'), 'doc.para.rtl')" @click="paragraph.setDirection(true)"
      ><IconTextParagraphDirectionLeft20Regular /></button>
      <button
        class="ribbon-button" data-test="ribbon-ltr" :class="{ active: looks?.rightToLeft === false }" :aria-pressed="looks?.rightToLeft === false"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.ltr'), 'doc.para.ltr')" @click="paragraph.setDirection(false)"
      ><IconTextParagraphDirectionRight20Regular /></button>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-line-spacing" :title="$t('fastDocView.paragraphGroup.lineSpacing')" aria-haspopup="menu" @click="openSpacing"><IconTextLineSpacing20Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main color-main" data-test="ribbon-shading" :title="$t('fastDocView.paragraphGroup.shading')" @click="paragraph.shade(paragraph.lastShading.value)">
          <IconPaintBucket20Regular /><span class="color-bar" :style="{ background: `#${paragraph.lastShading.value}` }" />
        </button>
        <button class="ribbon-split-arrow" data-test="ribbon-shading-menu" :title="$t('fastDocView.paragraphGroup.shadingColors')" aria-haspopup="listbox" @click="openShading"><IconChevronDown12Regular /></button>
      </div>
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-borders" :title="$t(`fastDocView.paragraphGroup.borders.${paragraph.lastBorder.value}`)" @click="paragraph.border(paragraph.lastBorder.value)"><component :is="borderIcon" /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-borders-menu" :title="$t('fastDocView.paragraphGroup.bordersMenu')" aria-haspopup="menu" @click="openBorders"><IconChevronDown12Regular /></button>
      </div>
      <button class="ribbon-button launcher" data-test="ribbon-paragraph-dialog" :title="$t('fastDocView.paragraphGroup.dialog.title')" @click="paragraph.openDialog()"><IconArrowExpand20Regular /></button>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.paragraph-group { display: flex; flex-direction: column; gap: 1px; --ribbon-button-size: 26px; }
.paragraph-row { display: flex; align-items: center; gap: 2px; }
.color-main { flex-direction: column; gap: 1px; }
.color-main svg { width: 16px !important; height: 16px !important; }
.color-bar {
  width: 16px;
  height: 4px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
.launcher svg { width: 12px !important; height: 12px !important; }
</style>
