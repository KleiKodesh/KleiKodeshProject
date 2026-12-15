<script setup lang="ts">
/**
 * The notebook editor's ribbon, as Word's: a row of tabs (Home first), under it the open tab's groups, each with its label
 * below (FastDocViewRibbonGroup). Groups are files in ./groups (fastDocViewRibbon.ts says how to add one). The formatting
 * bar's controls not yet moved into groups stay at Home's end. Presses keep the focus in the text (only fields take it).
 */
import { computed, ref } from 'vue'
import FastDocViewFormatBar from '../FastDocViewFormatBar.vue'
import FastDocViewRibbonGroup from './FastDocViewRibbonGroup.vue'
import { provideRibbonContext, ribbonGroups, RIBBON_TABS, type FastDocViewRibbonEditing, type FastDocViewRibbonNotes, type RibbonClipboard, type RibbonParagraph, type RibbonFormatting, type RibbonTabId } from './fastDocViewRibbon'
import './ribbon.css'

const props = defineProps<{ formatting: RibbonFormatting; clipboard: RibbonClipboard | null; editing: FastDocViewRibbonEditing | null; notes?: FastDocViewRibbonNotes | null; paragraph?: RibbonParagraph | null }>()
provideRibbonContext({ formatting: props.formatting, clipboard: props.clipboard, editing: props.editing, notes: props.notes ?? null, paragraph: props.paragraph ?? null })

const groups = ribbonGroups()
const tabs = computed(() => RIBBON_TABS.filter((tab) => tab === 'home' || groups.some((g) => g.tab === tab)))
const activeTab = ref<RibbonTabId>('home')
const shown = computed(() => groups.filter((g) => g.tab === activeTab.value))

function keepFocusInText(event: MouseEvent) {
  if (!(event.target as HTMLElement).closest('input, select, textarea')) event.preventDefault()
}
</script>

<template>
  <div class="fdv-ribbon" dir="rtl" data-test="ribbon" @mousedown="keepFocusInText">
    <div class="fdv-ribbon-tabs" role="tablist" :aria-label="$t('fastDocView.ribbon.title')">
      <button
        v-for="tab in tabs"
        :key="tab"
        role="tab"
        class="fdv-ribbon-tab"
        :class="{ selected: tab === activeTab }"
        :aria-selected="tab === activeTab"
        :aria-controls="`fdv-ribbon-panel-${tab}`"
        :data-test="`ribbon-tab-${tab}`"
        @click="activeTab = tab"
      >{{ $t(`fastDocView.ribbon.tabs.${tab}`) }}</button>
    </div>
    <div :id="`fdv-ribbon-panel-${activeTab}`" class="fdv-ribbon-groups" role="tabpanel" :aria-label="$t(`fastDocView.ribbon.tabs.${activeTab}`)">
      <FastDocViewRibbonGroup v-for="group in shown" :key="group.id" :label="$t(group.labelKey)" :data-test="`ribbon-group-${group.id}`">
        <component :is="group.component" />
      </FastDocViewRibbonGroup>
      <FastDocViewFormatBar v-if="activeTab === 'home'" :formatting="formatting" embedded />
    </div>
  </div>
</template>

<style scoped>
.fdv-ribbon {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  background: var(--bg-toolbar);
  border-bottom: 1px solid var(--border-color);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--text-primary) 6%, transparent);
  user-select: none;
}
.fdv-ribbon-tabs {
  display: flex;
  gap: 2px;
  padding: 2px 10px 0;
}
.fdv-ribbon-tab {
  height: 26px;
  padding: 0 12px;
  border-radius: 4px 4px 0 0;
  font-size: 12px;
  color: var(--text-primary);
}
.fdv-ribbon-tab:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.fdv-ribbon-tab.selected {
  color: var(--accent-color);
  box-shadow: inset 0 -2px 0 var(--accent-color);
}
.fdv-ribbon-groups {
  display: flex;
  align-items: stretch;
  min-height: 38px;
  padding: 3px 10px;
  overflow-x: auto;
  scrollbar-width: none;
}
</style>
