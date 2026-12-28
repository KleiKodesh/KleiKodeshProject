<script setup lang="ts">
/**
 * The book view's main text: the lines view (BookViewLinesBase) on the tab's own book, with
 * what belongs to the tab - its zoom, clean text and font, the click that picks a line for the
 * commentary panels, and the position save (useBookViewLinesSave).
 */
import { computed, ref } from 'vue'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import BookViewLinesBase from './BookViewLinesBase.vue'
import type { BookViewLinesViewProps } from './bookViewLinesProps'
import { useBookViewLinesSave, type BookViewLinesSaveProps } from './useBookViewLinesSave'

const props = defineProps<BookViewLinesViewProps & BookViewLinesSaveProps>()
const emit = defineEmits<{
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  /** The lines scroller stopped moving (WindowedScroller's moveend). */
  moveend: []
  lineSelected: [lineId: number, isCtrlClick: boolean]
  'ctrl-f': []
  createBookmark: []
  showCommentator: [lineId: number, commentaryBookId: number]
  showAllCommentaries: [lineId: number]
  openLink: [bookId: number, lineIndex: number | undefined, title: string]
  /** The "add note" tool armed / disarmed (a note dropped, Esc). */
  'update:noteToolArmed': [armed: boolean]
}>()

/** The lines view's own props: all but the save's, which it does not declare. */
const viewProps = computed<BookViewLinesViewProps>(() => {
  const { commentaryPersistState, tocPersistState, tocVisible, versionPersistState, ...view } = props
  return view
})

const tabStore = useTabStore()
const bookViewStore = useBookViewStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!
const bookTitle = paneNavigation.activeTab.title

// Read lines zoom directly by tabId+bookId — NOT via bookViewStore.zoom computed (gated on
// activeTab). If this tab is not active when savePos fires, the computed returns DEFAULT.
const zoom = computed({
  get: () => bookViewStore.getLinesZoom(tabId, bookId),
  set: (value: number) => bookViewStore.setLinesZoom(tabId, bookId, value),
})
const cleanTextFlags = computed(() => cleanTextFlagsFor(bookViewStore.getCleanOptions(tabId, bookId), !!props.bookIsCommentary))
const fontPx = computed(() => (zoom.value / 100) * (bookViewStore.getBookFont(tabId, bookId).fontSize / 100) * 15)

const currentTocPath = () => tabStore.activeTab.tocPath

type Base = InstanceType<typeof BookViewLinesBase>
const base = ref<Base | null>(null)

useBookViewLinesSave(() => base.value, props, { tabStore, bookViewStore, zoom, tabId, bookId })

defineExpose({
  editNote: (...args: Parameters<Base['editNote']>) => base.value?.editNote(...args),
  deleteNote: (...args: Parameters<Base['deleteNote']>) => base.value?.deleteNote(...args),
  pasteAllIntoWord: (...args: Parameters<Base['pasteAllIntoWord']>) => base.value?.pasteAllIntoWord(...args),
  scrollerElement: () => base.value?.scrollerElement() ?? null,
  scrollerApi: () => base.value?.scrollerApi() ?? null,
  scrollToLine: (...args: Parameters<Base['scrollToLine']>) => base.value?.scrollToLine(...args),
  scrollToLineId: (...args: Parameters<Base['scrollToLineId']>) => base.value?.scrollToLineId(...args),
  readBookmarkPoint: () => base.value?.readBookmarkPoint() ?? null,
  scrollToBookmarkPoint: (...args: Parameters<Base['scrollToBookmarkPoint']>) => base.value?.scrollToBookmarkPoint(...args),
  scrollToNoteRange: (...args: Parameters<Base['scrollToNoteRange']>) => base.value?.scrollToNoteRange(...args),
  focusScroller: () => base.value?.focusScroller(),
  captureScrollPos: () => base.value?.captureScrollPos() ?? null,
  readCurrentPosition: () => base.value?.readCurrentPosition() ?? null,
  retainedLineRanges: () => base.value?.retainedLineRanges() ?? [],
  onLinesTextEvicted: (lineIds: number[]) => base.value?.onLinesTextEvicted(lineIds),
})
</script>

<template>
  <BookViewLinesBase
    ref="base"
    v-bind="viewProps"
    v-model:zoom="zoom"
    :book-id="bookId"
    :book-title="bookTitle"
    :font-px="fontPx"
    :clean-text-flags="cleanTextFlags"
    :current-toc-path="currentTocPath"
    @scrolled="(firstVisible, firstFull, isUserScroll) => emit('scrolled', firstVisible, firstFull, isUserScroll)"
    @moveend="emit('moveend')"
    @line-selected="(lineId, isCtrlClick) => emit('lineSelected', lineId, isCtrlClick)"
    @ctrl-f="emit('ctrl-f')"
    @create-bookmark="emit('createBookmark')"
    @show-commentator="(lineId, commentaryBookId) => emit('showCommentator', lineId, commentaryBookId)"
    @show-all-commentaries="(lineId) => emit('showAllCommentaries', lineId)"
    @open-link="(id, lineIndex, title) => emit('openLink', id, lineIndex, title)"
    @update:note-tool-armed="(armed) => emit('update:noteToolArmed', armed)"
  />
</template>
