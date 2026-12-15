<script setup lang="ts">
/**
 * The notebook editor's ribbon, as Word's: a row of tabs (Home first), under it the open tab's controls in one
 * strip of two rows, never more and with no captions (a line between groups): what does not fit goes behind a "more" button (ribbonOverflow.ts). Groups are files in ./groups (fastDocViewRibbon.ts says how to add one). Presses keep the
 * focus in the text (only fields take it). The More tab ends with the page's reading toolbar (`navigateHost`: the page
 * teleports it there). The arrow at the strip's end leaves only the tabs (kept, a setting); a press on a tab opens it again.
 */
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import { IconChevronDown12Regular, IconChevronUp12Regular } from '@iconify-prerendered/vue-fluent'
import { useSettingsStore } from '@/stores/settingsStore'
import FastDocViewRibbonGroup from './FastDocViewRibbonGroup.vue'
import { provideRibbonContext, ribbonGroups, RIBBON_TABS, useRibbonTab, type FastDocViewRibbonEditing, type FastDocViewRibbonNotes, type FastDocViewRibbonTable, type RibbonClipboard, type RibbonParagraph, type RibbonFormatting, type RibbonTabId } from './fastDocViewRibbon'
import type { FastDocViewStyles } from '../useFastDocViewStyles'
import { provideRibbonOverflow } from './ribbonOverflow'
import IconWord from './IconWord.vue'
import './ribbon.css'

const props = defineProps<{ /** The side panel is open: its button, first in the tab strip, is lit. */ sideOpen?: boolean; /** The page has its reading toolbar for the More tab (a notebook not made yet has none). */ navigate?: boolean; formatting: RibbonFormatting; clipboard: RibbonClipboard | null; editing: FastDocViewRibbonEditing | null; notes?: FastDocViewRibbonNotes | null; paragraph?: RibbonParagraph | null; styles?: FastDocViewStyles | null; table?: FastDocViewRibbonTable | null }>()
const emit = defineEmits<{ toggleSide: [button: HTMLElement] }>()
provideRibbonContext({ formatting: props.formatting, clipboard: props.clipboard, editing: props.editing, notes: props.notes ?? null, paragraph: props.paragraph ?? null, styles: props.styles ?? null, table: props.table ?? null })

const groups = ribbonGroups()
const tabs = computed(() => RIBBON_TABS.filter((tab) => groups.some((g) => g.tab === tab)))
const keptTab = useRibbonTab()
const activeTab = computed(() => tabs.value.includes(keptTab.value) ? keptTab.value : 'home')
const shown = computed(() => groups.filter((g) => g.tab === activeTab.value))

const { fastDocViewFormatBar: open } = storeToRefs(useSettingsStore())
function openTab(tab: RibbonTabId) {
  keptTab.value = tab
  open.value = true
}
const navigateHost = ref<HTMLElement | null>(null)
/** At the strip's end: the toolbar's "more" (the toolbar teleports it there). */
const navigateEndHost = ref<HTMLElement | null>(null)
defineExpose({ navigateHost, navigateEndHost })

const row = ref<HTMLElement | null>(null)
provideRibbonOverflow(row, () => `${activeTab.value} ${props.styles?.gallery.value.length ?? 0}`)

function keepFocusInText(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('input, select, textarea')) event.preventDefault()
}
</script>

<template>
  <div class="fdv-ribbon" dir="rtl" data-test="ribbon" @mousedown="keepFocusInText">
    <div class="fdv-ribbon-tabs" role="tablist" :aria-label="$t('fastDocView.ribbon.title')">
      <button v-if="navigate" class="fdv-ribbon-side" :class="{ active: sideOpen }" :aria-pressed="!!sideOpen" :title="$t('fastDocView.toc')" data-test="ribbon-toc" @click="emit('toggleSide', $event.currentTarget as HTMLElement)"><IconWord class="dir-icon-ltr" name="sideBar" /></button>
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
      <button class="fdv-ribbon-fold" data-test="ribbon-fold" :title="$t('fastDocView.formatBar.toggle')" :aria-expanded="open" @click="open = !open">
        <IconChevronUp12Regular v-if="open" /><IconChevronDown12Regular v-else />
      </button>
    </div>
    <div v-if="open" ref="row" :id="`fdv-ribbon-panel-${activeTab}`" class="fdv-ribbon-groups" role="tabpanel" :aria-label="$t(`fastDocView.ribbon.tabs.${activeTab}`)">
      <FastDocViewRibbonGroup v-for="group in shown" :key="group.id" :label="$t(group.labelKey)" :class="{ 'two-rows': group.twoRows }" :data-test="`ribbon-group-${group.id}`">
        <component :is="group.component" />
      </FastDocViewRibbonGroup>
      <FastDocViewRibbonGroup v-if="navigate && activeTab === 'more'" class="navigate-group" :label="$t('fastDocView.ribbon.tabs.navigate')" data-test="ribbon-group-navigate">
        <div ref="navigateHost" class="navigate-host" />
      </FastDocViewRibbonGroup>
      <div v-if="navigate && activeTab === 'more'" ref="navigateEndHost" class="navigate-end" />
    </div>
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
.fdv-ribbon-fold { display: flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; margin-inline-start: auto; border-radius: 4px; color: var(--text-primary); }
.fdv-ribbon-fold:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.two-rows { display: grid; grid-auto-flow: column; grid-template-rows: repeat(2, 26px); justify-items: start; }
.two-rows + .two-rows, .two-rows + .navigate-group { margin-inline-start: 4px; padding-inline-start: 5px; border-inline-start: 1px solid var(--border-color); }
.navigate-group { flex: 0 1 auto; min-width: 0; } /* as wide as the toolbar asks (its whole length), less when the window is narrow */
.navigate-end { display: flex; flex-shrink: 0; align-self: stretch; margin-inline-start: 4px; padding-inline-start: 3px; border-inline-start: 1px solid var(--border-color); }
.navigate-end:not(:has(button)) { visibility: hidden; } /* its place kept: the toolbar's room does not change when "more" appears */
.navigate-host { display: flex; flex: 0 1 auto; min-width: 0; }
.fdv-ribbon-groups {
  display: flex;
  align-items: center;
  gap: 1px;
  height: 57px; /* two rows of 26px buttons, their gap and this padding (Font, Paragraph): every tab as high */
  padding: 2px 6px;
}
</style>
