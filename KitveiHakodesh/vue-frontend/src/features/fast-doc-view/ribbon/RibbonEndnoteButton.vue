<script setup lang="ts">
/** Insert Endnote (Word's References > Footnotes, Ctrl+Alt+D), beside Insert Footnote. */
import { useI18n } from 'vue-i18n'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import IconWord from './IconWord.vue'
import type { FastDocViewRibbonNotes } from './fastDocViewRibbon'

defineProps<{ notes: FastDocViewRibbonNotes }>()
const { t } = useI18n()
const shortcuts = useShortcutsStore()

function endnoteTitle() {
  const keys = shortcuts.textFor('doc.insertEndnote')
  const label = t('fastDocView.footnotesGroup.insertEndnote')
  return keys ? `${label} (${keys})` : label
}
</script>

<template>
  <button class="ribbon-button" data-test="ribbon-insert-endnote" :title="endnoteTitle()" @click="notes.insert('endnote')"><IconWord name="endnote" /></button>
</template>
