<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'headerFooterTools', tab: 'headerFooter', order: 10, labelKey: 'fastDocView.headerFooterGroup.title' }
</script>

<script setup lang="ts">
/**
 * Header & Footer, the tab there is while a header or footer is typed in (Word's): the fields one usually holds, which pages have their own, the header
 * of the section before, the page's other one, and back to the text. The commands are LibreOffice's: .uno:InsertPageNumberField, InsertPageCountField,
 * InsertDateFieldVar, InsertTimeFieldVar (textfld.cxx), GotoHeaderText / GotoFooterText (crstrvl.cxx); the link to the section before is Word's alone.
 */
import { shallowRef, watch } from 'vue'
import {
  IconCalendarLtr20Regular, IconClock20Regular, IconDismiss20Regular, IconDocumentFooter20Regular, IconDocumentHeader20Regular, IconDocumentMultiple20Regular,
  IconDocumentPageNumber20Regular, IconLink20Regular,
} from '@iconify-prerendered/vue-fluent'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { NO_HEADERS_FOOTERS, type FastDocViewHeaderFooterState } from '@/webview-host/notebooksApi'
import { useRibbonContext } from '../fastDocViewRibbon'

const { headers = null } = useRibbonContext()
const shortcuts = useShortcutsStore()
const state = shallowRef<FastDocViewHeaderFooterState>(NO_HEADERS_FOOTERS)
const typed = headers?.typed
// which pages have their own, and the link: read when another one is typed in and after each change of the headers
if (headers && typed) watch([() => typed.edited.value, () => typed.version.value], async ([edited]) => {
  if (!edited) return
  const read = await headers.current(headers.place())
  if (typed.edited.value === edited) state.value = read
}, { immediate: true })

const FIELDS = [
  { field: 'PAGE', name: 'pageNumber', icon: IconDocumentPageNumber20Regular, keys: 'doc.header.pageNumber' },
  { field: 'NUMPAGES', name: 'pageCount', icon: IconDocumentMultiple20Regular, keys: null },
  { field: 'DATE', name: 'date', icon: IconCalendarLtr20Regular, keys: 'doc.header.date' },
  { field: 'TIME', name: 'time', icon: IconClock20Regular, keys: 'doc.header.time' },
] as const
const withKeys = (label: string, id: 'doc.header.pageNumber' | 'doc.header.date' | 'doc.header.time' | 'doc.header.link' | null) => {
  const keys = id && shortcuts.textFor(id)
  return keys ? `${label} (${keys})` : label
}
</script>

<template>
  <div v-if="headers && typed" class="header-footer-tools">
    <button
      v-for="one in FIELDS" :key="one.field" class="ribbon-button" :data-test="`ribbon-header-${one.name}`"
      :title="withKeys($t(`fastDocView.headerFooterGroup.${one.name}`), one.keys)" @click="typed.insertField(one.field)"
    ><component :is="one.icon" /></button>
    <span class="tools-line" />
    <label class="tools-check"><input type="checkbox" tabindex="-1" data-test="ribbon-header-first" :checked="state.hasDifferentFirstPage" @mousedown.prevent @click.prevent="headers.switch('firstPage', !state.hasDifferentFirstPage, false, headers.place())">{{ $t('fastDocView.headerFooterGroup.firstPage') }}</label>
    <label class="tools-check"><input type="checkbox" tabindex="-1" data-test="ribbon-header-even" :checked="state.hasDifferentOddAndEven" @mousedown.prevent @click.prevent="headers.switch('oddEven', !state.hasDifferentOddAndEven, false, headers.place())">{{ $t('fastDocView.headerFooterGroup.oddEven') }}</label>
    <span class="tools-line" />
    <button
      class="ribbon-button" data-test="ribbon-header-link" :class="{ active: state.section > 0 && typed.isLinked(state) }" :aria-pressed="state.section > 0 && typed.isLinked(state)" :disabled="state.section === 0"
      :title="withKeys($t('fastDocView.headerFooterGroup.linkToPrevious'), 'doc.header.link')" @click="typed.toggleLink()"
    ><IconLink20Regular /></button>
    <button
      class="ribbon-button" data-test="ribbon-header-other" :title="$t(`fastDocView.headerFooterGroup.${typed.edited.value?.kind === 'footer' ? 'goToHeader' : 'goToFooter'}`)" @click="typed.goToOther()"
    ><IconDocumentHeader20Regular v-if="typed.edited.value?.kind === 'footer'" /><IconDocumentFooter20Regular v-else /></button>
    <span class="tools-line" />
    <button class="ribbon-button" data-test="ribbon-header-close" :title="$t('fastDocView.headerFooterGroup.close')" @click="typed.close()"><IconDismiss20Regular /></button>
  </div>
</template>

<style scoped>
.header-footer-tools { display: flex; align-items: center; gap: 2px; }
.tools-line { width: 1px; height: 18px; margin: 0 4px; background: var(--border-color); }
.tools-check { display: flex; align-items: center; gap: 4px; padding: 0 6px; font-size: 12px; white-space: nowrap; }
</style>
