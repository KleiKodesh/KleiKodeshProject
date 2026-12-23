<script setup lang="ts">
/**
 * Word's Font, Paragraph (two tabs), Tabs, Borders, and Footnote and Endnote dialogs in one, a tab each (Ctrl+D and the ribbon's launcher open Font, Line
 * Spacing Options opens Paragraph). OK applies what was changed on every tab: font and paragraph to the selection it was opened
 * on, the notes' to the whole document; a value that is not valid keeps it open, on its tab. The panes share one grid cell, so
 * the dialog keeps its size when the tab changes. Drawn in the window it is opened in (DialogShell).
 */
import { computed, nextTick, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DialogShell from '@/components/DialogShell.vue'
import type { FastDocViewNoteProperties, FastDocViewParagraphLooks, FastDocViewUnderlineStyle } from '@/webview-host/notebooksApi'
import type { RunLooks } from './useFastDocViewFormatting'
import type { TextDialogChanges, TextDialogTab } from './useFastDocViewParagraph'
import FastDocViewFontPane from './FastDocViewFontPane.vue'
import FastDocViewParagraphPane from './FastDocViewParagraphPane.vue'
import FastDocViewBreaksPane from './FastDocViewBreaksPane.vue'
import FastDocViewTabsPane from './FastDocViewTabsPane.vue'
import FastDocViewBordersPane from './FastDocViewBordersPane.vue'
import FastDocViewNoteOptionsPane from './FastDocViewNoteOptionsPane.vue'

const props = defineProps<{
  tab: TextDialogTab
  looks: RunLooks
  bold: boolean
  italic: boolean
  underlineStyles: readonly FastDocViewUnderlineStyle[]
  paragraphLooks: FastDocViewParagraphLooks
  /** Reads the document's note settings; none: no Notes tab. */
  noteProperties?: () => Promise<FastDocViewNoteProperties>
}>()
const emit = defineEmits<{ apply: [changes: TextDialogChanges]; close: [] }>()
const { t } = useI18n()

/** The document's note settings, read when the dialog opens; the tab shows once they are here. */
const noteSettings = shallowRef<FastDocViewNoteProperties | null>(null)
props.noteProperties?.().then((read) => { noteSettings.value = read })
  .catch((error) => console.error('[FastDocView] reading the note properties for their dialog failed', error))
const TAB_LABELS = { font: 'fastDocView.font.title', paragraph: 'fastDocView.paragraphGroup.title', breaks: 'fastDocView.paragraphGroup.breaks.title', tabs: 'fastDocView.paragraphGroup.tabs.title', borders: 'fastDocView.paragraphGroup.borderLines.title', notes: 'fastDocView.footnotesGroup.title' } as const
const PARAGRAPH_TABS: readonly TextDialogTab[] = ['font', 'paragraph', 'breaks', 'tabs', 'borders']
const tabs = computed<TextDialogTab[]>(() => [...PARAGRAPH_TABS, ...(noteSettings.value ? ['notes' as const] : [])])
const shown = ref<TextDialogTab>(props.tab)
const font = ref<InstanceType<typeof FastDocViewFontPane> | null>(null)
const paragraph = ref<InstanceType<typeof FastDocViewParagraphPane> | null>(null)
const breaks = ref<InstanceType<typeof FastDocViewBreaksPane> | null>(null)
const tabStops = ref<InstanceType<typeof FastDocViewTabsPane> | null>(null)
const borders = ref<InstanceType<typeof FastDocViewBordersPane> | null>(null)
const notes = ref<InstanceType<typeof FastDocViewNoteOptionsPane> | null>(null)
const card = ref<HTMLElement | null>(null)
/** The look read again after the dialog opened replaces the known one, unless something was changed already. */
const shownLooks = shallowRef(props.paragraphLooks)
watch(() => props.paragraphLooks, (looks) => {
  const changes = paragraph.value?.changes
  if (changes && !Object.keys(changes).length && !breaks.value?.switches.length && tabStops.value?.changes === undefined && borders.value?.changes === undefined) shownLooks.value = looks
})
const invalidTab = computed<TextDialogTab | null>(() => font.value?.changes === null ? 'font' : paragraph.value?.changes === null ? 'paragraph' : tabStops.value?.changes === null ? 'tabs' : borders.value?.changes === null ? 'borders' : notes.value?.changes === null ? 'notes' : null)
async function ok() {
  if (invalidTab.value) {
    shown.value = invalidTab.value
    if (shown.value === 'notes') notes.value?.showInvalid()
    await nextTick()
    card.value?.querySelector<HTMLInputElement>('.pane:not(.away) input.invalid')?.focus()
    return
  }
  const format = { ...paragraph.value?.changes }
  const switches = [format.switches, ...(breaks.value?.switches ?? [])].filter(Boolean).join(',')
  if (switches) format.switches = switches
  if (tabStops.value?.changes != null) format.tabs = tabStops.value.changes
  if (borders.value?.changes != null) format.borders = borders.value.changes
  emit('apply', { run: font.value?.changes ?? {}, paragraph: format, notes: notes.value?.changes ?? [] })
}
</script>

<template>
  <DialogShell width="460px" :aria-label="t('fastDocView.textGroup.title')" @close="emit('close')">
    <template #title><div class="dlg-title">{{ t('fastDocView.textGroup.title') }}</div></template>
    <div ref="card" class="text-dialog" data-test="text-dialog" @keydown.enter.prevent="ok">
      <div class="tabs" role="tablist" :aria-label="t('fastDocView.textGroup.title')">
        <button
          v-for="tab in tabs" :key="tab" type="button" role="tab" class="tab" :class="{ selected: tab === shown, invalid: tab === invalidTab }" :aria-selected="tab === shown"
          :data-test="`text-dialog-tab-${tab}`" @click="shown = tab" @keydown.enter.stop
        >{{ t(TAB_LABELS[tab]) }}</button>
      </div>
      <div class="panes">
        <div class="pane" role="tabpanel" :class="{ away: shown !== 'font' }">
          <FastDocViewFontPane ref="font" :looks="looks" :bold="bold" :italic="italic" :underline-styles="underlineStyles" />
        </div>
        <div class="pane" role="tabpanel" :class="{ away: shown !== 'paragraph' }">
          <FastDocViewParagraphPane :key="JSON.stringify(shownLooks)" ref="paragraph" :looks="shownLooks" />
        </div>
        <div class="pane" role="tabpanel" :class="{ away: shown !== 'breaks' }">
          <FastDocViewBreaksPane :key="JSON.stringify(shownLooks)" ref="breaks" :looks="shownLooks" />
        </div>
        <div class="pane" role="tabpanel" :class="{ away: shown !== 'tabs' }">
          <FastDocViewTabsPane :key="JSON.stringify(shownLooks)" ref="tabStops" :looks="shownLooks" />
        </div>
        <div class="pane" role="tabpanel" :class="{ away: shown !== 'borders' }">
          <FastDocViewBordersPane :key="JSON.stringify(shownLooks)" ref="borders" :looks="shownLooks" />
        </div>
        <div v-if="noteSettings" class="pane" role="tabpanel" :class="{ away: shown !== 'notes' }">
          <FastDocViewNoteOptionsPane ref="notes" :properties="noteSettings" />
        </div>
      </div>
    </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn primary" data-test="text-dialog-ok" @click="ok">{{ t('fastDocView.font.ok') }}</button>
        <button class="dlg-btn" @click="emit('close')">{{ t('fastDocView.font.cancel') }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.text-dialog { display: flex; flex-direction: column; gap: 8px; }
.tabs { display: flex; flex-wrap: wrap; gap: 2px; border-bottom: 1px solid var(--border-color); }
.tab { height: 26px; padding: 0 12px; font-size: 12px; color: var(--text-primary); }
.tab:hover { background: color-mix(in srgb, var(--text-primary) 7%, transparent); }
.tab.selected { box-shadow: inset 0 -2px 0 var(--accent-color); }
.tab.invalid { color: var(--danger-color, #c42b1c); }
.panes { display: grid; }
.pane { grid-area: 1 / 1; }
.pane.away { visibility: hidden; }
</style>
