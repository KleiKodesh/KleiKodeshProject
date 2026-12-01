<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import {
  IconZoomIn20Regular,
  IconChevronLeft20Regular,
  IconChevronRight20Regular,
  IconZoomOut20Regular,
  IconLayoutRowTwo20Regular,
  IconLayoutRowTwoFocusBottom20Filled,
  IconSearch20Regular,
  IconDocumentPdf20Regular,
  IconTimeline20Filled,
  IconLayoutColumnTwoFocusRight20Filled,
  IconLayoutColumnTwoFocusLeft20Filled,
  IconTimeline20Regular,
  IconDocumentMargins20Regular,
  IconDocumentMargins20Filled,
  IconMoreHorizontal24Regular,
  IconInfo20Regular,
  IconDismiss20Regular,
  IconCheckmark20Regular,
  IconReadAloud20Regular,
  IconReadAloud20Filled,
  IconAutoFitWidth20Regular,
  IconScaleFit20Regular,
  IconPageFit20Regular,
  IconTextColumnOne20Regular,
  IconColor20Regular,
  IconFolderOpen20Regular,
} from '@iconify-prerendered/vue-fluent'
import { revealFileInFolder } from '@/webview-host/bridge'
import PdfIconDropdown, { type IconDropdownOption } from '@/features/pdf-reader/PdfIconDropdown.vue'
import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import IconPdfScrollVertical from '@/features/pdf-reader/icons/IconPdfScrollVertical.vue'
import IconPdfScrollWrapped from '@/features/pdf-reader/icons/IconPdfScrollWrapped.vue'
import IconPdfScrollPage from '@/features/pdf-reader/icons/IconPdfScrollPage.vue'
import IconPdfSpreadNone from '@/features/pdf-reader/icons/IconPdfSpreadNone.vue'
import IconPdfSpreadOdd from '@/features/pdf-reader/icons/IconPdfSpreadOdd.vue'
import IconPdfSpreadEven from '@/features/pdf-reader/icons/IconPdfSpreadEven.vue'
import IconFastDocViewPages from './IconFastDocViewPages.vue'
import IconFastDocViewPaper from './IconFastDocViewPaper.vue'
import IconFastDocViewContinuous from './IconFastDocViewContinuous.vue'
import IconPdfFirstPage from '@/features/pdf-reader/icons/IconPdfFirstPage.vue'
import IconPdfLastPage from '@/features/pdf-reader/icons/IconPdfLastPage.vue'
import IconReaderSideBar from '@/components/sideBar/IconReaderSideBar.vue'
import WordDocumentGlyph from '@/components/WordDocumentGlyph.vue'
import { usePressRepeat } from '@/composables/usePressRepeat'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import ConversionActionButton, { type ConversionActionState } from '@/components/ConversionActionButton.vue'
import { computed, h, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useToolbarDrag } from '@/composables/useToolbarDrag'
import BookViewCleanTextCombo from '@/features/book-view/BookViewCleanTextCombo.vue'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import ContextMenu, { type ContextMenuItem, type ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import PaperColorPickerRow from '@/components/PaperColorPickerRow.vue'
import { isPaperColor } from '@/utils/paperColor'
import { choiceItems, submenuRow, useToolbarMoreMenu } from '@/composables/useToolbarMoreMenu'
import { CLEAN_TEXT_COMBO_WIDTH_IN_BUTTONS } from '@/features/book-view/useBookViewToolbarOverflow'
import ToolbarZoomBox from '@/components/ToolbarZoomBox.vue'
import ToolbarPageBox from '@/components/ToolbarPageBox.vue'
import { TOOLBAR_BUTTON_SIZE } from '@/composables/useToolbarOverflow'
import { useGroupedToolbar, type GroupedToolbarItem } from '@/composables/useGroupedToolbar'

const props = defineProps<{
  /** The file on disk, when there is one: "more" then offers to show it in the file manager. */
  filePath?: string | null
  tocVisible: boolean
  notesVisible: boolean
  notesSync: boolean
  /** Where the notes pane sits; the side places only on a wide page (as the book view's side commentary). */
  notesPlace: 'bottom' | 'right' | 'left'
  canPlaceNotesBeside: boolean
  hasHeadings: boolean
  hasNotes: boolean
  zoom: number
  /** The notes pane's own zoom (the book view's commentary zoom). */
  notesZoom: number
  /** The lowest zoom the view allows (default: the text views'). */
  zoomMin?: number
  pdfState: ConversionActionState
  searchVisible: boolean
  canOpenAsPdf: boolean
  /** The text column ignores the document's page width / margins (global setting). */
  ignoreMargins: boolean
  /** The document is shown as pages (the paged view) rather than one continuous column. */
  pagesView: boolean
  /** The Pages view's page at the top and its page count (the page box). */
  pageNumber?: number
  pageCount?: number
  /** The Pages view's zoom fit (null = the reader's own zoom) and paper. */
  pagesFit?: PagedFit | null
  /** 'theme', 'white' or a custom colour ("#rrggbb"). */
  pagesPaper?: string
  pagesScroll?: PagedScrollMode
  pagesSpread?: PagedSpreadMode
  /** The read-aloud panel is open (the book view's read aloud, shared). */
  readAloudOpen?: boolean
}>()

const emit = defineEmits<{
  toggleToc: [toggleButton: HTMLElement]
  toggleNotes: []
  setNotesPlace: [place: 'bottom' | 'right' | 'left']
  toggleIgnoreMargins: []
  togglePagesView: []
  /** A typed page number (the Pages view). */
  goToPage: [page: number]
  setPagesFit: [fit: PagedFit]
  setPagesPaper: [paper: string]
  setPagesScroll: [mode: PagedScrollMode]
  setPagesSpread: [mode: PagedSpreadMode]
  toggleNotesSync: []
  zoomIn: []
  zoomOut: []
  /** A typed percentage: text and notes both. */
  setZoom: [percent: number]
  openAsPdf: []
  cancelOpenAsPdf: []
  openConvertedPdf: []
  openInDefaultApp: []
  toggleSearch: []
  toggleReadAloud: []
  showDetails: []
  goToNextLine: []
  goToPreviousLine: []
  navigateToPreviousSection: []
  navigateToNextSection: []
}>()

const fitOptions = computed<IconDropdownOption<PagedFit>[]>(() => [
  { value: 'width', label: t('pdfReader.fitWidth'), icon: IconAutoFitWidth20Regular },
  { value: 'auto', label: t('pdfReader.fitAuto'), icon: IconScaleFit20Regular },
  { value: 'page', label: t('pdfReader.fitPage'), icon: IconPageFit20Regular },
  { value: 'text', label: t('fastDocView.fitText'), icon: IconTextColumnOne20Regular },
])
const scrollOptions = computed<IconDropdownOption<PagedScrollMode>[]>(() => [
  { value: 'vertical', label: t('pdfReader.scrollVertical'), icon: IconPdfScrollVertical },
  { value: 'wrapped', label: t('pdfReader.scrollWrapped'), icon: IconPdfScrollWrapped },
  { value: 'page', label: t('pdfReader.scrollPage'), icon: IconPdfScrollPage },
])
const spreadOptions = computed<IconDropdownOption<PagedSpreadMode>[]>(() => [
  { value: 'none', label: t('pdfReader.spreadNone'), icon: IconPdfSpreadNone },
  { value: 'pair-first', label: t('fastDocView.spreadPairFirst'), icon: IconPdfSpreadOdd },
  { value: 'single-first', label: t('fastDocView.spreadSingleFirst'), icon: IconPdfSpreadEven },
])
const PaperThemeIcon = () => h(IconFastDocViewPaper)
const PaperWhiteIcon = () => h(IconFastDocViewPaper, { white: true })
const paperOptions = computed<IconDropdownOption<string>[]>(() => [
  { value: 'theme', label: t('fastDocView.paperTheme'), icon: PaperThemeIcon },
  { value: 'white', label: t('fastDocView.paperWhite'), icon: PaperWhiteIcon },
])
/** The custom paper colour row (a colour swatch) at the foot of the paper dropdown; the colour changes live. */
const DEFAULT_CUSTOM_PAPER = '#f4ecd8'
const customPaperColor = computed(() => (isPaperColor(props.pagesPaper) ? props.pagesPaper : DEFAULT_CUSTOM_PAPER))
const paperExtraItems = computed<ContextMenuItem[]>(() => [{
  type: 'component',
  component: PaperColorPickerRow,
  props: { color: customPaperColor.value, label: t('fastDocView.paperCustom'), active: isPaperColor(props.pagesPaper), onPick: (color: string) => emit('setPagesPaper', color) },
}])
// A colour input out of sight, for the "more" menu's row (a submenu cannot hold the swatch row itself).
const paperColorInput = ref<HTMLInputElement | null>(null)
/** One simple view dropdown: not pages, pages, starting with a pair, starting with a single page, and the layouts. */
type ViewChoice = 'paged' | 'continuous' | 'pair-first' | 'single-first' | 'wrapped' | 'horizontal-rtl' | 'horizontal-ltr'
const viewOptions = computed<IconDropdownOption<ViewChoice>[]>(() => [
  { value: 'continuous', label: t('fastDocView.viewContinuous'), icon: IconFastDocViewContinuous },
  { value: 'paged', label: t('fastDocView.pagesView').split('\n')[0]!, icon: IconFastDocViewPages },
  ...spreadOptions.value.filter(o => o.value !== 'none').map(o => ({ ...o, value: o.value as ViewChoice })),
  // as many pages per row as fit
  ...scrollOptions.value.filter(o => o.value === 'wrapped').map(o => ({ ...o, value: 'wrapped' as ViewChoice })),
  // one row of pages scrolled sideways, from the right / from the left
  { value: 'horizontal-rtl', label: t('fastDocView.scrollHorizontalRtl'), icon: SidewaysRtlIcon },
  { value: 'horizontal-ltr', label: t('fastDocView.scrollHorizontalLtr'), icon: SidewaysLtrIcon },
])
const viewValue = computed<ViewChoice>(() => {
  if (!props.pagesView) return 'continuous'
  if (props.pagesScroll === 'wrapped' || props.pagesScroll === 'horizontal-rtl' || props.pagesScroll === 'horizontal-ltr') return props.pagesScroll
  const spread = props.pagesSpread ?? 'none'
  return spread === 'none' ? 'paged' : spread
})
function pickView(choice: ViewChoice) {
  if (choice === 'continuous') {
    if (props.pagesView) emit('togglePagesView')
    return
  }
  if (choice === 'wrapped' || choice === 'horizontal-rtl' || choice === 'horizontal-ltr') emit('setPagesScroll', choice)
  else {
    if (props.pagesScroll && props.pagesScroll !== 'vertical') emit('setPagesScroll', 'vertical')
    emit('setPagesSpread', choice === 'paged' ? 'none' : choice)
  }
  if (!props.pagesView) emit('togglePagesView')
}
/** The view menu: the four views. */
function viewMenuItems(hide: () => void): ContextMenuLeafItem[] {
  return viewOptions.value.map((o): ContextMenuLeafItem => ({ type: 'checkbox', icon: o.icon, label: o.label, checked: o.value === viewValue.value, onChange: () => { pickView(o.value); hide() } }))
}
const SidewaysRtlIcon = () => h(IconPdfScrollVertical, { style: { transform: 'rotate(90deg)' } })
const SidewaysLtrIcon = () => h(IconPdfScrollVertical, { style: { transform: 'rotate(-90deg)' } })
const viewMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
function openViewMenu(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  void viewMenu.value?.showAtPosition(rect.left, rect.bottom + 3)
}
const lowestZoom = computed(() => props.zoomMin ?? ZOOM_CONFIG.MIN)
const atFirstPage = computed(() => (props.pageNumber ?? 1) <= 1)
const atLastPage = computed(() => (props.pageNumber ?? 1) >= (props.pageCount ?? 1))

const zoomRepeat = usePressRepeat()

// Dragged by its background to any edge of the page, as the book view's toolbar (the shared
// useToolbarDrag and the same app-wide toolbar position setting).
const bookViewStore = useBookViewStore()
const { toolbarPosition } = storeToRefs(bookViewStore)
const toolbarEl = ref<HTMLElement | null>(null)
const { isDragging, dropPreviewStyle, isOverBackground } = useToolbarDrag(toolbarEl, toolbarPosition, '.fast-doc-view')

const notesPlaceMenu = ref<InstanceType<typeof ToolbarSplitDropdown> | null>(null)
const NOTES_PLACES = [
  { place: 'bottom', labelKey: 'fastDocView.notesPlaceBottom' },
  { place: 'right', labelKey: 'fastDocView.notesPlaceRight' },
  { place: 'left', labelKey: 'fastDocView.notesPlaceLeft' },
] as const
function pickNotesPlace(place: 'bottom' | 'right' | 'left') {
  emit('setNotesPlace', place)
  notesPlaceMenu.value?.close()
}
/** The place the pane shows in now (a side place falls back to the bottom on a narrow page). */
function shownNotesPlace() {
  return props.canPlaceNotesBeside ? props.notesPlace : 'bottom'
}

function onToggleToc(event: MouseEvent) {
  emit('toggleToc', event.currentTarget as HTMLElement)
}
// The window this is drawn in: its menus and dialogs open there (hostWindow.ts).
const hostWindow = useHostWindow()
const { t } = useI18n()

// -- Groups, zones and the "more" menu (shared useGroupedToolbar, as the book view and PDF) --
// RTL, placed as the PDF toolbar's: side panel, layout and text look at the start (right); navigation,
// search and zoom in the centre; notes pane, read aloud and other ways to open at the end (left).
type FastDocToolbarKey =
  | 'toc' | 'line-step' | 'section-jump' | 'search' | 'zoom' | 'clean-text' | 'ignore-margins' | 'pages-view' | 'page-box' | 'pages-fit' | 'pages-paper'
  | 'notes' | 'notes-sync' | 'open-as-pdf' | 'open-in-default-app' | 'read-aloud'
const TOOLBAR_ITEMS: readonly GroupedToolbarItem<FastDocToolbarKey>[] = [
  // START (as the PDF's): the side panel, then the layout (pages view and its fit / scroll / spread
  // dropdowns in the PDF toolbar's order), then how the text looks.
  { key: 'toc', group: 'panels', zone: 'start' },
  { key: 'pages-view', group: 'layout', zone: 'start' },
  { key: 'pages-fit', group: 'layout', zone: 'start' },
  { key: 'pages-paper', group: 'layout', zone: 'start' },
  { key: 'clean-text', group: 'view', zone: 'start', width: 1 },
  { key: 'ignore-margins', group: 'view', zone: 'start' },
  // CENTRE: first / previous / next / last, then search, then zoom.
  { key: 'section-jump', group: 'navigation', zone: 'center', width: 2 },
  { key: 'line-step', group: 'navigation', zone: 'center', width: 2 },
  // the Pages view's page box (as the PDF toolbar's "27 / 112", about 78px)
  { key: 'page-box', group: 'navigation', zone: 'center', width: 78 / TOOLBAR_BUTTON_SIZE },
  { key: 'search', group: 'search', zone: 'center' },
  // two buttons plus the percentage box (about 46px, as the PDF toolbar's)
  { key: 'zoom', group: 'display', zone: 'center', width: 2 + 46 / TOOLBAR_BUTTON_SIZE },
  // END (as the PDF's tools, then its file actions): the notes pane, read aloud, other ways to open.
  // The notes split button has the clean-text combo's shape (button + chevron).
  { key: 'notes', group: 'tools', zone: 'end', width: CLEAN_TEXT_COMBO_WIDTH_IN_BUTTONS },
  { key: 'notes-sync', group: 'tools', zone: 'end' },
  { key: 'read-aloud', group: 'tools', zone: 'end' },
  { key: 'open-as-pdf', group: 'open', zone: 'end' },
  { key: 'open-in-default-app', group: 'open', zone: 'end' },
]
/** First key = first to collapse into "more": other ways to open first, reading navigation last. */
const TOOLBAR_OVERFLOW_ORDER: readonly FastDocToolbarKey[] = [
  'open-in-default-app', 'open-as-pdf', 'ignore-margins', 'pages-paper', 'pages-fit', 'pages-view', 'notes-sync', 'clean-text',
  'zoom', 'notes', 'page-box', 'read-aloud', 'search', 'section-jump', 'line-step', 'toc',
]
/** Read aloud lives in its own panel (ReadAloudPanel, shared with the book view); this button opens and closes it. */
const readAloudSupported = typeof window !== 'undefined' && 'speechSynthesis' in window
/** Must match each control's v-if, or the fit counts room for a control that is not drawn. */
function isPresent(key: FastDocToolbarKey): boolean {
  if (key === 'page-box' || key === 'pages-fit' || key === 'pages-paper') return props.pagesView
  if (key === 'notes' || key === 'notes-sync') return !props.pagesView
  if (key === 'read-aloud') return readAloudSupported
  return key === 'open-as-pdf' ? props.canOpenAsPdf : true
}
const isVerticalToolbar = computed(() => toolbarPosition.value === 'left' || toolbarPosition.value === 'right')
const { hasToolbarOverflow, overflowGroupStarts, overflowedInToolbarOrder, toolbarButtonVisible } = useGroupedToolbar(
  toolbarEl, TOOLBAR_ITEMS, TOOLBAR_OVERFLOW_ORDER, isPresent, isVerticalToolbar,
)
/** What a control on the toolbar wears so it can collapse into "more". */
function collapseAttrs(key: FastDocToolbarKey) {
  const visible = toolbarButtonVisible(key)
  return { class: { collapsible: true, collapsed: !visible }, inert: !visible }
}
const overflowButtonEl = ref<HTMLElement | null>(null)
const readAloudTitle = computed(() => `${t('bookView.toolbar.readAloud')}\n${t('bookView.toolbar.readAloudHint')}`)
const cleanTextRef = ref<InstanceType<typeof BookViewCleanTextCombo> | null>(null)
/** Ctrl+D: opens the clean-text options dropdown. */
defineExpose({ openCleanText: () => cleanTextRef.value?.open() })
const more = useToolbarMoreMenu(toolbarPosition)
function openMore() {
  more.openFrom(overflowButtonEl.value)
}
const ZOOM_LABEL = computed(() => `${Math.round(props.zoom)}% | ${Math.round(props.notesZoom)}%`)
const zoomOutTitle = computed(() => t('fastDocView.zoomOut', { text: Math.round(props.zoom), notes: Math.round(props.notesZoom) }))
const zoomInTitle = computed(() => t('fastDocView.zoomIn', { text: Math.round(props.zoom), notes: Math.round(props.notesZoom) }))
const notesSyncTitle = computed(() => (props.notesSync ? t('fastDocView.syncNotesOnTitle') : t('fastDocView.syncNotesOffTitle')))

/** The notes control as a row of "more": its on/off switch, then where the pane sits (a side place needs a wide page). */
function notesMenuRow() {
  const placeChoices = NOTES_PLACES.map((o) => ({ value: o.place, label: t(o.labelKey), disabled: o.place !== 'bottom' && !props.canPlaceNotesBeside }))
  return submenuRow(
    t('fastDocView.notes'),
    !props.notesVisible ? IconLayoutRowTwo20Regular : shownNotesPlace() === 'right' ? IconLayoutColumnTwoFocusRight20Filled : shownNotesPlace() === 'left' ? IconLayoutColumnTwoFocusLeft20Filled : IconLayoutRowTwoFocusBottom20Filled,
    [
      { type: 'checkbox', label: t('fastDocView.notes'), checked: props.notesVisible, disabled: !props.hasNotes, onChange: () => { more.hide(); emit('toggleNotes') } },
      { type: 'heading', label: t('fastDocView.notesPlace') },
      ...choiceItems(placeChoices, props.notesPlace, (place) => emit('setNotesPlace', place), () => more.hide()),
    ],
    { disabled: !props.hasNotes },
  )
}

/**
 * The "more" menu, as the PDF toolbar's: one row per collapsed control, in toolbar order, a
 * separator between groups; each row runs the same emit its toolbar button does. A dropdown
 * control (clean text, notes place) is a row with a submenu arrow; picking an item applies it.
 */
const moreItems = computed<ContextMenuItem[]>(() => {
  const items: ContextMenuItem[] = []
  const hide = () => more.hide()
  const firstLine = (text: string) => text.split('\n')[0] ?? text
  for (const key of overflowedInToolbarOrder.value) {
    if (items.length && overflowGroupStarts.value.has(key)) items.push({ type: 'separator' })
    switch (key) {
      case 'toc':
        // The pane's toggle anchor is the "more" button (the TOC button is collapsed).
        items.push({ type: 'checkbox', icon: IconReaderSideBar, label: t('fastDocView.toc'), checked: props.tocVisible, onChange: () => { hide(); if (overflowButtonEl.value) emit('toggleToc', overflowButtonEl.value) } })
        break
      case 'line-step':
        if (props.pagesView) {
          items.push({ icon: IconChevronRight20Regular, label: t('pdfReader.prevPage'), disabled: atFirstPage.value, action: () => emit('goToPage', (props.pageNumber ?? 1) - 1), keepOpen: true })
          items.push({ icon: IconChevronLeft20Regular, label: t('pdfReader.nextPage'), disabled: atLastPage.value, action: () => emit('goToPage', (props.pageNumber ?? 1) + 1), keepOpen: true })
          break
        }
        items.push({ icon: IconChevronRight20Regular, label: t('bookView.toolbar.prevLine'), action: () => emit('goToPreviousLine'), keepOpen: true })
        items.push({ icon: IconChevronLeft20Regular, label: t('bookView.toolbar.nextLine'), action: () => emit('goToNextLine'), keepOpen: true })
        break
      case 'section-jump':
        if (props.pagesView) {
          items.push({ icon: IconPdfFirstPage, label: t('pdfReader.firstPage'), disabled: atFirstPage.value, action: () => emit('goToPage', 1) })
          items.push({ icon: IconPdfLastPage, label: t('pdfReader.lastPage'), disabled: atLastPage.value, action: () => emit('goToPage', props.pageCount ?? 1) })
          break
        }
        items.push({ icon: IconPdfFirstPage, label: t('bookView.toolbar.navigateToPreviousSection'), disabled: !props.hasHeadings, action: () => emit('navigateToPreviousSection') })
        items.push({ icon: IconPdfLastPage, label: t('bookView.toolbar.navigateToNextSection'), disabled: !props.hasHeadings, action: () => emit('navigateToNextSection') })
        break
      case 'search':
        items.push({ type: 'checkbox', icon: IconSearch20Regular, label: t('fastDocView.search'), checked: props.searchVisible, onChange: () => { hide(); emit('toggleSearch') } })
        break
      case 'read-aloud':
        items.push({ type: 'checkbox', icon: props.readAloudOpen ? IconReadAloud20Filled : IconReadAloud20Regular, label: t('bookView.toolbar.readAloud'), title: readAloudTitle.value, checked: !!props.readAloudOpen, onChange: () => { hide(); emit('toggleReadAloud') } })
        break
      case 'zoom':
        items.push({ type: 'heading', label: ZOOM_LABEL.value })
        items.push({ icon: IconZoomOut20Regular, label: firstLine(zoomOutTitle.value), title: zoomOutTitle.value, disabled: props.zoom <= lowestZoom.value && props.notesZoom <= lowestZoom.value, action: () => emit('zoomOut'), keepOpen: true })
        items.push({ icon: IconZoomIn20Regular, label: firstLine(zoomInTitle.value), title: zoomInTitle.value, disabled: props.zoom >= ZOOM_CONFIG.MAX && props.notesZoom >= ZOOM_CONFIG.MAX, action: () => emit('zoomIn'), keepOpen: true })
        break
      case 'notes':
        if (!props.pagesView) items.push(notesMenuRow())
        break
      case 'notes-sync':
        if (!props.pagesView) items.push({ type: 'checkbox', icon: props.notesSync ? IconTimeline20Filled : IconTimeline20Regular, label: firstLine(notesSyncTitle.value), title: notesSyncTitle.value, checked: props.notesSync, disabled: !props.hasNotes, onChange: () => { emit('toggleNotesSync'); hide() } })
        break
      case 'clean-text':
        if (cleanTextRef.value) items.push(cleanTextRef.value.moreMenuRow())
        break
      case 'pages-view':
        items.push({ type: 'submenu', icon: (viewOptions.value.find(o => o.value === viewValue.value) ?? viewOptions.value[0])?.icon, label: t('fastDocView.viewMenu'), items: viewMenuItems(hide) })
        break
      case 'pages-fit':
        items.push({ type: 'submenu', icon: (fitOptions.value.find(o => o.value === props.pagesFit) ?? fitOptions.value[0])?.icon, label: t('pdfReader.menuFit'), items: choiceItems(fitOptions.value, props.pagesFit ?? null, fit => emit('setPagesFit', fit), hide) })
        break
      case 'pages-paper':
        items.push({
          type: 'submenu', icon: IconColor20Regular, label: t('fastDocView.paper'),
          items: [
            ...choiceItems(paperOptions.value, props.pagesPaper ?? 'theme', paper => emit('setPagesPaper', paper), hide),
            { type: 'separator' },
            { type: 'checkbox', icon: IconColor20Regular, label: t('fastDocView.paperCustom'), checked: isPaperColor(props.pagesPaper), onChange: () => { hide(); paperColorInput.value?.click() } },
          ],
        })
        break
      case 'ignore-margins':
        items.push({ type: 'checkbox', icon: props.ignoreMargins ? IconDocumentMargins20Filled : IconDocumentMargins20Regular, label: t('fastDocView.ignoreMargins'), checked: props.ignoreMargins, onChange: () => { emit('toggleIgnoreMargins'); hide() } })
        break
      case 'open-as-pdf':
        if (props.canOpenAsPdf) {
          if (props.pdfState === 'busy') items.push({ icon: IconDismiss20Regular, label: t('fastDocView.cancelOpenAsPdf'), action: () => emit('cancelOpenAsPdf') })
          else if (props.pdfState === 'done') items.push({ icon: IconCheckmark20Regular, label: t('fastDocView.openConvertedPdf'), action: () => emit('openConvertedPdf') })
          else items.push({ icon: IconDocumentPdf20Regular, label: t('fastDocView.openAsPdf'), action: () => emit('openAsPdf') })
        }
        break
      case 'open-in-default-app':
        items.push({ icon: WordDocumentGlyph, label: t('fastDocView.openInDefaultApp'), action: () => emit('openInDefaultApp') })
        break
    }
  }
  // Always here, never on the bar: what is known about the open document.
  if (items.length) items.push({ type: 'separator' })
  const path = props.filePath
  if (path) items.push({ icon: IconFolderOpen20Regular, label: t('components.openFileLocation'), action: () => { void revealFileInFolder(path) } })
  items.push({ icon: IconInfo20Regular, label: t('fastDocView.details'), action: () => emit('showDetails') })
  return items
})
</script>

<template>
  <!-- The book view toolbar's shell (.reading-toolbar, assets/styles/readingToolbar.css): any edge, dragged by its background. -->
  <div
    ref="toolbarEl"
    class="fast-doc-view-toolbar reading-toolbar has-zones"
    dir="rtl"
    :class="[`toolbar-${toolbarPosition}`, { dragging: isDragging, 'has-overflow': hasToolbarOverflow }]"
    :title="isOverBackground ? $t('bookView.toolbar.dragHint') : undefined"
  >
    <Teleport :to="hostWindow.document.body">
      <div v-if="isDragging" class="toolbar-drop-preview" :style="dropPreviewStyle" />
    </Teleport>
    <!-- Three zones (RTL), placed as the PDF toolbar's: the side panel, layout and text look at the start
         (right); navigation, search and zoom in the centre; the notes pane, read aloud and the file's other
         ways to open at the end (left). -->
    <div class="tb-zone tb-zone-start" data-toolbar-background>
      <button
        v-bind="collapseAttrs('toc')"
        :class="{ active: tocVisible }"
        :title="$t('fastDocView.toc')"
        @click="onToggleToc"
      >
        <!-- The readers' side bar icon (as the PDF view's): filled while open. -->
        <IconReaderSideBar :filled="tocVisible" />
      </button>
      <!-- How the document shows: one continuous column, or pages (scrolled vertical / wrapped / page by page). -->
      <button
        v-bind="collapseAttrs('pages-view')"
        :title="`${$t('fastDocView.viewMenu')}: ${viewOptions.find(o => o.value === viewValue)?.label ?? ''}`"
        @mousedown.prevent
        @click="openViewMenu"
      >
        <component :is="viewOptions.find(o => o.value === viewValue)?.icon" />
      </button>
      <ContextMenu ref="viewMenu" :items="viewMenuItems(() => viewMenu?.hide())" />
      <!-- the Pages view's fit, scroll and paper (menus as the PDF toolbar's fit menu) -->
      <span v-if="pagesView" v-bind="collapseAttrs('pages-fit')" class="fdv-dropdown-host">
        <PdfIconDropdown :menu-title="$t('pdfReader.menuFit')" :options="fitOptions" :value="pagesFit ?? null" @select="emit('setPagesFit', $event)" />
      </span>
      <span v-if="pagesView" v-bind="collapseAttrs('pages-paper')" class="fdv-dropdown-host">
        <PdfIconDropdown :menu-title="$t('fastDocView.paper')" :button-icon="IconColor20Regular" :options="paperOptions" :extra-items="paperExtraItems" :value="pagesPaper ?? 'theme'" @select="emit('setPagesPaper', $event)" />
      </span>
      <input ref="paperColorInput" class="paper-color-hidden" type="color" tabindex="-1" aria-hidden="true" :value="customPaperColor" @input="emit('setPagesPaper', ($event.target as HTMLInputElement).value)" />
      <!-- the book view's clean-text combo (Ctrl+D): the same global setting and options dropdown -->
      <BookViewCleanTextCombo ref="cleanTextRef" v-bind="collapseAttrs('clean-text')" class="dropdown-host" />
      <!-- Ignore the document's page width / margins: the book view's reading-column width (global setting). -->
      <button
        v-bind="collapseAttrs('ignore-margins')"
        class="fast-doc-view-ignore-margins"
        :class="{ active: ignoreMargins }"
        :aria-pressed="ignoreMargins"
        :title="$t('fastDocView.ignoreMargins')"
        @click="emit('toggleIgnoreMargins')"
      >
        <IconDocumentMargins20Filled v-if="ignoreMargins" />
        <IconDocumentMargins20Regular v-else />
      </button>
    </div>
    <div class="tb-zone tb-zone-center" data-toolbar-background>
      <!-- As the PDF toolbar: first, previous, the page box, next, last. In the continuous view they are first section, previous
           line, next line, last section; in the Pages view they are first page, previous page, the page box, next page, last page. -->
      <button
        v-bind="collapseAttrs('section-jump')"
        :disabled="pagesView ? atFirstPage : !hasHeadings"
        :title="pagesView ? $t('pdfReader.firstPage') : $t('bookView.toolbar.navigateToPreviousSection')"
        @click="pagesView ? emit('goToPage', 1) : emit('navigateToPreviousSection')"
      >
        <IconPdfFirstPage />
      </button>
      <button
        v-bind="collapseAttrs('line-step')"
        :disabled="pagesView && atFirstPage"
        :title="pagesView ? $t('pdfReader.prevPage') : $t('bookView.toolbar.prevLine')"
        @click="pagesView ? emit('goToPage', (pageNumber ?? 1) - 1) : emit('goToPreviousLine')"
      >
        <IconChevronRight20Regular class="dir-icon" />
      </button>
      <ToolbarPageBox
        v-if="pagesView"
        v-bind="collapseAttrs('page-box')"
        :page="pageNumber ?? 1"
        :count="pageCount ?? 1"
        :label="$t('pdfReader.pageNumber')"
        @go="emit('goToPage', $event)"
      />
      <button
        v-bind="collapseAttrs('line-step')"
        :disabled="pagesView && atLastPage"
        :title="pagesView ? $t('pdfReader.nextPage') : $t('bookView.toolbar.nextLine')"
        @click="pagesView ? emit('goToPage', (pageNumber ?? 1) + 1) : emit('goToNextLine')"
      >
        <IconChevronLeft20Regular class="dir-icon" />
      </button>
      <button
        v-bind="collapseAttrs('section-jump')"
        :disabled="pagesView ? atLastPage : !hasHeadings"
        :title="pagesView ? $t('pdfReader.lastPage') : $t('bookView.toolbar.navigateToNextSection')"
        @click="pagesView ? emit('goToPage', pageCount ?? 1) : emit('navigateToNextSection')"
      >
        <IconPdfLastPage />
      </button>
      <button
        v-bind="collapseAttrs('search')"
        :class="{ active: searchVisible }"
        :title="$t('fastDocView.search')"
        @click="emit('toggleSearch')"
      >
        <IconSearch20Regular />
      </button>
      <!-- hold to repeat, as in the book view (shared usePressRepeat) -->
      <button
        v-bind="collapseAttrs('zoom')"
        :title="zoomOutTitle"
        :disabled="zoom <= lowestZoom && notesZoom <= lowestZoom"
        @pointerdown="zoomRepeat.start(() => emit('zoomOut'))"
        @pointerup="zoomRepeat.stop"
        @pointerleave="zoomRepeat.stop"
        @pointercancel="zoomRepeat.stop"
      >
        <IconZoomOut20Regular />
      </button>
      <ToolbarZoomBox v-bind="collapseAttrs('zoom')" :value="zoom" :label="$t('pdfReader.zoomLevel')" @set="emit('setZoom', $event)" />
      <button
        v-bind="collapseAttrs('zoom')"
        :title="zoomInTitle"
        :disabled="zoom >= ZOOM_CONFIG.MAX && notesZoom >= ZOOM_CONFIG.MAX"
        @pointerdown="zoomRepeat.start(() => emit('zoomIn'))"
        @pointerup="zoomRepeat.stop"
        @pointerleave="zoomRepeat.stop"
        @pointercancel="zoomRepeat.stop"
      >
        <IconZoomIn20Regular />
      </button>
    </div>
    <div class="tb-zone tb-zone-end" data-toolbar-background>
      <!-- The notes split button (the clean-text combo's shared ToolbarSplitDropdown): the main half opens /
           closes the pane in the chosen place, the dropdown picks bottom / right / left (sides on a wide page only). -->
      <ToolbarSplitDropdown
        v-if="!pagesView"
        ref="notesPlaceMenu"
        v-bind="collapseAttrs('notes')"
        class="dropdown-host fast-doc-view-notes-place"
        :active="notesVisible"
        :disabled="!hasNotes"
        :main-title="$t('fastDocView.notes')"
        :options-title="$t('fastDocView.notesPlace')"
        @toggle="emit('toggleNotes')"
      >
        <template #icon>
          <IconLayoutRowTwo20Regular v-if="!notesVisible" />
          <IconLayoutColumnTwoFocusRight20Filled v-else-if="shownNotesPlace() === 'right'" />
          <IconLayoutColumnTwoFocusLeft20Filled v-else-if="shownNotesPlace() === 'left'" />
          <IconLayoutRowTwoFocusBottom20Filled v-else />
        </template>
        <template #label>{{ $t('fastDocView.notes') }}</template>
        <template v-for="(option, i) in NOTES_PLACES" :key="option.place">
          <div v-if="i > 0" class="notes-place-separator" role="separator" />
          <button
            class="option-row"
            role="menuitemradio"
            :aria-checked="notesPlace === option.place"
            :disabled="option.place !== 'bottom' && !canPlaceNotesBeside"
            @click="pickNotesPlace(option.place)"
          >
            <input type="radio" tabindex="-1" :checked="notesPlace === option.place" :disabled="option.place !== 'bottom' && !canPlaceNotesBeside" />
            <span>{{ $t(option.labelKey) }}</span>
          </button>
        </template>
      </ToolbarSplitDropdown>
      <!-- the book view's sync-commentaries toggle (same icon and tooltips), for the notes pane -->
      <button
        v-if="!pagesView"
        v-bind="collapseAttrs('notes-sync')"
        :disabled="!hasNotes"
        :class="{ active: notesSync }"
        :title="notesSyncTitle"
        @click="emit('toggleNotesSync')"
      >
        <IconTimeline20Filled v-if="notesSync" />
        <IconTimeline20Regular v-else />
      </button>
      <button
        v-if="readAloudSupported"
        v-bind="collapseAttrs('read-aloud')"
        :class="{ active: readAloudOpen }"
        :title="readAloudTitle"
        @click="emit('toggleReadAloud')"
      >
        <IconReadAloud20Filled v-if="readAloudOpen" />
        <IconReadAloud20Regular v-else />
      </button>
      <!-- The same file through the Word -> PDF conversion, on request only: while it runs the
           button is an animated X that cancels it; when done a check that opens the PDF. -->
      <ConversionActionButton
        v-if="canOpenAsPdf"
        v-bind="collapseAttrs('open-as-pdf')"
        class="fast-doc-view-open-as-pdf"
        :state="pdfState"
        :idle-title="$t('fastDocView.openAsPdf')"
        :busy-title="$t('fastDocView.cancelOpenAsPdf')"
        :done-title="$t('fastDocView.openConvertedPdf')"
        @start="emit('openAsPdf')"
        @cancel="emit('cancelOpenAsPdf')"
        @open="emit('openConvertedPdf')"
      >
        <IconDocumentPdf20Regular />
      </ConversionActionButton>
      <!-- The file in whatever program the system opens it with (shell open, in the user's own process). -->
      <button
        v-bind="collapseAttrs('open-in-default-app')"
        class="fast-doc-view-open-in-default-app"
        :title="$t('fastDocView.openInDefaultApp')"
        @click="emit('openInDefaultApp')"
      >
        <WordDocumentGlyph />
      </button>
    </div>
    <!-- "more": out of the flex flow, pinned to the toolbar's far end; shown once something collapsed
         (this toolbar has no row that lives only in "more"). -->
    <button
      ref="overflowButtonEl"
      class="overflow-btn"
      :title="$t('bookView.toolbar.more')"
      aria-haspopup="menu"
      @click="openMore"
    >
      <IconMoreHorizontal24Regular />
    </button>
    <!-- The toolbar's "more" menu: the PDF toolbar's ContextMenu, items built from data (moreItems). -->
    <ContextMenu :ref="more.menuRef" :items="moreItems" drill-in />
  </div>
</template>

<style scoped>
/* The shell, orientations, edge line and drag preview: assets/styles/readingToolbar.css. */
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
/* Collapsing into "more": the control stays in the flow at zero size (no jolt), as the book view's. */
.collapsible {
  overflow: hidden;
}
.toolbar-top .collapsible.collapsed,
.toolbar-bottom .collapsible.collapsed {
  width: 0;
  margin-inline: 0;
  padding-inline: 0;
  opacity: 0;
}
.toolbar-left .collapsible.collapsed,
.toolbar-right .collapsible.collapsed {
  height: 0;
  margin-block: 0;
  padding-block: 0;
  opacity: 0;
}
.collapsible.collapsed {
  pointer-events: none;
}
.fdv-dropdown-host { display: flex; position: relative; }
/* the "more" menu's colour input: present (so it can open its picker) but out of sight */
.paper-color-hidden { position: absolute; inset: 0; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.collapsible.fdv-dropdown-host:not(.collapsed) {
  overflow: visible;
}
.collapsible.dropdown-host:not(.collapsed) {
  overflow: visible;
}
/* "more": out of the flow, pinned to the toolbar's far end (the book view's .overflow-btn). */
.overflow-btn {
  position: absolute;
  inset-inline-end: var(--toolbar-edge-inset);
  top: 50%;
  transform: translateY(-50%);
  background: var(--bg-toolbar);
  z-index: 1;
  transition:
    background 120ms,
    color 120ms;
}
.overflow-btn:hover {
  background: color-mix(in srgb, var(--text-primary) 8%, var(--bg-toolbar));
}
@media (prefers-reduced-motion: reduce) {
  .overflow-btn {
    transition: none;
  }
}
.toolbar-left .overflow-btn,
.toolbar-right .overflow-btn {
  left: 50%;
  top: auto;
  bottom: var(--toolbar-edge-inset);
  transform: translateX(-50%);
}
/* the notes-place dropdown rows are buttons: undo the toolbar button sizing above */
.fast-doc-view-notes-place :deep(.option-row) {
  width: 100%;
  height: 28px;
  justify-content: flex-start;
  border-radius: 0;
}
.fast-doc-view-notes-place :deep(.option-row input) {
  margin: 0;
  pointer-events: none;
}
.fast-doc-view-notes-place :deep(.notes-place-separator) {
  height: 1px;
  margin: 2px 0;
  background: var(--border-color);
}
</style>
