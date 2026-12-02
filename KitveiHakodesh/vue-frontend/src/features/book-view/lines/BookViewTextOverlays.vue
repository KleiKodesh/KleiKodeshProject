<script setup lang="ts">
// The menus and popups of the book's text, whatever draws it (lines view or Pages view): the context menu, the selection
// toolbar, the error report, the note editor, abbreviation / word-link / inline-note tooltips. Their state:
// useBookViewTextInteractions.
import ContextMenu from '@/components/ContextMenu.vue'
import SelectionToolbar from '@/components/SelectionToolbar.vue'
import BookViewErrorReportDialog from '../errorReport/BookViewErrorReportDialog.vue'
import BookViewNoteBubble from './BookViewNoteBubble.vue'
import BookViewAbbrevTooltip from './BookViewAbbrevTooltip.vue'
import WordLinkTooltip from './WordLinkTooltip.vue'
import type { useBookViewTextInteractions } from './useBookViewTextInteractions'

const props = defineProps<{
  interactions: ReturnType<typeof useBookViewTextInteractions>
  /** The text's container (the scroll box). */
  container: HTMLElement | null
  bookId: number
  bookTitle: string
  noteToolArmed?: boolean
}>()

function setMenu(menu: unknown) {
  props.interactions.contextMenuRef.value = menu as InstanceType<typeof ContextMenu> | null
}
</script>

<template>
  <ContextMenu :ref="setMenu" :items="interactions.overlays.value.contextMenuItems" />
  <!-- Not while the add-note tool is armed: its selection makes a note, not a menu. -->
  <SelectionToolbar
    v-if="!noteToolArmed"
    :container="container"
    :items="interactions.overlays.value.contextMenuItems"
    :menu="interactions.contextMenuRef.value"
    :max-buttons="7"
  />
  <template v-for="o in [interactions.overlays.value]" :key="0">
    <BookViewErrorReportDialog
      v-if="o.errorReportTarget"
      :selected-text="o.errorReportTarget.selectedText"
      :original-line="o.errorReportTarget.originalLine"
      :selection-offset="o.errorReportTarget.selectionOffset"
      :book-title="bookTitle"
      :current-ref="o.buildSource(o.errorReportTarget.lineIndex >= 0 ? o.errorReportTarget.lineIndex : null)"
      :line-index="o.errorReportTarget.lineIndex"
      :book-id="bookId"
      :source="o.errorReportTarget.source"
      :await-source="o.awaitErrorReportSource"
      @close="o.closeErrorReport"
    />
    <BookViewNoteBubble
      v-if="o.activeBubbleNote && o.activeBubbleAnchorRect"
      :key="o.activeBubbleNote.id"
      :note="o.activeBubbleNote"
      :anchor-rect="o.activeBubbleAnchorRect"
      :preview="o.noteBubbleHoverOpened"
      :backdrop-area="container?.closest<HTMLElement>('.book-view') ?? null"
      :update-note="o.updateNote"
      :delete-note="o.deleteNote"
      @close="o.closeNoteBubble"
      @deleted="o.closeNoteBubble"
    />
    <BookViewAbbrevTooltip v-if="o.abbrevTooltip" :key="o.abbrevTooltip.id" :data="o.abbrevTooltip" />
    <WordLinkTooltip
      v-if="o.wordLinkTooltip"
      :key="o.wordLinkTooltip.id"
      :data="o.wordLinkTooltip"
      @pointer-enter="o.keepWordLinkTooltipOpen"
      @pointer-leave="o.releaseWordLinkTooltip"
      @select-start="o.beginWordLinkTooltipSelection"
      @close="o.closeWordLinkTooltip"
    />
    <WordLinkTooltip
      v-if="o.lineNoteTooltip"
      :key="`line-note-${o.lineNoteTooltip.id}`"
      :data="o.lineNoteTooltip"
      @pointer-enter="o.keepLineNoteTooltipOpen"
      @pointer-leave="o.releaseLineNoteTooltip"
      @select-start="o.beginLineNoteTooltipSelection"
      @close="o.closeLineNoteTooltip"
    />
  </template>
</template>
