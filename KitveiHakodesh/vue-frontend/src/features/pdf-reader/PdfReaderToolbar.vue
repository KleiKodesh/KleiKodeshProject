<script setup lang="ts">
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import {
  IconChevronLeft20Regular,
  IconChevronRight20Regular,
  IconZoomIn20Regular,
  IconZoomOut20Regular,
  IconAutoFitWidth20Regular,
  IconScaleFit20Regular,
  IconRatioOneToOne20Regular,
  IconPageFit20Regular,
  IconSearch20Regular,
  IconEdit20Regular,
  IconComment20Regular,
  IconBookmarkAdd20Regular,
  IconEdit20Filled,
  IconScanText20Regular,
  IconMoreHorizontal24Regular,
  IconGrid20Regular,
  IconPrint20Regular,
  IconDismiss20Regular,
  IconSave20Regular,
  IconSaveEdit20Regular,
  IconFolderOpen20Regular,
  IconArrowMinimize20Regular,
  IconFolderZip20Regular,
  IconSquare20Regular,
  IconSquareShadow20Regular,
  IconTextT20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { CommentarySlot } from '@/features/book-view/bookViewTypes'
import { ownBookNameCandidates, ownBookTitleCandidates } from '@/features/book-view/commentary/useDocumentCommentaryPanels'
import { commentaryPanelButtons, type CommentaryPanelsControls } from '@/features/book-view/commentary/commentaryPanelButtons'
import { revealFileInFolder } from '@/webview-host/bridge'
import { usePressRepeat } from '@/composables/usePressRepeat'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import IconPdfScrollVertical from './icons/IconPdfScrollVertical.vue'
import IconReaderSideBar from '@/components/sideBar/IconReaderSideBar.vue'
import IconPdfScrollHorizontal from './icons/IconPdfScrollHorizontal.vue'
import IconPdfScrollWrapped from './icons/IconPdfScrollWrapped.vue'
import IconPdfSpreadOdd from './icons/IconPdfSpreadOdd.vue'
import IconPdfSpreadEven from './icons/IconPdfSpreadEven.vue'
import IconPdfFirstPage from './icons/IconPdfFirstPage.vue'
import IconPdfLastPage from './icons/IconPdfLastPage.vue'
import IconPdfRotateClockwise from './icons/IconPdfRotateClockwise.vue'
import IconPdfRotateCounterclockwise from './icons/IconPdfRotateCounterclockwise.vue'
import IconPdfPresentation from './icons/IconPdfPresentation.vue'
import IconPdfDocumentProperties from './icons/IconPdfDocumentProperties.vue'
import IconPdfSelectTool from './icons/IconPdfSelectTool.vue'
import IconPdfHandTool from './icons/IconPdfHandTool.vue'
import ConversionActionButton from '@/components/ConversionActionButton.vue'
import ContextMenu, { type ContextMenuItem, type ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { choiceItems } from '@/composables/useToolbarMoreMenu'
import { TOOLBAR_BUTTON_SIZE } from '@/composables/useToolbarOverflow'
import { useToolbarDrag } from '@/composables/useToolbarDrag'
import ToolbarDropPreview from '@/components/ToolbarDropPreview.vue'
import { groupStartsOf, useGroupedToolbar, type GroupedToolbarItem } from '@/composables/useGroupedToolbar'
import { usePageNumberPlace } from '@/composables/usePageNumberPlace'
import PdfIconDropdown, { type IconDropdownOption } from './PdfIconDropdown.vue'
import PaperDropdown from '@/components/pagedView/PaperDropdown.vue'
import { usePaperChoices } from '@/components/pagedView/usePaperChoices'
import { PDF_KEYS as K, withKey } from './usePdfReaderShortcuts'
import { MAX_SCALE, MIN_SCALE, ScrollMode, SpreadMode, type ScalePreset } from './usePdfScroller'
import BookViewRelatedBooksDropdown from '@/features/book-view/BookViewRelatedBooksDropdown.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { NO_FILE } from '@/stores/localFileStore'
import { getScannedEditionTextBooks, type ScannedEditionTextBook } from '@/webview-host/seforimApi'
import { peekBookViewState } from '@/stores/tabStatePersistence'

const props = defineProps<{
  pageNumber: number
  pageCount: number
  /** The file on disk, when there is one: "more" then offers to show it in the file manager. */
  filePath?: string | null
  /** The current page's label when the document has page labels (shown with "(n of N)"), else null. */
  pageLabel?: string | null
  scale: number
  preset: ScalePreset | null
  scrollMode: number
  /** Which way the sideways row runs: from the right or from the left. */
  horizontalDirection: 'rtl' | 'ltr'
  spreadMode: number
  searchVisible: boolean
  handTool: boolean
  editVisible: boolean
  /** Note mode is on (a click on a page places a note). */
  noteActive: boolean
  ocrActive: boolean
  tocVisible: boolean
  hasOutline: boolean
  organizerOpen?: boolean
  /** Save is possible: a file to save into and changes not in it yet. */
  canSave?: boolean
  /** The document has changes not saved in its file (the dot on the Save button). */
  dirty?: boolean
  /** A print is being prepared (until its dialog is up): the print button is a turning X that cancels it. */
  printing?: boolean
  /** The text book's line of the page shown (the outline matched to the book's TOC), or null: "back to the text" goes there. */
  shownBookLine?: (bookId: number) => Promise<number | null>
  /** The commentary panels around the PDF (CommentaryPanelsLayout): their buttons. */
  commentaryPanels?: CommentaryPanelsControls | null
}>()

const emit = defineEmits<{
  goToPage: [page: number]
  /** A typed page: a page label or a number (usePdfScroller goToPageLabel). */
  goToPageText: [text: string]
  /** First / last page: a jump, remembered for Back (pdfJumpHistory). */
  jumpToPage: [page: number]
  zoomIn: []
  zoomOut: []
  setZoom: [percent: number]
  setPreset: [preset: ScalePreset]
  setScrollMode: [mode: number]
  setHorizontalDirection: [direction: 'rtl' | 'ltr']
  setSpreadMode: [mode: number]
  rotate: [delta: 90 | -90]
  toggleSearch: []
  toggleHandTool: []
  toggleEdit: []
  addNote: []
  toggleOcr: []
  toggleToc: [toggleButton: HTMLElement]
  presentation: []
  properties: []
  /** Lossless compression of this file / of the PDFs in a folder (compress/PdfCompressDialog). */
  compress: []
  compressFolder: []
  /** Write the page numbers into the document (annotations, saved by the next Save). */
  stampPageNumbers: []
  print: []
  cancelPrint: []
  addBookmark: []
  toggleOrganizer: []
  save: []
  saveAs: []
  toggleCommentary: [slot: CommentarySlot]
}>()

const { t } = useI18n()
const zoomRepeat = usePressRepeat()

// The book view's toolbar shell and position (shared useToolbarDrag + app-wide toolbar position).
// The PDF viewer's own toolbar position (not the book view's): settingsStore.pdfToolbarPosition.
const settings = useSettingsStore()
const { pdfToolbarPosition: toolbarPosition, pdfPageFilters, pdfPaperColor, pdfFlatPages } = storeToRefs(settings)
const toolbarEl = ref<HTMLElement | null>(null)

// A scanned edition opened from a text book: that book's related books, as in the book view.
const paneNavigation = usePaneNavigation()
const tabStore = useTabStore()
const sourceBookId = computed(() => paneNavigation.activeTab.pdfSourceBookId)
const relatedBooksRef = ref<InstanceType<typeof BookViewRelatedBooksDropdown> | null>(null)
/** The text book's top line: live when it is beside the PDF (the other pane), else where it was when the PDF opened. */
function sourceLineIndex(): number {
  const tab = paneNavigation.activeTab
  const bookId = tab.pdfSourceBookId
  const otherId = tab.splitOf ?? tabStore.splitPaneOf(tab.id)?.id
  const other = otherId ? tabStore.tabs.find((t) => t.id === otherId) : undefined
  const live = bookId != null && other?.bookId === bookId ? peekBookViewState(other.id, bookId)?.scrollIndex : undefined
  return live ?? tab.pdfSourceLineIndex ?? 0
}

/** The text book is in the other pane of this tab (the scan opened beside it). */
function isBookBeside(bookId: number): boolean {
  const tab = paneNavigation.activeTab
  const otherId = tab.splitOf ?? tabStore.splitPaneOf(tab.id)?.id
  return otherId != null && tabStore.tabs.find((t) => t.id === otherId)?.bookId === bookId
}

/** A PDF not opened from its book (HebrewBooks page, a file, recents): the text books it is a scanned edition of, else the one titled like it. */
const foundTextBooks = ref<ScannedEditionTextBook[]>([])
watch(
  [
    sourceBookId,
    () => paneNavigation.activeTab.localFileHbBookId,
    () => props.filePath,
    () => paneNavigation.activeTab.localFileHbBookTitle,
    () => paneNavigation.activeTab.localFileName,
  ] as const,
  async ([sourceId, hbId, filePath, hbTitle, fileName], _previous, onCleanup) => {
    let stale = false
    onCleanup(() => { stale = true })
    foundTextBooks.value = []
    if (sourceId != null || (!hbId && !filePath && !fileName)) return
    const names = hbTitle ? ownBookTitleCandidates(hbTitle) : fileName ? ownBookNameCandidates(fileName) : []
    try {
      const books = await getScannedEditionTextBooks({ hbId, filePath, names })
      if (!stale) foundTextBooks.value = books
    } catch (error) {
      console.error('[pdf-reader] finding the text book of the PDF failed', { hbId, filePath, error })
    }
  },
  { immediate: true },
)
/**
 * To the book's text in this tab (the book the scan was opened from, else the ones found for it; not one shown beside): at the daf the PDF shows when its
 * outline is the book's TOC, else where the book was left (its own saved place).
 */
const textBooks = computed<ScannedEditionTextBook[]>(() =>
  (sourceBookId.value != null ? [{ bookId: sourceBookId.value, title: '' }] : foundTextBooks.value).filter((book) => !isBookBeside(book.bookId)))
const canGoBackToText = computed(() => textBooks.value.length > 0)
const backToTextLabel = computed(() => {
  const first = textBooks.value[0]
  if (first?.byName) return t('pdfReader.switchToSameName', { title: first.title })
  return t(sourceBookId.value != null ? 'pdfReader.backToText' : 'pdfReader.switchToText')
})
/** A scan of several books (a set's volumes in one PDF): the reader picks which. */
const textBookItems = computed<ContextMenuLeafItem[]>(() =>
  textBooks.value.map((book) => ({ label: book.title, action: () => { void backToText(book.bookId) } })))
const textBooksMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
function onBackToTextButton(event: MouseEvent) {
  const [first, second] = textBooks.value
  if (!first) return
  if (!second) { void backToText(first.bookId); return }
  const r = (event.currentTarget as HTMLElement).getBoundingClientRect()
  void textBooksMenu.value?.showAtPosition(r.left, r.bottom + 3, r.right)
}
async function backToText(bookId: number) {
  const tab = paneNavigation.activeTab
  const { localFilePath, localFileHbBookId } = tab
  const line = await props.shownBookLine?.(bookId).catch((error) => {
    console.error('[pdf-reader] matching the page to the book failed', { bookId, error })
    return null
  }) ?? null
  // The tab moved on while the place was looked up.
  const now = paneNavigation.activeTab
  if (now.id !== tab.id || now.route !== '/pdf-view' || now.localFilePath !== localFilePath || now.localFileHbBookId !== localFileHbBookId) return
  tabStore.updateTab(tab.id, { ...NO_FILE, route: '/book-view', title: '', bookId, openTocLineIndex: line ?? undefined, navNonce: tabStore.nextNavNonce() })
}

/** The commentary panels' buttons. */
// Even with no commentaries of the book's own: a panel can show another book's.
const commentaryButtons = computed(() => commentaryPanelButtons(props.commentaryPanels, t))

const pageNumbers = usePageNumberPlace(() => emit('stampPageNumbers'))
// Dropdowns: the button shows the chosen item's icon, its name in the tooltip.
const presetOptions = computed<IconDropdownOption<ScalePreset>[]>(() => [
  { value: 'page-width', label: t('pdfReader.fitWidth'), icon: IconAutoFitWidth20Regular },
  { value: 'auto', label: t('pdfReader.fitAuto'), icon: IconScaleFit20Regular },
  { value: 'page-actual', label: t('pdfReader.fitActual'), icon: IconRatioOneToOne20Regular },
  { value: 'page-fit', label: t('pdfReader.fitPage'), icon: IconPageFit20Regular },
])
/**
 * One page-display dropdown (the scroll and spread modes together): a single column, starting with a pair (pages 1-2 together),
 * starting with a single page (page 1 alone, like a book), as many pages per row as fit, or one row sideways.
 */
type DisplayChoice = 'single' | 'pair-first' | 'single-first' | 'wrapped' | 'horizontal-rtl' | 'horizontal-ltr'
const SidewaysLtrIcon = () => h(IconPdfScrollHorizontal, { style: { transform: 'scaleX(-1)' } })   // the row from the left: the right-to-left icon mirrored
const displayOptions = computed<IconDropdownOption<DisplayChoice>[]>(() => [
  { value: 'single', label: t('pdfReader.scrollVertical'), icon: IconPdfScrollVertical },
  { value: 'pair-first', label: t('components.pagedView.spreadPairFirst'), icon: IconPdfSpreadOdd },
  { value: 'single-first', label: t('components.pagedView.spreadSingleFirst'), icon: IconPdfSpreadEven },
  { value: 'wrapped', label: t('pdfReader.scrollWrapped'), icon: IconPdfScrollWrapped },
  { value: 'horizontal-rtl', label: t('components.pagedView.scrollHorizontalRtl'), icon: IconPdfScrollHorizontal },
  { value: 'horizontal-ltr', label: t('components.pagedView.scrollHorizontalLtr'), icon: SidewaysLtrIcon },
])
const displayValue = computed<DisplayChoice>(() => {
  if (props.scrollMode === ScrollMode.WRAPPED) return 'wrapped'
  if (props.scrollMode === ScrollMode.HORIZONTAL) return props.horizontalDirection === 'ltr' ? 'horizontal-ltr' : 'horizontal-rtl'
  return props.spreadMode === SpreadMode.ODD ? 'pair-first' : props.spreadMode === SpreadMode.EVEN ? 'single-first' : 'single'
})
function pickDisplay(choice: DisplayChoice) {
  const sideways = choice === 'horizontal-rtl' || choice === 'horizontal-ltr'
  const scroll = choice === 'wrapped' ? ScrollMode.WRAPPED : sideways ? ScrollMode.HORIZONTAL : ScrollMode.VERTICAL
  const direction = choice === 'horizontal-ltr' ? 'ltr' : 'rtl'
  if (sideways && props.horizontalDirection !== direction) emit('setHorizontalDirection', direction)
  const spread = choice === 'pair-first' ? SpreadMode.ODD : choice === 'single-first' ? SpreadMode.EVEN : SpreadMode.NONE
  if (props.scrollMode !== scroll) emit('setScrollMode', scroll)
  if (props.spreadMode !== spread) emit('setSpreadMode', spread)
}
// Paper: the theme's colours on the PDF's pages (the app-wide page filter setting), the pages' own white,
// or a custom colour tinting them (settingsStore pdfPaperColor).
// The shared paper dropdown (PaperDropdown) and its "more" menu row (usePaperChoices).
const paperValue = computed<string>(() => (pdfPaperColor.value || (pdfPageFilters.value ? 'theme' : 'white')))
const { moreMenuRow: paperMoreMenuRow } = usePaperChoices(() => paperValue.value, paper => settings.setPdfPaper(paper))

// -- Overflow: a narrow toolbar collapses controls into the "more" menu (the book view's
// shared fit arithmetic, useToolbarOverflow). First key = first to go; reading essentials last.
const OVERFLOW_ORDER = [
  'properties', 'file-location', 'save-as', 'print', 'organize', 'presentation', 'rotate', 'page-numbers', 'paper', 'scroll', 'preset',
  'hand', 'zoom', 'first-last', 'search', 'save', 'toc', 'pages',
  'bookmark', 'note', 'edit', 'ocr', 'related', 'commentaries', 'back-to-text',
] as const
type OverflowKey = (typeof OVERFLOW_ORDER)[number]
/** The controls in the order the toolbar shows them, with their group, zone and width. */
/** A book's scan (the book view's PDF): the bookmark and note buttons sit at the end, with the tools, and the hand tool is in the more menu. Fixed for the toolbar's life. */
const bookScan = paneNavigation.activeTab.pdfSourceBookId != null
const MARK_ITEMS: GroupedToolbarItem<OverflowKey>[] = [
  { key: 'bookmark', group: bookScan ? 'marks' : 'panels', zone: bookScan ? 'end' : 'start' },
  { key: 'note', group: bookScan ? 'marks' : 'panels', zone: bookScan ? 'end' : 'start' },
]
const TOOLBAR_ITEMS: GroupedToolbarItem<OverflowKey>[] = [
  { key: 'toc', group: 'panels', zone: 'start' },
  { key: 'commentaries', group: 'panels', zone: 'start', width: () => commentaryButtons.value.length || 1 },
  ...(bookScan ? [] : MARK_ITEMS),
  { key: 'scroll', group: 'layout', zone: 'start' },
  { key: 'paper', group: 'layout', zone: 'start' },
  { key: 'page-numbers', group: 'layout', zone: 'start' },
  { key: 'rotate', group: 'layout', zone: 'start', width: 2 },
  { key: 'presentation', group: 'document', zone: 'start' },
  { key: 'first-last', group: 'pages', zone: 'center', width: 2 },
  { key: 'pages', group: 'pages', zone: 'center', width: () => boxWidth('pages') },
  { key: 'search', group: 'panels', zone: 'center' },
  { key: 'back-to-text', group: 'panels', zone: 'center' },
  { key: 'related', group: 'panels', zone: 'center' },
  { key: 'hand', group: 'tools', zone: 'center' },
  { key: 'zoom', group: 'zoom', zone: 'center', width: () => boxWidth('zoom') },
  { key: 'preset', group: 'zoom', zone: 'center' },
  ...(bookScan ? MARK_ITEMS : []),
  { key: 'edit', group: 'tools', zone: 'end' },
  { key: 'ocr', group: 'tools', zone: 'end' },
  { key: 'organize', group: 'document', zone: 'end' },
  { key: 'save', group: 'document', zone: 'end' },
  { key: 'save-as', group: 'document', zone: 'end' },
  { key: 'print', group: 'document', zone: 'end' },
  { key: 'file-location', group: 'document', zone: 'end' },
  { key: 'properties', group: 'document', zone: 'end' },
]
// The page box ("1 / 364") and zoom box are measured, not guessed: a guess too wide collapses
// controls while there is still room. The last width is kept while a box sits in the menu.
const { isDragging, dropPreviewStyle, isOverBackground } = useToolbarDrag(toolbarEl, toolbarPosition, '.pdf-reader')
const isVertical = computed(() => toolbarPosition.value === 'left' || toolbarPosition.value === 'right')
/** What the top bar draws (and collapses into "more" when narrow). */
// The hand tool is on the bar, except over a book's scan, where it lives in the more menu.
const TOP_BAR_KEYS: ReadonlySet<OverflowKey> = new Set<OverflowKey>(['back-to-text', 'toc', 'commentaries', 'related', 'first-last', 'pages', 'search', ...(bookScan ? [] : ['hand' as const]), 'preset', 'zoom', 'bookmark', 'note', 'edit', 'ocr'])
/** The file and layout controls: always in the "more" menu, never drawn on the bar. */
const MORE_ONLY_KEYS: ReadonlySet<OverflowKey> = new Set<OverflowKey>(TOOLBAR_ITEMS.map((it) => it.key).filter((k) => !TOP_BAR_KEYS.has(k)))
const onThisBar = (k: OverflowKey) => TOP_BAR_KEYS.has(k)
const pageBoxEl = ref<HTMLElement | null>(null)
const pageInputEl = ref<HTMLInputElement | null>(null)
function focusPageInput(e: MouseEvent) {
  if (e.target === pageInputEl.value) return
  e.preventDefault()
  pageInputEl.value?.focus()
  pageInputEl.value?.select()
}
const zoomBoxEl = ref<HTMLElement | null>(null)
// Measured along the toolbar's own axis: the width on a top/bottom toolbar, the height on a side one
// (there the boxes stack their parts and are about one button tall, not 80px wide).
const pageBoxSize = useHostElementSize(pageBoxEl, undefined, { box: 'border-box' })
const zoomBoxSize = useHostElementSize(zoomBoxEl, undefined, { box: 'border-box' })
const pageBoxW = computed(() => (isVertical.value ? pageBoxSize.height.value : pageBoxSize.width.value))
const zoomBoxW = computed(() => (isVertical.value ? zoomBoxSize.height.value : zoomBoxSize.width.value))
let lastPageBoxW = 78
let lastZoomBoxW = 46
let lastAxisVertical = false
/** The page / zoom box's room in button-widths: two buttons plus the measured box. */
function boxWidth(key: 'pages' | 'zoom'): number {
  // A switch of axis drops the other axis's remembered sizes.
  if (lastAxisVertical !== isVertical.value) {
    lastAxisVertical = isVertical.value
    lastPageBoxW = isVertical.value ? 40 : 78
    lastZoomBoxW = isVertical.value ? 24 : 46
  }
  if (key === 'zoom') {
    if (zoomBoxW.value > 0) lastZoomBoxW = zoomBoxW.value
    return 2 + lastZoomBoxW / TOOLBAR_BUTTON_SIZE
  }
  if (pageBoxW.value > 0) lastPageBoxW = pageBoxW.value
  return 2 + lastPageBoxW / TOOLBAR_BUTTON_SIZE
}
/**
 * Whether a control exists on this bar now (save only while there is something to save...). The fit count and
 * the drawing both ask this: a button drawn but not counted runs the row off the bar.
 */
const isPresent = (k: OverflowKey): boolean => !onThisBar(k) ? false : k === 'related' ? sourceBookId.value != null
    : k === 'back-to-text' ? canGoBackToText.value : k === 'commentaries' ? commentaryButtons.value.length > 0 : k === 'file-location' ? !!props.filePath : k === 'save' ? !!props.canSave : true
const { hasToolbarOverflow, overflowedInToolbarOrder, toolbarButtonVisible: groupedShown } = useGroupedToolbar(
  toolbarEl,
  TOOLBAR_ITEMS,
  OVERFLOW_ORDER,
  isPresent,
  isVertical,
  // The file and layout controls live only in "more", so its button is always drawn and always takes its room.
  () => MORE_ONLY_KEYS.size > 0,
)
/** Whether a control is drawn on this bar now: it is present and has not collapsed. */
const shown = (k: OverflowKey) => isPresent(k) && groupedShown(k)
// "Navigation: table of contents, bookmarks, comments, thumbnails, search results" - what the side panel holds.
const sidePanelTitle = computed(() =>
  `${t('pdfReader.sidePanel')}: ${['outline', 'bookmarks', 'comments', 'thumbnails', 'search'].map((m) => t(`pdfReader.panel.${m}`)).join(', ')}`)
const moreButton = ref<HTMLElement | null>(null)
const moreMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
function openMore() {
  const r = moreButton.value?.getBoundingClientRect()
  // A hair below the toolbar (3px), as all the PDF toolbar's dropdowns.
  if (r) void moreMenu.value?.showAtPosition(r.left, r.bottom + 3, r.right)
}
function radio<V>(options: IconDropdownOption<V>[], value: V | null, pick: (v: V) => void): ContextMenuLeafItem[] {
  return choiceItems(options, value, pick, () => moreMenu.value?.hide())
}
/** One face per collapsed control, in collapse order; each runs the same emit as its toolbar button. */
const moreItems = computed<ContextMenuItem[]>(() => {
  const items: ContextMenuItem[] = []
  // in the toolbar's own order (the collapse order only decides WHAT goes)
  // the collapsed bar controls plus the always-there file and layout ones
  const keys = [...new Set([...overflowedInToolbarOrder.value, ...MORE_ONLY_KEYS])].sort((a, b) => TOOLBAR_ITEMS.findIndex((it) => it.key === a) - TOOLBAR_ITEMS.findIndex((it) => it.key === b))
  const groupStarts = groupStartsOf(keys, (k) => TOOLBAR_ITEMS.find((it) => it.key === k)?.group ?? '')
  for (const key of keys) {
    // a separator between the toolbar's groups (document, layout, tools, zoom, pages, panels)
    if (items.length && groupStarts.has(key)) items.push({ type: 'separator' })
    if (key === 'save') {
      if (props.canSave) items.push({ icon: IconSave20Regular, label: t('pdfReader.saveDoc.save'), shortcut: K.save, action: () => emit('save') })
    } else if (key === 'print') items.push(props.printing
      ? { icon: IconDismiss20Regular, label: t('pdfReader.cancelPrint'), action: () => emit('cancelPrint') }
      : { icon: IconPrint20Regular, label: t('pdfReader.print'), shortcut: K.print, action: () => emit('print') })
    else if (key === 'save-as') items.push({ icon: IconSaveEdit20Regular, label: t('pdfReader.saveDoc.saveAs'), shortcut: K.saveAs, action: () => emit('saveAs') })
    else if (key === 'file-location') { const path = props.filePath; if (path) items.push({ icon: IconFolderOpen20Regular, label: t('components.openFileLocation'), action: () => { void revealFileInFolder(path) } }) }
    else if (key === 'properties') items.push({ icon: IconPdfDocumentProperties, label: t('pdfReader.properties'), shortcut: K.properties, action: () => emit('properties') })
    else if (key === 'bookmark') items.push({ icon: IconBookmarkAdd20Regular, label: t('pdfReader.panel.addBookmarkShort'), title: t('pdfReader.panel.addBookmark'), shortcut: K.addBookmark, action: () => emit('addBookmark') })
    else if (key === 'organize') items.push({ type: 'checkbox', label: withKey(t('pdfOrganizer.toggle'), K.organizer), icon: IconGrid20Regular, checked: !!props.organizerOpen, onChange: () => { emit('toggleOrganizer'); moreMenu.value?.hide() } })
    else if (key === 'presentation') items.push({ icon: IconPdfPresentation, label: t('pdfReader.presentation'), shortcut: K.presentation, action: () => emit('presentation') })
    else if (key === 'rotate') {
      items.push({ icon: IconPdfRotateCounterclockwise, label: t('pdfReader.rotateLeft'), shortcut: K.rotateLeft, action: () => emit('rotate', -90) })
      items.push({ icon: IconPdfRotateClockwise, label: t('pdfReader.rotateRight'), shortcut: K.rotateRight, action: () => emit('rotate', 90) })
    } else if (key === 'page-numbers') items.push({ type: 'submenu', icon: pageNumbers.buttonIcon.value, label: t('fastDocView.pageNumberPlace'), items: [...radio(pageNumbers.options.value, pageNumbers.place.value, pageNumbers.select), { type: 'separator' }, ...pageNumbers.extraItems.value] })
    else if (key === 'paper') {
      items.push(paperMoreMenuRow(() => moreMenu.value?.hide()))
      items.push({ type: 'checkbox', icon: pdfFlatPages.value ? IconSquare20Regular : IconSquareShadow20Regular, label: t('components.pagedView.flatPages'), checked: pdfFlatPages.value, onChange: () => { pdfFlatPages.value = !pdfFlatPages.value; moreMenu.value?.hide() } })
    }
    else if (key === 'scroll') items.push({ type: 'submenu', icon: displayOptions.value.find((o) => o.value === displayValue.value)?.icon, label: withKey(t('components.pagedView.viewMenu'), K.scrollCycle), items: radio(displayOptions.value, displayValue.value, pickDisplay) })
    else if (key === 'preset') items.push({ type: 'submenu', icon: (presetOptions.value.find((o) => o.value === props.preset) ?? presetOptions.value[0])?.icon, label: withKey(t('pdfReader.menuFit'), K.fitCycle), items: radio(presetOptions.value, props.preset, (v) => emit('setPreset', v)) })
    else if (key === 'ocr') items.push({ type: 'checkbox', label: withKey(t('pdfReader.ocr'), K.ocr), icon: IconScanText20Regular, checked: props.ocrActive, onChange: () => { emit('toggleOcr'); moreMenu.value?.hide() } })
    else if (key === 'note') items.push({ type: 'checkbox', label: withKey(t('pdfReader.notes.add'), K.editTool.note), title: t('pdfReader.notes.tool'), icon: IconComment20Regular, checked: props.noteActive, onChange: () => { emit('addNote'); moreMenu.value?.hide() } })
    else if (key === 'edit') items.push({ type: 'checkbox', label: withKey(t('pdfReader.toggleEdit'), K.edit), icon: IconEdit20Regular, checked: props.editVisible, onChange: () => { emit('toggleEdit'); moreMenu.value?.hide() } })
    else if (key === 'hand') items.push({ type: 'checkbox', label: withKey(t('pdfReader.handTool'), K.handTool), icon: IconPdfHandTool, checked: props.handTool, onChange: () => { emit('toggleHandTool'); moreMenu.value?.hide() } })
    else if (key === 'zoom') {
      items.push({ icon: IconZoomIn20Regular, label: t('pdfReader.zoomIn', { zoom: Math.round(props.scale * 100) }), shortcut: K.zoomIn, action: () => emit('zoomIn') })
      items.push({ icon: IconZoomOut20Regular, label: t('pdfReader.zoomOut', { zoom: Math.round(props.scale * 100) }), shortcut: K.zoomOut, action: () => emit('zoomOut') })
    } else if (key === 'first-last') {
      items.push({ icon: IconPdfFirstPage, label: t('pdfReader.firstPage'), shortcut: K.firstPage, action: () => emit('jumpToPage', 1) })
      items.push({ icon: IconPdfLastPage, label: t('pdfReader.lastPage'), shortcut: K.lastPage, action: () => emit('jumpToPage', props.pageCount) })
    } else if (key === 'search') items.push({ type: 'checkbox', label: withKey(t('pdfReader.search'), K.search), icon: IconSearch20Regular, checked: props.searchVisible, onChange: () => { emit('toggleSearch'); moreMenu.value?.hide() } })
    else if (key === 'back-to-text') {
      const [first, second] = textBooks.value
      if (second) items.push({ type: 'submenu', icon: IconTextT20Regular, label: backToTextLabel.value, items: textBookItems.value })
      else if (first) items.push({ icon: IconTextT20Regular, label: backToTextLabel.value, action: () => { void backToText(first.bookId) } })
    } else if (key === 'commentaries') {
      for (const b of commentaryButtons.value) items.push({ type: 'checkbox', icon: b.open ? b.iconOn : b.iconOff, label: b.label, checked: b.open, onChange: () => { moreMenu.value?.hide(); emit('toggleCommentary', b.slot) } })
    } else if (key === 'related') {
      if (sourceBookId.value != null && relatedBooksRef.value) items.push(relatedBooksRef.value.moreMenuRow())
    } else if (key === 'toc') {
      if (props.hasOutline) items.push({ type: 'checkbox', label: withKey(t('pdfReader.sidePanel'), K.toc), title: sidePanelTitle.value, icon: IconReaderSideBar, checked: props.tocVisible, onChange: () => { if (moreButton.value) emit('toggleToc', moreButton.value); moreMenu.value?.hide() } })
    } else if (key === 'pages') {
      items.push({ icon: IconChevronRight20Regular, label: t('pdfReader.prevPage'), shortcut: K.prevPage, action: () => emit('goToPage', props.pageNumber - 1) })
      items.push({ icon: IconChevronLeft20Regular, label: t('pdfReader.nextPage'), shortcut: K.nextPage, action: () => emit('goToPage', props.pageNumber + 1) })
    }
  }
  // Lossless compression: rare file actions, always in "more".
  if (props.filePath) {
    items.push({ type: 'separator' })
    items.push({ icon: IconArrowMinimize20Regular, label: t('pdfReader.compressFile'), action: () => emit('compress') })
  }
  items.push({ icon: IconFolderZip20Regular, label: t('pdfReader.compressFolder'), action: () => emit('compressFolder') })
  // Always in "more" (rare file actions): save as and document properties.
  return items
})

// Page box: typing edits a draft; Enter jumps, Escape discards the draft.
// With page labels (as PDF.js): the box shows the label and accepts a label or a page number.
const pageShown = () => props.pageLabel || String(props.pageNumber)
const pageDraft = ref(pageShown())
watch(() => [props.pageNumber, props.pageLabel], () => (pageDraft.value = pageShown()))
function commitPage() {
  const typed = pageDraft.value.trim()
  if (typed && typed !== pageShown()) emit('goToPageText', typed)
  pageDraft.value = pageShown()
}
function discardPage(event: KeyboardEvent) {
  pageDraft.value = pageShown()
  ;(event.target as HTMLInputElement).blur()
}
// Zoom box: type a percentage; Enter applies, Escape discards the typed text and applies nothing.
const zoomDraft = ref(String(Math.round(props.scale * 100)))
watch(() => props.scale, (s) => (zoomDraft.value = String(Math.round(s * 100))))
function commitZoom() {
  const n = Number.parseFloat(zoomDraft.value)
  if (Number.isFinite(n) && n > 0) emit('setZoom', n)
  else zoomDraft.value = String(Math.round(props.scale * 100))
}
function discardZoom(event: KeyboardEvent) {
  zoomDraft.value = String(Math.round(props.scale * 100))
  ;(event.target as HTMLInputElement).blur()
}
</script>

<template>
  <div
    ref="toolbarEl"
    class="pdf-reader-toolbar reading-toolbar has-zones"
    dir="rtl"
    :class="[`toolbar-${toolbarPosition}`, { dragging: isDragging }, 'has-overflow']"
    :title="isOverBackground ? $t('bookView.toolbar.dragHint') : undefined">
    <ToolbarDropPreview :active="isDragging" :style-obj="dropPreviewStyle" />



    <!-- Three zones (RTL): view tools at the start (right), navigation / zoom / search in the centre,
         editing and file tools at the end (left). -->
    <div class="tb-zone tb-zone-start" data-toolbar-background>
    <template v-if="shown('toc')">
    <button
      :class="{ active: tocVisible }"
      :disabled="!hasOutline"
      :title="withKey(sidePanelTitle, K.toc)"
      @click="emit('toggleToc', $event.currentTarget as HTMLElement)"
    >
      <!-- navigation in the document (outline, bookmarks, comments, thumbnails): filled while open -->
      <IconReaderSideBar :filled="tocVisible" />
    </button>
    </template>
    <template v-if="shown('commentaries')">
    <button
      v-for="b in commentaryButtons"
      :key="b.slot"
      :class="{ active: b.open }"
      :aria-pressed="b.open"
      :title="b.label"
      @click="emit('toggleCommentary', b.slot)"
    >
      <component :is="b.open ? b.iconOn : b.iconOff" />
    </button>
    </template>
    <template v-if="!bookScan">
    <template v-if="shown('bookmark')">
    <button data-pdf-bookmark-button :title="withKey($t('pdfReader.panel.addBookmark'), K.addBookmark)" @click="emit('addBookmark')">
      <IconBookmarkAdd20Regular />
    </button>
    </template>
    <template v-if="shown('note')">
    <button :class="{ active: noteActive }" :aria-pressed="noteActive" :title="withKey($t('pdfReader.notes.tool'), K.editTool.note)" @click="emit('addNote')">
      <IconComment20Regular />
    </button>
    </template>
    </template>
    <template v-if="shown('scroll')">
    <PdfIconDropdown :menu-title="withKey($t('components.pagedView.viewMenu'), K.scrollCycle)" :options="displayOptions" :value="displayValue" @select="pickDisplay" />
    </template>
    <template v-if="shown('paper')">
    <PaperDropdown :value="paperValue" @select="settings.setPdfPaper($event)" />
    </template>
    <template v-if="shown('page-numbers')">
    <PdfIconDropdown :menu-title="$t('fastDocView.pageNumberPlace')" :button-icon="pageNumbers.buttonIcon.value" :options="pageNumbers.options.value" :extra-items="pageNumbers.extraItems.value" :value="pageNumbers.place.value" @select="pageNumbers.select" />
    </template>
    <template v-if="shown('rotate')">
    <button :title="withKey($t('pdfReader.rotateLeft'), K.rotateLeft)" @click="emit('rotate', -90)">
      <IconPdfRotateCounterclockwise />
    </button>
    <button :title="withKey($t('pdfReader.rotateRight'), K.rotateRight)" @click="emit('rotate', 90)">
      <IconPdfRotateClockwise />
    </button>
    </template>
    <template v-if="shown('presentation')">
    <button :title="withKey($t('pdfReader.presentation'), K.presentation)" @click="emit('presentation')">
      <IconPdfPresentation />
    </button>
    </template>
    </div>
    <div class="tb-zone tb-zone-center" data-toolbar-background>
    <template v-if="shown('first-last')">
    <button :disabled="pageNumber <= 1" :title="withKey($t('pdfReader.firstPage'), K.firstPage)" @click="emit('jumpToPage', 1)">
      <IconPdfFirstPage />
    </button>
    </template>
    <template v-if="shown('pages')">
    <button :disabled="pageNumber <= 1" :title="withKey($t('pdfReader.prevPage'), K.prevPage)" @click="emit('goToPage', pageNumber - 1)">
      <IconChevronRight20Regular class="dir-icon" />
    </button>
    <!-- One box to the eye ("27 / 112"); only the page number is typed in. A click on the
         count puts the caret in the number. -->
    <span ref="pageBoxEl" class="page-box" @mousedown="focusPageInput">
      <input
        ref="pageInputEl"
        v-model="pageDraft"
        class="page-input"
        :class="{ labeled: !!pageLabel }"
        :inputmode="pageLabel ? 'text' : 'numeric'"
        :aria-label="$t('pdfReader.pageNumber')"
        :title="withKey($t('pdfReader.pageNumber'), K.goToPage)"
        @keydown.enter="commitPage"
        @keydown.esc.stop="discardPage"
        @blur="commitPage"
      />
      <span v-if="pageLabel" class="page-count">{{ $t('pdfReader.pageOfCount', { page: pageNumber, count: pageCount }) }}</span>
      <span v-else class="page-count">/ {{ pageCount }}</span>
    </span>
    <button :disabled="pageNumber >= pageCount" :title="withKey($t('pdfReader.nextPage'), K.nextPage)" @click="emit('goToPage', pageNumber + 1)">
      <IconChevronLeft20Regular class="dir-icon" />
    </button>
    </template>
    <template v-if="shown('first-last')">
    <button :disabled="pageNumber >= pageCount" :title="withKey($t('pdfReader.lastPage'), K.lastPage)" @click="emit('jumpToPage', pageCount)">
      <IconPdfLastPage />
    </button>
    </template>
    <template v-if="shown('search')">
    <button :class="{ active: searchVisible }" :title="withKey($t('pdfReader.search'), K.search)" @click="emit('toggleSearch')">
      <IconSearch20Regular />
    </button>
    </template>
    <template v-if="shown('back-to-text')">
    <button :title="backToTextLabel" :aria-label="backToTextLabel" :aria-haspopup="textBooks.length > 1 ? 'menu' : undefined" @click="onBackToTextButton">
      <IconTextT20Regular />
    </button>
    </template>
    <!-- Kept mounted while collapsed: the "more" menu's row uses it. -->
    <BookViewRelatedBooksDropdown
      v-if="sourceBookId != null"
      v-show="shown('related')"
      ref="relatedBooksRef"
      :inert="!shown('related')"
      :book-id="sourceBookId"
      :current-scroll-line-index="sourceLineIndex"
    />
    <template v-if="shown('hand')">
    <button
      :aria-pressed="handTool"
      :title="handTool ? withKey($t('pdfReader.selectTool'), K.selectTool) : withKey($t('pdfReader.handTool'), K.handTool)"
      @click="emit('toggleHandTool')"
    >
      <IconPdfSelectTool v-if="handTool" />
      <IconPdfHandTool v-else />
    </button>
    </template>
    <template v-if="shown('zoom')">
    <button
      :disabled="scale <= MIN_SCALE"
      :title="withKey($t('pdfReader.zoomOut', { zoom: Math.round(scale * 100) }), K.zoomOut)"
      @pointerdown="zoomRepeat.start(() => emit('zoomOut'))"
      @pointerup="zoomRepeat.stop"
      @pointerleave="zoomRepeat.stop"
      @pointercancel="zoomRepeat.stop"
    >
      <IconZoomOut20Regular />
    </button>
    <span ref="zoomBoxEl" class="page-box">
      <input
        v-model="zoomDraft"
        class="page-input"
        inputmode="decimal"
        :aria-label="$t('pdfReader.zoomLevel')"
        @keydown.enter="commitZoom"
        @keydown.esc.stop="discardZoom"
        @blur="commitZoom"
      />
    </span>
    <button
      :disabled="scale >= MAX_SCALE"
      :title="withKey($t('pdfReader.zoomIn', { zoom: Math.round(scale * 100) }), K.zoomIn)"
      @pointerdown="zoomRepeat.start(() => emit('zoomIn'))"
      @pointerup="zoomRepeat.stop"
      @pointerleave="zoomRepeat.stop"
      @pointercancel="zoomRepeat.stop"
    >
      <IconZoomIn20Regular />
    </button>
    </template>
    <template v-if="shown('preset')">
    <PdfIconDropdown :menu-title="withKey($t('pdfReader.menuFit'), K.fitCycle)" :options="presetOptions" :value="preset" @select="emit('setPreset', $event)" />
    </template>
    </div>
    <div class="tb-zone tb-zone-end" data-toolbar-background>
    <!-- A book's scan: the start belongs to the book's panels, the reader's own marks go with the tools. -->
    <template v-if="bookScan">
    <template v-if="shown('bookmark')">
    <button data-pdf-bookmark-button :title="withKey($t('pdfReader.panel.addBookmark'), K.addBookmark)" @click="emit('addBookmark')">
      <IconBookmarkAdd20Regular />
    </button>
    </template>
    <template v-if="shown('note')">
    <button :class="{ active: noteActive }" :aria-pressed="noteActive" :title="withKey($t('pdfReader.notes.tool'), K.editTool.note)" @click="emit('addNote')">
      <IconComment20Regular />
    </button>
    </template>
    </template>
    <template v-if="shown('edit')">
    <button data-pdf-edit-button :class="{ active: editVisible }" :aria-pressed="editVisible" :title="withKey($t('pdfReader.toggleEdit'), K.edit)" @click="emit('toggleEdit')">
      <IconEdit20Filled v-if="editVisible" />
      <IconEdit20Regular v-else />
    </button>
    </template>
    <template v-if="shown('ocr')">
    <button data-pdf-ocr-button :class="{ active: ocrActive }" :aria-pressed="ocrActive" :title="withKey($t('pdfReader.ocr'), K.ocr)" @click="emit('toggleOcr')">
      <IconScanText20Regular />
    </button>
    </template>
    <template v-if="shown('organize')">
    <button :aria-pressed="!!organizerOpen" :title="withKey($t('pdfOrganizer.toggle'), K.organizer)" @click="emit('toggleOrganizer')">
      <IconGrid20Regular />
    </button>
    </template>
    <template v-if="canSave && shown('save')">
    <button
      class="save-btn"
      :title="withKey($t('pdfReader.saveDoc.save'), K.save) + (dirty ? ` - ${$t('pdfReader.saveDoc.unsaved')}` : '')"
      @click="emit('save')"
    >
      <IconSave20Regular />
      <span v-if="dirty" class="dirty-dot" aria-hidden="true" />
    </button>
    </template>
    <template v-if="shown('save-as')">
    <button :title="withKey($t('pdfReader.saveDoc.saveAs'), K.saveAs)" @click="emit('saveAs')">
      <IconSaveEdit20Regular />
    </button>
    </template>
    <template v-if="shown('print')">
    <ConversionActionButton
      :state="printing ? 'busy' : 'idle'"
      :idle-title="withKey($t('pdfReader.print'), K.print)"
      :busy-title="$t('pdfReader.cancelPrint')"
      @start="emit('print')"
      @cancel="emit('cancelPrint')"
    >
      <IconPrint20Regular />
    </ConversionActionButton>
    </template>
    <template v-if="filePath && shown('file-location')">
    <button :title="$t('components.openFileLocation')" @click="revealFileInFolder(filePath)">
      <IconFolderOpen20Regular />
    </button>
    </template>
    <template v-if="shown('properties')">
    <button :title="withKey($t('pdfReader.properties'), K.properties)" @click="emit('properties')">
      <IconPdfDocumentProperties />
    </button>
    </template>
    </div>

    <!-- The book view's "more" button: one fixed place at the far end; always there (save as, properties live in it). -->
    <button
      ref="moreButton"
      class="overflow-btn"
      :class="{ 'has-collapsed': hasToolbarOverflow }"
      :title="$t('pdfReader.more')"
      aria-haspopup="menu"
      @click="openMore"
    >
      <IconMoreHorizontal24Regular />
    </button>
    <ContextMenu ref="moreMenu" :items="moreItems" drill-in />
    <ContextMenu ref="textBooksMenu" :items="textBookItems" />
  </div>
</template>

<style scoped>
/* The shell, orientations, edge line and drag preview: assets/styles/readingToolbar.css. */
/* the "more" menu's colour input: present (so it can open its picker) but out of sight */
button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
button svg {
  width: 16px;
  height: 16px;
}
button.active {
  color: var(--accent-color);
}
button:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.page-box {
  display: flex;
  align-items: center;
  gap: 2px;
  font-size: 12px;
  flex-shrink: 0;
  /* the frame is the box's, not the input's: number and count read as one field */
  height: 22px;
  padding-inline: 2px 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: text;
}
.page-box:focus-within {
  border-color: var(--accent-color);
}
.page-input {
  width: 3.5em;
  height: 100%;
  padding: 0;
  text-align: center;
  border: none;
  outline: none;
  background: transparent;
  color: inherit;
}
.page-input.labeled {
  width: 5em;
}
.overflow-btn {
  position: absolute;
  inset-inline-end: var(--toolbar-edge-inset);
  top: 50%;
  transform: translateY(-50%);
  background: var(--bg-toolbar);
  z-index: 1;
}
/* As the book view's: the opaque fill above replaces main.css's button background wholesale, so
   the hover wash (and its fade) is restated here, composited onto the toolbar's surface. */
.overflow-btn {
  transition:
    background 120ms,
    color 120ms;
}
.overflow-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, var(--bg-toolbar));
}
.overflow-btn:disabled {
  opacity: 0;
  visibility: hidden;
  cursor: default;
}
/* The book view's vertical anchor: bottom edge, centred across. No logical inset here - in RTL
   'inset-inline-end: auto' is 'left: auto' and would undo the centring (the button fell off the bar). */
.toolbar-left .overflow-btn,
.toolbar-right .overflow-btn {
  left: 50%;
  right: auto;
  top: auto;
  bottom: var(--toolbar-edge-inset);
  transform: translateX(-50%);
}
.save-btn {
  position: relative;
}
/* Unsaved changes: a dot on the Save button. */
.dirty-dot {
  position: absolute;
  top: 5px;
  inset-inline-end: 5px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent-color);
}
.page-count {
  opacity: 0.75;
  white-space: nowrap;
}
/* Side toolbar: the page and zoom boxes stack (input over its count) inside the narrow column. */
.toolbar-left .page-box,
.toolbar-right .page-box {
  flex-direction: column;
  gap: 1px;
  width: var(--toolbar-button-size);
  height: auto;
  /* padding, not margin: the measured border box (widthOf) must include it */
  padding: 2px 0;
}
.toolbar-left .page-input,
.toolbar-right .page-input,
.toolbar-left .page-input.labeled,
.toolbar-right .page-input.labeled {
  width: 100%;
  padding: 0;
  font-size: 11px;
}
.toolbar-left .page-count,
.toolbar-right .page-count {
  font-size: 10px;
  white-space: normal;
  text-align: center;
  line-height: 1.1;
}
</style>
