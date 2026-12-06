<script setup lang="ts">
// The masechet as printed, drawn by the shared Pages view (PagedViewHost): each daf of the talmud-bavli-project's daf
// layout is one fixed page (dafLayout.ts openDafSource). Zoom, fit, paper, scroll/spread, windowed drawing and windowed
// data (a daf's file is fetched only when its page is drawn) are the Pages view's own, as for the book's Pages view.
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import PagedViewHost from '@/components/pagedView/PagedViewHost.vue'
import { PAGES_ZOOM_MIN, useZoomHandler } from '@/composables/useZoom'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { findBooksByName, getLineIds } from '@/webview-host/seforimApi'
import type { LinesTable } from '../lines/linesTable'
import type { BookViewLinesBookmarkPoint } from '../lines/bookmarkPoint'
import type { Note } from '../lines/useBookViewNotes'
import { dafCommentaryTitles, openDafSource } from './dafLayout'
import BookViewNoteBubble from '../lines/BookViewNoteBubble.vue'

const props = defineProps<{
  folder: string
  /** The masechet's library title (its Rashi / Tosafot books are named after it). */
  bookTitle: string
  lines: LinesTable
  ensureLines: (start: number, end: number) => Promise<void>
  /** Deletes a note (the side bar's notes list). */
  deleteNote: (note: Note) => unknown
  updateNote: (note: Note, text: string) => Promise<void>
  initialLineIndex?: number
  initialScrollIndex?: number
  /** The line the commentary shows (this book's, or Rashi's / Tosafot's after a click on their words). */
  selectedLineId?: number | null
  fit?: PagedFit | null
  paper?: string
  scrollMode?: PagedScrollMode
  spread?: PagedSpreadMode
}>()

const emit = defineEmits<{
  /** The top line (the first gemara line of the top page): the TOC, breadcrumb and commentary follow it. */
  scrolled: [firstVisible: number, firstFull: number, isUserScroll: boolean]
  pageInfo: [info: { page: number; total: number; laidOut: number }]
  /** A word was clicked: its line (this book's for the gemara, the commentary book's for Rashi / Tosafot). */
  lineSelected: [lineId: number, isShiftClick: boolean]
}>()

const hostWindow = useHostWindow()

const settingsStore = useSettingsStore()
const bookViewStore = useBookViewStore()
const paneNavigation = usePaneNavigation()
const tabId = paneNavigation.activeTabId
const bookId = paneNavigation.activeTab.bookId!

const host = ref<InstanceType<typeof PagedViewHost> | null>(null)
const pagesElement = ref<HTMLElement | null>(null)

/** The book's zoom (shared with the lines and Pages views); a fit keeps its own here only. */
const fitZoom = ref<number | null>(null)
const zoom = computed({
  get: () => (props.fit && fitZoom.value != null ? fitZoom.value : bookViewStore.getLinesZoom(tabId, bookId)),
  set: (value: number) => bookViewStore.setLinesZoom(tabId, bookId, value),
})
watch(() => props.fit, (fit) => { if (!fit) fitZoom.value = null })
useZoomHandler({ zoom, target: pagesElement, keyboard: false, min: PAGES_ZOOM_MIN })

const opened = shallowRef<Awaited<ReturnType<typeof openDafSource>> | null>(null)
/** Where to open: the requested or saved line's daf. */
const initialPage = ref(0)
let topLine = props.initialLineIndex ?? props.initialScrollIndex ?? 0
watch(() => props.folder, async (folder) => {
  opened.value = null
  try {
    const source = await openDafSource(folder)
    initialPage.value = await source.pageOfLine(topLine)
    opened.value = source
  } catch (caught) { onOpenError(caught) }
}, { immediate: true })

// ── The top line, and jumps to a line (TOC, search, bookmarks, section steps) ────────────────────────────────
let topRequest = 0
/** A jump's own line and page: held as the current line while that page stays at the top (a section step reads it). */
let jumped: { line: number; page: number } | null = null
async function onTopBlock(page: number) {
  const request = ++topRequest
  if (jumped && jumped.page === page) {
    topLine = jumped.line
    emit('scrolled', topLine, topLine, false)
    return
  }
  jumped = null
  try {
    const line = await opened.value?.firstGemaraLine(page)
    if (request !== topRequest || line == null) return
    topLine = line
    emit('scrolled', line, line, true)
  } catch (caught) {
    console.error('[daf layout] reading the top line failed', page, caught)
  }
}

async function scrollToLine(lineIndex: number) {
  if (!opened.value) return
  try {
    const page = await opened.value.pageOfLine(lineIndex)
    topLine = lineIndex
    jumped = { line: lineIndex, page }
    await host.value?.jumpToBlock(page)
    // A target on the daf already at the top moves nothing, so no top-page report follows: report the line here,
    // or the next section step starts from the old line and lands on this one again.
    if (jumped?.line === lineIndex) emit('scrolled', lineIndex, lineIndex, false)
  } catch (caught) {
    console.error('[daf layout] jumping to a line failed', lineIndex, caught)
  }
}

// ── A note from the side bar: its daf at the top, its editor bubble on the line's first gemara word ─────────
const bubbleNote = shallowRef<Note | null>(null)
const bubbleRect = shallowRef<DOMRect | null>(null)
async function openNoteEditor(note: Note) {
  const index = props.lines.indexOfId(note.lineId)
  if (index == null) return
  await scrollToLine(index)
  // The daf's words arrive when its page is drawn: wait a few frames for the line's first word.
  let framesLeft = 60
  const open = () => {
    const word = host.value?.hostElement()?.querySelector<HTMLElement>(`.w[data-k="0"][data-i="${index}"]`)
    if (word) {
      bubbleNote.value = note
      bubbleRect.value = word.getBoundingClientRect()
      return
    }
    if (--framesLeft > 0) hostWindow.requestAnimationFrame(open)
    else console.error('[daf layout] the line of the note has no word on its daf', note.id, index)
  }
  open()
}
async function deleteFromBubble(note: Note) {
  await props.deleteNote(note)
}
function closeBubble() {
  bubbleNote.value = null
  bubbleRect.value = null
}

// ── Clicks: a word selects its line (gemara: this book's; Rashi / Tosafot: that commentary book's line) ──────
let commentaryBooks: Promise<Record<number, number>> | null = null
/** The Rashi / Tosafot book ids by tier, looked up once by their titles. */
function commentaryBookIds(): Promise<Record<number, number>> {
  commentaryBooks ??= (async () => {
    const titles = dafCommentaryTitles(props.bookTitle)
    const tiers = Object.keys(titles).map(Number)
    const ids = await findBooksByName(tiers.map((tier) => [{ title: titles[tier]! }]))
    return Object.fromEntries(tiers.map((tier, n) => [tier, ids[n] ?? 0]))
  })()
  return commentaryBooks
}

/** The clicked word's tier and line: its words stay marked while the commentary shows that line. */
const clicked = ref<{ k: number; i: number; lineId: number } | null>(null)

async function onClick(event: MouseEvent) {
  const word = (event.target as Element | null)?.closest?.('[data-i]') as HTMLElement | null
  if (!word) return
  const selection = hostWindow.getSelection()
  if (selection && !selection.isCollapsed) return
  const k = Number(word.dataset.k ?? 0)
  const i = Number(word.dataset.i)
  try {
    let lineId = 0
    if (k === 0) {
      await props.ensureLines(i, i + 1)
      lineId = props.lines.idAt(i)
    } else {
      const commentaryBookId = (await commentaryBookIds())[k]
      if (!commentaryBookId) { console.error('[daf layout] commentary book not found', { tier: k, title: props.bookTitle }); return }
      lineId = (await getLineIds(commentaryBookId, i, i + 1))[0] ?? 0
    }
    if (lineId <= 0) { console.error('[daf layout] no line id for a clicked word', { k, i }); return }
    clicked.value = { k, i, lineId }
    emit('lineSelected', lineId, event.ctrlKey || event.metaKey)
  } catch (caught) {
    console.error('[daf layout] selecting a clicked line failed', { k, i }, caught)
  }
}
useEventListener(pagesElement, 'click', onClick)

// ── The selected line's words, marked (one style rule in the window the view is drawn in) ────────────────────
const marked = computed<{ k: number; i: number } | null>(() => {
  const id = props.selectedLineId
  if (id == null) return null
  if (clicked.value?.lineId === id) return clicked.value
  const index = props.lines.indexOfId(id)
  return index != null ? { k: 0, i: index } : null
})
let markStyle: HTMLStyleElement | null = null
watch(marked, (mark) => {
  markStyle ??= hostWindow.document.head.appendChild(hostWindow.document.createElement('style'))
  markStyle.textContent = mark
    ? `.book-view-daf [data-k="${mark.k}"][data-i="${mark.i}"]{background:rgb(255 200 0 / 0.35)}`
    : ''
}, { immediate: true })
onBeforeUnmount(() => { markStyle?.remove(); markStyle = null })
const openSource = async () => opened.value!.source

function onOpenError(caught: unknown) {
  console.error('[daf layout] failed to open', props.folder, caught)
}

defineExpose({
  goToPage: (page: number) => host.value?.goToPage(page),
  thumbnailSource: () => host.value?.thumbnailSource(),
  /** The lines view's navigation calls, answered by the dafim. */
  scrollToLine: (lineIndex: number) => scrollToLine(lineIndex),
  scrollToLineId: (lineId: number, lineIndex?: number) => {
    const index = lineIndex ?? props.lines.indexOfId(lineId)
    if (index != null) void scrollToLine(index)
  },
  scrollToBookmarkPoint: (lineId: number, lineIndex: number) => scrollToLine(props.lines.indexOfId(lineId) ?? lineIndex),
  scrollToNoteRange: async (lineId: number) => {
    const index = props.lines.indexOfId(lineId)
    if (index != null) await scrollToLine(index)
  },
  readBookmarkPoint: (): BookViewLinesBookmarkPoint => ({ lineIndex: marked.value?.k === 0 ? marked.value.i : topLine, letterOffset: 0 }),
  readCurrentPosition: () => ({ lineIndex: topLine, fullLineIndex: topLine }),
  captureScrollPos: () => ({ scrollIndex: topLine, scrollOffset: 0 }),
  scrollerElement: () => host.value?.hostElement() ?? null,
  focusScroller: () => host.value?.hostElement()?.focus({ preventScroll: true }),
  retainedLineRanges: (): ReadonlyArray<readonly [number, number]> => (marked.value?.k === 0 ? [[marked.value.i, marked.value.i + 1]] : []),
  onLinesTextEvicted: (_lineIds: number[]) => {},
  /** A note from the side bar: its line's daf at the top. */
  editNote: (note: Note) => openNoteEditor(note),
  deleteNote: (note: Note) => props.deleteNote(note),
  /** The export reads the book's flowing lines, which this view does not draw. */
  pasteAllIntoWord: async (_requestId?: string, _isCancelled?: () => boolean): Promise<{ failedHtml?: string }> => {
    const error = new Error('Export to Word reads the lines or Pages view; the daf layout has no flowing text to export')
    console.error('[daf layout]', error)
    throw error
  },
  scrollerApi: () => null,
})
</script>

<template>
  <PagedViewHost
    v-if="opened"
    ref="host"
    :key="folder"
    class="book-view-daf"
    :document-key="`daf-layout:${folder}`"
    :open-source="openSource"
    :layout-store="opened.layoutStore"
    :zoom="zoom"
    :fit="fit"
    :paper="paper"
    :flat="settingsStore.bookFlatPages"
    :scroll-mode="scrollMode"
    :spread="spread"
    :initial-block="initialPage"
    :on-open-error="onOpenError"
    @top-block="onTopBlock"
    @page-info="emit('pageInfo', $event)"
    @zoom-change="(percent: number) => (fitZoom = percent)"
    @vue:mounted="pagesElement = host?.hostElement() ?? null"
  />
  <BookViewNoteBubble
    v-if="bubbleNote && bubbleRect"
    :key="bubbleNote.id"
    :note="bubbleNote"
    :anchor-rect="bubbleRect"
    :backdrop-area="pagesElement?.closest<HTMLElement>('.book-view') ?? null"
    :update-note="updateNote"
    :delete-note="deleteFromBubble"
    @close="closeBubble"
    @deleted="closeBubble"
  />
</template>
