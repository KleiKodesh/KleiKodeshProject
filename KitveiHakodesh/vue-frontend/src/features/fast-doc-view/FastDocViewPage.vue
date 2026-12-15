<script setup lang="ts">
import { fastDocViewEdit, type FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { typedServiceError } from '@/webview-host/serviceClient'
import { useTabFindBar } from '@/composables/useTabFindBar'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { applyRevealScroll, futureScrollTop, lineHeightOf, revealScroll } from './fastDocViewReveal'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, onScopeDispose, ref, watch, watchEffect } from 'vue'
import { useDebounceFn, useEventListener, useStyleTag } from '@vueuse/core'
import { useWorkspaceDisplayRef } from '@/composables/useWorkspaceDisplayRef'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { WindowedScroller } from 'vue-windowed-scroller'
import SplitPane from '@/components/SplitPane.vue'
import ReaderSideBar from '@/components/sideBar/ReaderSideBar.vue'
import SideBarSearchResults from '@/components/sideBar/SideBarSearchResults.vue'
import type { ReaderSideMode } from '@/components/sideBar/readerSideBarTypes'
import { IconTextBulletListTree16Regular, IconSearch16Regular } from '@iconify-prerendered/vue-fluent'
import MessageBanner from '@/components/MessageBanner.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useScopedKeys } from '@/composables/useTextSelectionKeys'
import { useVirtualizedTextSelection } from '@/composables/useVirtualizedTextSelection'
import { paperSurface } from '@/components/pagedView/paperSurface'
import { fastDocViewPaperColors } from './fastDocViewPaperColors'
import { useZoomHandler, zoomIn, zoomOut, PAGES_ZOOM_MIN, ZOOM_CONFIG } from '@/composables/useZoom'
import { useSettingsStore } from '@/stores/settingsStore'
import { useBookViewStore, type OutlineBridge, type PdfOutlineEntry } from '@/stores/bookViewStore'
import { useFastDocViewCommands } from '@/composables/fastDocViewCommands'
import { useTabStore } from '@/stores/tabStore'
import { fastDocViewApi, parseFastDocViewOpenFailure } from '@/webview-host/fastDocViewApi'
import { cancelLocalFileConversion, openFileInDefaultApp, openUrlInSystemBrowser, openLocalFile } from '@/webview-host/bridge'
import { useI18n } from 'vue-i18n'
import { showToast } from '@/composables/useToast'
import { isLibraryAppLink, parseBookLink, parseSearchLink, type ParsedBookLink } from '@/utils/appDeepLink'
import { useHostSearchStore } from '@/stores/hostSearchStore'
import type { ConversionActionState } from '@/components/ConversionActionButton.vue'
import { useFastDocViewDocument } from './useFastDocViewDocument'
import { useFastDocViewEmbeddedFonts, withoutEmbeddedFonts } from './useFastDocViewEmbeddedFonts'
import { buildFastDocViewOutline, type FastDocViewOutlineNode } from './fastDocViewOutline'
import FastDocViewToolbar from './FastDocViewToolbar.vue'
import FastDocViewRibbon from './ribbon/FastDocViewRibbon.vue'
import FastDocViewFontDialog from './FastDocViewFontDialog.vue'
import FastDocViewParagraphDialog from './FastDocViewParagraphDialog.vue'
import { useFastDocViewStyles } from './useFastDocViewStyles'
import { useFastDocViewParagraph } from './useFastDocViewParagraph'
import { UNDERLINE_STYLES } from './fastDocViewFontChoices'
import { useFastDocViewFormatting } from './useFastDocViewFormatting'
import { useFastDocViewClipboard } from './useFastDocViewClipboard'
import FastDocViewPasteOptions from './FastDocViewPasteOptions.vue'
import FastDocViewDetailsDialog from './FastDocViewDetailsDialog.vue'
import FastDocViewNoteEditor from './FastDocViewNoteEditor.vue'
import FastDocViewNoteOptionsDialog from './FastDocViewNoteOptionsDialog.vue'
import type { FastDocViewNoteKind, FastDocViewNoteKindProperties, FastDocViewNoteProperties } from '@/webview-host/notebooksApi'
import FastDocViewToc, { type FastDocViewTocState } from './FastDocViewToc.vue'
import ReadingSearchBar from '@/components/ReadingSearchBar.vue'
import { useWindowedRowLanding } from '@/composables/useWindowedRowLanding'
import { domPosition } from '@/features/notebooks/notebookDomText'
import type { WindowedScrollerApi, WindowedScrollerMoveSource } from 'vue-windowed-scroller'
import { slotForSearchMode, type CommentarySlot, type SearchMode } from '@/components/readingSearchModes'
import { useFastDocViewSearch, type FastDocViewMatch } from './useFastDocViewSearch'
import { useFastDocViewSearchResults } from './useFastDocViewSearchResults'
import { fastDocViewDisplayHtml } from './fastDocViewDisplayHtml'
import { useFastDocViewCopy } from './useFastDocViewCopy'
import ContextMenu from '@/components/ContextMenu.vue'
import SelectionToolbar from '@/components/SelectionToolbar.vue'
import { useContextMenuLongPress } from '@/composables/useContextMenuLongPress'
import { useFastDocViewContextMenu } from './useFastDocViewContextMenu'
import { useFastDocViewSpelling } from './useFastDocViewSpelling'
import { useFastDocViewFindReplace } from './useFastDocViewFindReplace'
import { IconTextCaseTitle16Regular, IconTextWholeWord16Regular, IconCodeText16Regular, IconChevronRight16Regular, IconArrowSwap16Regular } from '@iconify-prerendered/vue-fluent'
import WordLinkTooltip from '@/features/book-view/lines/WordLinkTooltip.vue'
import { useLinkPreviewTooltip } from '@/features/book-view/lines/useWordLinkTooltip'
import FastDocViewNotesPane, { fastDocViewNoteKey } from './FastDocViewNotesPane.vue'
import FastDocViewPagedView from './FastDocViewPagedView.vue'
import FastDocViewBlock from './FastDocViewBlock.vue'
import { useFastDocViewBlockHtml } from './useFastDocViewBlockHtml'
import PagedThumbnails from '@/components/pagedView/PagedThumbnails.vue'
import IconPdfThumbnails from '@/features/pdf-reader/icons/IconPdfThumbnails.vue'
import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import { useFastDocViewPictures } from './useFastDocViewPictures'
import { isSavedForFile } from './fastDocViewFileKey'
import { FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST, useFastDocViewNotes, type FastDocViewIndexedNote } from './useFastDocViewNotes'
import { logged } from '@/utils/errorLog'
import ReadAloudPanel from '@/components/readAloud/ReadAloudPanel.vue'
import { useReadAloud } from '@/composables/readAloud/useReadAloud'
import { useReadAloudHighlight } from '@/composables/readAloud/useReadAloudHighlight'
import type { FastDocViewEditingSession } from './fastDocViewEditing'
import { BLOCK_ROW, blockNoteReferences, rowBlock } from './fastDocViewEditableParts'
import { useFastDocViewEditor } from './useFastDocViewEditor'
import DocumentCommentaryShell from '@/features/book-view/commentary/DocumentCommentaryShell.vue'
import { useFastDocViewPagedEditing } from './useFastDocViewPagedEditing'

const props = defineProps<{
  /** Editing mode (a notebook): the session's file, its blocks drawn editable (fastDocViewEditing). Absent: a reader tab. */
  editing?: FastDocViewEditingSession
}>()
/** The one switch for editable drawing: the blocks' HTML (drawn-only parts locked) and their text roots follow it together. */
const isEditable = !!props.editing
// The window this is drawn in (an extra app window draws its own, hostWindow.ts).
const hostWindow = useHostWindow()

/** The document details dialog (opened from the toolbar's "more" menu). */
const detailsOpen = ref(false)
const paneNavigation = usePaneNavigation()
const tabStore = useTabStore()
const settingsStore = useSettingsStore()
const tabId = paneNavigation.activeTabId
// Read once: AppPageView keys this page by tab and file, so another file remounts it.
// (editing mode: the session's file - its owner keys this page by it)
const filePath = props.editing?.filePath ?? paneNavigation.activeTab.localFilePath ?? null

const windowedScroller = ref<InstanceType<typeof WindowedScroller> | null>(null)
const scrollerElement = ref<HTMLElement | null>(null)
const renderedRange = computed(() => windowedScroller.value?.renderedRange ?? { start: 0, end: 0 })
/** The document as pages (the paged view, FastDocViewPagedView) instead of one continuous column; per tab. */
const pagesView = ref(true)
const pagedView = ref<InstanceType<typeof FastDocViewPagedView> | null>(null)
/** The Pages view's scrolling element (null until its pages opened). */
const pagedHostElement = computed(() => pagedView.value?.hostElement() ?? null)

/** Editing mode's editor (made below, once the scroller's pieces exist). */
let editor: ReturnType<typeof useFastDocViewEditor> | null = null
// The retained ranges are read only when blocks are stored, after setup has run.
const fastDocument = useFastDocViewDocument({
  api: fastDocViewApi,
  // editing mode: the copy's owner brings a lost copy back; a block with typing not sent keeps its drawing
  recoverCopy: props.editing ? (documentId) => props.editing!.recoverCopy(documentId) : undefined,
  isBlockHeld: (index) => editor?.isBlockHeld(index) ?? false,
  retainedRanges: () => {
    const ranges: (readonly [number, number])[] = [[renderedRange.value.start, renderedRange.value.end]]
    for (const index of scrollerPins.value) ranges.push([index, index + 1])
    const selection = selectedRowIndexRange()
    if (selection) ranges.push([selection.firstRowIndex, selection.lastRowIndex + 1])
    return ranges
  },
})

const { pinnedRowIndexes, selectedRowIndexRange } = useVirtualizedTextSelection(
  scrollerElement,
  () => `${fastDocument.contentVersion.value}:${fastDocument.blockCount.value}`,
)
// Editing on the scroller: its viewport is the one editing host; the selection's rows stay pinned (above).
/** Editing mode's host: the view shown (the continuous view's scroller, or the Pages view's). */
const editingHost = computed(() => pagesView.value ? pagedHostElement.value : scrollerElement.value)
/** The copy of a block to work in: the Pages view's choice (a page-cut block is drawn twice); undefined in the continuous view. */
const editingBlockElement = (index: number) => pagesView.value ? pagedEditing?.blockElement(index) ?? null : undefined
// The Pages view is edited the same way: the same editor, on the pages (useFastDocViewPagedEditing).
const pagedEditing = props.editing ? useFastDocViewPagedEditing({
  host: pagedHostElement,
  editor: () => editor,
  pages: () => pagesView.value ? pagedView.value : null,
  onBlocksChanged: fastDocument.onBlocksChanged,
}) : null
if (props.editing) {
  editor = useFastDocViewEditor({
    session: props.editing,
    fastDocument,
    host: editingHost,
    blockElement: editingBlockElement,
    copyShowing: (index, offset) => pagesView.value ? pagedEditing?.copyShowing(index, offset) ?? null : undefined,
    revealIndex: (index) => {
      if (pagesView.value) void pagedView.value?.jumpToBlock(index)
      else windowedScroller.value?.revealIndex(index)
    },
    scrollToIndex: (index, align) => {
      Promise.resolve(pagesView.value ? pagedView.value?.jumpToBlock(index) : windowedScroller.value?.scrollToIndex(index, { align }))
        .catch((error: unknown) => console.error('[FastDocView] scrolling to a row failed', { index, align, error }))
    },
  })
}
/** Editing mode's formatting bar under the toolbar (a view setting, kept). */
const formatBarVisible = computed(() => !!editor && settingsStore.fastDocViewFormatBar)
/** Editing mode's formatting: the bar's state (the selection's looks, the paragraph's style) and the editing keys. */
const formatting = editor ? useFastDocViewFormatting({
  editor,
  host: editingHost,
  headings: fastDocument.headings,
  contentVersion: () => fastDocument.contentVersion.value + fastDocument.refetchVersion.value,
  barShown: () => formatBarVisible.value,
}) : null
// Home > Paragraph: the paragraph's look at the selection, lists, alignment, direction, spacing, shading, borders, the dialog
const paragraph = editor ? useFastDocViewParagraph({
  editor,
  host: editingHost,
  // a block gone (an undo, a join) or known as no paragraph (an endnote row's number past the body): no look, not
  // asked (the service answers null for one it refuses, as a race between the caret and an edit may still ask)
  looksOf: props.editing?.paragraphLooks ? (block, offset) => {
    if (block < 0 || block >= fastDocument.blockCount.value) return Promise.resolve(null)
    const kind = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.kind : undefined
    if (kind !== undefined && kind !== 'paragraph' && kind !== 'table') return Promise.resolve(null)
    return props.editing!.paragraphLooks!(block, offset)
  } : undefined,
  contentVersion: () => fastDocument.contentVersion.value + fastDocument.refetchVersion.value,
}) : null
// Home > Styles: the document's Quick Style gallery, the paragraph's style lit, a pick over the selection
const styles = editor && paragraph ? useFastDocViewStyles({
  editor,
  paragraph,
  quickStyles: props.editing?.quickStyles ? () => props.editing!.quickStyles!() : undefined,
}) : null
// Home > Clipboard: paste (intercepted, rich HTML as docx runs), the paste options, the Format Painter
const clipboard = editor && formatting ? useFastDocViewClipboard({ editor, formatting, host: editingHost }) : null
/** The rows kept mounted: the selection's ends, and in editing mode the caret's row (a collapsed selection pins nothing). */
const scrollerPins = computed(() => {
  const caret = editor?.caretBlock.value
  return caret == null || pinnedRowIndexes.value.includes(caret) ? pinnedRowIndexes.value : [...pinnedRowIndexes.value, caret]
})

// ── Position and zoom (per tab, in TabState) ─────────────────────────────────
const initialIndex = ref<number | undefined>(undefined)
/** The Pages view's zoom follows the window ('auto' by default, as the PDF viewer); null = the reader's own zoom (a typed / stepped / wheel zoom). */
const pagesFit = ref<PagedFit | null>('auto')
const pagesPaper = ref<string>('theme')   // 'theme', 'white' or a custom colour ("#rrggbb")
/** How the pages are arranged (one column / wrapped / snapping; one page or two side by side), per tab. */
const pagesScroll = ref<PagedScrollMode>('vertical')
const pagesSpread = ref<PagedSpreadMode>('none')
function setPagesScroll(mode: PagedScrollMode) {
  pagesScroll.value = mode
  void patchTabState({ fastDocViewPagesScroll: mode })
}
function setPagesSpread(mode: PagedSpreadMode) {
  pagesSpread.value = mode
  void patchTabState({ fastDocViewPagesSpread: mode })
}
function setPagesFit(fit: PagedFit) {
  pagesFit.value = fit
  void patchTabState({ fastDocViewPagesFit: fit })
}
/** The paper on the flowing view too (the Pages view's pages take it themselves). */
const flowPaper = computed(() => paperSurface(pagesPaper.value, fastDocViewPaperColors))
function setPagesPaper(paper: string) {
  pagesPaper.value = paper
  void patchTabState({ fastDocViewPagesPaper: paper })
}
/** The Pages view changed the zoom to fit the window: shown and kept like any zoom, the fit stays. */
function onPagedZoomChange(percent: number) {
  zoom.value = percent
  void saveZoom()
}
/** The reader's own zoom ends a fit (the dropdown then shows none chosen). */
function endPagesFit() {
  if (pagesFit.value === null) return
  pagesFit.value = null
  void patchTabState({ fastDocViewPagesFit: 'manual' })
}
/** The Pages view's exact saved reading position (page start + px below it), used when it is for the block opened at. */
const initialPagedAnchor = ref<{ block: number; offset: number; delta: number } | null>(null)
const initialOffsetPx = ref(0)
const zoom = ref<number>(ZOOM_CONFIG.DEFAULT)
const stateReady = ref(false)
/** The Pages view's page at the top and its page count (the toolbar's page box). */
const pagedPage = ref(1)
const pagedPageCount = ref(1)
/** Pages the Pages view has laid out (from the first): the thumbnails exist for these. */
const pagedLaidOut = ref(0)
/** Switches between the continuous column and pages at the block the reader is at. */
async function togglePagesView() {
  const block = pagesView.value ? pagedView.value?.topBlock() : windowedScroller.value?.readFirstVisible(0)?.index
  initialIndex.value = block ?? initialIndex.value ?? 0
  initialOffsetPx.value = 0
  initialPagedAnchor.value = null
  pagesView.value = !pagesView.value
  await patchTabState({ fastDocViewPagesView: pagesView.value, fastDocViewBlockIndex: initialIndex.value, fastDocViewBlockOffset: 0, fastDocViewPagedAnchor: undefined, fastDocViewFile: filePath ?? undefined })
}
/** A clean-text / divine-name change remounts the Pages view (its key): it reopens at the block the reader is on now. */
watch(() => `${settingsStore.censorCacheKey}|${settingsStore.cleanTextFlags}`, () => {
  if (!pagesView.value) return
  initialIndex.value = pagedView.value?.topBlock() ?? initialIndex.value
  initialPagedAnchor.value = null
}, { flush: 'pre' })
/** The pages' exact reading position is the tab's (its block is the continuous view's too: that view opens there). */
const savePagedPosition = useDebounceFn((anchor: { block: number; offset: number; delta: number }) => {
  if (!pagesView.value) return                                    // switched back meanwhile: the continuous view saves its own
  initialIndex.value = anchor.block
  firstVisibleIndex.value = anchor.block                          // the TOC's current heading follows the pages too
  void patchTabState({ fastDocViewBlockIndex: anchor.block, fastDocViewBlockOffset: 0, fastDocViewPagedAnchor: anchor, fastDocViewFile: filePath ?? undefined })
}, 400)

/**
 * Tab view state writes, one at a time: each reads the stored state and writes it back with its
 * fields, so two interleaved writers (position, zoom, notes layout) would drop each other's.
 */
let tabStateWrites: Promise<void> = Promise.resolve()
function patchTabState(patch: Record<string, unknown>): Promise<void> {
  tabStateWrites = tabStateWrites.then(async () => {
    const existing = (await tabStore.getTabViewState(tabId)) ?? {}
    tabStore.setTabViewState(tabId, { ...existing, ...patch })
  }).catch(logged('FastDocViewPage: patchTabState'))
  return tabStateWrites
}

/** Saves where the reader is now (block + offset) into the tab's view state. */
async function savePositionNow() {
  const first = windowedScroller.value?.readFirstVisible(0)
  if (!first) return
  await patchTabState({
    fastDocViewBlockIndex: first.index,
    fastDocViewBlockOffset: Math.round(first.offsetWithinRow),
    fastDocViewPagedAnchor: undefined,
    fastDocViewFile: filePath ?? undefined,
  })
}

// Zoom, the book view's model: the text (its lines) and the notes (its commentary) each keep
// their own per-tab zoom. Ctrl+wheel / trackpad pinch / touch pinch, and Ctrl+= / - / 0 with the
// focus inside a pane, zoom that pane only (useZoomHandler on each scroller); the toolbar buttons,
// and the keys with the focus elsewhere in the page, step both, each from its own value.
const notesZoom = ref<number>(ZOOM_CONFIG.DEFAULT)
async function saveZoom() {
  await patchTabState({
    fastDocViewZoom: zoom.value !== ZOOM_CONFIG.DEFAULT ? zoom.value : undefined,
    fastDocViewNotesZoom: notesZoom.value !== ZOOM_CONFIG.DEFAULT ? notesZoom.value : undefined,
  })
}
function setZoom(value: number) {
  endPagesFit()
  zoom.value = value
  void saveZoom()
}
function setNotesZoom(value: number) {
  notesZoom.value = value
  void saveZoom()
}
function zoomBoth(step: (current: number) => number) {
  endPagesFit()
  zoom.value = step(zoom.value)
  notesZoom.value = step(notesZoom.value)
  void saveZoom()
}
/** Ctrl+wheel / pinch zoom here: percentage points per wheel-delta unit (the shared default of 1 was too sensitive). */
const FAST_DOC_WHEEL_SENSITIVITY = 0.5
const zoomModel = computed({ get: () => zoom.value, set: setZoom })
/** The Pages view zooms out further than the text (whole pages, many at once). */
const zoomMin = computed(() => (pagesView.value ? PAGES_ZOOM_MIN : ZOOM_CONFIG.MIN))
useZoomHandler({ zoom: zoomModel, target: computed(() => pagesView.value ? pagedView.value?.hostElement() ?? null : scrollerElement.value), keyboard: true, min: zoomMin, wheelSensitivity: FAST_DOC_WHEEL_SENSITIVITY })
const notesPaneRef = ref<{
  scrollerElement: HTMLElement | null
  renderedRange: () => { start: number; end: number }
  windowedScroller: () => WindowedScrollerApi | null
} | null>(null)
const notesScrollerElement = computed(() => notesPaneRef.value?.scrollerElement ?? null)
const notesZoomModel = computed({ get: () => notesZoom.value, set: setNotesZoom })
useZoomHandler({ zoom: notesZoomModel, target: notesScrollerElement, keyboard: true, wheelSensitivity: FAST_DOC_WHEEL_SENSITIVITY })
const fontPx = computed(() => (zoom.value / 100) * (settingsStore.fontSize / 100) * 15)

// Page text width: each block's column is as wide as its section's text area in Word (page
// width minus margins), scaled by how much larger than the document's own default size the
// text is shown - so lines break at the same words at any zoom. A narrow pane fills its width.
/** The document's default font size in px (the library stylesheet's .word-document size; Word's 12 pt without one). */
const documentFontPx = computed(() => {
  const match = /\.word-document\s*\{[^}]*font-size:\s*([\d.]+)pt/.exec(fastDocument.summary.value?.stylesheet ?? '')
  const points = match ? Number(match[1]) : 12
  return (points > 0 ? points : 12) * (96 / 72)
})
/** The column style of block `index`: its section's width (twips / 15 = CSS px at 96 dpi) at the text's scale. */
function blockColumnStyle(index: number): Record<string, string> | undefined {
  // The document's own text width is the only margin (plus the page's fixed gutter); the book
  // view's column width and padding never apply here. "Ignore document margins" (global): the
  // text takes the lines view's max column width setting - for the text and, through this same
  // function, the notes pane.
  // A file with no page width of its own (.txt, a web archive without one) takes the book view's
  // reading-column width too, instead of the whole pane.
  const twips = settingsStore.fastDocViewIgnoreMargins ? undefined : fastDocument.textWidthTwipsAt(index)
  if (twips == null) return { '--fast-doc-view-column-max-width': 'var(--lines-content-max-width, none)' }
  const widthPx = (twips / 15) * textScale.value
  return { '--fast-doc-view-column-max-width': `calc(${widthPx.toFixed(1)}px + 2 * var(--fast-doc-view-column-padding))` }
}
/**
 * How much larger than the document's own sizes its text is shown. The library writes Word's
 * absolute sizes (pt: font sizes, indents, spacing, table widths), so the block's text is laid out
 * at the document's sizes and CSS-zoomed as a whole: every size scales together (a 16 pt heading
 * stays 16/12 of 12 pt body) and, with the column scaled the same, lines break at the same words.
 */
const textScale = computed(() => fontPx.value / documentFontPx.value)
const blockTextStyle = computed(() => ({ zoom: String(textScale.value), fontSize: `${documentFontPx.value}px` }))
/**
 * Space above the first block and below the last one (not a paged view - just the scroller's ends).
 * With margins ignored, a small fixed padding; otherwise the document's top margin (first section)
 * above and bottom margin (last section) below, at the text's scale - 24px when the file does not say.
 */
function scrollerEndPadding(twips: number | undefined): string {
  if (settingsStore.fastDocViewIgnoreMargins || twips == null) return '24px'
  return `${((twips / 15) * textScale.value).toFixed(1)}px`
}
const scrollerEndsStyle = computed(() => ({
  '--fast-doc-view-scroller-start-padding': scrollerEndPadding(fastDocument.topMarginTwips.value),
  '--fast-doc-view-scroller-end-padding': scrollerEndPadding(fastDocument.bottomMarginTwips.value),
}))

// The book view's text context menu, with the items a Word document can serve (useFastDocViewContextMenu).
const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
// editing mode: select all is the editor's (the whole document, not only the mounted rows)
const contextMenu = useFastDocViewContextMenu({
  selectAllInContainer: () => editor ? editor.selectAll() : selectAllInContainer(),
  paneNavigation,
  copySelection: editor ? () => editor!.copySelection() : undefined,
  editing: editor ? { cut: () => editor!.cutSelection(), paste: (text) => editor!.pasteText(text), pasteRich: clipboard ? () => clipboard.pasteFromClipboard() : undefined } : undefined,
})
// editing mode: Hebrew spell checking of the mounted rows; a misspelled word's suggestions head the menu
const spelling = editor ? useFastDocViewSpelling({ host: editingHost, blockElement: editingBlockElement, editor, onSpliced: fastDocument.onSpliced }) : null
const contextMenuItems = computed(() => spelling && spelling.menuItems.value.length > 0 ? [...spelling.menuItems.value, ...contextMenu.items] : contextMenu.items)
async function onScrollerContextMenu(event: MouseEvent): Promise<void> {
  event.preventDefault()
  // a newer menu request took over while the suggestions came: that one shows
  if (spelling && !(await spelling.prepareMenu(event.clientX, event.clientY))) return
  void contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
}
const { selectAllInContainer, isSelectAll: isContinuousSelectAll } = useScopedKeys(scrollerElement, {
  onCtrlF: () => openSearch(),
  onCtrlShiftV: () => contextMenu.onPasteIntoWord(),
  onCtrlShiftC: () => contextMenu.onSearchInRepository(),
})
useContextMenuLongPress(scrollerElement, (event) => {
  void (async () => {
    if (spelling && !(await spelling.prepareMenu(event.clientX, event.clientY))) return
    await contextMenuRef.value?.showAtPosition(event.clientX, event.clientY)
  })().catch(logged('FastDocViewPage: long-press menu'))
})

// In-document search (Ctrl+F): the book view's own search bar (ReadingSearchBar, floating over
// the text) and its behaviour; only the hit source differs - the service finds hit blocks (and how
// many matches each holds) in bounded steps. Matches are highlighted inside the rendered blocks only. Closing the bar keeps
// the query for the next open, as in the book view.
const searchVisible = ref(false)
// A folder search's hit opens with its query in the bar (fastDocViewPendingSearch): while the bar still holds that text, the search reads
// the same query language (wildcards, fuzzy words, several words) the folder search did, and the text marks the words it matched.
const openedSearch = ref<{ query: string; maxWordDistance: number; requireOrdered: boolean } | null>(null)
/** Editing mode's find / replace (made below, once the search and its shown state exist): the text search's step source. */
let findReplace: ReturnType<typeof useFastDocViewFindReplace> | null = null
const search = useFastDocViewSearch({
  api: fastDocViewApi,
  documentId: () => fastDocument.summary.value?.documentId,
  currentBlock: () => pagesView.value ? pagedView.value?.topBlock() ?? 0 : windowedScroller.value?.readFirstVisible(0)?.index ?? 0,
  language: (text) => (openedSearch.value && text.trim() === openedSearch.value.query ? openedSearch.value : null),
  isIndexComplete: () => fastDocument.isIndexComplete.value,
  reopenIfSourceChanged: fastDocument.reopenIfSourceChanged,
  // editing mode: find / replace's own search over the paragraphs' text (match case, whole word, regex)
  stepper: isEditable ? (documentId, text, from, max) => findReplace!.stepper(documentId, text, from, max) : undefined,
})
// The notes (footnotes, endnotes) are searched SEPARATELY, in the notes pane - as the book view
// searches its commentary panel apart from its lines. A match in a note is never a match on the
// block that references it: the reader could not be shown it there. The bar's mode switch picks
// the target (the text, or the notes pane while it is open), each with its own query and results.
const notesSearch = useFastDocViewSearch({
  api: fastDocViewApi,
  documentId: () => fastDocument.summary.value?.documentId,
  currentBlock: () => notesPaneRef.value?.windowedScroller()?.readFirstVisible(0)?.index ?? 0,
  scope: 'notes',
  language: (text) => (openedSearch.value && text.trim() === openedSearch.value.query ? openedSearch.value : null),
  isIndexComplete: () => fastDocument.isIndexComplete.value,
  reopenIfSourceChanged: fastDocument.reopenIfSourceChanged,
})
const searchMode = ref<SearchMode>('content')
// The bar's text and open state survive a tab switch (issue #416); put back once the document opened.
const findBar = useTabFindBar({ tabId, documentKey: filePath, query: search.query, visible: searchVisible,
  mode: searchMode, panelQuery: notesSearch.query, canRestoreMode: (mode) => mode === 'content' || (notesVisible.value && hasNotes.value) })
// Once the bar's text is no longer the opened query, the query language is dropped (retyping the same text later is a plain search).
watch([() => search.query.value, () => notesSearch.query.value], ([text, notesText]) => {
  const opened = openedSearch.value
  if (opened && text.trim() !== opened.query && notesText.trim() !== opened.query) openedSearch.value = null
})
/** The search bar's slot for the notes pane: where it sits (bottom, right, left). */
const notesSearchSlot = computed<CommentarySlot>(() =>
  effectiveNotesPlace.value === 'right' ? 'side' : effectiveNotesPlace.value === 'left' ? 'side-left' : 'bottom')
const isNotesSearch = computed(() => slotForSearchMode(searchMode.value) != null)
const activeSearch = computed(() => (isNotesSearch.value ? notesSearch : search))
/** The search bar was filled by a hit opened from the side panel: it shows without taking the focus (the panel keeps it). */
const searchKeepsFocus = ref(false)
function openSearch() {
  searchKeepsFocus.value = false
  searchVisible.value = true
}
function closeSearch() {
  searchVisible.value = false
  // back to the text shown (VS Code closeFindWidget: editor.focus()); in the Pages view its pages
  ;(editor ? editingHost.value : scrollerElement.value)?.focus({ preventScroll: true })
}
/**
 * The text scrolled: the block at the top is read at once, so the TOC's current heading keeps
 * up with a long scroll - it shows the reader where they are while they are still moving.
 */
function onScrollerScroll() {
  firstVisibleIndex.value = windowedScroller.value?.readFirstVisible(0)?.index ?? firstVisibleIndex.value
}

/**
 * The text stopped moving (the scroller's moveend): the block in view is saved as the tab's
 * position. A move the READER made (wheel, touch, keys, the scrollbar - told
 * by the scroller, so the page's own landings never count) also re-arms the search's first step
 * as in the book view, unpins the followed note and ends a heading-step run.
 */
function onScrollerMoveEnd(source: WindowedScrollerMoveSource) {
  firstVisibleIndex.value = windowedScroller.value?.readFirstVisible(0)?.index ?? firstVisibleIndex.value
  void savePositionNow()
  if (source !== 'reader') return
  followPinnedNote.value = null
  search.onReaderScroll()
  findReplace?.noteShown(null)       // the reader moved off the shown match: the next Replace shows the nearest first
  lastNavigatedHeadingId = null
}
// The book view's own landing (shared useWindowedRowLanding): a match never rests under the
// floating search bar, and lands at the edge the step travels toward.
const { scrollToLine: landOnFlowRow } = useWindowedRowLanding(
  () => windowedScroller.value as unknown as WindowedScrollerApi | null,
  () => searchVisible.value,
  () => {},
)
/** Lands on a block: the continuous view's landing, or in Pages view the block's page at the top (search, sections). */
function landOnRow(...args: Parameters<typeof landOnFlowRow>): Promise<unknown> {
  if (pagesView.value) return Promise.resolve(pagedView.value?.jumpToBlock(args[0]))
  return landOnFlowRow(...args)
}
// ── Read aloud ── the book view's (shared composables/readAloud): the toolbar button opens the panel
// and reads the selection, else from the top block in view; closing the panel stops. Blocks are fetched
// by the reader itself (a batch at a time), cleaned as shown. In Pages view it reads without following.
const readAloud = useReadAloud()
const readAloudOpen = ref(false)
const { word: readAloudWord } = useReadAloudHighlight(
  readAloud,
  () => (pagesView.value ? null : (windowedScroller.value as unknown as WindowedScrollerApi | null)),
  (blockIndex) => (pagesView.value ? Promise.resolve(false) : landOnFlowRow(blockIndex)),
)
/**
 * Where reading starts: the first word shown at the top of the screen - its block, and its
 * character in the block's text (the same text read aloud counts, readAloudSkip's `full`).
 * Found under points down the top of the view (caret at a point); falls back to the top block.
 */
function readingStartAt(): { block: number; char: number } {
  const viewport = pagesView.value ? pagedView.value?.hostElement() : windowedScroller.value?.scrollerElement
  const fallback = { block: pagesView.value ? (pagedView.value?.topBlock() ?? firstVisibleIndex.value) : firstVisibleIndex.value, char: 0 }
  if (!viewport) return fallback
  const doc = viewport.ownerDocument
  const v = viewport.getBoundingClientRect()
  const rowSelector = pagesView.value ? '.paged-block[data-block]:not(:has(> .paged-endnote))' : '[data-index]'
  for (let y = v.top + 6; y < v.top + v.height / 2; y += 10) {
    for (const fx of [0.5, 0.3, 0.7]) {
      const caret = caretAt(doc, v.left + v.width * fx, y)
      if (!caret || caret.node.nodeType !== Node.TEXT_NODE) continue
      const row = caret.node.parentElement?.closest<HTMLElement>(rowSelector)
      if (!row || !viewport.contains(row)) continue
      const block = Number(pagesView.value ? row.dataset.block : row.dataset.index)
      if (!Number.isFinite(block)) continue
      // characters of the row's text before the caret, back to the start of its word
      let char = 0
      const walker = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node && node !== caret.node; node = walker.nextNode()) char += (node as Text).data.length
      const data = (caret.node as Text).data
      let offset = Math.min(caret.offset, data.length)
      while (offset > 0 && !/\s/.test(data[offset - 1]!)) offset--
      return { block, char: char + offset }
    }
  }
  return fallback
}
function caretAt(doc: Document, x: number, y: number): { node: Node; offset: number } | null {
  const withPosition = doc as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null }
  const position = withPosition.caretPositionFromPoint?.(x, y)
  if (position) return { node: position.offsetNode, offset: position.offset }
  const range = doc.caretRangeFromPoint?.(x, y)
  return range ? { node: range.startContainer, offset: range.startOffset } : null
}
function startReadAloud() {
  const documentId = fastDocument.summary.value?.documentId
  if (!documentId) return
  const from = readingStartAt()
  readAloud.start(
    {
      // Read on each pass: the count grows while the document's index is still being built.
      get totalLines() { return fastDocument.blockCount.value },
      // the page's own block cache (shared with the rows and the Pages view): a block on screen is not fetched again
      fetch: async (offset, count) =>
        (await fastDocument.readBlocks(offset, Math.min(count, 100))).map((block) => ({
          lineIndex: block.index,
          html: fastDocViewDisplayHtml(block.html ?? ''),
        })),
    },
    from.block,
    from.char,
  )
}
function toggleReadAloud() {
  readAloudOpen.value = !readAloudOpen.value
  if (readAloudOpen.value) startReadAloud()
  else readAloud.stop()
}
function closeReadAloud() {
  readAloudOpen.value = false
  readAloud.stop()
}
// Another file (or the same one reopened) in this tab: the reading belongs to the old one.
watch(() => fastDocument.summary.value?.documentId, () => readAloud.stop())

// The same landing in the notes pane, for the notes search.
const { scrollToLine: landOnNote } = useWindowedRowLanding(
  () => notesPaneRef.value?.windowedScroller() ?? null,
  () => false,
  () => {},
)
async function onSearchStep(direction: 'forward' | 'backward') {
  if (isNotesSearch.value) {
    const note = notesSearch.step(direction)
    if (note) await landOnNote(note.block, { occurrence: note.occurrence, direction })
    return
  }
  const match = search.step(direction)
  if (!match) return
  // the Pages view follows the search bar's current match itself (FastDocViewPagedView: it draws the marks and brings it into view);
  // editing mode marks nothing in the HTML (find / replace highlights the drawn rows): the page holding the block is shown
  if (pagesView.value && !isEditable) { pagedStep.value++; return }
  findReplace?.noteShown(match)
  if (editor) { await landInEditor(match); return }
  // The block's nth mark becomes the current one (setCurrentMark), as the book view's per-line occurrence.
  await landOnRow(match.block, { occurrence: match.occurrence, direction })
}
/**
 * Editing mode, both views: a find landing is a user command, as VS Code's findModel.ts _setCurrentFindMatch - the
 * selection becomes the match, then revealRangeInCenterIfOutsideViewport(match, Smooth): the view moves only when the
 * match is not inside the viewport (here: below the find bar), and then puts it in the viewport's center.
 */
let landings = 0
async function landInEditor(match: FastDocViewMatch) {
  if (!editor || !findReplace) return
  const mine = ++landings
  // the block not drawn: brought into the view first (the Pages view through its block lookup), then measured
  if (!editingHostElementOf(match.block)) {
    await Promise.resolve(pagesView.value ? pagedView.value?.jumpToBlock(match.block) : windowedScroller.value?.scrollToIndex(match.block))
    await nextTick()
    // the Pages view: the page is placed before it is filled (PagedView buildPage: element.filled) - its text awaited
    for (let frame = 0; pagesView.value && !editingHostElementOf(match.block) && frame < 120; frame++)
      await new Promise((resolve) => hostWindow.requestAnimationFrame(resolve))
    const shownPage = editingHostElementOf(match.block)?.closest('.paged-page') as (HTMLElement & { filled?: Promise<void> }) | null | undefined
    await shownPage?.filled
    if (!editingHostElementOf(match.block)) console.warn('[FastDocView] the find match\'s block is not drawn after the jump', match)
  }
  const places = await findReplace.matchPlaces(match)
  if (mine !== landings) return                 // a newer landing (the user stepped on)
  editor.landOnMatch(places)
  revealInCenterIfOutsideViewport(places)
}
/** The drawn element of a block in the view being edited (the Pages view's chosen copy), or null. */
function editingHostElementOf(block: number): HTMLElement | null {
  if (pagesView.value) return editingBlockElement(block) ?? null
  return scrollerElement.value?.querySelector<HTMLElement>(`[data-index="${block}"]`) ?? null
}
/**
 * VS Code's revealRangeInCenterIfOutsideViewport (ScrollType.Smooth) for a match's places (viewLines.ts, read from main):
 * - _computeScrollTopToRevealRange, VerticalRevealType.CenterIfOutsideViewport: the box is the whole lines of the range
 *   (rule a: the blocks' rows); no scroll when it lies inside the viewport, else its middle goes to the viewport's middle.
 *   A block box taller than the viewport: VS Code's lines are wrapped view lines, never that tall, so the match's own rect
 *   is the box (inside: no scroll); a match rect taller than the viewport goes to its top (newScrollTop = boxStartY).
 * - Padding 0: paddingTop is max(cursorSurroundingLines, sticky lines) lines; cursorSurroundingLines is 0 by default and
 *   there is no sticky scroll here.
 * - The future viewport (getFutureViewport: a smooth scroll's target) is the base.
 * - onRevealRangeRequest: scrollTopDelta <= lineHeight scrolls with ScrollType.Immediate, else as asked (smooth):
 *   revealScroll / applyRevealScroll (fastDocViewReveal.ts).
 * The find widget overlays the text and is not taken off the viewport (findWidget.ts adds a view zone above line 1 only).
 */
function revealInCenterIfOutsideViewport(places: [{ block: number; offset: number }, { block: number; offset: number }]) {
  const viewport = editingHost.value
  const startElement = editingHostElementOf(places[0].block)
  if (!viewport || !startElement) return
  const endElement = places[1].block === places[0].block ? startElement : editingHostElementOf(places[1].block) ?? startElement
  const root = startElement.querySelector<HTMLElement>('[data-fast-doc-view-text-root]') ?? startElement
  const view = viewport.getBoundingClientRect()
  const box = { top: startElement.getBoundingClientRect().top, bottom: endElement.getBoundingClientRect().bottom }
  const matchRect = () => {
    const start = domPosition(root, places[0].offset)
    const endRoot = endElement.querySelector<HTMLElement>('[data-fast-doc-view-text-root]') ?? endElement
    const end = domPosition(endRoot, places[1].offset)
    if (!start) return null
    const range = viewport.ownerDocument.createRange()
    range.setStart(start.node, start.offset)
    if (end) range.setEnd(end.node, end.offset)
    const rect = range.getBoundingClientRect()
    return rect.height ? { top: rect.top, bottom: rect.bottom } : null
  }
  // from the future viewport (a smooth reveal still running: its target), as viewLayout.ts getFutureViewport
  const ahead = futureScrollTop(viewport) - viewport.scrollTop
  const future = (span: { top: number; bottom: number }) => ({ top: span.top - ahead, bottom: span.bottom - ahead })
  const delta = revealScroll({ top: view.top, bottom: view.bottom }, future(box), () => { const rect = matchRect(); return rect && future(rect) })
  if (delta !== null) applyRevealScroll(viewport, delta, lineHeightOf(root))
}
/** Test builds: find landings read the file's copy of a block, never the drawn row (the fallback's live check). */
let testHideDrawnRowsFromFind = false
/** Test builds: HTML added to the file's copy of a block read by a find landing (the live test's inert-parse check). */
let testFallbackHtmlTail = ''
/** A block's HTML with the search query's matches marked (only while searching, only rendered blocks). */
// Pictures: the block HTML names them by id; their sources come one by one, for the shown blocks only.
// An empty picture may mean the file changed on disk (the service closed it): a cheap call on the document finds out and reopens.
const pictures = useFastDocViewPictures(fastDocViewApi, () => fastDocument.summary.value?.documentId, (documentId) => {
  void fastDocViewApi.sections(documentId).catch((caught: unknown) => fastDocument.reopenIfSourceChanged(caught, documentId))
}, () => /toratemet/i.test(filePath ?? ''))   // a Torat Emet book's own pictures (relative to its install's Pics folder)
// A block's HTML as drawn (FastDocViewBlock): clean text, search marks (only while searching, only on blocks with
// matches), the word read aloud and picture sources; rebuilt only when one of them changed.
const { blockHtml } = useFastDocViewBlockHtml({
  blockAt: fastDocument.blockAt,
  pictures,
  searchMarksFor(index) {
    // The query the shown results belong to (never the text still being typed), and only on a block that has matches.
    const resultsQuery = search.resultsQuery.value
    // editing mode: no marks in the editable HTML (find / replace highlights the drawn rows with the Custom Highlight API)
    const query = !isEditable && resultsQuery.trim() && contentSearchShown.value && search.matches.value.has(index) ? resultsQuery : ''
    return { query, words: query && search.isLanguageSearch.value ? search.markWords.value : null }
  },
  readAloudWordFor(index) {
    const spokenWord = readAloudWord.value
    return spokenWord && spokenWord.lineIndex === index ? spokenWord : null
  },
  editable: () => isEditable,
})

onMounted(async () => {
  scrollerElement.value = windowedScroller.value?.scrollerElement ?? null
  const saved = await tabStore.getTabViewState(tabId)
  if (saved?.fastDocViewZoom != null) zoom.value = saved.fastDocViewZoom
  // the Pages view's fit: the reader's choice; a tab that had its own zoom before fits existed keeps it
  if (saved?.fastDocViewPagesFit) pagesFit.value = saved.fastDocViewPagesFit === 'manual' ? null : saved.fastDocViewPagesFit === 'actual' ? 'auto' : saved.fastDocViewPagesFit   // 'actual' (100 %) is no longer offered: a tab that had it fits like 'auto'
  else if (saved?.fastDocViewZoom != null) pagesFit.value = null
  if (saved?.fastDocViewPagesPaper) pagesPaper.value = saved.fastDocViewPagesPaper
  if (saved?.fastDocViewPagesScroll) pagesScroll.value = saved.fastDocViewPagesScroll
  if (saved?.fastDocViewPagesSpread) pagesSpread.value = saved.fastDocViewPagesSpread
  if (saved?.fastDocViewNotesZoom != null) notesZoom.value = saved.fastDocViewNotesZoom
  // Per FILE (another file in this tab starts fresh): the position and the TOC's search, expanded headings and scroll -
  // places in that file's text. Per TAB (kept across files, as the book view keeps them per tab): zoom, the TOC and
  // notes pane open / place / split / sync. Global settings (ignore margins, clean text) are not tab state; the search
  // query is not saved (the bar starts empty in every mount). A save from before the file was recorded is taken.
  // (a save from before the rename names its file fastDocViewPositionFile)
  const isSameFile = isSavedForFile(saved?.fastDocViewFile ?? saved?.fastDocViewPositionFile, filePath)
  const fileState = isSameFile ? saved : null
  // another file: its stale per-file fields are dropped now, so a later save (which records this file) never adopts them
  if (!isSameFile) {
    void patchTabState({ fastDocViewBlockIndex: undefined, fastDocViewBlockOffset: undefined, fastDocViewToc: undefined, fastDocViewPositionFile: undefined, fastDocViewFile: filePath ?? undefined })
  }
  tocState.value = fileState?.fastDocViewToc
  if (saved?.fastDocViewTocVisible) tocVisible.value = true
  if (saved?.fastDocViewNotesVisible != null) notesVisible.value = saved.fastDocViewNotesVisible
  if (saved?.fastDocViewNotesSync != null) notesSync.value = saved.fastDocViewNotesSync
  if (saved?.fastDocViewNotesPlace) notesPlace.value = saved.fastDocViewNotesPlace
  if (saved?.fastDocViewNotesFractions) notesFractions.value = { ...saved.fastDocViewNotesFractions }
  // Pages is the default view; the tab keeps the reader's own choice (a folder search's hit opens continuous: it sets false)
  if (saved?.fastDocViewPagesView != null) pagesView.value = saved.fastDocViewPagesView
  // another file starts at the top (else it opened scrolled, and the search's first Enter re-anchored past its first match)
  initialIndex.value = fileState?.fastDocViewBlockIndex ?? 0
  initialOffsetPx.value = fileState?.fastDocViewBlockOffset ?? 0
  initialPagedAnchor.value = fileState?.fastDocViewPagedAnchor ?? null
  // The text opens AT this block, so it is the block in view from the start: the notes
  // pane's scroller is created at the note in sync with it, not at note 0.
  firstVisibleIndex.value = initialIndex.value
  stateReady.value = true
  if (filePath) await fastDocument.open(filePath, { reachIndex: initialIndex.value })
  // opened by a Torat Emet cross-book link: go to its verse once (a later restore keeps the reader's own position)
  // opened from a folder search hit: its query goes in the search bar once, with the matches marked
  const pendingSearch = fileState?.fastDocViewPendingSearch
  if (pendingSearch?.query) {
    void patchTabState({ fastDocViewPendingSearch: undefined })
    searchKeepsFocus.value = !!pendingSearch.keepFocus
    openedSearch.value = { ...pendingSearch, query: pendingSearch.query.trim() }
    if (pendingSearch.inNotes) {
      // a footnote / endnote hit: the notes pane opens and its own search holds the query
      notesVisible.value = true
      searchMode.value = ('commentary-' + notesSearchSlot.value) as SearchMode
      notesSearch.query.value = openedSearch.value.query
    } else search.query.value = openedSearch.value.query
    searchVisible.value = true
  } else findBar.restore()
  const pendingBookmark = fileState?.fastDocViewPendingBookmark
  if (pendingBookmark) {
    void patchTabState({ fastDocViewPendingBookmark: undefined })
    await goToBookmark('#bookmark-' + encodeURIComponent(pendingBookmark))
  }
})

function onScrollerMounted(instance: unknown) {
  windowedScroller.value = instance as InstanceType<typeof WindowedScroller> | null
  scrollerElement.value = windowedScroller.value?.scrollerElement ?? null
}

// ── The library's stylesheet, scoped to this document's text and notes (the split pane) ───────
const contentRootId = `fast-doc-view-${tabId}`
const scopedStylesheet = computed(() => {
  const css = fastDocument.summary.value?.stylesheet
  return css ? `@scope ([data-fast-doc-view-root="${contentRootId}"]) {\n${withoutEmbeddedFonts(css)}\n}` : ''
})
useStyleTag(scopedStylesheet)

const isRightToLeft = computed(() => fastDocument.summary.value?.isRightToLeft ?? true)

// Copy over rows that are not drawn (a long drag, select all): stitched from the service (useFastDocViewCopy).
const isPagedSelectAll = ref(false)
const isSelectAllShown = computed(() => pagesView.value ? isPagedSelectAll.value : isContinuousSelectAll.value)
useFastDocViewCopy({
  viewport: () => pagesView.value ? pagedView.value?.hostElement() ?? null : scrollerElement.value,
  rowSelector: () => pagesView.value ? '.paged-block[data-block]:not(:has(> .paged-endnote))' : '[data-index]',
  rowIndex: (row) => Number(pagesView.value ? row.dataset.block : row.dataset.index),
  isSelectAll: isSelectAllShown,
  blockCount: () => fastDocument.blockCount.value,
  isRightToLeft: () => isRightToLeft.value,
  readBlocks: async (first, count) => {
    const documentId = fastDocument.summary.value?.documentId
    if (!documentId) return []
    const blocks = await fastDocument.readBlocks(first, count)
    return blocks.map((block) => fastDocViewDisplayHtml(block.html ?? ''))
  },
})

// ── Side panel (TOC) and notes pane ──────────────────────────────────────────
const pageElement = ref<HTMLElement | null>(null)
// the document's embedded fonts, registered when the machine lacks them (the stylesheet's @font-face rules)
useFastDocViewEmbeddedFonts(fastDocViewApi, () => fastDocument.summary.value?.documentId, () => fastDocument.summary.value?.stylesheet,
  () => pageElement.value?.ownerDocument.fonts ?? document.fonts)
const tocVisible = ref(false)
// Kept per tab, as the book view keeps its TOC panel open across tab switches and restarts.
watch(tocVisible, (visible) => void patchTabState({ fastDocViewTocVisible: visible || undefined }))
// The TOC's search text, expanded headings and scroll, kept per tab as the book view's
// TocPersistState: snapshotted on close and on leaving the tab (the panel is v-if'd away).
const tocRef = ref<InstanceType<typeof FastDocViewToc> | null>(null)
const tocState = ref<FastDocViewTocState | undefined>()
function snapshotTocState() {
  if (!tocRef.value) return
  saveTocState(tocRef.value.snapshotState())
}
function saveTocState(state: FastDocViewTocState | undefined) {
  tocState.value = state
  void patchTabState({ fastDocViewToc: state, fastDocViewFile: filePath ?? undefined })
}
watch(tocVisible, (visible, wasVisible) => { if (wasVisible && !visible) snapshotTocState() }, { flush: 'sync' })
onBeforeUnmount(snapshotTocState)
const tocToggleButton = ref<HTMLElement | null>(null)
const outline = computed(() => buildFastDocViewOutline(fastDocument.headings.value))
/** The block at the top of the view, read on every scroll - the TOC's current heading. */
const firstVisibleIndex = ref(0)
/** The last heading at or above the reader's position (headings are in block order). */
const activeOutlineNodeId = computed(() => {
  const nodes = outline.value
  let low = 0
  let high = nodes.length - 1
  let found: number | undefined
  while (low <= high) {
    const middle = (low + high) >> 1
    if (nodes[middle]!.blockIndex <= firstVisibleIndex.value) { found = nodes[middle]!.id; low = middle + 1 } else high = middle - 1
  }
  return found
})
/** The commentary panels' view of the reader's place: the heading at the top and its parents, root first. */
function headingPlace(): readonly string[] | null {
  const nodes = outline.value
  const path: string[] = []
  // a node's id is its position plus one; a parent always comes before its child
  for (let id = activeOutlineNodeId.value; id != null; id = nodes[id - 1]?.parentId ?? undefined) {
    const node = nodes[id - 1]
    if (!node) break
    path.unshift(node.text)
  }
  return path.length ? path : null
}
// The title bar's breadcrumb (as the book view and PDF): the headings as path-keyed entries,
// the current heading's path published as the tab's tocPath.
const OUTLINE_SEPARATOR = ' · '
const breadcrumbEntries = computed<PdfOutlineEntry[]>(() => {
  const pathById = new Map<number, string>()
  return outline.value.map((node) => {
    const parentPath = node.parentId == null ? '' : (pathById.get(node.parentId as number) ?? '')
    const fullPath = parentPath ? parentPath + OUTLINE_SEPARATOR + node.text : node.text
    pathById.set(node.id as number, fullPath)
    return { id: node.id as number, text: node.text, fullPath, parentPath }
  })
})
watch([activeOutlineNodeId, breadcrumbEntries], ([id]) => {
  const tocPath = id != null ? breadcrumbEntries.value.find((entry) => entry.id === id)?.fullPath : undefined
  const tab = tabStore.tabs.find((t) => t.id === tabId)
  if (tab && tab.tocPath !== tocPath) tabStore.updateTabWithoutHistory(tabId, { tocPath })
}, { immediate: true })
const outlineBridge: OutlineBridge = {
  get outlineEntries() { return breadcrumbEntries.value },
  navigateToEntry: (entry) => {
    const node = outline.value.find((n) => n.id === entry.id)
    if (node) onOutlineSelect(node)
  },
}
useBookViewStore().registerOutlineBridge(tabId, outlineBridge)
onBeforeUnmount(() => useBookViewStore().unregisterOutlineBridge(tabId, outlineBridge))
function toggleToc(toggleButton?: HTMLElement | null) {
  if (toggleButton) tocToggleButton.value = toggleButton
  tocVisible.value = !tocVisible.value
}

// The side bar (the readers' shared one): the TOC tab and the in-document search results tab.
// The tab shown is the last one used, shared by every document (and window), as the PDF view's.
type FastDocViewSideMode = 'toc' | 'search' | 'thumbnails'
const SIDE_MODES: ReaderSideMode<FastDocViewSideMode>[] = [
  { id: 'toc', icon: IconTextBulletListTree16Regular, label: 'components.sideBar.toc', iconClass: 'dir-icon-ltr', shortcut: 'Ctrl+K' },
  { id: 'search', icon: IconSearch16Regular, label: 'components.sideBar.search', shortcut: 'Ctrl+Shift+K' },
]
/** The Pages view adds its page thumbnails (the PDF reader's tab, preview only). */
const THUMBNAILS_MODE: ReaderSideMode<FastDocViewSideMode> = { id: 'thumbnails', icon: IconPdfThumbnails, label: 'components.sideBar.thumbnails' }
const sideModes = computed(() => pagesView.value ? [SIDE_MODES[0]!, THUMBNAILS_MODE, SIDE_MODES[1]!] : SIDE_MODES)
const sideMode = useWorkspaceDisplayRef<FastDocViewSideMode>('fastDocView.sidePanelMode', 'toc')
/** The tab shown: the saved one (shared by every document), the TOC where the thumbnails tab is not offered (continuous view). */
const shownSideMode = computed<FastDocViewSideMode>({
  get: () => !pagesView.value && sideMode.value === 'thumbnails' ? 'toc' : sideMode.value,
  set: (mode) => { sideMode.value = mode },
})
// The TOC tab unmounts when another tab is shown: its state is kept, as on close.
watch(() => shownSideMode.value, (mode, previous) => { if (previous === 'toc' && mode !== 'toc') snapshotTocState() }, { flush: 'sync' })
const sideSearchShown = computed(() => tocVisible.value && sideMode.value === 'search')
/** The text's search marks show: the bar open on the text, or the side bar's search tab. */
/** What the Pages view marks: the query (and the words a query language matched) while the text search is shown. */
const pagedHighlight = computed(() => !isEditable && search.resultsQuery.value.trim() && contentSearchShown.value
  ? { query: search.resultsQuery.value, words: search.isLanguageSearch.value ? search.markWords.value : null } : null)
/** The match the search bar is on (its block and which of that block's matches). */
const pagedStep = ref(0)                                          // each step of the bar lands again, also on the match it is already on
// 0 = no step yet for this query: typing only highlights, the Pages view never scrolls to the nearest match by itself
watch(() => search.query.value, () => { pagedStep.value = 0 }, { flush: 'sync' })
const pagedCurrentMatch = computed(() => (pagedStep.value > 0 &&pagedHighlight.value && search.matchCount.value ? search.currentMatchAsBlock() ?? null : null))
const contentSearchShown = computed(() => (searchVisible.value && !isNotesSearch.value) || sideSearchShown.value)
// Editing mode: find / replace (Ctrl+F, Ctrl+H) - the service finds over the paragraphs, the drawn rows are highlighted,
// Replace changes one paragraph, Replace All is one edit (useFastDocViewFindReplace).
findReplace = editor ? useFastDocViewFindReplace({
  search,
  documentId: () => fastDocument.summary.value?.documentId,
  host: editingHost,
  editor,
  // the typing still buffered is sent first: the find runs after it in the notebook's queue (VS Code searches a model that
  // holds every key)
  find: props.editing?.find ? (options, from, max) => { editor?.sendPendingTyping(); return props.editing!.find!(options, from, max) } : undefined,
  shown: () => contentSearchShown.value,
  onBlocksChanged: (listener) => fastDocument.onBlocksChanged((first, oldLast, newLast) => listener(first, oldLast, newLast)),
  // the live test can hide the drawn rows from the landing (test builds only), to drive the file's copy of the block
  blockRow: (block) => testHideDrawnRowsFromFind ? null : editingHostElementOf(block),
  fileBlock: props.editing ? async (block) => {
    const session = props.editing!
    editor?.sendPendingTyping()
    await session.settled()                                // the file as the edits queued before leave it
    const documentId = fastDocument.summary.value?.documentId
    if (!documentId) return null
    const [[one], text] = await Promise.all([fastDocViewApi.blocks(documentId, block, 1), session.paragraphText(block)])
    return one ? { html: one.html + testFallbackHtmlTail, text } : null
  } : undefined,
  land: (match) => landInEditor(match),
}) : null
const replaceInputRef = ref<HTMLInputElement | null>(null)
/** Ctrl+H: the bar open on the text with its replace row, the caret in the replace field (the find field when empty). */
function openReplace() {
  if (!findReplace) return
  searchMode.value = 'content'
  findReplace.replaceVisible.value = true
  openSearch()
  void nextTick(() => {
    if (search.query.value.trim()) replaceInputRef.value?.focus()
  })
}
/** Home > Editing on the ribbon: the same actions as Ctrl+F, Ctrl+H and Ctrl+A. */
const ribbonEditing = editor && findReplace ? {
  find: () => { searchMode.value = 'content'; openSearch() },
  replace: () => openReplace(),
  selectAll: () => editor.selectAll(),
} : null
/** References > Footnotes on the ribbon: insert, Next Footnote, Show Notes, the Footnote and Endnote dialog. */
const ribbonNotes = editor ? {
  insert: (kind: FastDocViewNoteKind) => insertNoteAtCaret(kind),
  goTo: (kind: FastDocViewNoteKind, forward: boolean) => { void goToNote(kind, forward) },
  toggleNotes: () => toggleNotes(),
  openDialog: () => { void openNoteDialog() },
} : null
/** Insert > Table on the ribbon. */
const ribbonTable = editor ? { insert: editor.insertTable, command: editor.applyTableCommand, isInTable: editor.isInTable } : null
// a notebook just made: the ribbon presses made on its draft run on these once the editor is up
if (formatting) props.editing?.ribbonReady?.({ formatting, clipboard, editing: ribbonEditing, notes: ribbonNotes, paragraph, styles, table: ribbonTable })
function onReplaceKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { closeSearch(); return }
  if (event.key !== 'Enter' || !findReplace) return
  event.preventDefault()
  // Enter replaces the current match, Ctrl+Enter (VS Code: Ctrl+Alt+Enter) replaces all
  if (event.ctrlKey || event.metaKey) void findReplace.replaceAll()
  else void findReplace.replaceOne()
}
const sideSearchResults = useFastDocViewSearchResults({
  api: fastDocViewApi,
  documentId: () => fastDocument.summary.value?.documentId,
  matches: search.matches,
  query: () => search.resultsQuery.value,
  words: () => (search.isLanguageSearch.value ? search.markWords.value : null),
  blockAt: (index) => fastDocument.blockAt(index)?.html,
  outline: () => outline.value,
  clean: (html) => fastDocViewDisplayHtml(html),
})
const sideSearchRef = ref<InstanceType<typeof SideBarSearchResults> | null>(null)
/** Ctrl+Shift+K: the panel on its search tab (the caret in its box); again (already there) closes it. */
function toggleSearchPanel() {
  if (sideSearchShown.value) {
    tocVisible.value = false
    return
  }
  sideMode.value = 'search'
  tocVisible.value = true
  void nextTick(() => sideSearchRef.value?.focus())
}
/** The side bar's box and keys work on the text search: the bar is aimed there first (it keeps the query). */
function aimSearchAtText() {
  searchMode.value = 'content'
}
function onSideQueryChange(query: string) {
  aimSearchAtText()
  search.query.value = query
}
function onSideStep(previous: boolean) {
  aimSearchAtText()
  void onSearchStep(previous ? 'backward' : 'forward')
}
function onSideSearchSelect(index: number) {
  aimSearchAtText()
  const match = search.select(index)
  findReplace?.noteShown(match)
  if (match && editor) { void landInEditor(match); return }
  if (match && pagesView.value) { pagedStep.value++; return }
  if (match) void landOnRow(match.block, { occurrence: match.occurrence, direction: 'forward' })
}

// The book view's app-level keys, routed to this page (useAppTitleBarShortcuts):
// Ctrl+K table of contents, Ctrl+J notes pane, Ctrl+F search, Ctrl+B toolbar (the same
// toolbar setting the book view uses).
const bookViewStore = useBookViewStore()
const toolbarVisible = computed(() => bookViewStore.getToolbarVisible())
/** Which edge the toolbar is docked to: the book view's app-wide setting (dragging either toolbar moves both). */
const toolbarPosition = computed(() => bookViewStore.toolbarPosition)
// The commands go to every mounted document view: in a split tab only the pane the reader is in acts.
// The toolbar setting is app-wide: toggled once, by the pane with the keys.
const ifKeyPane = (run: () => void) => () => { if (tabStore.takesKeys(tabId)) run() }
useFastDocViewCommands({
  toggleToc: ifKeyPane(() => toggleToc()),
  toggleNotes: ifKeyPane(() => { if (hasNotes.value) notesVisible.value = !notesVisible.value }),
  openSearch: ifKeyPane(() => openSearch()),
  toggleSearchPanel: ifKeyPane(() => toggleSearchPanel()),
  toggleToolbar: ifKeyPane(() => bookViewStore.toggleToolbar()),
})

// Previous / next section (toolbar first / last icons, Ctrl+Arrow): the book view's
// navigateToAdjacentTocSection over the headings - step from the current heading (or the one
// the last step landed on, until the reader moves the view), the previous one skipping headings
// at the same block, landed like the book view (force: the heading at the top).
let lastNavigatedHeadingId: number | null = null
/**
 * Toolbar chevrons: the next / previous line (block) at the top. A line cut off at the top counts as
 * the current one's neighbour: next lands on the first whole line, previous on the cut one (as the book view).
 */
function stepOneBlock(delta: 1 | -1) {
  if (pagesView.value) {
    const target = (pagedView.value?.topBlock() ?? 0) + delta
    if (target >= 0 && target < fastDocument.blockCount.value) void pagedView.value?.jumpToBlock(target)
    return
  }
  const first = windowedScroller.value?.readFirstVisible(0)
  if (!first) return
  const cut = first.offsetWithinRow > 0
  const target = delta > 0 ? first.index + 1 : (cut ? first.index : first.index - 1)
  if (target < 0 || target >= fastDocument.blockCount.value) return
  lastNavigatedHeadingId = null
  void windowedScroller.value?.scrollToIndex(target)
}
function navigateToAdjacentHeading(direction: 'next' | 'previous') {
  const nodes = outline.value
  if (nodes.length === 0) return
  const effectiveId = lastNavigatedHeadingId ?? activeOutlineNodeId.value
  const currentIndex = nodes.findIndex((node) => node.id === effectiveId)
  let target: (typeof nodes)[number] | undefined
  if (direction === 'next') target = nodes[currentIndex + 1]
  else {
    const currentBlock = currentIndex >= 0 ? nodes[currentIndex]!.blockIndex : null
    for (let i = currentIndex - 1; i >= 0; i--) {
      if (currentBlock == null || nodes[i]!.blockIndex < currentBlock) { target = nodes[i]; break }
    }
  }
  if (!target) return
  lastNavigatedHeadingId = target.id
  void landOnRow(target.blockIndex, { force: true })
}
// Ctrl+= / - / 0 with the focus in neither scroller zoom both, as the book view's
// page shortcuts (a focused scroller's own handler zooms only its pane). The browser's page zoom is blocked.
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!(event.ctrlKey || event.metaKey)) return
  const isZoomIn = event.code === 'Equal' || event.code === 'NumpadAdd'
  const isZoomOut = event.code === 'Minus' || event.code === 'NumpadSubtract'
  const isReset = event.code === 'Digit0' || event.code === 'Numpad0'
  if (!isZoomIn && !isZoomOut && !isReset) return
  // as the book view's: only for the active tab
  if (paneNavigation.activeTab.id !== tabId || !tabStore.takesKeys(tabId)) return
  const focused = hostWindow.document.activeElement
  event.preventDefault()
  if (scrollerElement.value?.contains(focused) || notesScrollerElement.value?.contains(focused)) return
  zoomBoth(isZoomIn ? (current) => zoomIn(current, zoomMin.value) : isZoomOut ? (current) => zoomOut(current, zoomMin.value) : () => ZOOM_CONFIG.DEFAULT)
})
// doc.cleanText (Ctrl+D by default, re-bindable in Settings) opens the clean-text options dropdown, as in the book view.
const toolbarRef = ref<InstanceType<typeof FastDocViewToolbar> | null>(null)
const shortcuts = useShortcutsStore()
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!shortcuts.is('doc.cleanText', event)) return
  if (paneNavigation.activeTab.id !== tabId || !tabStore.takesKeys(tabId)) return
  event.preventDefault()
  toolbarRef.value?.openCleanText()
})
// Editing mode: doc.find (Ctrl+F) and doc.replace (Ctrl+H) from the text or the find bar (re-bindable in Settings).
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!findReplace || !pageElement.value?.contains(hostWindow.document.activeElement)) return
  const id = shortcuts.which(event, ['doc.find', 'doc.replace'] as const)
  if (!id) return
  event.preventDefault()
  event.stopImmediatePropagation()       // the app's Ctrl+H (app bar) and the reader's Ctrl+F listeners on this window too
  if (id === 'doc.replace') openReplace()
  else { searchMode.value = 'content'; openSearch() }
}, { capture: true })
// Ctrl+Arrow, as in the book view (RTL: Ctrl+Left = next). On the text, outside inputs.
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return
  if (event.code !== 'ArrowLeft' && event.code !== 'ArrowRight') return
  if (isEditable) return     // editing: word moves (the editor's)
  if (!pageElement.value?.contains(hostWindow.document.activeElement) || (hostWindow.document.activeElement as HTMLElement | null)?.closest('input, textarea')) return
  if (outline.value.length === 0) return
  event.preventDefault()
  navigateToAdjacentHeading((event.code === 'ArrowLeft') === isRightToLeft.value ? 'next' : 'previous')
})
function onOutlineSelect(node: FastDocViewOutlineNode) {
  // The overlay stays open on a click, as the book view's (an outside click closes it).
  if (pagesView.value) { void pagedView.value?.jumpToBlock(node.blockIndex); return }
  void windowedScroller.value?.scrollToIndex(node.blockIndex)
}

const hasNotes = computed(() => {
  const summary = fastDocument.summary.value
  return !!summary && summary.footnoteCount + summary.endnoteCount > 0
})
// Closed by default, as the book view's commentary panel (useBookViewCommentaryPanel: ref(false)).
const notesVisible = ref(false)
/** Keep the notes pane in sync with the text (the book view's sync-commentaries toggle); on by default here. */
const notesSync = ref(true)
/**
 * Where the notes pane sits, picked in the notes button's dropdown (bottom / right / left). The side
 * places need a wide page, as the book view's side commentary slots (BookViewPage isWideScreen,
 * 650 px); on a narrow one the pane falls back to the bottom without losing the choice.
 */
type NotesPlace = 'bottom' | 'right' | 'left'
const notesPlace = ref<NotesPlace>('bottom')
const { width: pageWidth } = useHostElementSize(pageElement)
/** The ribbon's live height (it wraps with the window): the find bar floats below it, never over its buttons. */
const ribbonRef = ref<{ $el: HTMLElement } | null>(null)
const ribbonElement = computed(() => ribbonRef.value?.$el ?? null)
const { height: ribbonHeight } = useHostElementSize(ribbonElement, undefined, { box: 'border-box' })
const canPlaceNotesBeside = computed(() => pageWidth.value >= 650)
const effectiveNotesPlace = computed<NotesPlace>(() => (canPlaceNotesBeside.value ? notesPlace.value : 'bottom'))
// The notes pane moving (the page widens or narrows, or the reader moves it) moves the bar's notes mode with it.
watch(notesSearchSlot, (slot) => { if (isNotesSearch.value) searchMode.value = ('commentary-' + slot) as SearchMode })
/** The notes split button's main half: opens / closes the pane in the chosen place. */
function toggleNotes() {
  if (!hasNotes.value) return
  notesVisible.value = !notesVisible.value
}
/** The notes split button's dropdown: moves the pane there and shows it. */
function setNotesPlace(place: NotesPlace) {
  if (!hasNotes.value) return
  notesPlace.value = place
  notesVisible.value = true
}
/** The text pane's share of the split, per place (height below, width beside) - as the book view keeps one per slot. */
const notesFractions = ref<Partial<Record<NotesPlace, number>>>({})
const notesFraction = computed<number>({
  // never dragged in this place: the notes take a quarter of the page (the text the rest)
  get: () => notesFractions.value[effectiveNotesPlace.value] ?? 0.75,
  set: (value) => { notesFractions.value = { ...notesFractions.value, [effectiveNotesPlace.value]: value } },
})
/** The notes pane's text size: the commentary's (commentary font setting at the notes' own zoom), as in the book view. */
const notesFontPx = computed(() => (notesZoom.value / 100) * (settingsStore.commentaryFontSize / 100) * 15)
async function saveNotesLayout() {
  await patchTabState({
    fastDocViewNotesVisible: notesVisible.value,
    fastDocViewNotesSync: notesSync.value,
    fastDocViewNotesPlace: notesPlace.value,
    fastDocViewNotesFractions: { ...notesFractions.value },
  })
}
// Debounced: dragging the split updates the fraction on every pointer move.
const saveNotesLayoutSoon = useDebounceFn(saveNotesLayout, 300)
watch([notesVisible, notesFractions, notesSync, notesPlace], () => void saveNotesLayoutSoon())
// "Open as PDF": the same file through the existing Word -> PDF conversion (an explicit
// choice; FastDocView is the default). The tab becomes a PDF (or HTML fallback) tab.
const { t } = useI18n()

/** A failure's banner text: the translated message for a known open-failure code, the raw text as the detail line. */
function describeFailure(failure: unknown, fallbackKey: string): { message: string; details: string } {
  const known = parseFastDocViewOpenFailure(failure)
  if (known) return { message: t(`fastDocView.openFailure.${known.code}`), details: known.detail }
  return { message: t(fallbackKey), details: failure instanceof Error ? failure.message : String(failure) }
}
const openErrorText = computed(() => describeFailure(fastDocument.error.value, 'fastDocView.loadError'))
const readErrorText = computed(() => describeFailure(fastDocument.readError.value, 'fastDocView.readError'))

// A file that names itself (a Torat Emet book) gives its tab that name; one without a title keeps the file name.
watch(() => fastDocument.summary.value?.title, (title) => {
  // a notebook's tab keeps the book's name (editing mode)
  if (title && !isEditable) tabStore.updateTab(tabId, { title })
})

async function retryOpen() {
  if (filePath) await fastDocument.open(filePath, { reachIndex: initialIndex.value })
}
/** idle -> busy (converting; the button cancels) -> done (a check; the click opens the result). */
const pdfState = ref<ConversionActionState>('idle')
let convertedPdf: { url: string; kind?: 'pdf' | 'html' } | null = null
/** Only the Word family converts to PDF (Word itself does the conversion); not .txt. */
// not for a notebook being edited: the PDF would replace this tab (and its unsaved edits) with a frozen copy
const canOpenAsPdf = !!filePath && !filePath.toLowerCase().endsWith('.txt') && !isEditable
/** Bumped by a cancel: the conversion that was running no longer opens or reports anything. */
let openAsPdfGeneration = 0
async function openAsPdf() {
  if (!filePath || !canOpenAsPdf || pdfState.value !== 'idle') return
  pdfState.value = 'busy'
  showToast(t('fastDocView.convertingToast'))
  const generation = ++openAsPdfGeneration
  const restored = await openLocalFile(filePath)
  if (generation !== openAsPdfGeneration) return
  if (!restored?.url) {
    pdfState.value = 'idle'
    showToast(t('fastDocView.openAsPdfFailed'), { variant: 'error', duration: 6000 })
    return
  }
  convertedPdf = { url: restored.url, kind: restored.kind }
  pdfState.value = 'done'
}
/** Opens the converted PDF in this tab: a navigation, so Back returns here at the same block. */
async function openConvertedPdf() {
  if (!filePath || !convertedPdf) return
  const fileName = filePath.substring(Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/')) + 1)
  await savePositionNow()
  tabStore.updateTab(tabId, {
    route: convertedPdf.kind === 'html' ? '/html-view' : '/pdf-view',
    localFileName: fileName,
    localFilePath: filePath,
    localFileVirtualUrl: convertedPdf.url,
    isOtzariaAddin: false,
  })
}
/** Shell-opens the file with the program registered for its type (hosted: in the app's own process). */
async function openInDefaultApp() {
  if (!filePath) return
  if (!(await openFileInDefaultApp(filePath))) showToast(t('fastDocView.openInDefaultAppFailed'), { variant: 'error', duration: 6000 })
}
// The file changed on disk (the document reopened): a PDF converted from the old file is stale.
watch(() => fastDocument.contentVersion.value, () => {
  if (pdfState.value !== 'done') return
  convertedPdf = null
  pdfState.value = 'idle'
})
function cancelOpenAsPdf() {
  if (!filePath || pdfState.value !== 'busy') return
  openAsPdfGeneration++
  pdfState.value = 'idle'
  cancelLocalFileConversion(filePath)
}

// Dev-only test hook (stripped from production builds, like devTestHook.ts): plain data for
// Playwright checks, and the two actions they drive. The last mounted page owns it.
// VITE_KH_TEST_HOOKS=1: the hosted e2e rig's private build (e2e-hosted/).
if (import.meta.env.DEV || import.meta.env.VITE_KH_TEST_HOOKS === '1') {
  const hook = {
    state: () => {
      const summary = fastDocument.summary.value
      const first = windowedScroller.value?.readFirstVisible(0)
      return {
        documentId: summary?.documentId ?? null,
        blockCount: fastDocument.blockCount.value,
        knownBlockCount: summary?.knownBlockCount ?? 0,
        isIndexComplete: fastDocument.isIndexComplete.value,
        footnoteCount: summary?.footnoteCount ?? 0,
        endnoteCount: summary?.endnoteCount ?? 0,
        headingCount: fastDocument.headings.value.length,
        hasWeights: fastDocument.rowWeights.value != null,
        firstVisible: first ? { index: first.index, offsetWithinRow: first.offsetWithinRow } : null,
        renderedRange: { start: renderedRange.value.start, end: renderedRange.value.end },
        cachedBlocks: fastDocument.cachedBlockCount(),
        zoom: zoom.value,
        notesZoom: notesZoom.value,
        notesPaneOpen: notesVisible.value && hasNotes.value,
        notesSync: notesSync.value,
        search: {
          visible: searchVisible.value,
          isSearching: search.isSearching.value,
          matchCount: search.matchCount.value,
          currentMatch: search.currentMatch.value,
          current: search.currentMatchAsBlock() ?? null,
          /** The query the shown results belong to (the typed text runs after a debounce). */
          resultsQuery: search.resultsQuery.value,
        },
        notesSearch: {
          active: isNotesSearch.value,
          isSearching: notesSearch.isSearching.value,
          matchCount: notesSearch.matchCount.value,
          currentMatch: notesSearch.currentMatch.value,
          current: notesSearch.currentMatchAsBlock() ?? null,
        },
        notesFirstVisible: notesPaneRef.value?.windowedScroller()?.readFirstVisible(0)?.index ?? null,
        tocState: tocState.value ?? null,
        /** Editing: no key waiting for its caret or replay, no edit running (null: not editing). */
        editorIdle: editor?.inputIdle() ?? null,
        editorPendingInputs: editor?.pendingInputs() ?? null,
        editorKeysViaModel: editor?.keysViaModel() ?? null,
        editorKeysViaModelReasons: editor?.keysViaModelReasons() ?? null,
        editorRedrawWatchCost: editor?.redrawWatchCost() ?? null,
        /** Find landings that could not use the drawn row (read from the file instead). */
        findFallbackLandings: findReplace?.fallbackLandings() ?? null,
        ownEditsCameBackWhole: fastDocument.ownEditsCameBackWhole(),
      }
    },
    /** Saves the TOC's per-file state (search, expanded headings, scroll) as closing the panel does. */
    saveTocState,
    scrollToBlock: (index: number) => pagesView.value ? pagedView.value?.jumpToBlock(index) : windowedScroller.value?.scrollToIndex(index),
    /** The Pages view's own state (pages measured, regions, timings); null in the continuous view. */
    pagesState: () => pagedView.value?.state() ?? null,
    /** The notes pane's sync toggle (the toolbar button's state). */
    setNotesSync: (on: boolean) => { notesSync.value = on },
    setZoom,
    setNotesZoom,
    setNotesPlace,
    /** The search bar's target: the text, or the notes pane (as its mode switch does). */
    searchNotes: (on: boolean) => { searchMode.value = on ? `commentary-${notesSearchSlot.value}` : 'content' },
    pictureSourceCount: () => pictures.sourceCount(),
    /** Shows the Pages view (true) or the continuous view (false), as the toolbar's Pages button does. */
    setPagesView: (on: boolean) => { if (pagesView.value !== on) void togglePagesView() },
    reopen: () => fastDocument.reopen(),
    /** Editing: blocks [first, last] read again from the file, the count unchanged (the place-error fallback's refetch). */
    refetchRange: (first: number, last: number) => fastDocument.refetchRange(first, last),
    /** Editing: one edit made in the file behind the page's back (the page is not told): a redraw test changes the file. */
    serviceEdit: async (edit: FastDocViewEditAction) => {
      const documentId = fastDocument.summary.value?.documentId
      if (!documentId) return { error: 'no document' }
      try { await fastDocViewEdit(documentId, edit); return {} } catch (error) { return { error: String(error) } }
    },
    /** Editing: every view drawn again from the file (the session's reloadAll), windowed. */
    reloadAll: () => props.editing?.reloadAll(),
    /** Find landings read the file's copy of the block (matchPlaces' fallback), never the drawn row. */
    hideDrawnRowsFromFind: (on: boolean, htmlTail = '') => { testHideDrawnRowsFromFind = on; testFallbackHtmlTail = on ? htmlTail : '' },
    /** Scrolls the editing host by `delta` px as a find reveal does (instant up to one line, else smooth); its line height. */
    revealScrollBy: (delta: number) => {
      const viewport = editingHost.value
      const root = viewport?.querySelector<HTMLElement>('[data-fast-doc-view-text-root]')
      if (!viewport || !root) return null
      const lineHeight = lineHeightOf(root)
      return { ...applyRevealScroll(viewport, delta, lineHeight), lineHeight }
    },
    /** Editing: the clipboard group's state (a paste running, the last paste's option, the options shown, the painter). */
    clipboardState: () => clipboard ? {
      pasting: clipboard.pasting.value,
      lastOption: clipboard.lastPaste.value?.option ?? null,
      optionsShown: clipboard.optionsShown.value,
      optionsMenuOpen: clipboard.optionsMenuOpen.value,
      painter: clipboard.painter.value,
      copiedFormat: clipboard.copiedFormat.value,
    } : null,
    /** Editing: a plain-text paste at the caret, as the context menu's Paste. */
    pastePlain: (text: string) => editor?.pasteText(text),
    /**
     * Sends one edit straight to the service, past the editor, and returns its typed error (code + data) as the page got it
     * through the pipe: the live test's proof that a typed error round-trips the AOT service's MessagePack envelope.
     */
    serviceEditError: async (edit: FastDocViewEditAction) => {
      const documentId = fastDocument.summary.value?.documentId
      if (!documentId) return { error: 'no document' }
      try { await fastDocViewEdit(documentId, edit); return { error: 'the edit was accepted' } }
      catch (error) { return { typed: typedServiceError(error), message: String(error) } }
    },
  }
  const target = window as unknown as { __fastDocViewTest?: typeof hook }
  onMounted(() => { target.__fastDocViewTest = hook })
  onBeforeUnmount(() => { if (target.__fastDocViewTest === hook) delete target.__fastDocViewTest })
}

// The notes pane's own rows: every note in body order (bounded cache near its window only).
const fastNotes = useFastDocViewNotes({
  api: fastDocViewApi,
  summary: fastDocument.summary,
  reopenIfSourceChanged: fastDocument.reopenIfSourceChanged,
  retainedRanges: () => {
    const range = notesPaneRef.value?.renderedRange()
    return range ? [[range.start, range.end]] : []
  },
})
// Edits that changed the notes (made, deleted, renumbered, a note's text): the note list and its cache read again
// (the blocks themselves are fetched again by the content change; the Pages view waits for the list).
onScopeDispose(fastDocument.onNotesChanged(() => fastNotes.reload()))

// ── Footnotes in editing mode: insert (doc.insertFootnote), and the note editor (a new note, a clicked reference) ──
/** The note the editor is open on: its paragraph, its place among the paragraph's references, its number and text. */
/** The selection (or caret) when a note dialog (the note editor, Footnote and Endnote) opened: put back when it closes - focusing the text alone puts it at the start. */
let noteDialogCaret: ReturnType<NonNullable<typeof editor>['selectionOrCaret']> = null
const noteEditing = ref<{ block: number; ordinal: number; noteId: number; number: number; lines: string[] } | null>(null)
let noteEditorRequest = 0
async function openNoteEditor(block: number, ordinal: number, number: number) {
  if (!props.editing) return
  const request = ++noteEditorRequest
  noteDialogCaret = editor?.selectionOrCaret() ?? null
  try {
    const { lines, noteId } = await props.editing.noteText(block, ordinal)
    if (request === noteEditorRequest) noteEditing.value = { block, ordinal, noteId, number, lines }
  } catch (error) {
    console.error('[FastDocView] reading a note for its editor failed', { block, ordinal, error })
    if (request === noteEditorRequest) noteDialogCaret = null
  }
}
function saveNoteEditor(lines: string[]) {
  const open = noteEditing.value
  noteEditing.value = null
  if (open && editor) editor.setNoteText(open.block, open.ordinal, open.noteId, lines)
  backToText()
}
function closeNoteEditor() {
  noteEditing.value = null
  backToText()
}
/** A reference mark clicked while editing: its paragraph and place among the paragraph's references (body order). */
function editNoteOfReference(element: HTMLElement) {
  const row = element.closest<HTMLElement>(BLOCK_ROW)
  if (!row) return
  const ordinal = blockNoteReferences(row).indexOf(element)
  if (ordinal >= 0) void openNoteEditor(rowBlock(row), ordinal, Number(element.dataset.noteNumber ?? 0))
}
/** A footnote / endnote at the caret, its editor opened on it. */
function insertNoteAtCaret(kind: FastDocViewNoteKind) {
  editor?.insertNote((block, ordinal) => { void openNoteEditor(block, ordinal, 0) }, kind)
}
// doc.insertFootnote (Ctrl+Alt+F) / doc.insertEndnote (Ctrl+Alt+D), Word's keys, in the text
useEventListener(editingHost, 'keydown', (event: KeyboardEvent) => {
  if (!editor) return
  const kind = shortcuts.is('doc.insertFootnote', event) ? 'footnote' : shortcuts.is('doc.insertEndnote', event) ? 'endnote' : null
  if (!kind) return
  event.preventDefault()
  event.stopPropagation()
  insertNoteAtCaret(kind)
}, { capture: true })

/**
 * Word's Next / Previous Footnote (Endnote): the caret to the next reference mark of `kind` after it (before it) - in its
 * own row first, else in the nearest block holding one: the note -> block list (index data) and the notes' kinds, read
 * in windows of 100 notes from there (never every note).
 */
async function goToNote(kind: FastDocViewNoteKind, forward: boolean) {
  if (!editor) return
  const from = editor.caretOrLast() ?? { block: forward ? -1 : fastDocument.blockCount.value, offset: 0 }
  editingHost.value?.focus({ preventScroll: true })     // a menu pressed may have taken it: the caret lands in the text
  if (from.block >= 0 && editor.caretToNoteReferenceInRow(from, kind, forward)) return
  const block = await noteBlockOf(kind, from.block, forward)
  if (block === null) { showToast(t('fastDocView.footnotesGroup.noMore')); return }
  if (!await editor.caretToNoteReference(block, kind, forward)) {
    console.warn('[FastDocView] Next / Previous note: the block found holds no mark of that kind, or was not drawn', { kind, block })
    showToast(t('fastDocView.footnotesGroup.noMore'))
  }
}
/** The first block after (before) `fromBlock` holding a reference of `kind`, or null. */
async function noteBlockOf(kind: FastDocViewNoteKind, fromBlock: number, forward: boolean): Promise<number | null> {
  const count = fastNotes.noteCount.value
  if (forward) {
    for (let index = fastNotes.firstNoteAtOrAfter(fromBlock + 1); index < count;) {
      const end = Math.min(index + FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST, count)
      await fastNotes.ensureNotes(index, end)
      for (; index < end; index++) if (fastNotes.noteAt(index)?.kind === kind) return fastNotes.noteBlockAt(index) ?? null
    }
  } else {
    for (let index = fastNotes.firstNoteAtOrAfter(fromBlock) - 1; index >= 0;) {
      const start = Math.max(0, index - FAST_DOC_VIEW_MAX_NOTES_PER_REQUEST + 1)
      await fastNotes.ensureNotes(start, index + 1)
      for (; index >= start; index--) if (fastNotes.noteAt(index)?.kind === kind) return fastNotes.noteBlockAt(index) ?? null
    }
  }
  return null
}

/** The Footnote and Endnote dialog, open on the document's values (the ribbon's launcher). */
const noteDialog = ref<FastDocViewNoteProperties | null>(null)
async function openNoteDialog() {
  if (!props.editing?.noteProperties) return
  noteDialogCaret = editor?.selectionOrCaret() ?? null
  try {
    noteDialog.value = await props.editing.noteProperties()
  } catch (error) {
    console.error('[FastDocView] reading the note properties for their dialog failed', error)
    noteDialogCaret = null
  }
}
function applyNoteDialog(kind: FastDocViewNoteKind, value: FastDocViewNoteKindProperties) {
  noteDialog.value = null
  editor?.setNoteProperties(kind, value)
  backToText()
}
function closeNoteDialog() {
  noteDialog.value = null
  backToText()
}
function backToText() {
  editingHost.value?.focus({ preventScroll: true })
  if (noteDialogCaret) editor?.selectionTo(noteDialogCaret)
  noteDialogCaret = null
}

/** A note whose number jumped the text to its reference: sync keeps it (not the block's first note) until the reader moves the text. */
const followPinnedNote = ref<number | null>(null)
/** Sync on: the first note at or after the first block in view. */
const notesFollowIndex = computed<number | null>(() => {
  if (!notesSync.value) return null
  if (followPinnedNote.value != null) return followPinnedNote.value
  const index = fastNotes.firstNoteAtOrAfter(firstVisibleIndex.value)
  return index < fastNotes.noteCount.value ? index : null
})

// Footnotes linked both ways. A reference in the text (<sup class="note-reference"
// data-note-kind data-note-number>, rendered by the library) opens the notes pane and lands its
// note; a note's number jumps the text to the block holding its reference and flashes it.
const landNoteIndex = ref<number | null>(null)
const noteLandingNonce = ref(0)
let noteLookupGeneration = 0
function referenceKey(element: HTMLElement): string {
  return fastDocViewNoteKey(element.dataset.noteKind ?? '', Number(element.dataset.noteNumber ?? 0), (element.textContent ?? '').trim())
}
/** Opens the notes pane on the note a reference in the text points at (loaded and landed there). */
function openNoteFromReference(element: HTMLElement) {
  const row = element.closest<HTMLElement>('[data-index]')
  if (!row) return
  const blockIndex = Number(row.dataset.index)
  const occurrence = blockNoteReferences(row).indexOf(element)
  const key = referenceKey(element)
  notesVisible.value = true
  // Only the latest click lands: an earlier click's slower lookup must not land over it.
  const request = ++noteLookupGeneration
  const documentId = fastDocument.summary.value?.documentId
  void fastNotes.findNote(blockIndex, Math.max(0, occurrence), (note) => fastDocViewNoteKey(note.kind, note.number, note.label) === key).then((index) => {
    if (index == null || request !== noteLookupGeneration || fastDocument.summary.value?.documentId !== documentId) return
    landNoteIndex.value = index
    noteLandingNonce.value++
  })
}
/** The cleaned HTML of note `key` of block `blockIndex`: from the notes cache the notes pane reads too (fetched once, on a miss). */
async function noteHtmlOfBlock(blockIndex: number, occurrence: number, key: string): Promise<string | null> {
  const index = await fastNotes.findNote(blockIndex, Math.max(0, occurrence), (note) => fastDocViewNoteKey(note.kind, note.number, note.label) === key)
  const html = index == null ? null : fastNotes.noteAt(index)?.html
  return html == null ? null : fastDocViewDisplayHtml(html)
}
/** The cleaned HTML of the note a reference in the text points at (its block's notes carry keys only). */
function noteHtmlForReference(element: HTMLElement): Promise<string | null> {
  const row = element.closest<HTMLElement>('[data-index]')
  if (!row) return Promise.resolve(null)
  const occurrence = blockNoteReferences(row).indexOf(element)
  return noteHtmlOfBlock(Number(row.dataset.index), occurrence, referenceKey(element))
}
/** The block (and its position among the block's references) a note reference in the Pages view belongs to. */
function pagedReferenceBlock(element: HTMLElement): { block: number; ordinal: number; row: HTMLElement } | null {
  const row = element.closest<HTMLElement>('.paged-block[data-block]')
  if (!row) return null
  const kind = element.dataset.noteKind ?? ''
  const ordinal = blockNoteReferences(row, kind).indexOf(element)
  return { block: Number(row.dataset.block), ordinal: Math.max(0, ordinal), row }
}
/** The Pages view's tooltip: the note's HTML from its block (the note is not mounted when it sits on a page not shown). */
async function pagedNoteHtml(element: HTMLElement): Promise<string | null> {
  const found = pagedReferenceBlock(element)
  if (!found) return null
  const occurrence = blockNoteReferences(found.row).indexOf(element)
  return noteHtmlOfBlock(found.block, occurrence, referenceKey(element))
}
/** A click on a reference in the Pages view: the page shows its footnote at its foot - scroll there and flash it. */
function landPagedNote(element: HTMLElement) {
  const found = pagedReferenceBlock(element)
  if (!found || element.dataset.noteKind !== 'footnote') return
  const page = element.closest<HTMLElement>('.paged-page')
  const note = page?.querySelector<HTMLElement>(`.paged-note[data-note-block="${found.block}"][data-note-ordinal="${found.ordinal}"]`)
  // scrolled to smoothly, no highlight
  note?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
}
/** A click on a footnote's number at a page's foot (Pages view): scroll back to its reference in the text of that page. */
function landPagedNoteReference(event: MouseEvent): boolean {
  const mark = (event.target as HTMLElement | null)?.closest<HTMLElement>('.note-mark')
  const note = mark?.closest<HTMLElement>('.paged-note')
  const page = note?.closest<HTMLElement>('.paged-page')
  if (!note || !page) return false
  const row = page.querySelector<HTMLElement>(`.paged-block[data-block="${note.dataset.noteBlock}"]`)
  const reference = (row ? blockNoteReferences(row, 'footnote') : [])[Number(note.dataset.noteOrdinal)]
  if (!reference) return false
  reference.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  return true
}
function onContentClick(event: MouseEvent) {
  if (pagesView.value && landPagedNoteReference(event)) return
  onLinkClick(event)
}
// A reference previews its note in the book view's word-link tooltip, with its whole lifecycle
// (useLinkPreviewTooltip): hover delay, a grace period to reach the panel, stays open while the
// pointer is inside, a selection drag or a context menu is under way; closes on leave, Esc, the
// close button, a text scroll, a window resize or a click. Its toolbar (text size, close),
// selection, copy, scrolling and resize are the panel's own. A plain click on the reference is
// the book view's "open": the note lands in the notes pane.
// the element the references live in: the continuous view's scroller, or the Pages view's
const linkContainer = ref<HTMLElement | null>(null)
watchEffect(() => { linkContainer.value = pagesView.value ? pagedView.value?.hostElement() ?? null : scrollerElement.value }, { flush: 'post' })
const {
  linkPreview: noteTooltip,
  closeLinkPreview: closeNoteTooltip,
  keepOpen: keepNoteTooltipOpen,
  releaseOpen: releaseNoteTooltip,
  beginSelection: beginNoteTooltipSelection,
} = useLinkPreviewTooltip(linkContainer, {
  selector: '.note-reference[data-note-kind]',
  linkKey: (element) => referenceKey(element as HTMLElement),
  preview: async (element) => {
    const html = pagesView.value ? await pagedNoteHtml(element as HTMLElement) : await noteHtmlForReference(element as HTMLElement)
    // the tooltip shows its HTML once: wait for the note's pictures' sources (a picture without one is an empty box)
    return html == null ? null : { bookTitle: '', tocPath: '', html: await pictures.withLoadedPictureSources(html) }
  },
  activate: (element) => isEditable ? editNoteOfReference(element as HTMLElement)
    : pagesView.value ? landPagedNote(element as HTMLElement) : openNoteFromReference(element as HTMLElement),
})
const REFERENCE_FLASH_MS = 2000

/** Briefly marks an element the reader was jumped to (a note reference, a bookmark target). */
function flash(element: Element | null | undefined) {
  if (!element) return
  element.scrollIntoView({ block: 'nearest' })
  element.classList.add('note-reference--current')
  setTimeout(() => element.classList.remove('note-reference--current'), REFERENCE_FLASH_MS)
}

// Links in the document. Internal ones (a TOC field entry, a cross-reference, w:hyperlink
// w:anchor) point at "#bookmark-<name>": the block is asked of the index and reached by a
// windowed jump - the browser never follows the # (the target may not be mounted). A table of
// contents FastDocView built itself (a TOC field Word saved without a result) points at
// "#block-<index>": the heading's block, reached by the same jump. Book
// links (otzaria:// book:// zayit:// seforim:// kitveihakodeshapp://, by id or title) open inside the app; a
// book this library lacks says so. Web and mail
// links keep their default (they open outside the app).
const hostSearchStore = useHostSearchStore()
function onLinkClick(event: MouseEvent): boolean {
  const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>('a[href]')
  const href = anchor?.getAttribute('href') ?? ''
  if (!anchor || !href) return false
  if (href.startsWith('#bookmark-')) {
    event.preventDefault()
    void goToBookmark(href)
    return true
  }
  if (href.startsWith('#block-')) {
    event.preventDefault()
    const blockIndex = Number.parseInt(href.slice('#block-'.length), 10)
    if (Number.isInteger(blockIndex) && blockIndex >= 0) void goToBlock(blockIndex)
    return true
  }
  const bookLink = parseBookLink(href)
  if (bookLink) {
    event.preventDefault()
    void openBookLinkOrSay(bookLink)
    return true
  }
  const searchQuery = parseSearchLink(href)
  if (searchQuery) {
    event.preventDefault()
    hostSearchStore.openSearchLink(searchQuery)
    return true
  }
  if (href.startsWith(TORAT_EMET_LINK) || href.startsWith(TORAT_EMET_ID_LINK)) {
    event.preventDefault()
    void openToratEmetLink(href)
    return true
  }
  if (href.startsWith('#')) return false
  event.preventDefault()
  // Any other library-app link (an Otzaria tool or settings page): never hand it to the shell.
  if (anchor.dataset.appLink || isLibraryAppLink(href)) showToast(t('fastDocView.linkNotSupported'))
  else void openUrlInSystemBrowser(href)
  return true
}
// A Torat Emet cross-book reference ("{דברים ו-ז}"; FastDocView writes "#torat-emet:<book>/<anchor>"): the book of that title in
// this book's library opens in a new tab at the verse (its anchor is reached once the file is open, by the bookmark lookup).
const TORAT_EMET_LINK = '#torat-emet:'
// The marker form: "#torat-emet-id:<UniqueId>/<anchor>" - the book is found by its UniqueId in the install's BooksConfig.txt.
const TORAT_EMET_ID_LINK = '#torat-emet-id:'
async function openToratEmetLink(href: string) {
  const byId = href.startsWith(TORAT_EMET_ID_LINK)
  const rest = href.slice((byId ? TORAT_EMET_ID_LINK : TORAT_EMET_LINK).length)
  const slash = rest.indexOf('/')
  if (slash <= 0 || !filePath) return
  let bookName: string
  let anchor: string
  try {
    bookName = decodeURIComponent(rest.slice(0, slash))
    anchor = decodeURIComponent(rest.slice(slash + 1))
  } catch {
    showToast(t('fastDocView.bookNotInLibrary'))
    return
  }
  const uniqueId = byId ? Number.parseInt(bookName, 10) : undefined
  if (byId && !/^\d+$/.test(bookName)) return
  const target = await fastDocViewApi.toratEmetLinkTarget(filePath, byId ? '' : bookName, uniqueId).catch(logged('FastDocViewPage: fastDocViewApi.toratEmetLinkTarget', null))
  if (!target) {
    showToast(t('fastDocView.bookNotInLibrary'))
    return
  }
  const name = target.substring(Math.max(target.lastIndexOf('\\'), target.lastIndexOf('/')) + 1)
  if (byId) bookName = name.replace(/\.[^.]+$/, '')   // an id link names no title: the file's name
  const route = '/fast-doc-view' as const
  const targetTabId = paneNavigation.openTab({ route, title: bookName }).id
  // the new page reads its file's view state when it mounts: the anchor to reach once the file is open
  await tabStore.setTabViewState(targetTabId, { fastDocViewFile: target, fastDocViewPendingBookmark: anchor, fastDocViewBlockIndex: 0, fastDocViewBlockOffset: 0 })
  tabStore.updateTab(targetTabId, { route, title: bookName, localFileName: name, localFilePath: target, localFileVirtualUrl: undefined, isOtzariaAddin: false })
}
async function openBookLinkOrSay(bookLink: ParsedBookLink) {
  if (!(await hostSearchStore.openBookLink(bookLink))) showToast(t('fastDocView.bookNotInLibrary'))
}
async function goToBlock(blockIndex: number) {
  if (pagesView.value) { await pagedView.value?.jumpToBlock(blockIndex); return }
  // A block the index still building has not reached yet: the row source answers once it has.
  await windowedScroller.value?.scrollToIndex(blockIndex)
  if (blockIndex >= fastDocument.blockCount.value) return
  flash(windowedScroller.value?.rowElement(blockIndex) as HTMLElement | null | undefined)
}
async function goToBookmark(href: string) {
  const documentId = fastDocument.summary.value?.documentId
  if (!documentId) return
  let name: string
  try { name = decodeURIComponent(href.slice('#bookmark-'.length)) } catch { name = href.slice('#bookmark-'.length) }
  // a changed file reopens, then the lookup runs once more on the reopened document
  const lookUp = (id: string) => fastDocViewApi.bookmark(id, name)
  const blockIndex = await lookUp(documentId).catch(async (caught: unknown) => {
    if (!(await fastDocument.reopenIfSourceChanged(caught, documentId))) return logged('FastDocViewPage: fastDocViewApi.bookmark', null)(caught)
    const reopenedId = fastDocument.summary.value?.documentId
    return reopenedId && reopenedId !== documentId ? lookUp(reopenedId).catch(logged('FastDocViewPage: fastDocViewApi.bookmark', null)) : null
  })
  if (blockIndex == null) {
    showToast(t('fastDocView.bookmarkNotFound'))
    return
  }
  if (pagesView.value) { await pagedView.value?.jumpToBlock(blockIndex); return }
  // Past the blocks the scroller knows (an index still building): its row source answers once the block is.
  await windowedScroller.value?.scrollToIndex(blockIndex)
  const row = windowedScroller.value?.rowElement(blockIndex) as HTMLElement | null | undefined
  flash([...(row?.querySelectorAll<HTMLElement>('.bookmark[id]') ?? [])].find((element) => element.id === href.slice(1)) ?? row)
}
async function goToNoteReference(note: FastDocViewIndexedNote) {
  // Sync on: the text's jump must not move the notes off the note the reader came from.
  followPinnedNote.value = note.index
  editor?.userMovedCaret()
  await windowedScroller.value?.scrollToIndex(note.blockIndex)
  const row = windowedScroller.value?.rowElement(note.blockIndex) as HTMLElement | null | undefined
  const references = [...(row?.querySelectorAll<HTMLElement>(`.note-reference[data-note-kind="${note.kind}"]`) ?? [])]
  const reference = references.find((element) => Number(element.dataset.noteNumber) === note.number && (element.textContent ?? '').trim() === note.label) ?? references[0]
  flash(reference)
}
</script>

<template>
  <div ref="pageElement" class="fast-doc-view">
    <!-- The toolbar docks to the edge the reader dragged it to (the book view's toolbar position
         setting): one toolbar element, placed by the frame's orientation class. -->
    <!-- The commentary panels around the document, its file's name their default book (the PDF viewer's shell).
         Not in a notebook (editing): no buttons there. This page is made per file (filePath is read once). -->
    <DocumentCommentaryShell
      :tab-id="tabId"
      :default-book-name="filePath"
      :host-place="headingPlace"
      :title="paneNavigation.activeTab.title ?? ''"
    >
    <template #default="{ toggle, open, canUseSidePanel }">
    <div class="fast-doc-view-frame reading-frame" :class="`toolbar-at-${toolbarPosition}`">
    <FastDocViewToolbar
      v-if="toolbarVisible"
      :commentary-panels="editor ? null : { canUseSidePanel, open }"
      @toggle-commentary="toggle"
      ref="toolbarRef"
      :file-path="filePath"
      :toc-visible="tocVisible"
      :notes-visible="notesVisible && hasNotes"
      :notes-sync="notesSync"
      :notes-place="notesPlace"
      :can-place-notes-beside="canPlaceNotesBeside"
      :has-headings="outline.length > 0"
      :has-notes="hasNotes && !pagesView"
      :zoom="zoom"
      :zoom-min="zoomMin"
      :notes-zoom="notesZoom"
      @toggle-toc="toggleToc"
      @toggle-notes="toggleNotes"
      @set-notes-place="setNotesPlace"
      :ignore-margins="settingsStore.fastDocViewIgnoreMargins"
      :pages-view="pagesView"
      :page-number="pagedPage"
      :page-count="pagedPageCount"
      :pages-fit="pagesFit"
      :pages-paper="pagesPaper"
      :flat-pages="settingsStore.fastDocViewFlatPages"
      @toggle-flat-pages="settingsStore.fastDocViewFlatPages = !settingsStore.fastDocViewFlatPages"
      :pages-scroll="pagesScroll"
      :pages-spread="pagesSpread"
      @set-pages-scroll="setPagesScroll"
      @set-pages-spread="setPagesSpread"
      @set-pages-fit="setPagesFit"
      @set-pages-paper="setPagesPaper"
      @go-to-page="pagedView?.goToPage($event)"
      @toggle-pages-view="togglePagesView"
      @toggle-ignore-margins="settingsStore.fastDocViewIgnoreMargins = !settingsStore.fastDocViewIgnoreMargins"
      @toggle-notes-sync="notesSync = !notesSync"
      @zoom-in="zoomBoth((current) => zoomIn(current, zoomMin))"
      @zoom-out="zoomBoth((current) => zoomOut(current, zoomMin))"
      @set-zoom="zoomBoth(() => $event)"
      :pdf-state="pdfState"
      :can-open-as-pdf="canOpenAsPdf"
      @open-as-pdf="openAsPdf"
      @cancel-open-as-pdf="cancelOpenAsPdf"
      @open-converted-pdf="openConvertedPdf"
      @open-in-default-app="openInDefaultApp"
      :search-visible="searchVisible"
      @toggle-search="searchVisible ? closeSearch() : openSearch()"
      :read-aloud-open="readAloudOpen"
      @toggle-read-aloud="toggleReadAloud"
      @go-to-next-line="stepOneBlock(1)"
      @go-to-previous-line="stepOneBlock(-1)"
      @show-details="detailsOpen = true"
      :editing="!!editor"
      :format-bar-visible="formatBarVisible"
      @toggle-format-bar="settingsStore.fastDocViewFormatBar = !settingsStore.fastDocViewFormatBar"
      @navigate-to-previous-section="navigateToAdjacentHeading('previous')"
      @navigate-to-next-section="navigateToAdjacentHeading('next')"
    />
    <FastDocViewNoteEditor v-if="noteEditing" :number="noteEditing.number" :lines="noteEditing.lines" @save="saveNoteEditor" @close="closeNoteEditor" />
    <FastDocViewDetailsDialog v-if="detailsOpen" :file-path="filePath" :summary="fastDocument.summary.value" :reopen-if-source-changed="fastDocument.reopenIfSourceChanged" @close="detailsOpen = false" />
    <div class="fast-doc-view-body reading-frame-body">
      <ReadAloudPanel v-if="readAloudOpen" :read-aloud="readAloud" @play="startReadAloud" @close="closeReadAloud" />
      <ReaderSideBar
        v-if="tocVisible"
        v-model:mode="shownSideMode"
        :modes="sideModes"
        :toggle-button-el="tocToggleButton"
        @close="tocVisible = false"
      >
        <template #default="{ mode }">
          <FastDocViewToc v-if="mode === 'toc'" ref="tocRef" :saved-state="tocState" :outline="outline" :active-node-id="activeOutlineNodeId" :is-right-to-left="isRightToLeft" @select="onOutlineSelect" />
          <!-- the Pages view's page thumbnails (each drawing carries the document stylesheet's scope attribute itself) -->
          <PagedThumbnails
            v-else-if="mode === 'thumbnails' && pagesView && pagedView?.thumbnailSource()"
            :page-count="pagedPageCount"
            :laid-out-count="pagedLaidOut"
            :page-number="pagedPage"
            :source="pagedView.thumbnailSource()!"
            @select="pagedView?.goToPage($event)"
          />
          <SideBarSearchResults
            v-else-if="mode !== 'thumbnails'"
            ref="sideSearchRef"
            :count="search.matchCount.value"
            :searching="search.isSearching.value"
            :has-query="!!search.query.value.trim()"
            :current-index="search.matchCount.value ? search.currentMatch.value : -1"
            :key-of="sideSearchResults.keyOf"
            :location-of="sideSearchResults.locationOf"
            :snippet-of="sideSearchResults.snippetOf"
            :rows-version="[sideSearchResults.rowsVersion.value, search.matches.value, outline]"
            :query="search.query.value"
            @select="onSideSearchSelect"
            @query-change="onSideQueryChange"
            @next="onSideStep"
          />
        </template>
      </ReaderSideBar>
      <div class="fast-doc-view-main" :style="{ '--reading-search-bar-top-offset': `${ribbonHeight}px` }">
        <!-- editing mode: the formatting bar, shown / hidden by the toolbar's toggle -->
        <FastDocViewRibbon v-if="formatting && formatBarVisible" ref="ribbonRef" :formatting="formatting" :clipboard="clipboard" :editing="ribbonEditing" :notes="ribbonNotes" :paragraph="paragraph" :styles="styles" :table="ribbonTable" />
        <FastDocViewPasteOptions v-if="clipboard" :clipboard="clipboard" />
        <!-- the Font dialog (Ctrl+D, the ribbon's launcher): drawn here so it opens with the ribbon hidden too -->
        <FastDocViewFontDialog
          v-if="formatting?.fontDialogTarget.value" :looks="formatting.runLooks.value" :bold="formatting.looks.value.bold"
          :italic="formatting.looks.value.italic" :underline-styles="UNDERLINE_STYLES" @apply="formatting.applyFontDialog" @close="formatting.closeFontDialog"
        />
        <!-- the Paragraph dialog (Home > Paragraph launcher) -->
        <FastDocViewParagraphDialog v-if="paragraph?.dialog.value" :looks="paragraph.dialog.value.looks" @apply="paragraph.applyDialog" @close="paragraph.closeDialog" />
        <!-- the Footnote and Endnote dialog (References > Footnotes launcher) -->
        <FastDocViewNoteOptionsDialog v-if="noteDialog" :properties="noteDialog" @apply="applyNoteDialog" @close="closeNoteDialog" />
        <!-- the text's context menu: both views (the Pages view shows it while editing) -->
        <ContextMenu ref="contextMenuRef" :items="contextMenuItems" />
        <!-- the book view's floating search bar (same component, same behaviour) -->
        <ReadingSearchBar
          :visible="searchVisible"
          :keep-focus="searchKeepsFocus"
          :toolbar-position="toolbarPosition"
          :match-count="activeSearch.query.value.trim() && !activeSearch.isSearching.value && activeSearch.matchCount.value === 0 ? 0 : activeSearch.matchCount.value || -1"
          :current-match="activeSearch.currentMatch.value"
          :commentary-visible="notesVisible && hasNotes"
          :open-commentary-slots="notesVisible && hasNotes ? [notesSearchSlot] : []"
          :mode="searchMode"
          :panel-placeholder="$t('fastDocView.searchNotesPlaceholder')"
          :query="activeSearch.query.value"
          @close="closeSearch"
          @mode-change="searchMode = $event"
          @query-change="activeSearch.query.value = $event"
          @next="onSearchStep('forward')"
          @prev="onSearchStep('backward')"
        >
          <!-- editing mode: VS Code's find options and the replace row (useFastDocViewFindReplace) -->
          <template v-if="findReplace && !isNotesSearch" #options>
            <button class="find-option" :class="{ on: findReplace.matchCase.value }" :aria-pressed="findReplace.matchCase.value"
                    :title="$t('fastDocView.findReplace.matchCase')" @click="findReplace.matchCase.value = !findReplace.matchCase.value">
              <IconTextCaseTitle16Regular />
            </button>
            <button class="find-option" :class="{ on: findReplace.wholeWord.value }" :aria-pressed="findReplace.wholeWord.value"
                    :title="$t('fastDocView.findReplace.wholeWord')" @click="findReplace.wholeWord.value = !findReplace.wholeWord.value">
              <IconTextWholeWord16Regular />
            </button>
            <button class="find-option" :class="{ on: findReplace.isRegex.value, invalid: findReplace.invalidPattern.value }" :aria-pressed="findReplace.isRegex.value"
                    :title="findReplace.invalidPattern.value ? $t('fastDocView.findReplace.invalidRegex') : $t('fastDocView.findReplace.regex')"
                    @click="findReplace.isRegex.value = !findReplace.isRegex.value">
              <IconCodeText16Regular />
            </button>
            <button class="find-option replace-toggle" :class="{ open: findReplace.replaceVisible.value }" :aria-expanded="findReplace.replaceVisible.value"
                    :title="shortcuts.textFor('doc.replace') ? `${$t('fastDocView.findReplace.toggleReplace')} (${shortcuts.textFor('doc.replace')})` : $t('fastDocView.findReplace.toggleReplace')"
                    @click="findReplace.replaceVisible.value = !findReplace.replaceVisible.value">
              <IconChevronRight16Regular />
            </button>
          </template>
          <template v-if="findReplace && findReplace.replaceVisible.value && !isNotesSearch" #below>
            <input ref="replaceInputRef" v-model="findReplace.replaceText.value" class="replace-input" type="text" spellcheck="false" autocomplete="off"
                   :placeholder="$t('fastDocView.findReplace.replacePlaceholder')" @keydown="onReplaceKeydown" />
            <button class="find-option" :disabled="activeSearch.matchCount.value === 0 || findReplace.isReplacing.value"
                    :title="$t('fastDocView.findReplace.replace')" @click="findReplace.replaceOne()">
              <IconArrowSwap16Regular />
            </button>
            <button class="replace-all" :disabled="activeSearch.matchCount.value === 0 || findReplace.isReplacing.value"
                    :title="$t('fastDocView.findReplace.replaceAllTitle')" @click="findReplace.replaceAll()">
              {{ $t('fastDocView.findReplace.replaceAll') }}
            </button>
          </template>
        </ReadingSearchBar>
        <MessageBanner
          v-if="fastDocument.indexBuildFailed.value"
          severity="warning"
          :message="$t('fastDocView.indexBuildFailed')"
          :dismissible="true"
        />
        <MessageBanner
          v-if="fastDocument.readError.value && !fastDocument.error.value"
          severity="error"
          :message="readErrorText.message"
          :details="readErrorText.details"
          :dismissible="false"
        >
          <template #actions>
            <button type="button" class="fast-doc-view-banner-action" data-fast-doc-view-retry-read @click="fastDocument.retryRead">{{ $t('fastDocView.retry') }}</button>
          </template>
        </MessageBanner>
        <!-- the note preview of the Pages view (the continuous view draws its own inside its pane; both are teleported) -->
        <WordLinkTooltip
          v-if="pagesView && noteTooltip"
          :key="`note-${noteTooltip.id}`"
          :data="noteTooltip"
          @pointer-enter="keepNoteTooltipOpen"
          @pointer-leave="releaseNoteTooltip"
          @select-start="beginNoteTooltipSelection"
          @close="closeNoteTooltip"
        />
        <MessageBanner
          v-if="!filePath"
          severity="info"
          :message="$t('fastDocView.noFileOpen')"
          :dismissible="false"
        />
        <MessageBanner
          v-else-if="fastDocument.error.value"
          severity="error"
          :message="openErrorText.message"
          :details="openErrorText.details"
          :dismissible="false"
        >
          <template #actions>
            <button type="button" class="fast-doc-view-banner-action" data-fast-doc-view-retry-open @click="retryOpen">{{ $t('fastDocView.retry') }}</button>
          </template>
        </MessageBanner>
        <!-- The Pages view lays the document out once, from the final index: while a first open still builds it, blocks drawn
             with what only the final index knows (fields, numbering) are provisional and the sections are not all known, so
             pages measured then would break differently and have to be measured again. The continuous view reads meanwhile. -->
        <LoadingAnimation v-else-if="fastDocument.isLoading.value || !stateReady || (pagesView && !fastDocument.isIndexComplete.value && !fastDocument.indexBuildFailed.value)" />
        <FastDocViewPagedView
          v-else-if="pagesView && fastDocument.summary.value"
          ref="pagedView"
          :key="`${fastDocument.summary.value.documentId}|${settingsStore.censorCacheKey}|${settingsStore.cleanTextFlags}`"
          :api="fastDocViewApi"
          :read-blocks="fastDocument.readBlocks"
          :read-notes="fastNotes.readNotes"
          :notes-of-blocks="fastNotes.notesOfBlocks"
          :summary="fastDocument.summary.value"
          :file-path="filePath"
          :zoom="zoom"
          :initial-block="initialIndex ?? 0"
          :initial-anchor="initialPagedAnchor"
          :fit="pagesFit"
          :paper="pagesPaper"
          :flat="settingsStore.fastDocViewFlatPages"
          :scroll-mode="pagesScroll"
          :spread="pagesSpread"
          @zoom-change="onPagedZoomChange"
          :highlight="pagedHighlight"
          :current-match="pagedCurrentMatch"
          :read-aloud-word="readAloudWord"
          :scope-id="contentRootId"
          :reopen-if-source-changed="fastDocument.reopenIfSourceChanged"
          :editable="isEditable"
          :page-filled="pagedEditing?.pageFilled"
          @contextmenu="isEditable ? onScrollerContextMenu($event) : undefined"
          :dir="isRightToLeft ? 'rtl' : 'ltr'"
          @click="onContentClick"
          @select-all="isPagedSelectAll = $event"
          @position="savePagedPosition"
          @page-info="pagedPage = $event.page; pagedPageCount = $event.total; pagedLaidOut = $event.laidOut"
        />
        <SplitPane v-else-if="fastDocument.summary.value" class="fast-doc-view-notes-split" :data-fast-doc-view-root="contentRootId" v-model="notesFraction" :bottom-visible="notesVisible && hasNotes" :second-place="effectiveNotesPlace">
          <template #top>
            <div
              class="fast-doc-view-content"
              :dir="isRightToLeft ? 'rtl' : 'ltr'"
              @click="onContentClick"
            >
              <!-- editing (a notebook): no selection toolbar over the text being edited -->
              <SelectionToolbar v-if="!isEditable" :container="scrollerElement" :items="contextMenu.items" :menu="contextMenuRef" />
              <WordLinkTooltip
                v-if="noteTooltip"
                :key="`note-${noteTooltip.id}`"
                :data="noteTooltip"
                @pointer-enter="keepNoteTooltipOpen"
                @pointer-leave="releaseNoteTooltip"
                @select-start="beginNoteTooltipSelection"
                @close="closeNoteTooltip"
              />
              <WindowedScroller
                :ref="onScrollerMounted"
                class="fast-doc-view-scroller"
                :class="flowPaper.class"
                :style="[scrollerEndsStyle, flowPaper.style]"
                :count="fastDocument.blockCount.value"
                :initial-index="initialIndex"
                :initial-offset-px="initialOffsetPx"
                :ensure-rows="fastDocument.ensureBlocks"
                :row-source-version="fastDocument.contentVersion.value + fastDocument.refetchVersion.value"
                :pinned-indexes="scrollerPins"
                :landmark-tiers="fastDocument.landmarkTiers.value"
                :row-weights="fastDocument.rowWeights.value"
                :contenteditable="isEditable ? 'true' : undefined"
                :spellcheck="isEditable ? 'false' : undefined"
                tabindex="0"
                @scroll="onScrollerScroll"
                @moveend="onScrollerMoveEnd"
                @contextmenu="onScrollerContextMenu"
              >
                <template #row="{ index }">
                  <FastDocViewBlock
                    v-if="fastDocument.blockAt(index)"
                    :column-style="blockColumnStyle(index)"
                    :text-style="blockTextStyle"
                    :html="blockHtml(index)"
                    :editable="isEditable"
                  />
                </template>
              </WindowedScroller>
            </div>
          </template>
          <template #bottom>
            <FastDocViewNotesPane
              ref="notesPaneRef"
              :note-count="fastNotes.noteCount.value"
              :ensure-notes="fastNotes.ensureNotes"
              :note-at="fastNotes.noteAt"
              :row-source-version="fastNotes.contentVersion.value + fastNotes.refetchVersion.value"
              :column-style="blockColumnStyle"
              :is-right-to-left="isRightToLeft"
              :land-index="landNoteIndex"
              :landing-nonce="noteLandingNonce"
              :follow-index="notesFollowIndex"
              :font-px="notesFontPx"
              :with-picture-sources="pictures.withPictureSources"
              :search-query="searchVisible && isNotesSearch ? notesSearch.query.value : ''"
              :search-words="notesSearch.isLanguageSearch.value ? notesSearch.markWords.value : null"
              @close="notesVisible = false"
              @go-to-reference="goToNoteReference"
            />
          </template>
        </SplitPane>
      </div>
    </div>
    </div>
    </template>
    </DocumentCommentaryShell>
  </div>
</template>

<style scoped>
:global(::highlight(fast-doc-view-find)) {
  background-color: color-mix(in srgb, #f5a623 45%, transparent);
}
:global(::highlight(fast-doc-view-find-current)) {
  background-color: #f5a623;
  color: #000;
}
:global(::highlight(fast-doc-view-inactive-selection)) {
  /* VS Code's editor.inactiveSelectionBackground: the selection while the focus is outside the text */
  background-color: color-mix(in srgb, Highlight 35%, transparent);
}
:global(::highlight(fast-doc-view-spelling)) {
  text-decoration: underline wavy #d13438;
  text-decoration-skip-ink: none;
}
.find-option {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  border-radius: 4px;
  color: var(--text-secondary);
}
.find-option svg { width: 16px; height: 16px; }
.find-option.on { color: var(--accent-color); background: color-mix(in srgb, var(--accent-color) 14%, transparent); }
.find-option.invalid { color: var(--status-danger); }
.find-option:disabled, .replace-all:disabled { opacity: 0.3; cursor: default; }
.replace-toggle svg { transition: transform 120ms ease; }
.replace-toggle.open svg { transform: rotate(90deg); }
.replace-input {
  width: 130px;
  height: 24px;
  margin-inline-start: 6px;
  border: none;
  background: none;
  outline: none;
  font-size: 13px;
  color: var(--text-primary);
}
.replace-input::placeholder { color: var(--text-secondary); }
.replace-all {
  height: 24px;
  padding: 0 8px;
  border-radius: 4px;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
}
.fast-doc-view-banner-action {
  flex: none;
  align-self: center;
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.fast-doc-view-banner-action:hover { background: var(--hover-bg, var(--bg-secondary)); }
.fast-doc-view-banner-action:focus-visible { outline: 2px solid var(--accent-color); outline-offset: 1px; }
.fast-doc-view {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-primary);
}
/* The frame (reading-frame, readingToolbar.css) places the toolbar at its edge. */
.fast-doc-view-body {
  position: relative;
  display: flex;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
.fast-doc-view-main {
  /* the search bar floats inside it, as in the book view's content-area */
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.fast-doc-view-content {
  height: 100%;
  position: relative;
}
/* The column's only margins are the document's own (its page text width, blockColumnStyle) plus
   this small fixed gutter, so text never touches the pane's edge on a narrow window. Not the book
   view's reading column (readingColumn.css padding, --lines-content-max-width from its settings).
   On the page, so the notes pane's entries take the same column as the document. */
.fast-doc-view {
  --fast-doc-view-column-padding: 12px;
  /* The library stylesheet's own colours (var(--fdv-*, Word's value)) follow the app theme. The document's
     explicit colours come as light-dark(original, dark variant) and follow the root's color-scheme. */
  --fdv-text: var(--text-primary);
  --fdv-link: var(--accent-color);
  --fdv-muted: var(--text-secondary);
  --fdv-muted-strong: var(--text-secondary);
  --fdv-rule: var(--border-color);
  --fdv-table-border: color-mix(in srgb, var(--text-primary) 45%, var(--bg-primary));
  --fdv-frame-border: var(--border-color);
}
/* The scroller's class lands on its inner viewport (not the component root), which carries no scope
   attribute: anchor on this page's own element instead. */
/* The scrollbar follows the APP's direction (left in RTL, like the book view), not the document's:
   the scroller takes the app's direction (rtl unless <html dir="ltr">, as ContextMenu reads it),
   its rows take the document's. */
.fast-doc-view-content > :deep(.windowed-scroller) {
  direction: rtl;
}
:global(html[dir='ltr']) .fast-doc-view-content > :deep(.windowed-scroller) {
  direction: ltr;
}
.fast-doc-view-content[dir='rtl'] :deep(.fast-doc-view-scroller > .windowed-scroller-content) {
  direction: rtl;
}
.fast-doc-view-content[dir='ltr'] :deep(.fast-doc-view-scroller > .windowed-scroller-content) {
  direction: ltr;
}
.fast-doc-view-content :deep(.fast-doc-view-scroller > .windowed-scroller-content) {
  padding-block-start: var(--fast-doc-view-scroller-start-padding, 24px);
  padding-block-end: var(--fast-doc-view-scroller-end-padding, 24px);
}
.fast-doc-view-content :deep(.note-reference--current) {
  background: color-mix(in srgb, var(--accent-color) 25%, transparent);
  border-radius: 2px;
}
/* The separator between the text and its notes: hairline + soft shadow cast onto the text
   (user-approved). The notes start 6px under it. The app sash's 8px grab band, hover / drag
   accent and cursor are unchanged. */
.fast-doc-view-notes-split > :deep(.sash-h) {
  height: 2px;
}
.fast-doc-view-notes-split > :deep(.sash-v) {
  width: 2px;
}
/* a border-coloured hairline plus a soft shadow falling from the notes onto the text */
.fast-doc-view-notes-split > :deep(.sash-h)::after {
  height: 1px;
  background: var(--border-color);
  box-shadow: 0 -2px 6px color-mix(in srgb, var(--text-primary) 14%, transparent);
  z-index: 1;
}
.fast-doc-view-notes-split > :deep(.sash-v)::after {
  width: 1px;
  background: var(--border-color);
  box-shadow: 0 0 6px color-mix(in srgb, var(--text-primary) 14%, transparent);
  z-index: 1;
}
.fast-doc-view-notes-split > :deep(.sash-h:hover)::after,
.fast-doc-view-notes-split > :deep(.sash-h:active)::after {
  height: 4px;
  background: color-mix(in srgb, var(--accent-color) 50%, transparent);
}
.fast-doc-view-notes-split > :deep(.sash-v:hover)::after,
.fast-doc-view-notes-split > :deep(.sash-v:active)::after {
  width: 4px;
  background: color-mix(in srgb, var(--accent-color) 50%, transparent);
}
</style>
