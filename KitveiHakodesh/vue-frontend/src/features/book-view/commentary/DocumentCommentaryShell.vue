<script setup lang="ts">
/**
 * The commentary panels around a reading view with no library book of its own - the PDF viewer
 * and FastDocView. The same panels and layout as the book view's (useDocumentCommentaryPanels,
 * CommentaryPanelsLayout); every panel shows a library book's commentaries, by default the book
 * the file's name names.
 *
 * The view goes in the default slot, which is handed `toggle(slot)` and `open` (each panel open or
 * not) for its toolbar's panel buttons, and `canUseSidePanel`. The panels' state is kept with the
 * tab (session restore, tab switch: Tab.documentCommentaryPanels).
 */
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { watchDebounced } from '@vueuse/core'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useTabStore } from '@/stores/tabStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import CommentaryPanelsLayout from './CommentaryPanelsLayout.vue'
import { useCommentaryColumns } from './useCommentaryColumns'
import { useDocumentCommentaryPanels } from './useDocumentCommentaryPanels'
import { COMMENTARY_SLOTS, type CommentarySlot } from '../bookViewTypes'

const props = defineProps<{
  tabId: string
  /** The file's name (or its library title): the panels' default book. */
  defaultBookName: string | null
  /** The text book a scanned edition was opened from: the default book, ahead of the name; its scan prints that book's commentaries. */
  defaultBookId?: number | null
  /** The titles of the reader's place, root first (the outline entry or the headings shown). */
  hostPlace: () => readonly string[] | null
  /** A panel's own window title. */
  title: string
}>()

const { t } = useI18n()
const tabStore = useTabStore()

const root = ref<HTMLElement | null>(null)
const width = useHostElementSize(root).width
/** Room for a side column beside the text (the book view's rule). */
const isWideScreen = computed(() => width.value >= 650)

const layoutRef = ref<InstanceType<typeof CommentaryPanelsLayout> | null>(null)
const viewOf = (slot: CommentarySlot) => () => layoutRef.value?.view(slot) ?? null
const commentary = useDocumentCommentaryPanels({
  tabId: props.tabId,
  defaultBookName: () => props.defaultBookName,
  defaultBookId: () => props.defaultBookId ?? null,
  scannedEdition: () => props.defaultBookId != null,
  hostPlace: () => props.hostPlace(),
  viewRefs: { bottom: viewOf('bottom'), side: viewOf('side'), 'side-left': viewOf('side-left') },
})
const { panels } = commentary
const columns = useCommentaryColumns(panels, isWideScreen)

// Saved with the tab: restored now, written whenever a panel's state changes.
commentary.restore(tabStore.tabs.find((tab) => tab.id === props.tabId)?.documentCommentaryPanels)
watchDebounced(
  () => JSON.stringify(commentary.persistState()),
  () => tabStore.updateTabWithoutHistory(props.tabId, { documentCommentaryPanels: commentary.persistState() }),
  { debounce: 500 },
)

const open = computed(() => Object.fromEntries(
  COMMENTARY_SLOTS.map((slot) => [slot, (slot === 'bottom' ? columns.bottomOpen.value : slot === 'side' ? columns.sideOpen.value : columns.sideLeftOpen.value) || columns.isDetached(slot)]),
) as Record<CommentarySlot, boolean>)

/** A book a panel opens (a commentary's own book, a citation): in a book view, as from the book view's panels. */
const paneNavigation = usePaneNavigation()
function openBook(bookId: number, lineIndex: number) {
  paneNavigation.openBookTarget({ title: '', route: '/book-view', bookId, openTocLineIndex: lineIndex })
}

const detachedTitle = computed(() => t('bookView.commentary.detachedTitle', { book: props.title }))
</script>

<template>
  <div ref="root" class="document-commentary-shell">
    <CommentaryPanelsLayout
      ref="layoutRef"
      :panels="panels"
      :columns="columns"
      :shared-props="commentary.sharedProps.value"
      :search-slot="null"
      own-find-bar
      :detached-title="detachedTitle"
      @navigate-section="commentary.onNavigateSection"
      @open-book="openBook"
    >
      <slot :toggle="columns.toggle" :open="open" :can-use-side-panel="isWideScreen" />
    </CommentaryPanelsLayout>
  </div>
</template>

<style scoped>
.document-commentary-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
}
</style>
