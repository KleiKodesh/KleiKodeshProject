<script setup lang="ts">
/**
 * The notebook editor's ribbon, as Word's: a row of tabs (File, then Home), under it the open tab's controls in one
 * strip of two rows (Word's classic ribbon) or one (its single-line ribbon: the same controls in one row, the same less used ones
 * giving up their place first), with no captions (a line between groups): what does not fit goes behind a "more" button
 * (ribbonOverflow.ts). Groups are files in ./groups (fastDocViewRibbon.ts says how to add one). Presses keep the focus in the
 * text (only fields take it). File opens a menu (`fileItems`), as Word's File in a narrow window. The View tab ends with the
 * page's reading toolbar (`navigateHost`: the page teleports it there). Zoom, read aloud, search, Undo and Redo are at the strip's end (greyed in a notebook not made yet); the arrow after them opens Word's Ribbon
 * Layout menu: classic or single line, the ribbon always shown or its tabs only (both kept, settings). The side panel's
 * button is first in the tab strip.
 */
import { computed, markRaw, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { IconArrowRedo16Regular, IconArrowUndo16Regular, IconChevronDown12Regular, IconDismiss16Regular } from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { keysToCollapse } from '@/composables/useToolbarOverflow'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { usePressRepeat } from '@/composables/usePressRepeat'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import FastDocViewRibbonGroup from './FastDocViewRibbonGroup.vue'
import { provideRibbonContext, provideRibbonSingleRow, ribbonGroups, RIBBON_TABS, useRibbonMenu, useRibbonTab, type FastDocViewRibbonEditing, type FastDocViewRibbonHeaders, type FastDocViewRibbonLayout, type FastDocViewRibbonNotes, type FastDocViewRibbonTable, type RibbonClipboard, type RibbonParagraph, type RibbonFormatting, type RibbonTabId } from './fastDocViewRibbon'
import type { FastDocViewStyles } from '../useFastDocViewStyles'
import { useFileEditing } from '../fastDocViewFileEditing'
import { useFileSaving } from '../fastDocViewFileSaving'
import { provideRibbonOverflow } from './ribbonOverflow'
import { NO_EDIT_HISTORY, type FastDocViewEditHistory } from '@/webview-host/notebooksApi'
import EditHistoryList from './EditHistoryList.vue'
import { stepLabel } from './editHistoryLabel'
import IconWord from './IconWord.vue'
import { wordIcon } from './wordIcon'
import './ribbon.css'

const props = defineProps<{
  /** The side panel is open: its button, first in the tab strip, is lit. */ sideOpen?: boolean
  /** The find bar is open: its button, before Undo, is lit. */ searchOpen?: boolean
  /** The zoom of the text and of the notes pane, and the lowest one: the zoom buttons, before read aloud (nothing to zoom: greyed). */ zoom?: { text: number; notes: number; min: number }
  /** The read-aloud panel is open: its button, before search, is lit. */ readAloudOpen?: boolean
  /** The page has its reading toolbar for the View tab (a notebook not made yet has none). */ navigate?: boolean
  /** Over a notebook not made yet: what needs the page is drawn greyed, so nothing moves when the page comes up. */ preparing?: boolean
  /** File's menu, read when it opens; no File tab without it. */ fileItems?: () => ContextMenuItem[]
  formatting: RibbonFormatting; clipboard: RibbonClipboard | null; editing: FastDocViewRibbonEditing | null; notes?: FastDocViewRibbonNotes | null; paragraph?: RibbonParagraph | null; styles?: FastDocViewStyles | null; table?: FastDocViewRibbonTable | null; layout?: FastDocViewRibbonLayout | null; headers?: FastDocViewRibbonHeaders | null
}>()
const emit = defineEmits<{ toggleSide: [button: HTMLElement]; toggleSearch: []; toggleReadAloud: []; zoomIn: []; zoomOut: [] }>()
provideRibbonContext({ formatting: props.formatting, clipboard: props.clipboard, editing: props.editing, notes: props.notes ?? null, paragraph: props.paragraph ?? null, styles: props.styles ?? null, table: props.table ?? null, layout: props.layout ?? null, headers: props.headers ?? null })

const groups = ribbonGroups()
const editedHeader = computed(() => props.headers?.typed?.edited.value ?? null)
const tabs = computed(() => RIBBON_TABS.filter((tab) => tab === 'headerFooter' ? !!editedHeader.value : (tab === 'view' && (props.navigate || props.preparing)) || groups.some((g) => g.tab === tab)))
const keptTab = useRibbonTab()
// a header or footer entered opens its tab, as Word does; left, the tab open before is back
let tabBefore: RibbonTabId | null = null
watch(() => !!editedHeader.value, (isTyped) => {
  if (isTyped) { if (keptTab.value !== 'headerFooter') tabBefore = keptTab.value; keptTab.value = 'headerFooter' }
  else if (keptTab.value === 'headerFooter') keptTab.value = tabBefore ?? 'home'
}, { immediate: true })
const activeTab = computed(() => tabs.value.includes(keptTab.value) && !(props.preparing && keptTab.value === 'view') ? keptTab.value : 'home')
const shown = computed(() => groups.filter((g) => g.tab === activeTab.value))

const { t } = useI18n()
const shortcuts = useShortcutsStore()
const canReadAloud = computed(() => !!props.navigate && 'speechSynthesis' in window)
const canUndo = computed(() => !!props.editing && props.editing.canUndo.value !== false)
const canRedo = computed(() => !!props.editing && props.editing.canRedo.value !== false)
// Undo and Redo are split buttons, as Word's: the arrow lists the steps, a pick goes back (or on) to it at once.
const history = shallowRef<FastDocViewEditHistory>(NO_EDIT_HISTORY)
async function readHistory() {
  history.value = NO_EDIT_HISTORY
  history.value = await props.editing?.history() ?? NO_EDIT_HISTORY
}
const historyFailed = (error: unknown) => console.error('[FastDocView] reading the undo list failed', error)
const historyButtons = computed(() => [
  { id: 'undo' as const, icon: IconArrowUndo16Regular, disabled: !canUndo.value, run: (steps?: number) => props.editing?.undo(steps) },
  { id: 'redo' as const, icon: IconArrowRedo16Regular, disabled: !canRedo.value, run: (steps?: number) => props.editing?.redo(steps) },
])
// the list is of the steps as they were at its opening: typing on closes it (another press would count from a newer step)
useEventListener(useHostWindow(), 'beforeinput', () => hideMenu(), { capture: true })
async function openHistory(event: MouseEvent, side: (typeof historyButtons.value)[number]) {
  const arrow = event.currentTarget as HTMLElement
  try { await readHistory() } catch (error) { historyFailed(error); return }
  openMenu(arrow, [{ type: 'component', component: markRaw(EditHistoryList), props: { side: side.id, steps: history.value[side.id], onPick: (steps: number) => side.run(steps) } }])
}
const zoomRepeat = usePressRepeat()
const zoomButtons = computed(() => {
  const { text, notes, min } = props.zoom ?? { text: 100, notes: 100, min: 100 }
  const shown = { text: Math.round(text), notes: Math.round(notes) }
  return [
    { icon: 'zoomOut' as const, test: 'ribbon-zoom-out', title: t('fastDocView.zoomOut', shown), disabled: !props.zoom || (text <= min && notes <= min), run: () => emit('zoomOut') },
    { icon: 'zoomIn' as const, test: 'ribbon-zoom-in', title: t('fastDocView.zoomIn', shown), disabled: !props.zoom || (text >= ZOOM_CONFIG.MAX && notes >= ZOOM_CONFIG.MAX), run: () => emit('zoomIn') },
  ]
})
/** "Find and replace (Ctrl+F, Ctrl+H)", with the keys set now. */
const searchTitle = computed(() => {
  const keys = (['doc.find', 'doc.replace'] as const).map((id) => shortcuts.textFor(id)).filter(Boolean).join(', ')
  return t('fastDocView.editingGroup.findReplace') + (keys ? ` (${keys})` : '')
})
/** A file of the user's own: its AutoSave switch, beside Undo. */
const fileSaving = useFileSaving()
/** Its button back to reading. */
const fileEditing = useFileEditing()
const { fastDocViewFormatBar: open, fastDocViewRibbonLayout: layout } = storeToRefs(useSettingsStore())
/** The View tab is one row in the classic layout too. */
const singleRow = computed(() => layout.value === 'single' || activeTab.value === 'view')
provideRibbonSingleRow(singleRow)
function openTab(tab: RibbonTabId) {
  keptTab.value = tab
  open.value = true
}
const navigateHost = ref<HTMLElement | null>(null)
defineExpose({ navigateHost })

const row = ref<HTMLElement | null>(null)
provideRibbonOverflow(row, () => `${activeTab.value} ${layout.value} ${props.styles?.gallery.value.length ?? 0}`)

const { menuRef, menuItems, openMenu, hide: hideMenu } = useRibbonMenu()

// The buttons at the strip's end: those that do not fit go into the layout menu after them, first in this order first.
type StripButton = 'zoom' | 'readAloud' | 'search' | 'redo' | 'undo'
const STRIP_COLLAPSE_ORDER: readonly StripButton[] = ['zoom', 'readAloud', 'search', 'redo', 'undo']
/** With the 2px gap: a 22px button, the two zoom buttons, a split button (its 12px arrow). */
const STRIP_WIDTHS: Record<StripButton, number> = { zoom: 48, readAloud: 24, search: 24, undo: 36, redo: 36 }
const stripEnd = ref<HTMLElement | null>(null)
const savingGroup = ref<HTMLElement | null>(null)
const { width: stripEndWidth } = useHostElementSize(stripEnd, undefined, { box: 'border-box' })
const { width: savingWidth } = useHostElementSize(savingGroup, undefined, { box: 'border-box' })
const stripCollapsed = computed(() => stripEndWidth.value
  ? keysToCollapse(Math.max(1, stripEndWidth.value - savingWidth.value), 0, STRIP_COLLAPSE_ORDER, () => 1, [],
      (shown) => shown.reduce((sum, key) => sum + STRIP_WIDTHS[key], 0))
  : []) // not measured yet
const fits = (button: StripButton) => !stripCollapsed.value.includes(button)
/** Those buttons as rows over the layout's own, in the strip's order. */
function stripMenuRows(): ContextMenuItem[] {
  const rows: ContextMenuItem[] = []
  const firstLine = (text: string) => text.split('\n')[0] ?? text
  if (!fits('zoom')) for (const button of zoomButtons.value) rows.push({ icon: wordIcon(button.icon), label: firstLine(button.title), title: button.title, disabled: button.disabled, keepOpen: true, action: button.run })
  if (!fits('readAloud')) rows.push({ type: 'checkbox', icon: wordIcon('readAloud'), label: t('bookView.toolbar.readAloud'), checked: !!props.readAloudOpen, disabled: !canReadAloud.value, onChange: () => { hideMenu(); emit('toggleReadAloud') } })
  if (!fits('search')) rows.push({ type: 'checkbox', icon: wordIcon('findReplace'), label: searchTitle.value, checked: !!props.searchOpen, disabled: !props.navigate, onChange: () => { hideMenu(); emit('toggleSearch') } })
  for (const side of historyButtons.value.filter((one) => !fits(one.id))) {
    rows.push({ icon: side.icon, label: t(`fastDocView.ribbon.${side.id}`), disabled: side.disabled, action: () => side.run() })
    rows.push({
      type: 'submenu', label: t(`fastDocView.ribbon.history.${side.id}Several`), disabled: side.disabled, compact: true,
      onOpen: () => { readHistory().catch(historyFailed) },
      items: history.value[side.id].length
        ? history.value[side.id].map((step, index) => ({ label: stepLabel(t, step), action: () => side.run(index + 1) }))
        : [{ type: 'heading', label: t('fastDocView.ribbon.history.empty') }],
    })
  }
  if (rows.length) rows.push({ type: 'separator' })
  return rows
}
function openFile(event: MouseEvent) {
  if (props.fileItems) openMenu(event, props.fileItems())
}
/** Word's Ribbon Layout menu. */
function openLayout(event: MouseEvent) {
  openMenu(event, () => [
    ...stripMenuRows(),
    { type: 'heading', label: t('fastDocView.ribbon.layout.title') },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.classic'), checked: layout.value !== 'single', onChange: () => { layout.value = 'classic' } },
    { type: 'checkbox', label: t('fastDocView.ribbon.layout.single'), checked: layout.value === 'single', onChange: () => { layout.value = 'single' } },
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
      <button v-if="navigate || preparing" :disabled="preparing" class="fdv-ribbon-side" :class="{ active: sideOpen }" :aria-pressed="!!sideOpen" :title="$t('fastDocView.toc')" data-test="ribbon-toc" @click="emit('toggleSide', $event.currentTarget as HTMLElement)"><IconWord class="dir-icon-ltr" name="sideBar" /></button>
      <button v-if="fileItems || preparing" :disabled="preparing" class="fdv-ribbon-tab" aria-haspopup="menu" data-test="ribbon-tab-file" @click="openFile">{{ $t('fastDocView.ribbon.tabs.file') }}</button>
      <button
        v-for="tab in tabs"
        :key="tab"
        role="tab"
        class="fdv-ribbon-tab"
        :disabled="preparing && tab === 'view'"
        :class="{ selected: tab === activeTab }"
        :aria-selected="tab === activeTab"
        :aria-controls="`fdv-ribbon-panel-${tab}`"
        :data-test="`ribbon-tab-${tab}`"
        @click="openTab(tab)"
      >{{ $t(`fastDocView.ribbon.tabs.${tab}`) }}</button>
      <!-- takes the room the tabs leave; the buttons that do not fit in it are rows of the layout menu (stripMenuRows) -->
      <div ref="stripEnd" class="fdv-ribbon-end" :style="{ minWidth: `${savingWidth + 2}px` }">
        <div v-if="fileSaving" ref="savingGroup" class="fdv-ribbon-saving">
          <label class="fdv-ribbon-autosave" :title="$t('fastDocView.saveFile.autoSaveHint')" @mousedown.prevent>
            {{ $t('fastDocView.saveFile.autoSave') }}
            <input type="checkbox" role="switch" class="switch" tabindex="-1" data-test="ribbon-autosave" :checked="fileSaving.autoSave.value" @change="fileSaving.setAutoSave(($event.target as HTMLInputElement).checked)" />
          </label>
          <button v-if="fileEditing" class="fdv-ribbon-tab fdv-ribbon-stop" data-test="edit-file-stop" @click="fileEditing.stop()"><IconDismiss16Regular />{{ $t('fastDocView.editFile.stop') }}</button>
        </div>
        <template v-if="fits('zoom')">
          <!-- hold to repeat, as the readers' -->
          <button
            v-for="button in zoomButtons" :key="button.icon" class="fdv-ribbon-fold" :data-test="button.test" :title="button.title" :disabled="button.disabled"
            @pointerdown="zoomRepeat.start(button.run)" @pointerup="zoomRepeat.stop" @pointerleave="zoomRepeat.stop" @pointercancel="zoomRepeat.stop"
          ><IconWord :name="button.icon" /></button>
        </template>
        <button v-if="fits('readAloud')" class="fdv-ribbon-fold" :class="{ active: readAloudOpen }" data-test="ribbon-read-aloud" :title="`${$t('bookView.toolbar.readAloud')}\n${$t('bookView.toolbar.readAloudHint')}`" :aria-pressed="!!readAloudOpen" :disabled="!canReadAloud" @click="emit('toggleReadAloud')"><IconWord name="readAloud" /></button>
        <button v-if="fits('search')" class="fdv-ribbon-fold" :class="{ active: searchOpen }" data-test="ribbon-search" :title="searchTitle" :aria-pressed="!!searchOpen" :disabled="!navigate" @click="emit('toggleSearch')"><IconWord name="findReplace" class="search-icon" /></button>
        <template v-for="side in historyButtons" :key="side.id">
          <div v-if="fits(side.id)" class="ribbon-split">
            <button class="fdv-ribbon-fold split-main" :data-test="`ribbon-${side.id}`" :title="$t(`fastDocView.ribbon.${side.id}`)" :disabled="side.disabled" @click="side.run()"><component :is="side.icon" /></button>
            <button class="fdv-ribbon-fold split-arrow" :data-test="`ribbon-${side.id}-list`" :title="$t(`fastDocView.ribbon.history.${side.id}Several`)" aria-haspopup="menu" :disabled="side.disabled" @click="openHistory($event, side)"><IconChevronDown12Regular /></button>
          </div>
        </template>
      </div>
      <button class="fdv-ribbon-fold" data-test="ribbon-fold" :title="$t('fastDocView.ribbon.layout.title')" aria-haspopup="menu" @click="openLayout">
        <IconChevronDown12Regular />
      </button>
    </div>
    <div v-if="open" ref="row" :id="`fdv-ribbon-panel-${activeTab}`" class="fdv-ribbon-groups" role="tabpanel" :aria-label="$t(`fastDocView.ribbon.tabs.${activeTab}`)">
      <FastDocViewRibbonGroup v-for="group in shown" :key="group.id" :label="$t(group.labelKey)" :class="{ 'two-rows': group.twoRows }" :data-test="`ribbon-group-${group.id}`">
        <component :is="group.component" />
      </FastDocViewRibbonGroup>
      <FastDocViewRibbonGroup v-if="navigate && activeTab === 'view'" class="navigate-group" :label="$t('fastDocView.ribbon.tabs.view')" data-test="ribbon-group-navigate">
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
.fdv-ribbon-fold.split-main { border-start-end-radius: 0; border-end-end-radius: 0; }
.fdv-ribbon-fold.split-arrow { width: 12px; border-start-start-radius: 0; border-end-start-radius: 0; }
.fdv-ribbon-fold.split-arrow svg { width: 10px; height: 10px; opacity: 0.75; }
.fdv-ribbon-fold.active { background: color-mix(in srgb, var(--text-primary) 8%, transparent); }
.fdv-ribbon-fold .icon-word { width: 16px; height: 16px; }
.fdv-ribbon-fold .search-icon { width: 14px; height: 14px; }
.fdv-ribbon-stop { display: flex; align-items: center; gap: 4px; border-radius: 4px; white-space: nowrap; }
.fdv-ribbon-autosave { display: flex; align-items: center; gap: 6px; padding: 0 6px; font-size: 12px; white-space: nowrap; color: var(--text-primary); cursor: pointer; }
/* as wide as the room the tabs leave, whatever is in it (the fit is measured on it) */
.fdv-ribbon-end { display: flex; flex: 1 1 0; justify-content: flex-end; gap: 2px; overflow: hidden; }
.fdv-ribbon-end > * { flex: none; }
.fdv-ribbon-saving { display: flex; gap: 2px; }
/* a press goes to the strip, which keeps the focus in the text (a disabled button's press would take it) */
.fdv-ribbon-fold:disabled, .fdv-ribbon-side:disabled, .fdv-ribbon-tab:disabled { opacity: 0.4; pointer-events: none; }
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
