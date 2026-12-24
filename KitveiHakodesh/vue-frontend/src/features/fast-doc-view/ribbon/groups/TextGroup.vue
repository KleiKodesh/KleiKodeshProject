<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'text', tab: 'home', order: 20, labelKey: 'fastDocView.textGroup.title' }
</script>

<script setup lang="ts">
/**
 * Home: Word's groups in one strip that folds as one, a line between them. Font: name, size, grow / shrink, change case; bold,
 * italic, underline (+ its styles), sub / superscript, strikethrough, highlight, colour. Paragraph: the list button (bullets,
 * numbering with Hebrew among its library, multilevel), indents, direction; alignment (visual, as Word's buttons), line spacing.
 * Then the styles, Insert Footnote / Endnote, the least used buttons (RibbonMoreButtons), clear formatting and the painter.
 * What does not fit goes behind the "more" button (`overflowSections`). Over that button, always shown: the launcher of the
 * Font, Paragraph and Notes dialog (Ctrl+D).
 *
 * The state and the actions are useFastDocViewFormatting's and useFastDocViewParagraph's (one edit, one undo step each).
 * Fields take the focus, so the selection is taken when they are pressed; every other press keeps it in the text.
 */
import { computed, markRaw, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createReusableTemplate } from '@vueuse/core'
import {
  IconChevronDown12Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { detectAvailableFonts } from '@/webview-host/fontsApi'
import { logged } from '@/utils/errorLog'
import type { FastDocViewCaseChange, FastDocViewHighlight } from '@/webview-host/notebooksApi'
import FastDocViewSwatchGrid from '../../FastDocViewSwatchGrid.vue'
import { FONT_SIZES, HIGHLIGHT_CSS, UNDERLINE_STYLES, colorChoices, highlightChoices } from '../../fastDocViewFontChoices'
import { BULLET_LIBRARY, LINE_SPACINGS, MULTILEVEL_LIBRARY, NUMBER_LIBRARY, type VisualAlignment } from '../../useFastDocViewParagraph'
import ListLibraryMenu, { type ListLibrary } from '../ListLibraryMenu.vue'
import RibbonStyleGallery from '../RibbonStyleGallery.vue'
import RibbonEndnoteButton from '../RibbonEndnoteButton.vue'
import RibbonPainterButton from '../RibbonPainterButton.vue'
import RibbonMoreButtons from '../RibbonMoreButtons.vue'
import { useRibbonContext, useRibbonMenu, type RibbonParagraph } from '../fastDocViewRibbon'
import IconWord, { type WordIconName } from '../IconWord.vue'
import { wordIcon } from '../wordIcon'
import RibbonOverflow from '../RibbonOverflow.vue'

const { t } = useI18n()
const hostWindow = useHostWindow()
const { formatting, paragraph, notes } = useRibbonContext()
const shortcuts = useShortcutsStore()
const footnoteTitle = computed(() => {
  const keys = shortcuts.textFor('doc.insertFootnote')
  return t('fastDocView.footnotesGroup.insertFootnote') + (keys ? ` (${keys})` : '')
})
const f = formatting
/** While there is room: grow / shrink beside the size, sub / superscript under it. */
const [DefineSizeButtons, SizeButtons] = createReusableTemplate()
const [DefineScriptButtons, ScriptButtons] = createReusableTemplate()
const [DefineColorButtons, ColorButtons] = createReusableTemplate()
const [DefineCaseButton, CaseButton] = createReusableTemplate()
const [DefineDirectionButtons, DirectionButtons] = createReusableTemplate()
/** Paragraph's two rows: a group of their own, or, once Font's less used buttons left their places, the ends of Font's rows (one group). */
type InPlace = (id: string) => boolean
const [DefineParagraphTop, ParagraphTop] = createReusableTemplate<{ withDirection: boolean; inPlace: InPlace }>({ inheritAttrs: false })
const [DefineParagraphBottom, ParagraphBottom] = createReusableTemplate<{ inPlace: InPlace }>({ inheritAttrs: false })
const [DefineListButton, ListButton] = createReusableTemplate()
const [DefineIndentButtons, IndentButtons] = createReusableTemplate()
const [DefineAlignButtons, AlignButtons] = createReusableTemplate()
const [DefineSpacingButton, SpacingButton] = createReusableTemplate()
/** What gives up its place in a narrow window (`more` before the style tiles, the rest after the first two: RibbonStyleGallery; Paragraph last of all, a part at a time: as one block it left its whole width empty when it just missed fitting). */
const overflowSections = [{ id: 'size', order: 18, own: true }, { id: 'font', order: 21, own: true }, ...(paragraph ? [{ id: 'lists', order: 108, own: true }, { id: 'indents', order: 107, own: true }, { id: 'align', order: 110, own: true }, { id: 'spacing', order: 106, own: true }, { id: 'direction', order: 20, own: true }] : []), ...(notes ? [{ id: 'notes', order: 19 }] : []), { id: 'more', order: 5 }, { id: 'format', order: 17 }]
const { menuRef, menuItems, openMenu, hide } = useRibbonMenu()

// ── Fields: font name and size (typed, Enter applies; the selection taken when the field was pressed) ──
type Target = ReturnType<typeof f.captureTarget>
let fieldTarget: Target = null
const nameText = ref('')
const nameInput = ref<HTMLInputElement | null>(null)
const sizeText = ref('')
const sizeInput = ref<HTMLInputElement | null>(null)
const shownSize = () => f.runLooks.value.sizePt == null ? '' : String(f.runLooks.value.sizePt)
watch(() => f.runLooks.value.fontName, (name) => { if (hostWindow.document.activeElement !== nameInput.value) nameText.value = name ?? '' }, { immediate: true })
watch(() => f.runLooks.value.sizePt, () => { if (hostWindow.document.activeElement !== sizeInput.value) sizeText.value = shownSize() }, { immediate: true })
/** The selection a field acts on, taken before the field has the focus, and its look as it is now (the one shown comes a moment after the caret). */
function takeTarget() {
  fieldTarget = f.captureTarget()
  const { activeElement } = hostWindow.document
  if (activeElement === nameInput.value || activeElement === sizeInput.value) return      // what is typed there stays
  nameText.value = f.runLooksNow().fontName ?? ''
  sizeText.value = shownSize()
}
function applyName(name = nameText.value.trim()) {
  if (!name) return
  nameText.value = name
  f.applyFontName(name, fieldTarget ?? f.captureTarget())
  fieldTarget = null
}
function applySize(points = Number(sizeText.value.trim())) {
  if (!Number.isFinite(points) || points < 1 || points > 1638) return
  sizeText.value = String(Math.round(points * 2) / 2)
  f.applyFontSize(points, fieldTarget ?? f.captureTarget())
  fieldTarget = null
}

const fonts = ref<string[]>([])
async function openFonts(event: MouseEvent) {
  const pressed = event.currentTarget as HTMLElement
  if (!fieldTarget) takeTarget()
  if (!fonts.value.length) fonts.value = await detectAvailableFonts().catch((error) => { logged('TextGroup: fonts')(error); return [] })
  openMenu(pressed, fonts.value.map((name): ContextMenuItem => ({
    type: 'checkbox', label: name, checked: name === nameText.value, onChange: () => { hide(); applyName(name) },
  })))
}
function openSizes(event: MouseEvent) {
  if (!fieldTarget) takeTarget()
  openMenu(event, FONT_SIZES.map((points): ContextMenuItem => ({
    type: 'checkbox', label: String(points), checked: sizeText.value === String(points), onChange: () => { hide(); applySize(points) },
  })))
}

// ── Menus ──
function openUnderlines(event: MouseEvent) {
  openMenu(event, UNDERLINE_STYLES.map((style): ContextMenuItem => ({
    label: t(`fastDocView.font.underlineStyles.${style}`), icon: wordIcon(style === 'double' ? 'doubleUnderline' : 'underline'),
    action: () => { hide(); f.applyUnderlineStyle(style) },
  })))
}
const component = (comp: object, props: Record<string, unknown>): ContextMenuItem => ({ type: 'component', component: markRaw(comp), props })
const currentColor = computed(() => f.runLooks.value.color)
const currentHighlight = computed(() => {
  const hex = f.runLooks.value.highlight
  if (!hex) return 'none'
  return Object.entries(HIGHLIGHT_CSS).find(([, css]) => css.slice(1).toUpperCase() === hex)?.[0] ?? null
})
function openColors(event: MouseEvent) {
  f.runLooksNow()
  openMenu(event, [component(FastDocViewSwatchGrid, { choices: colorChoices(t), current: currentColor.value, onPick: f.applyColor })])
}
function openHighlights(event: MouseEvent) {
  f.runLooksNow()
  openMenu(event, [component(FastDocViewSwatchGrid, { choices: highlightChoices(t), current: currentHighlight.value, onPick: (value: string) => f.applyHighlight(value as FastDocViewHighlight) })])
}
const lastHighlightCss = computed(() => HIGHLIGHT_CSS[f.lastHighlight.value] ?? '#FFFF00')

const CASES: [FastDocViewCaseChange, WordIconName][] = [['sentence', 'sentenceCase'], ['lower', 'lowerCase'], ['upper', 'upperCase'], ['title', 'titleCase'], ['toggle', 'toggleCase']]
function openCases(event: MouseEvent) {
  openMenu(event, CASES.map(([mode, icon]): ContextMenuItem => ({ label: t(`fastDocView.font.case.${mode}`), icon: wordIcon(icon), action: () => formatting.changeCase(mode) })))
}

// ── Paragraph ──
const looks = computed(() => paragraph?.looks.value ?? null)

/** One button for both kinds of list: it shows and toggles the paragraph's kind, else the one used last. */
const lastListKind = ref<'bullet' | 'number'>('bullet')
watch(() => looks.value?.listKind, (kind) => { if (kind === 'bullet' || kind === 'number') lastListKind.value = kind })
function openLists(event: MouseEvent) {
  if (!paragraph) return
  void paragraph.readNow()      // the menu follows
  openMenu(event, () => [component(ListLibraryMenu, { libraries: listLibraries(paragraph) })])
}
function listLibraries(paragraph: RibbonParagraph): ListLibrary[] {
  const look = looks.value
  return [
    {
      title: t('fastDocView.paragraphGroup.bulletLibrary'), testId: 'ribbon-bullet-library',
      choices: [
        { key: 'none', sample: null, label: t('fastDocView.paragraphGroup.none') },
        ...BULLET_LIBRARY.map((bullet) => ({ key: bullet, sample: [bullet, bullet, bullet], label: bullet })),
      ],
      current: look?.listKind === 'bullet' ? look.listText : look?.listKind ? null : 'none',
      onPick: (key) => {
        if (key === 'none') return paragraph.applyBullet(null)
        lastListKind.value = 'bullet'
        paragraph.applyBullet(key)
      },
    },
    {
      title: t('fastDocView.paragraphGroup.numberLibrary'), testId: 'ribbon-number-library',
      choices: NUMBER_LIBRARY.map((choice) => ({ key: `${choice.format}:${choice.text}`, sample: choice.sample, label: t(`fastDocView.paragraphGroup.numberFormats.${choice.format}`) + ` (${choice.sample[0]})` })),
      current: look?.listKind === 'number' ? `${look.listFormat}:${look.listText}` : null,
      onPick: (key) => {
        lastListKind.value = 'number'
        const colon = key.indexOf(':')
        paragraph.applyNumbering({ format: key.slice(0, colon), text: key.slice(colon + 1) })
      },
    },
    {
      title: t('fastDocView.paragraphGroup.multilevelList'), testId: 'ribbon-multilevel-library',
      choices: MULTILEVEL_LIBRARY.map((choice) => ({ key: choice.scheme, sample: choice.sample, label: t(`fastDocView.paragraphGroup.multilevel.${choice.scheme}`) })),
      current: null,
      onPick: (key) => paragraph.applyMultilevel(key),
    },
  ]
}
function openSpacing(event: MouseEvent) {
  if (!paragraph) return
  void paragraph.readNow()      // the menu follows
  openMenu(event, () => spacingItems(paragraph))
}
function spacingItems(paragraph: RibbonParagraph): ContextMenuItem[] {
  const look = looks.value
  const spaceItem = (side: 'before' | 'after', space: number, add: string, remove: string): ContextMenuItem =>
    ({ label: t(`fastDocView.paragraphGroup.${space > 0 ? remove : add}`), action: () => paragraph.setSpace(side, space <= 0) })
  const current = look?.lineRule === 'auto' ? look.line / 240 : null
  return [
    ...LINE_SPACINGS.map((multiple): ContextMenuItem => ({
      type: 'checkbox', label: multiple.toFixed(multiple === 1.15 ? 2 : 1), checked: current !== null && Math.abs(current - multiple) < 0.01,
      onChange: () => paragraph.lineSpacing(multiple),
    })),
    { type: 'separator' },
    { label: t('fastDocView.paragraphGroup.lineOptions'), action: () => { void paragraph.openDialog() } },
    { type: 'separator' },
    spaceItem('before', look?.spaceBefore ?? 0, 'addSpaceBefore', 'removeSpaceBefore'),
    spaceItem('after', look?.spaceAfter ?? 0, 'addSpaceAfter', 'removeSpaceAfter'),
  ]
}

const ALIGNMENTS: { visual: VisualAlignment; icon: WordIconName; key: 'doc.para.alignLeft' | 'doc.para.alignCenter' | 'doc.para.alignRight' | 'doc.para.justify' }[] = [
  { visual: 'right', icon: 'alignRight', key: 'doc.para.alignRight' },
  { visual: 'center', icon: 'alignCenter', key: 'doc.para.alignCenter' },
  { visual: 'left', icon: 'alignLeft', key: 'doc.para.alignLeft' },
  { visual: 'justify', icon: 'justify', key: 'doc.para.justify' },
]
const alignment = computed(() => (looks.value && paragraph?.visualAlignment()) ?? null)
</script>

<template>
  <DefineSizeButtons>
    <button class="ribbon-button" data-test="ribbon-grow-font" :title="formatting.withKeys($t('fastDocView.font.grow'), 'doc.format.growFont')" @click="formatting.growFont(1)"><IconWord name="growFont" /></button>
    <button class="ribbon-button" data-test="ribbon-shrink-font" :title="formatting.withKeys($t('fastDocView.font.shrink'), 'doc.format.shrinkFont')" @click="formatting.growFont(-1)"><IconWord name="shrinkFont" /></button>
  </DefineSizeButtons>
  <DefineScriptButtons>
    <button
      class="ribbon-button" data-test="ribbon-subscript" :class="{ active: formatting.runLooks.value.subscript }" :aria-pressed="formatting.runLooks.value.subscript"
      :title="formatting.withKeys($t('fastDocView.font.subscript'), 'doc.format.subscript')" @click="formatting.toggleVertAlign('subscript')"
    ><IconWord name="subscript" /></button>
    <button
      class="ribbon-button" data-test="ribbon-superscript" :class="{ active: formatting.runLooks.value.superscript }" :aria-pressed="formatting.runLooks.value.superscript"
      :title="formatting.withKeys($t('fastDocView.font.superscript'), 'doc.format.superscript')" @click="formatting.toggleVertAlign('superscript')"
    ><IconWord name="superscript" /></button>
  </DefineScriptButtons>
  <DefineColorButtons>
    <button
      class="ribbon-button" data-test="ribbon-strike" :class="{ active: formatting.runLooks.value.strike }" :aria-pressed="formatting.runLooks.value.strike"
      :title="$t('fastDocView.font.strike')" @click="formatting.toggleStrike()"
    ><IconWord name="strike" /></button>
    <div class="ribbon-split">
      <button class="ribbon-split-main color-main" data-test="ribbon-highlight" :title="$t('fastDocView.formatBar.highlight')" @click="formatting.applyHighlight(formatting.lastHighlight.value)">
        <IconWord name="highlight" /><span class="color-bar" :style="{ background: lastHighlightCss }" />
      </button>
      <button class="ribbon-split-arrow" data-test="ribbon-highlight-menu" :title="$t('fastDocView.formatBar.moreHighlights')" aria-haspopup="listbox" @click="openHighlights"><IconChevronDown12Regular /></button>
    </div>
    <div class="ribbon-split">
      <button class="ribbon-split-main color-main" data-test="ribbon-font-color" :title="$t('fastDocView.formatBar.textColor')" @click="formatting.applyColor(formatting.lastColor.value)">
        <IconWord name="fontColor" /><span class="color-bar" :style="{ background: `#${formatting.lastColor.value}` }" />
      </button>
      <button class="ribbon-split-arrow" data-test="ribbon-font-color-menu" :title="$t('fastDocView.formatBar.moreColors')" aria-haspopup="listbox" @click="openColors"><IconChevronDown12Regular /></button>
    </div>
  </DefineColorButtons>
  <DefineCaseButton>
    <button class="ribbon-button" data-test="ribbon-change-case" :title="formatting.withKeys($t('fastDocView.font.changeCase'), 'doc.format.changeCase')" aria-haspopup="menu" @click="openCases"><IconWord name="changeCase" /></button>
  </DefineCaseButton>
  <DefineDirectionButtons>
    <template v-if="paragraph">
      <button
        class="ribbon-button" data-test="ribbon-rtl" :class="{ active: looks?.rightToLeft === true }" :aria-pressed="looks?.rightToLeft === true"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.rtl'), 'doc.para.rtl')" @click="paragraph.setDirection(true)"
      ><IconWord name="rightToLeft" /></button>
      <button
        class="ribbon-button" data-test="ribbon-ltr" :class="{ active: looks?.rightToLeft === false }" :aria-pressed="looks?.rightToLeft === false"
        :title="paragraph.withKeys($t('fastDocView.paragraphGroup.ltr'), 'doc.para.ltr')" @click="paragraph.setDirection(false)"
      ><IconWord name="leftToRight" /></button>
    </template>
  </DefineDirectionButtons>
  <DefineListButton>
    <template v-if="paragraph">
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-list" :class="{ active: !!looks?.listKind }" :aria-pressed="!!looks?.listKind" :title="$t(lastListKind === 'number' ? 'fastDocView.paragraphGroup.numbering' : 'fastDocView.paragraphGroup.bullets')" @click="paragraph?.toggleList(lastListKind)"><IconWord :name="lastListKind === 'number' ? 'numbering' : 'bullets'" /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-list-menu" :title="$t('fastDocView.paragraphGroup.lists')" aria-haspopup="menu" @click="openLists"><IconChevronDown12Regular /></button>
      </div>
    </template>
  </DefineListButton>
  <DefineIndentButtons>
    <template v-if="paragraph">
      <button class="ribbon-button" data-test="ribbon-outdent" :title="paragraph.withKeys($t('fastDocView.paragraphGroup.decreaseIndent'), 'doc.para.outdent')" @click="paragraph.indent(-1)"><IconWord name="outdent" /></button>
      <button class="ribbon-button" data-test="ribbon-indent" :title="paragraph.withKeys($t('fastDocView.paragraphGroup.increaseIndent'), 'doc.para.indent')" @click="paragraph.indent(1)"><IconWord name="indent" /></button>
    </template>
  </DefineIndentButtons>
  <DefineAlignButtons>
    <template v-if="paragraph">
      <button
        v-for="entry in ALIGNMENTS" :key="entry.visual" class="ribbon-button" :data-test="`ribbon-align-${entry.visual}`" :class="{ active: alignment === entry.visual }"
        :aria-pressed="alignment === entry.visual" :title="paragraph.withKeys($t(`fastDocView.paragraphGroup.align.${entry.visual}`), entry.key)" @click="paragraph.align(entry.visual)"
      ><IconWord :name="entry.icon" /></button>
    </template>
  </DefineAlignButtons>
  <DefineSpacingButton>
    <template v-if="paragraph">
      <div class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-line-spacing" :title="$t('fastDocView.paragraphGroup.lineSpacing')" aria-haspopup="menu" @click="openSpacing"><IconWord name="lineSpacing" /></button>
      </div>
    </template>
  </DefineSpacingButton>
  <DefineParagraphTop v-slot="{ withDirection, inPlace }">
    <div v-if="paragraph" class="text-row">
      <ListButton v-if="inPlace('lists')" />
      <IndentButtons v-if="inPlace('indents')" />
      <template v-if="withDirection"><span class="group-line" /><DirectionButtons /></template>
    </div>
  </DefineParagraphTop>
  <DefineParagraphBottom v-slot="{ inPlace }">
    <div v-if="paragraph" class="text-row">
      <AlignButtons v-if="inPlace('align')" />
      <template v-if="inPlace('spacing')"><span class="group-line" /><SpacingButton /></template>
    </div>
  </DefineParagraphBottom>
  <div class="text-group">
    <RibbonOverflow group="text" :sections="overflowSections">
      <template #start="{ inPlace }">
        <div class="text-rows main-rows">
          <div class="text-row">
            <div class="ribbon-field font-name-field" :title="$t('fastDocView.font.name')">
              <input
                ref="nameInput" v-model="nameText" class="field-input name-input" data-test="ribbon-font-name" :aria-label="$t('fastDocView.font.name')"
                @mousedown="takeTarget" @keydown.enter.prevent="applyName()" @focus="($event.target as HTMLInputElement).select()"
                @blur="nameText = formatting.runLooks.value.fontName ?? ''"
              />
              <button class="ribbon-split-arrow field-arrow" data-test="ribbon-font-name-menu" :title="$t('fastDocView.font.name')" aria-haspopup="menu" @mousedown="takeTarget" @click="openFonts"><IconChevronDown12Regular /></button>
            </div>
            <div class="ribbon-field size-field" :title="$t('fastDocView.formatBar.fontSize')">
              <input
                ref="sizeInput" v-model="sizeText" class="field-input size-input" inputmode="decimal" data-test="ribbon-font-size"
                :placeholder="$t('fastDocView.formatBar.sizePlaceholder')" :aria-label="$t('fastDocView.formatBar.fontSize')"
                @mousedown="takeTarget" @keydown.enter.prevent="applySize()" @focus="($event.target as HTMLInputElement).select()"
                @blur="sizeText = shownSize()"
              />
              <button class="ribbon-split-arrow field-arrow" data-test="ribbon-font-size-menu" :title="$t('fastDocView.formatBar.fontSize')" aria-haspopup="menu" @mousedown="takeTarget" @click="openSizes"><IconChevronDown12Regular /></button>
            </div>
            <SizeButtons v-if="inPlace('size')" />
            <CaseButton v-if="inPlace('font')" />
            <ParagraphTop v-else-if="inPlace('lists')" :with-direction="false" :in-place="inPlace" />
          </div>
          <div class="text-row">
            <div class="text-row">
              <button
                class="ribbon-button" data-test="ribbon-bold" :class="{ active: formatting.looks.value.bold }" :aria-pressed="formatting.looks.value.bold"
                :title="formatting.withKeys($t('fastDocView.formatBar.bold'), 'doc.format.bold')" @click="formatting.toggle('bold')"
              ><IconWord name="bold" /></button>
              <button
                class="ribbon-button" data-test="ribbon-italic" :class="{ active: formatting.looks.value.italic }" :aria-pressed="formatting.looks.value.italic"
                :title="formatting.withKeys($t('fastDocView.formatBar.italic'), 'doc.format.italic')" @click="formatting.toggle('italic')"
              ><IconWord name="italic" /></button>
              <div class="ribbon-split">
                <button
                  class="ribbon-split-main" data-test="ribbon-underline" :class="{ active: formatting.looks.value.underline }" :aria-pressed="formatting.looks.value.underline"
                  :title="formatting.withKeys($t('fastDocView.formatBar.underline'), 'doc.format.underline')" @click="formatting.toggle('underline')"
                ><IconWord name="underline" /></button>
                <button class="ribbon-split-arrow" data-test="ribbon-underline-menu" :title="$t('fastDocView.font.underlineMenu')" aria-haspopup="menu" @click="openUnderlines"><IconChevronDown12Regular /></button>
              </div>
            </div>
            <template v-if="inPlace('size')"><span class="group-line" /><ScriptButtons /></template>
            <template v-if="inPlace('font')"><span class="group-line" /><ColorButtons /></template>
            <ParagraphBottom v-else-if="inPlace('align')" :in-place="inPlace" />
          </div>
        </div>
        <div v-if="paragraph && inPlace('font')" class="text-rows main-rows next-group"><ParagraphTop :with-direction="inPlace('direction')" :in-place="inPlace" /><ParagraphBottom :in-place="inPlace" /></div>
      </template>
      <template #middle><RibbonStyleGallery /></template>
      <template #font><div class="text-rows"><div class="text-row"><ColorButtons /></div><div class="text-row"><CaseButton /></div></div></template>
      <template #lists><ListButton /></template>
      <template #indents><IndentButtons /></template>
      <template #align><AlignButtons /></template>
      <template #spacing><SpacingButton /></template>
      <template #direction><div class="text-rows"><DirectionButtons /></div></template>
      <template #size><div class="text-rows"><div class="text-row"><SizeButtons /></div><div class="text-row"><ScriptButtons /></div></div></template>
      <template #notes><div v-if="notes" class="text-rows">
          <button class="ribbon-button" data-test="ribbon-insert-footnote" :title="footnoteTitle" @click="notes.insert('footnote')"><IconWord name="footnote" /></button>
          <RibbonEndnoteButton :notes="notes" />
      </div></template>
      <template #format><div class="text-rows">
          <button class="ribbon-button" data-test="ribbon-clear-formatting" :title="$t('fastDocView.formatBar.clearAll')" @click="formatting.clearFormatting(true)"><IconWord name="clearFormatting" /></button>
          <RibbonPainterButton />
      </div></template>
      <template #more><RibbonMoreButtons @menu="openMenu" /></template>
      <template #above>
        <button class="ribbon-button" data-test="ribbon-text-dialog" :title="formatting.withKeys($t('fastDocView.textGroup.title'), 'doc.format.fontDialog')" @click="formatting.openFontDialog()"><IconWord name="dialog" /></button>
      </template>
    </RibbonOverflow>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.text-group { display: flex; align-items: center; gap: 1px; }
.text-rows { display: flex; flex-direction: column; gap: 4px; }
/* Paragraph after Font, a line between them */
.next-group { margin-inline-start: 4px; padding-inline-start: 4px; border-inline-start: 1px solid var(--border-color); }
/* the main rows reach the same two edges */
.main-rows .text-row { justify-content: space-between; }
.text-row { display: flex; align-items: center; gap: 1px; }
.field-input {
  height: 100%;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--text-primary);
  font-size: 12px;
  outline: none;
}
.name-input { width: 100px; }
.size-input { width: 30px; text-align: center; }
.ribbon-field:focus-within { border-color: var(--accent-color); }
.ribbon-field .field-arrow { height: 100%; border-inline-start: 1px solid var(--border-color); }
.color-main { flex-direction: column; gap: 1px; }
.color-main svg { height: 14px !important; }
.color-bar {
  width: 14px;
  height: 4px;
  border-radius: 1px;
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--text-primary) 20%, transparent);
}
</style>
