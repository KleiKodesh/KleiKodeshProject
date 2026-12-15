<script lang="ts">
import type { RibbonGroupMeta } from '../fastDocViewRibbon'
export const ribbonGroup: RibbonGroupMeta = { id: 'footnotes', tab: 'references', order: 20, labelKey: 'fastDocView.footnotesGroup.title' }
</script>

<script setup lang="ts">
/**
 * References > Footnotes, as Word's: Insert Footnote (Ctrl+Alt+F), Insert Endnote (Ctrl+Alt+D), Next Footnote with its
 * menu (next / previous footnote / endnote), Show Notes (the notes pane), and the launcher - the Footnote and Endnote dialog.
 */
import { markRaw } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconTextFootnote20Regular, IconDocumentEndnote20Regular, IconArrowDown20Regular, IconArrowUp20Regular,
  IconChevronDown12Regular, IconNotepad20Regular, IconArrowExpand20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { useRibbonContext, useRibbonMenu } from '../fastDocViewRibbon'

const notes = useRibbonContext().notes
const shortcuts = useShortcutsStore()
const { t } = useI18n()
const { menuRef, menuItems, openMenu } = useRibbonMenu()

function withKeys(label: string, id: 'doc.insertFootnote' | 'doc.insertEndnote') {
  const keys = shortcuts.textFor(id)
  return keys ? `${label} (${keys})` : label
}

function openGoTo(event: MouseEvent) {
  if (!notes) return
  const item = (key: string, kind: 'footnote' | 'endnote', forward: boolean, icon: object): ContextMenuItem =>
    ({ label: t(`fastDocView.footnotesGroup.goTo.${key}`), icon: markRaw(icon), action: () => notes.goTo(kind, forward) })
  openMenu(event, [
    item('nextFootnote', 'footnote', true, IconArrowDown20Regular),
    item('previousFootnote', 'footnote', false, IconArrowUp20Regular),
    item('nextEndnote', 'endnote', true, IconArrowDown20Regular),
    item('previousEndnote', 'endnote', false, IconArrowUp20Regular),
  ])
}
</script>

<template>
  <div v-if="notes" class="footnotes-group">
    <button class="ribbon-button" data-test="ribbon-insert-footnote" :title="withKeys($t('fastDocView.footnotesGroup.insertFootnote'), 'doc.insertFootnote')" @click="notes.insert('footnote')"><IconTextFootnote20Regular /></button>
    <button class="ribbon-button" data-test="ribbon-insert-endnote" :title="withKeys($t('fastDocView.footnotesGroup.insertEndnote'), 'doc.insertEndnote')" @click="notes.insert('endnote')"><IconDocumentEndnote20Regular /></button>
    <div class="ribbon-split">
      <button class="ribbon-split-main" data-test="ribbon-next-footnote" :title="$t('fastDocView.footnotesGroup.nextFootnote')" @click="notes.goTo('footnote', true)"><IconArrowDown20Regular /></button>
      <button class="ribbon-split-arrow" data-test="ribbon-next-footnote-menu" :title="$t('fastDocView.footnotesGroup.nextMenu')" aria-haspopup="menu" @click="openGoTo"><IconChevronDown12Regular /></button>
    </div>
    <button class="ribbon-button" data-test="ribbon-show-notes" :title="$t('fastDocView.footnotesGroup.showNotes')" @click="notes.toggleNotes()"><IconNotepad20Regular /></button>
    <button class="ribbon-button launcher" data-test="ribbon-note-dialog" :title="$t('fastDocView.footnotesGroup.dialog')" @click="notes.openDialog()"><IconArrowExpand20Regular /></button>
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.footnotes-group { display: flex; align-items: center; gap: 2px; }
.launcher { align-self: flex-end; }
.launcher svg { width: 12px !important; height: 12px !important; }
</style>
