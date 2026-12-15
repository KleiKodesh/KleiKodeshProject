<script setup lang="ts">
/**
 * The notebook editor's ribbon, as Word's: a row of tabs (File, then Home), under it the open tab's controls in one
 * strip of two rows (Word's classic ribbon) or one (its single-line ribbon: the same controls in one row, the same less used ones
 * giving up their place first), with no captions (a line between groups): what does not fit goes behind a "more" button
 * (ribbonOverflow.ts). Groups are files in ./groups (fastDocViewRibbon.ts says how to add one). Presses keep the focus in the
 * text (only fields take it). File opens a menu (`fileItems`), as Word's File in a narrow window. The More tab ends with the
 * page's reading toolbar (`navigateHost`: the page teleports it there). Undo and Redo are at the strip's end (greyed in a notebook not made yet); the arrow after them opens Word's Ribbon
 * Layout menu: classic or single line, the ribbon always shown or its tabs only (both kept, settings). The side panel's
 * button is first in the tab strip.
 */
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { IconArrowRedo16Regular, IconArrowUndo16Regular, IconChevronDown12Regular, IconDismiss16Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import FastDocViewRibbonGroup from './FastDocViewRibbonGroup.vue'
import { provideRibbonContext, provideRibbonSingleRow, ribbonGroups, RIBBON_TABS, useRibbonMenu, useRibbonTab, type FastDocViewRibbonEditing, type FastDocViewRibbonNotes, type FastDocViewRibbonTable, type RibbonClipboard, type RibbonParagraph, type RibbonFormatting, type RibbonTabId } from './fastDocViewRibbon'
import type { FastDocViewStyles } from '../useFastDocViewStyles'
import { useFileEditing } from '../fastDocViewFileEditing'
import { useFileSaving } from '../fastDocViewFileSaving'
import { provideRibbonOverflow } from './ribbonOverflow'
import IconWord from './IconWord.vue'
import './ribbon.css'

const props = defineProps<{
  /** The side panel is open: its button, first in the tab strip, is lit. */ sideOpen?: boolean
  /** The page has its reading toolbar for the More tab (a notebook not made yet has none). */ navigate?: boolean
  /** File's menu, read when it opens; no File tab without it. */ fileItems?: () => ContextMenuItem[]
  formatting: RibbonFormatting; clipboard: RibbonClipboard | null; editing: FastDocViewRibbonEditing | null; notes?: FastDocViewRibbonNotes | null; paragraph?: RibbonParagraph | null; styles?: FastDocViewStyles | null; table?: FastDocViewRibbonTable | null
}>()
const emit = defineEmits<{ toggleSide: [button: HTMLElement] }>()
provideRibbonContext({ formatting: props.formatting, clipboard: props.clipboard, editing: props.editing, notes: props.notes ?? null, paragraph: props.paragraph ?? null, styles: props.styles ?? null, table: props.table ?? null })

const groups = ribbonGroups()
const tabs = computed(() => RIBBON_TABS.filter((tab) => (tab === 'more' && props.navigate) || groups.some((g) => g.tab === tab)))
const keptTab = useRibbonTab()
const activeTab = computed(() => tabs.value.includes(keptTab.value) ? keptTab.value : 'home')
const shown = computed(() => groups.filter((g) => g.tab === activeTab.value))

const { t } = useI18n()
/** A file of the user's own: its AutoSave switch, beside Undo. */
const fileSaving = useFileSaving()
/** Its button back to reading. */
const fileEditing = useFileEditing()
const { fastDocViewFormatBar: open, fastDocViewRibbonLayout: layout } = storeToRefs(useSettingsStore())
const singleRow = computed(() => layout.value === 'single')
provideRibbonSingleRow(singleRow)
function openTab(tab: RibbonTabId) {
  keptTab.value = tab
  open.value = true
}
const navigateHost = ref<HTMLElement | null>(null)
defineExpose({ navigateHost })

const row = ref<HTMLElement | null>(null)
provideRibbonOverflow(row, () => `${activeTab.value} ${layout.value} ${props.styles?.gallery.value.length ?? 0}`)

const { menuRef, menuItems, openMenu } = useRibbonMenu()
function openFile(event: MouseEvent) {
  if (props.fileItems) openMenu(event, props.fileItems())
}
/** Word's Ribbon Layout menu. */
function openLayout(event: MouseEvent) {
  openMenu(event, () => [
    { type: 'heading', label: t('fastDocView.ribbon.layout.title') },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.classic'), checked: !singleRow.value, onChange: () => { layout.value = 'classic' } },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.single'), checked: singleRow.value, onChange: () => { layout.value = 'single' } },
    { type: 'separator' },
    { type: 'heading', label: t('fastDocView.ribbon.layout.show') },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.always'), checked: open.value, onChange: () => { open.value = true } },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.tabsOnly'), checked: !open.value, onChange: () => { open.value = false } },
  ])
}

function keepFocusInText(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('input, select, textarea')) event.preventDefault()
}
</script>

<template>
  <div class="fdv-ribbon" :class="{ 'single-row': singleRow }" dir="rtl" data-test="ribbon" @mousedown="keepFocusInText">
    <div class="fdv-ribbon-tabs" role="tablist" :aria-label="$t('fastDocView.ribbon.title')">
      <button v-if="navigate" class="fdv-ribbon-side" :class="{ active: sideOpen }" :aria-pressed="!!sideOpen" :title="$t('fastDocView.toc')" data-test="ribbon-toc" @click="emit('toggleSide', $event.currentTarget as HTMLElement)"><IconWord class="dir-icon-ltr" name="sideBar" /></button>
      <button v-if="fileItems" class="fdv-ribbon-tab" aria-haspopup="menu" data-test="ribbon-tab-file" @click="openFile">{{ $t('fastDocView.ribbon.tabs.file') }}</button>
      <button
        v-for="tab in tabs"
        :key="tab"
        role="tab"
        class="fdv-ribbon-tab"
        :class="{ selected: tab === activeTab }"
        :aria-selected="tab === activeTab"
        :aria-controls="`fdv-ribbon-panel-${tab}`"
        :data-test="`ribbon-tab-${tab}`"
        @click="openTab(tab)"
      >{{ $t(`fastDocView.ribbon.tabs.${tab}`) }}</button>
      <label v-if="fileSaving" class="fdv-ribbon-autosave strip-end" :title="$t('fastDocView.saveFile.autoSaveHint')" @mousedown.prevent>
        {{ $t('fastDocView.saveFile.autoSave') }}
        <input type="checkbox" role="switch" class="switch" tabindex="-1" data-test="ribbon-autosave" :checked="fileSaving.autoSave.value" @change="fileSaving.setAutoSave(($event.target as HTMLInputElement).checked)" />
      </label>
      <button v-if="fileSaving && fileEditing" class="fdv-ribbon-tab fdv-ribbon-stop" data-test="edit-file-stop" @click="fileEditing.stop()"><IconDismiss16Regular />{{ $t('fastDocView.editFile.stop') }}</button>
      <button class="fdv-ribbon-fold" :class="{ 'strip-end': !fileSaving }" data-test="ribbon-undo" :title="$t('fastDocView.ribbon.undo')" :disabled="!editing || editing.canUndo.value === false" @click="editing?.undo()"><IconArrowUndo16Regular /></button>
      <button class="fdv-ribbon-fold" data-test="ribbon-redo" :title="$t('fastDocView.ribbon.redo')" :disabled="!editing || editing.canRedo.value === false" @click="editing?.redo()"><IconArrowRedo16Regular /></button>
      <button class="fdv-ribbon-fold" data-test="ribbon-fold" :title="$t('fastDocView.ribbon.layout.title')" aria-haspopup="menu" @click="openLayout">
        <IconChevronDown12Regular />
      </button>
    </div>
    <div v-if="open" ref="row" :id="`fdv-ribbon-panel-${activeTab}`" class="fdv-ribbon-groups" role="tabpanel" :aria-label="$t(`fastDocView.ribbon.tabs.${activeTab}`)">
      <FastDocViewRibbonGroup v-for="group in shown" :key="group.id" :label="$t(group.labelKey)" :class="{ 'two-rows': group.twoRows }" :data-test="`ribbon-group-${group.id}`">
        <component :is="group.component" />
      </FastDocViewRibbonGroup>
      <FastDocViewRibbonGroup v-if="navigate && activeTab === 'more'" class="navigate-group" :label="$t('fastDocView.ribbon.tabs.navigate')" data-test="ribbon-group-navigate">
        <div ref="navigateHost" class="navigate-host" />
      </FastDocViewRibbonGroup>
    </div>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.fdv-ribbon {
  position: relative;
  z-index: 2; /* an overflow panel lies over the document */
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  user-select: none;
}
.fdv-ribbon:has(.ribbon-overflow-panel) { z-index: 10000; } /* over the find bar, the paste options and the side panel too */
.fdv-ribbon-tabs {
  display: flex;
  gap: 2px;
  padding: 0 6px;
}
.fdv-ribbon-tab {
  height: 22px;
  padding: 0 9px;
  border-radius: 4px 4px 0 0;
  font-size: 12px;
  color: var(--text-primary);
}
.fdv-ribbon-tab:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.fdv-ribbon-tab.selected {
  box-shadow: inset 0 -2px 0 var(--accent-color);
}
/* the side panel's button, at the strip's right edge before the tabs */
.fdv-ribbon-side { display: flex; align-items: center; justify-content: center; width: 26px; height: 22px; padding: 0; border-radius: 4px; color: var(--text-primary); }
.fdv-ribbon-side:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.fdv-ribbon-side.active { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.fdv-ribbon-fold { display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border-radius: 4px; color: var(--text-primary); }
.fdv-ribbon-stop { display: flex; align-items: center; gap: 4px; border-radius: 4px; white-space: nowrap; }
.fdv-ribbon-autosave { display: flex; align-items: center; gap: 6px; padding: 0 6px; font-size: 12px; white-space: nowrap; color: var(--text-primary); cursor: pointer; }
.strip-end { margin-inline-start: auto; }
/* a press goes to the strip, which keeps the focus in the text (a disabled button's press would take it) */
.fdv-ribbon-fold:disabled { opacity: 0.4; pointer-events: none; }
.fdv-ribbon-fold:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.two-rows { display: grid; grid-auto-flow: column; grid-template-rows: repeat(2, 26px); row-gap: 4px; justify-items: start; }
.single-row .two-rows { grid-template-rows: 26px; }
.single-row .fdv-ribbon-groups { height: 30px; padding: 1px 6px; }
.two-rows + .two-rows, .two-rows + .navigate-group { margin-inline-start: 4px; padding-inline-start: 5px; border-inline-start: 1px solid var(--border-color); }
.navigate-group { flex: 0 1 auto; min-width: 0; } /* as wide as the toolbar asks (its whole length), less when the window is narrow */
.navigate-host { display: flex; flex: 0 1 auto; min-width: 0; }
.fdv-ribbon-groups {
  display: flex;
  align-items: center;
  gap: 1px;
  height: 60px; /* two rows of 26px buttons, their gap and this padding (Font, Paragraph): every tab as high */
  padding: 2px 6px;
}
</style>
