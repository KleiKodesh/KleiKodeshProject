<script setup lang="ts">
/**
 * The text of a commentary panel's single mode: the lines view (BookViewLinesBase) on the
 * commentary's own book, with that book's TOC (a copy's source, the scrollbar's label and
 * landmarks). One instance per book: its owner keys it on the book.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { cleanTextFlagsFor } from '@/utils/hebrewTextProcessing'
import { showToast } from '@/composables/useToast'
import { useBookViewStore } from '@/stores/bookViewStore'
import { updateBookBookmarks } from '@/stores/bookBookmarks'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import BookViewLinesBase from '../lines/BookViewLinesBase.vue'
import { bookmarkFromPoint } from '../lines/bookmarkPoint'
import { buildAltTocLineLabels } from '../toc/altTocTextLabels'
import { useToc } from '../toc/useBookViewToc'
import { useBookCleanTextOptions } from '../useBookCleanTextOptions'
import type { CommentaryPanel } from './useCommentaryPanelSlot'

const props = defineProps<{
  panel: CommentaryPanel
  bookId: number
  /** The panel's search bar is open on this panel: its results are marked. */
  searchActive: boolean
  /** The search bar floats over the top of this panel (its own bar). */
  searchBarVisible: boolean
  minZoom?: number
  /** The focus was in the text this one replaces: it goes on here. */
  takesFocus?: boolean
}>()
const emit = defineEmits<{
  'toggle-search': []
  'open-book': [bookId: number, lineIndex: number]
}>()

const { t } = useI18n()
const { single } = props.panel
const { table } = single
const openingPlace = single.openingPlace()

const {
  tocEntries, tocLoaded, tocLabelSections, tocLabelPrintingNumbers,
  getActiveTocEntry, getActiveAltTocEntry, getTocPath, getAltTocPaths,
} = useToc(() => props.bookId, () => single.bookTitle.value)
const altTocLabelMap = computed(() => buildAltTocLineLabels(tocLabelSections.value, tocLabelPrintingNumbers.value))

// ── The look: the panel's zoom, the clean text chosen for the book beside it ──
const bookViewStore = useBookViewStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
// A view with no library book of its own (the PDF viewer, FastDocView) keeps its zoom under 0.
const hostBookId = paneNavigation.activeTab.bookId ?? 0
const zoom = computed({
  get: () => bookViewStore.getCommentaryZoom(tabId, hostBookId, props.panel.slot),
  set: (value: number) => bookViewStore.setCommentaryZoom(tabId, hostBookId, props.panel.slot, value),
})
const cleanTextOptions = useBookCleanTextOptions()
const cleanTextFlags = computed(() => cleanTextFlagsFor(cleanTextOptions.value, true))

const base = ref<InstanceType<typeof BookViewLinesBase> | null>(null)
let detachText: (() => void) | null = null
onMounted(() => { if (base.value) detachText = single.attachText(base.value) })
onBeforeUnmount(() => detachText?.())

function onScrolled(_firstVisible: number, firstFull: number) {
  // Until its first window is on screen the scroller stands nowhere yet.
  if (!base.value || base.value.isPositionSaveHeld()) return
  const position = base.value.savablePosition()
  if (position) single.onScrolled(position.scrollIndex, position.scrollOffset, firstFull)
}

/** A jump (a search match, Home / End) is reported where it came to rest: its scrolls are held above. */
function onMoveEnd() {
  const position = base.value?.savablePosition()
  const live = base.value?.readCurrentPosition()
  if (position && live) single.onScrolled(position.scrollIndex, position.scrollOffset, live.fullLineIndex)
}

/** The TOC path of a line of the commentary. */
function tocPathAt(lineIndex: number): string | undefined {
  const entry = getActiveTocEntry(lineIndex)
  return entry ? getTocPath(entry) : undefined
}

/** A bookmark in the commentary's own book: the selection, or the top of the view. */
function createBookmark() {
  const point = base.value?.readBookmarkPoint() ?? null
  const line = table.lines.value.at(point?.lineIndex ?? single.topLineIndex.value)
  const bookmark = line ? bookmarkFromPoint({ id: line.id, lineIndex: line.lineIndex }, point, tocPathAt(line.lineIndex)) : null
  if (!bookmark) {
    showToast(t('bookView.link.noLine'), { variant: 'error' })
    return
  }
  updateBookBookmarks(props.bookId, (stored) => [...stored, bookmark]).then(
    () => showToast(t('bookView.bookmarks.added', { title: single.bookTitle.value })),
    () => showToast(t('bookView.bookmarks.addFailed'), { variant: 'error' }),
  )
}
</script>

<template>
  <BookViewLinesBase
    ref="base"
    v-model:zoom="zoom"
    :book-id="bookId"
    :book-title="single.bookTitle.value"
    :min-zoom="minZoom"
    :font-px="panel.commentaryFontPx.value"
    :clean-text-flags="cleanTextFlags"
    :current-toc-path="() => tocPathAt(single.topLineIndex.value)"
    :leaves-focus-on-open="!takesFocus"
    without-commentators-menu
    :lines="table.lines.value"
    :lines-revision="table.linesRevision.value"
    :ensure-lines="table.ensureLines"
    :read-lines="table.readLines"
    :line-decorations="table.lineDecorations"
    :initial-scroll-index="openingPlace?.lineIndex"
    :initial-scroll-offset="openingPlace?.offsetPx"
    :alt-toc-label-map="altTocLabelMap"
    :search-bar-visible="searchBarVisible"
    :search-query="searchActive ? single.search.highlightQuery.value : ''"
    :search-words="single.search.highlightWords.value"
    :search-match-lines="single.search.matches.value"
    :current-match-line-index="searchActive ? single.search.currentMatchLineIndex.value : undefined"
    :current-match-occurrence="searchActive ? single.search.currentMatchOccurrence.value : undefined"
    :get-active-toc-entry="getActiveTocEntry"
    :get-active-alt-toc-entry="getActiveAltTocEntry"
    :get-toc-path="getTocPath"
    :get-alt-toc-paths="getAltTocPaths"
    :toc-entries="tocEntries"
    :toc-loaded="tocLoaded"
    :book-has-teamim="table.hasTeamim.value"
    book-is-commentary
    :book-protection="table.protection.value"
    :publisher-banner="table.publisherBanner.value"
    @scrolled="onScrolled"
    @moveend="onMoveEnd"
    @ctrl-f="emit('toggle-search')"
    @create-bookmark="createBookmark"
    @open-link="(id, lineIndex) => emit('open-book', id, lineIndex ?? 0)"
  />
</template>
