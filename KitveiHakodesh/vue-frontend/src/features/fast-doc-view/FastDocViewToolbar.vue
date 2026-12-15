<script setup lang="ts">
import {
  IconZoomIn20Regular,
  IconChevronLeft20Regular,
  IconChevronRight20Regular,
  IconZoomOut20Regular,
  IconLayoutRowTwo20Regular,
  IconLayoutRowTwoFocusBottom20Filled,
  IconSearch20Regular,
  IconArrowSwap20Regular,
  IconDocumentPdf20Regular,
  IconTimeline20Filled,
  IconLayoutColumnTwoFocusRight20Filled,
  IconLayoutColumnTwoFocusLeft20Filled,
  IconTimeline20Regular,
  IconDocumentMargins20Regular,
  IconDocumentMargins20Filled,
  IconMoreHorizontal24Regular,
  IconInfo20Regular,
  IconDelete20Regular,
  IconArrowDown20Regular,
  IconArrowUp20Regular,
  IconChevronDown12Regular,
  IconDismiss20Regular,
  IconCheckmark20Regular,
  IconReadAloud20Regular,
  IconReadAloud20Filled,
  IconFolderOpen20Regular,
  IconSquare20Regular,
  IconSquareShadow20Regular,
} from '@iconify-prerendered/vue-fluent'
import { revealFileInFolder } from '@/webview-host/bridge'
import { useSettingsStore } from '@/stores/settingsStore'
import PdfIconDropdown from '@/features/pdf-reader/PdfIconDropdown.vue'
import type { PagedFit, PagedScrollMode, PagedSpreadMode } from '@fast-doc-view-paged'
import IconPagedViewContinuous from '@/components/pagedView/IconPagedViewContinuous.vue'
import IconPdfFirstPage from '@/features/pdf-reader/icons/IconPdfFirstPage.vue'
import IconPdfLastPage from '@/features/pdf-reader/icons/IconPdfLastPage.vue'
import IconWord, { type WordIconName } from './ribbon/IconWord.vue'
import { wordIcon } from './ribbon/wordIcon'
import IconReaderSideBar from '@/components/sideBar/IconReaderSideBar.vue'
import WordDocumentGlyph from '@/components/WordDocumentGlyph.vue'
import { usePressRepeat } from '@/composables/usePressRepeat'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import ConversionActionButton, { type ConversionActionState } from '@/components/ConversionActionButton.vue'
import { computed, ref, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { storeToRefs } from 'pinia'
import { useNotebookDelete } from './ribbon/fastDocViewRibbon'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import BookViewCleanTextCombo from '@/features/book-view/BookViewCleanTextCombo.vue'
import ToolbarSplitDropdown from '@/components/ToolbarSplitDropdown.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { choiceItems, submenuRow, useToolbarMoreMenu } from '@/composables/useToolbarMoreMenu'
import { CLEAN_TEXT_COMBO_WIDTH_IN_BUTTONS } from '@/features/book-view/useBookViewToolbarOverflow'
import ToolbarZoomBox from '@/components/ToolbarZoomBox.vue'
import ToolbarPageBox from '@/components/ToolbarPageBox.vue'
import PaperDropdown from '@/components/pagedView/PaperDropdown.vue'
import PagesNumberDropdown from '@/components/pagedView/PagesNumberDropdown.vue'
import { usePagesNumberChoices } from '@/components/pagedView/usePagesNumberChoices'
import { usePagedViewChoices } from '@/components/pagedView/usePagedViewChoices'
import { usePaperChoices } from '@/components/pagedView/usePaperChoices'
import { TOOLBAR_BUTTON_SIZE } from '@/composables/useToolbarOverflow'
import { useToolbarDrag } from '@/composables/useToolbarDrag'
import ToolbarDropPreview from '@/components/ToolbarDropPreview.vue'
import { useGroupedToolbar, type GroupedToolbarItem } from '@/composables/useGroupedToolbar'
import { commentaryPanelButtons, type CommentaryPanelsControls } from '@/features/book-view/commentary/commentaryPanelButtons'
import type { CommentarySlot } from '@/features/book-view/bookViewTypes'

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
  /** The find bar is open with its replace row (the ribbon's replace button). */
  replaceVisible?: boolean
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
  /** The Pages view draws flat pages: no shadow around each page (global setting). */
  flatPages?: boolean
  pagesScroll?: PagedScrollMode
  pagesSpread?: PagedSpreadMode
  /** The read-aloud panel is open (the book view's read aloud, shared). */
  readAloudOpen?: boolean
  /** Drawn inside the notebook ribbon's More tab: three groups of two rows there, not docked to an edge and not dragged. */
  embedded?: boolean
  /** In the ribbon: where the side panel's button and "more" are drawn (the strip's end). */
  moreHost?: HTMLElement | null
  /** The commentary panels around the document (DocumentCommentaryShell): their buttons. */
  commentaryPanels?: CommentaryPanelsControls | null
}>()

const emit = defineEmits<{
  toggleToc: [toggleButton: HTMLElement]
  toggleNotes: []
  setNotesPlace: [place: 'bottom' | 'right' | 'left']
  toggleIgnoreMargins: []
  toggleFlatPages: []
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
  /** The find bar with its replace row (the ribbon's button). */
  toggleReplace: []
  toggleReadAloud: []
  showDetails: []
  /** The ribbon's Next Footnote and its menu. */
  goToNote: [kind: 'footnote' | 'endnote', forward: boolean]
  /** The ribbon's Delete Notebook: the page asks (it keeps the caret). */
  deleteNotebook: []
  goToNextLine: []
  goToPreviousLine: []
  navigateToPreviousSection: []
  navigateToNextSection: []
  toggleCommentary: [slot: CommentarySlot]
}>()

/** In the notebook's ribbon every icon is of its own set (ribbon/IconWord.vue); on the docked bar the app's. */
const drawn = (name: WordIconName, usual: Component): Component => (props.embedded ? wordIcon(name) : usual)
const RIBBON_VIEW_ICONS = {
  paged: wordIcon('viewPages'), 'pair-first': wordIcon('viewPairFirst'), 'single-first': wordIcon('viewSingleFirst'), wrapped: wordIcon('viewWrapped'),
  'horizontal-rtl': wordIcon('viewSidewaysRtl'), 'horizontal-ltr': wordIcon('viewSidewaysLtr'),
  width: wordIcon('fitWidth'), auto: wordIcon('fitAuto'), page: wordIcon('fitPage'), text: wordIcon('fitText'),
}
const numberIcons = props.embedded ? { button: wordIcon('pageNumber'), footer: wordIcon('numberFooter'), header: wordIcon('numberHeader') } : undefined

// The Pages view's fit and view choices (shared with the book view: components/pagedView/usePagedViewChoices).
const { fitOptions, viewOption, viewMenuItems, viewMoreMenuRow, fitMoreMenuRow } = usePagedViewChoices({
  pagesView: () => props.pagesView,
  fit: () => props.pagesFit,
  scroll: () => props.pagesScroll,
  spread: () => props.pagesSpread,
  togglePagesView: () => emit('togglePagesView'),
  setFit: fit => emit('setPagesFit', fit),
  setScroll: mode => emit('setPagesScroll', mode),
  setSpread: mode => emit('setPagesSpread', mode),
  icons: props.embedded ? RIBBON_VIEW_ICONS : undefined,
  flowChoice: () => ({ label: t('fastDocView.viewContinuous'), icon: drawn('viewFlow', IconPagedViewContinuous) }),
})
const { moreMenuRow: pagesNumberMoreMenuRow } = usePagesNumberChoices(numberIcons)
const { moreMenuRow: paperMoreMenuRow } = usePaperChoices(() => props.pagesPaper ?? 'theme', paper => emit('setPagesPaper', paper), props.embedded ? wordIcon('paper') : undefined)
const viewMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
function openViewMenu(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  void viewMenu.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
const noteMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const noteMenuItems = computed<ContextMenuItem[]>(() => ([
  ['nextFootnote', 'footnote', true], ['previousFootnote', 'footnote', false], ['nextEndnote', 'endnote', true], ['previousEndnote', 'endnote', false],
] as const).map(([key, kind, forward]) => ({ label: t(`fastDocView.footnotesGroup.goTo.${key}`), icon: forward ? drawn('down', IconArrowDown20Regular) : drawn('up', IconArrowUp20Regular), action: () => emit('goToNote', kind, forward) })))
function openNoteMenu(event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).parentElement!.getBoundingClientRect()
  void noteMenu.value?.showAtPosition(rect.left, rect.bottom + 3, rect.right)
}
const lowestZoom = computed(() => props.zoomMin ?? ZOOM_CONFIG.MIN)
const atFirstPage = computed(() => (props.pageNumber ?? 1) <= 1)
const atLastPage = computed(() => (props.pageNumber ?? 1) >= (props.pageCount ?? 1))

const zoomRepeat = usePressRepeat()

// Dragged by its background to any edge of the page, as the book view's toolbar (the shared
// useToolbarDrag and the same app-wide toolbar position setting).
const bookViewStore = useBookViewStore()
const { toolbarPosition: dockedPosition } = storeToRefs(bookViewStore)
const toolbarPosition = computed(() => props.embedded ? 'top' : dockedPosition.value)
const toolbarEl = ref<HTMLElement | null>(null)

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
const { t } = useI18n()
/** The notebook's delete question (its view gives it); none for a document that is no notebook. */
const notebookDelete = useNotebookDelete()
const shortcuts = useShortcutsStore()
const replaceTitle = computed(() => { const keys = shortcuts.textFor('doc.replace'); return t('fastDocView.editingGroup.replace') + (keys ? ` (${keys})` : '') })
/** The commentary panels' buttons, as the PDF toolbar's (right, bottom, left). */
const commentaryButtons = computed(() => commentaryPanelButtons(props.commentaryPanels, t))

// -- Groups, zones and the "more" menu (shared useGroupedToolbar, as the book view and PDF) --
// RTL, placed as the PDF toolbar's: side panel, layout and text look at the start (right); navigation,
// search and zoom in the centre; notes pane, read aloud and other ways to open at the end (left).
type FastDocToolbarKey =
  | 'toc' | 'line-step' | 'section-jump' | 'search' | 'zoom' | 'clean-text' | 'ignore-margins' | 'pages-view' | 'page-box' | 'pages-fit' | 'pages-paper'
  | 'notes' | 'notes-sync' | 'open-as-pdf' | 'open-in-default-app' | 'read-aloud' | 'commentaries'
  | 'next-note' | 'show-in-folder' | 'details' | 'delete-notebook'
const TOOLBAR_ITEMS: readonly GroupedToolbarItem<FastDocToolbarKey>[] = [
  // START (as the PDF's): the side panel, then the layout (pages view and its fit / scroll / spread
  // dropdowns in the PDF toolbar's order), then how the text looks.
  { key: 'toc', group: 'panels', zone: 'start', },
  { key: 'commentaries', group: 'panels', zone: 'start', width: () => commentaryButtons.value.length || 1 },
  { key: 'pages-view', group: 'layout', zone: 'start' },
  { key: 'pages-paper', group: 'layout', zone: 'start', width: 2 }, // paper + page number
  { key: 'ignore-margins', group: 'view', zone: 'start' },
  // CENTRE: first / previous / next / last, then search, then zoom.
  { key: 'section-jump', group: 'navigation', zone: 'center', width: 2 },
  { key: 'line-step', group: 'navigation', zone: 'center', width: 2 },
  // the Pages view's page box (as the PDF toolbar's "27 / 112", about 78px)
  // the ribbon only: the next footnote, and its menu (previous, endnotes)
  { key: 'next-note', group: 'navigation', zone: 'center' },
  { key: 'page-box', group: 'navigation', zone: 'center', width: 78 / TOOLBAR_BUTTON_SIZE },
  { key: 'search', group: 'search', zone: 'center' },
  { key: 'pages-fit', group: 'search', zone: 'center' },
  // two buttons plus the percentage box (about 46px, as the PDF toolbar's)
  { key: 'zoom', group: 'display', zone: 'center', width: 2 + 46 / TOOLBAR_BUTTON_SIZE },
  // END (as the PDF's tools, then its file actions): the notes pane, read aloud, other ways to open.
  // The notes split button has the clean-text combo's shape (button + chevron).
  { key: 'notes', group: 'tools', zone: 'end', width: CLEAN_TEXT_COMBO_WIDTH_IN_BUTTONS },
  { key: 'notes-sync', group: 'tools', zone: 'end' },
  { key: 'read-aloud', group: 'tools', zone: 'end' },
  { key: 'open-as-pdf', group: 'open', zone: 'end' },
  { key: 'open-in-default-app', group: 'open', zone: 'end' },
  { key: 'clean-text', group: 'view', zone: 'end' },
  // the ribbon only (elsewhere the first two are always rows at the end of "more")
  { key: 'show-in-folder', group: 'open', zone: 'end' },
  { key: 'details', group: 'open', zone: 'end' },
  { key: 'delete-notebook', group: 'open', zone: 'end' },
]
/** First key = first to collapse into "more": other ways to open first, reading navigation last. */
const TOOLBAR_OVERFLOW_ORDER: readonly FastDocToolbarKey[] = [
  'open-in-default-app', 'open-as-pdf', 'ignore-margins', 'pages-paper', 'pages-fit', 'pages-view', 'notes-sync', 'clean-text',
  'zoom', 'notes', 'page-box', 'read-aloud', 'search', 'commentaries', 'section-jump', 'line-step', 'toc',
]
/** The same in the ribbon: the file's buttons first, then how the page looks, the notes; moving about, zoom and find stay longest. */
const RIBBON_OVERFLOW_ORDER: readonly FastDocToolbarKey[] = [
  'details', 'show-in-folder', 'delete-notebook', 'open-in-default-app', 'read-aloud', 'ignore-margins', 'pages-paper', 'clean-text', 'pages-view',
  'notes-sync', 'pages-fit', 'next-note', 'section-jump', 'notes', 'page-box', 'zoom', 'search', 'line-step',
]
/** What the bar carries - navigation, search, zoom, the side panel and the notes pane. */
const TOP_BAR_KEYS: ReadonlySet<FastDocToolbarKey> = new Set<FastDocToolbarKey>(['toc', 'commentaries', 'notes', 'notes-sync', 'section-jump', 'line-step', 'page-box', 'pages-fit', 'search', 'zoom', 'clean-text'])
/** Never on the docked bar (in the ribbon they are, "more" holds only what does not fit): always rows of "more", in this order. */
const STATIC_MORE_KEYS: readonly FastDocToolbarKey[] = ['pages-view', 'pages-paper', 'ignore-margins', 'read-aloud', 'open-as-pdf', 'open-in-default-app']
const onThisBar = (key: FastDocToolbarKey) => props.embedded || TOP_BAR_KEYS.has(key)

// In the ribbon: parts of two rows with a line between them; an empty one is not drawn. A part is a run of buttons wrapped
// into two rows ('wrap'), or two rows of its own (as wide as the wider one).
type RibbonPart = 'layout' | 'move' | 'notes' | 'file'
const RIBBON_PARTS: [RibbonPart, 'wrap' | 'rows', FastDocToolbarKey[][]][] = [
  ['layout', 'wrap', [['pages-view', 'ignore-margins', 'pages-paper', 'clean-text']]],
  ['move', 'rows', [['section-jump', 'line-step', 'page-box', 'next-note'], ['search', 'pages-fit', 'zoom']]],
  ['notes', 'rows', [['notes'], ['notes-sync']]],
  ['file', 'wrap', [['read-aloud']]],      // the file's own commands are in the ribbon's File menu (the page's fileMenuItems)
]
/** Pixels in the ribbon (26px buttons; the page box grows with the page count's digits), where not one button. */
const RIBBON_WIDTHS: Partial<Record<FastDocToolbarKey, number>> = {
  search: 57, 'pages-paper': 78, 'section-jump': 52, 'line-step': 52, zoom: 112, notes: 46, 'next-note': 43,
}
const RIBBON_PART_LINE = 9
/** What useToolbarOverflow takes off a bar's length for its edges and "more": given back in the ribbon. */
const ribbonWidthOf = (key: FastDocToolbarKey) => key === 'page-box' ? 75 + 7 * String(props.pageCount ?? 1).length : RIBBON_WIDTHS[key] ?? 26
/** In the ribbon's single-line layout: every part one row. */
const settingsStore = useSettingsStore()
const singleRow = computed(() => !!props.embedded && settingsStore.fastDocViewRibbonLayout === 'single')
const widthOfRow = (row: readonly FastDocToolbarKey[], shown: readonly FastDocToolbarKey[]) => row.reduce((sum, key) => sum + (shown.includes(key) ? ribbonWidthOf(key) : 0), 0)
/** The columns a wrapped part needs for two rows. */
const wrappedColumns = (row: readonly FastDocToolbarKey[], shown: readonly FastDocToolbarKey[]) => Math.ceil(widthOfRow(row, shown) / 26 / (singleRow.value ? 1 : 2))
function ribbonLength(shown: readonly FastDocToolbarKey[]): number {
  const parts = RIBBON_PARTS
    .map(([, kind, rows]) => kind === 'wrap' ? 26 * wrappedColumns(rows[0]!, shown)
      : singleRow.value ? rows.reduce((sum, row) => sum + widthOfRow(row, shown), 0) : Math.max(...rows.map((row) => widthOfRow(row, shown))))
    .filter((width) => width > 0)
  return parts.reduce((sum, width) => sum + width, 0) + RIBBON_PART_LINE * Math.max(0, parts.length - 1)
}
/** Read aloud lives in its own panel (ReadAloudPanel, shared with the book view); this button opens and closes it. */
const readAloudSupported = typeof window !== 'undefined' && 'speechSynthesis' in window
/** Must match each control's v-if, or the fit counts room for a control that is not drawn. */
function isPresent(key: FastDocToolbarKey): boolean {
  if (key === 'show-in-folder' || key === 'details' || key === 'delete-notebook') return false // the ribbon's File menu
  if (key === 'open-in-default-app' && props.embedded) return false
  if (key === 'next-note') return !!props.embedded
  if (key === 'toc' && props.embedded) return false // always shown, over "more"
  if (!onThisBar(key)) return false
  if (key === 'page-box' || key === 'pages-fit') return props.pagesView
  if (key === 'notes' || key === 'notes-sync') return !props.pagesView
  if (key === 'read-aloud') return readAloudSupported
  if (key === 'commentaries') return commentaryButtons.value.length > 0
  return key === 'open-as-pdf' ? props.canOpenAsPdf : true
}
const { isDragging, dropPreviewStyle, isOverBackground } = useToolbarDrag(computed(() => props.embedded ? null : toolbarEl.value), dockedPosition, '.fast-doc-view')
const isVerticalToolbar = computed(() => toolbarPosition.value === 'left' || toolbarPosition.value === 'right')
const { hasToolbarOverflow, overflowGroupStarts, overflowedInToolbarOrder, toolbarButtonVisible } = useGroupedToolbar(
  toolbarEl, TOOLBAR_ITEMS, props.embedded ? RIBBON_OVERFLOW_ORDER : TOOLBAR_OVERFLOW_ORDER, isPresent, isVerticalToolbar,
  () => false, () => props.embedded ? (shown) => ribbonLength(shown) : null, // in the ribbon "more" is in the bar, right after its last control
)
/** In the ribbon the bar asks for the room all its controls take (and the fit's margin, not shown: taken back while all fit); a narrow window gives it less. */
const ribbonWidth = computed(() => props.embedded ? { width: `${ribbonLength(TOOLBAR_ITEMS.map((item) => item.key).filter(isPresent)) + 6}px`, flex: '0 1 auto', marginInlineEnd: hasToolbarOverflow.value ? '0' : '-6px' } : undefined)
const shownParts = computed(() => RIBBON_PARTS.filter(([, , rows]) => rows.some((row) => row.some((key) => isPresent(key) && toolbarButtonVisible(key)))).map(([part]) => part))
/** A wrapped part's columns for what it shows now. */
function partColumns(part: RibbonPart) {
  if (!props.embedded || singleRow.value) return undefined
  const row = RIBBON_PARTS.find(([name]) => name === part)![2][0]!
  return { gridTemplateColumns: `repeat(${wrappedColumns(row, row.filter((key) => isPresent(key) && toolbarButtonVisible(key)))}, 26px)` }
}
const partClass = (part: RibbonPart) => props.embedded && { 'ribbon-part-empty': !shownParts.value.includes(part), 'ribbon-part-line': shownParts.value.indexOf(part) > 0 }
/** What a control on the toolbar wears so it can collapse into "more". */
function collapseAttrs(key: FastDocToolbarKey) {
  // a menu-only control is not drawn on the bar at all
  if (!onThisBar(key)) return { class: { collapsible: true, collapsed: true, 'other-bar': true }, inert: true }
  const visible = toolbarButtonVisible(key)
  return { class: { collapsible: true, collapsed: !visible }, inert: !visible }
}
const overflowButtonEl = ref<HTMLElement | null>(null)
const readAloudTitle = computed(() => `${t('bookView.toolbar.readAloud')}\n${t('bookView.toolbar.readAloudHint')}`)
const cleanTextRef = ref<InstanceType<typeof BookViewCleanTextCombo> | null>(null)
/** Ctrl+D: opens the clean-text options dropdown. */
defineExpose({
  // The combo on the bar opens its dropdown; collapsed into "more" (narrow bar), that menu opens instead.
  openCleanText: () => {
    if (toolbarButtonVisible('clean-text')) cleanTextRef.value?.open()
    else openMore()
  },
})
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
    !props.notesVisible ? drawn('notesHidden', IconLayoutRowTwo20Regular) : shownNotesPlace() === 'right' ? drawn('notesRight', IconLayoutColumnTwoFocusRight20Filled) : shownNotesPlace() === 'left' ? drawn('notesLeft', IconLayoutColumnTwoFocusLeft20Filled) : drawn('notesBottom', IconLayoutRowTwoFocusBottom20Filled),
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
  const groupOf = (key: FastDocToolbarKey) => TOOLBAR_ITEMS.find((item) => item.key === key)?.group
  const menuOnly = props.embedded ? [] : STATIC_MORE_KEYS
  const staticKeys = new Set<FastDocToolbarKey>(menuOnly)
  for (const key of [...overflowedInToolbarOrder.value.filter((k) => !staticKeys.has(k)), ...menuOnly]) {
    const previous = items.length ? STATIC_MORE_KEYS[STATIC_MORE_KEYS.indexOf(key) - 1] : undefined
    const startsGroup = staticKeys.has(key)
      ? STATIC_MORE_KEYS.indexOf(key) === 0 || groupOf(key) !== (previous && groupOf(previous))
      : overflowGroupStarts.value.has(key)
    if (items.length && startsGroup) items.push({ type: 'separator' })
    switch (key) {
      case 'toc':
        // The pane's toggle anchor is the "more" button (the TOC button is collapsed).
        items.push({ type: 'checkbox', icon: IconReaderSideBar, label: t('fastDocView.toc'), checked: props.tocVisible, onChange: () => { hide(); if (overflowButtonEl.value) emit('toggleToc', overflowButtonEl.value) } })
        break
      case 'commentaries':
        for (const b of commentaryButtons.value) items.push({ type: 'checkbox', icon: b.open ? b.iconOn : b.iconOff, label: b.label, checked: b.open, onChange: () => { hide(); emit('toggleCommentary', b.slot) } })
        break
      case 'line-step':
        if (props.pagesView) {
          items.push({ icon: drawn('previous', IconChevronRight20Regular), label: t('pdfReader.prevPage'), disabled: atFirstPage.value, action: () => emit('goToPage', (props.pageNumber ?? 1) - 1), keepOpen: true })
          items.push({ icon: drawn('next', IconChevronLeft20Regular), label: t('pdfReader.nextPage'), disabled: atLastPage.value, action: () => emit('goToPage', (props.pageNumber ?? 1) + 1), keepOpen: true })
          break
        }
        items.push({ icon: drawn('previous', IconChevronRight20Regular), label: t('bookView.toolbar.prevLine'), action: () => emit('goToPreviousLine'), keepOpen: true })
        items.push({ icon: drawn('next', IconChevronLeft20Regular), label: t('bookView.toolbar.nextLine'), action: () => emit('goToNextLine'), keepOpen: true })
        break
      case 'section-jump':
        if (props.pagesView) {
          items.push({ icon: drawn('firstPage', IconPdfFirstPage), label: t('pdfReader.firstPage'), disabled: atFirstPage.value, action: () => emit('goToPage', 1) })
          items.push({ icon: drawn('lastPage', IconPdfLastPage), label: t('pdfReader.lastPage'), disabled: atLastPage.value, action: () => emit('goToPage', props.pageCount ?? 1) })
          break
        }
        items.push({ icon: drawn('firstPage', IconPdfFirstPage), label: t('bookView.toolbar.navigateToPreviousSection'), disabled: !props.hasHeadings, action: () => emit('navigateToPreviousSection') })
        items.push({ icon: drawn('lastPage', IconPdfLastPage), label: t('bookView.toolbar.navigateToNextSection'), disabled: !props.hasHeadings, action: () => emit('navigateToNextSection') })
        break
      case 'search':
        items.push({ type: 'checkbox', icon: drawn('search', IconSearch20Regular), label: t('fastDocView.search'), checked: props.searchVisible, onChange: () => { hide(); emit('toggleSearch') } })
        if (props.embedded) items.push({ type: 'checkbox', icon: drawn('replace', IconArrowSwap20Regular), label: replaceTitle.value, checked: !!props.replaceVisible, onChange: () => { hide(); emit('toggleReplace') } })
        break
      case 'read-aloud':
        if (readAloudSupported) items.push({ type: 'checkbox', icon: props.readAloudOpen ? drawn('readAloud', IconReadAloud20Filled) : drawn('readAloud', IconReadAloud20Regular), label: t('bookView.toolbar.readAloud'), title: readAloudTitle.value, checked: !!props.readAloudOpen, onChange: () => { hide(); emit('toggleReadAloud') } })
        break
      case 'zoom':
        items.push({ type: 'heading', label: ZOOM_LABEL.value })
        items.push({ icon: drawn('zoomOut', IconZoomOut20Regular), label: firstLine(zoomOutTitle.value), title: zoomOutTitle.value, disabled: props.zoom <= lowestZoom.value && props.notesZoom <= lowestZoom.value, action: () => emit('zoomOut'), keepOpen: true })
        items.push({ icon: drawn('zoomIn', IconZoomIn20Regular), label: firstLine(zoomInTitle.value), title: zoomInTitle.value, disabled: props.zoom >= ZOOM_CONFIG.MAX && props.notesZoom >= ZOOM_CONFIG.MAX, action: () => emit('zoomIn'), keepOpen: true })
        break
      case 'notes':
        if (!props.pagesView) items.push(notesMenuRow())
        break
      case 'notes-sync':
        if (!props.pagesView) items.push({ type: 'checkbox', icon: props.notesSync ? drawn('notesSync', IconTimeline20Filled) : drawn('notesSync', IconTimeline20Regular), label: firstLine(notesSyncTitle.value), title: notesSyncTitle.value, checked: props.notesSync, disabled: !props.hasNotes, onChange: () => { emit('toggleNotesSync'); hide() } })
        break
      case 'clean-text':
        if (cleanTextRef.value) items.push(cleanTextRef.value.moreMenuRow())
        break
      case 'pages-view':
        items.push(viewMoreMenuRow(hide))
        break
      case 'pages-fit':
        items.push(fitMoreMenuRow(hide))
        break
      case 'pages-paper':
        items.push(paperMoreMenuRow(hide))
        items.push(pagesNumberMoreMenuRow(hide))
        items.push({ type: 'checkbox', icon: props.flatPages ? drawn('pageFlat', IconSquare20Regular) : drawn('pageShadow', IconSquareShadow20Regular), label: t('components.pagedView.flatPages'), checked: !!props.flatPages, disabled: !props.pagesView, onChange: () => { emit('toggleFlatPages'); hide() } })
        break
      case 'ignore-margins':
        items.push({ type: 'checkbox', icon: props.ignoreMargins ? drawn('margins', IconDocumentMargins20Filled) : drawn('margins', IconDocumentMargins20Regular), label: t('fastDocView.ignoreMargins'), checked: props.ignoreMargins, onChange: () => { emit('toggleIgnoreMargins'); hide() } })
        break
      case 'open-as-pdf':
        if (props.canOpenAsPdf) {
          if (props.pdfState === 'busy') items.push({ icon: IconDismiss20Regular, label: t('fastDocView.cancelOpenAsPdf'), action: () => emit('cancelOpenAsPdf') })
          else if (props.pdfState === 'done') items.push({ icon: IconCheckmark20Regular, label: t('fastDocView.openConvertedPdf'), action: () => emit('openConvertedPdf') })
          else items.push({ icon: drawn('pdf', IconDocumentPdf20Regular), label: t('fastDocView.openAsPdf'), action: () => emit('openAsPdf') })
        }
        break
      case 'next-note':
        items.push(...noteMenuItems.value)
        break
      case 'show-in-folder':
        items.push({ icon: drawn('folder', IconFolderOpen20Regular), label: t('components.openFileLocation'), action: () => { if (props.filePath) void revealFileInFolder(props.filePath) } })
        break
      case 'details':
        items.push({ icon: drawn('details', IconInfo20Regular), label: t('fastDocView.details'), action: () => emit('showDetails') })
        break
      case 'delete-notebook':
        items.push({ icon: drawn('delete', IconDelete20Regular), label: t('notebooks.delete.button'), disabled: !notebookDelete?.available.value, action: () => emit('deleteNotebook') })
        break
      case 'open-in-default-app':
        items.push({ icon: drawn('wordDocument', WordDocumentGlyph), label: t('fastDocView.openInDefaultApp'), action: () => emit('openInDefaultApp') })
        break
    }
  }
  // What is known about the open document: always here (in the ribbon: on its More tab).
  if (props.embedded) return items
  if (items.length) items.push({ type: 'separator' })
  const path = props.filePath
  if (path) items.push({ icon: drawn('folder', IconFolderOpen20Regular), label: t('components.openFileLocation'), action: () => { void revealFileInFolder(path) } })
  items.push({ icon: drawn('details', IconInfo20Regular), label: t('fastDocView.details'), action: () => emit('showDetails') })
  return items
})
</script>

<template>
  <!-- The book view toolbar's shell (.reading-toolbar, assets/styles/readingToolbar.css): any edge, dragged by its background. -->
  <div
    ref="toolbarEl"
    class="fast-doc-view-toolbar reading-toolbar has-zones"
    :style="ribbonWidth"
    dir="rtl"
    :class="[`toolbar-${toolbarPosition}`, { dragging: isDragging, embedded, 'single-row': singleRow }, 'has-overflow']"
    :title="isOverBackground ? $t('bookView.toolbar.dragHint') : undefined">
    <ToolbarDropPreview :active="isDragging" :style-obj="dropPreviewStyle" />

    <!-- Three zones (RTL), placed as the PDF toolbar's: the side panel, layout and text look at the start
         (right); navigation, search and zoom in the centre; the notes pane, read aloud and the file's other
         ways to open at the end (left). -->
    <div class="tb-zone tb-zone-start" :class="partClass('layout')" :style="partColumns('layout')" data-toolbar-background>
      <button
        v-if="!embedded"
        v-bind="collapseAttrs('toc')"
        :class="{ active: tocVisible }"
        :title="$t('fastDocView.toc')"
        @click="onToggleToc"
      >
        <!-- The readers' side bar icon (as the PDF view's): filled while open. -->
        <IconReaderSideBar :filled="tocVisible" />
      </button>
      <!-- The commentary panels (DocumentCommentaryShell), as the PDF toolbar's -->
      <span v-if="commentaryButtons.length" v-bind="collapseAttrs('commentaries')" class="fdv-commentary-buttons">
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
      </span>
      <div class="tb-row">
      <!-- How the document shows: one continuous column, or pages (scrolled vertical / wrapped / page by page). -->
      <button
        v-bind="collapseAttrs('pages-view')"
        :title="`${$t('components.pagedView.viewMenu')}: ${viewOption.label}`"
        @mousedown.prevent
        @click="openViewMenu"
      >
        <component :is="viewOption.icon" />
      </button>
      <ContextMenu ref="viewMenu" :items="viewMenuItems(() => viewMenu?.hide())" />
      <!-- Ignore the document's page width / margins: the book view's reading-column width (global setting). -->
      <button
        v-bind="collapseAttrs('ignore-margins')"
        class="fast-doc-view-ignore-margins"
        :class="{ active: ignoreMargins }"
        :aria-pressed="ignoreMargins"
        :title="$t('fastDocView.ignoreMargins')"
        @click="emit('toggleIgnoreMargins')"
      >
        <component :is="drawn('margins', IconDocumentMargins20Filled)" v-if="ignoreMargins" />
        <component :is="drawn('margins', IconDocumentMargins20Regular)" v-else />
      </button>
      </div>
      <div class="tb-row">
      <span v-bind="collapseAttrs('pages-paper')" class="fdv-dropdown-host">
        <PaperDropdown :button-icon="embedded ? wordIcon('paper') : undefined" :value="pagesPaper ?? 'theme'" @select="emit('setPagesPaper', $event)" />
        <PagesNumberDropdown :icons="numberIcons" />
        <button
          v-if="embedded" :class="{ active: flatPages }" :aria-pressed="flatPages" :disabled="!pagesView"
          :title="$t('components.pagedView.flatPages')" @click="emit('toggleFlatPages')"
        ><component :is="drawn('pageFlat', IconSquare20Regular)" v-if="flatPages" /><component :is="drawn('pageShadow', IconSquareShadow20Regular)" v-else /></button>
      </span>
      <!-- in the ribbon the clean-text combo is here, with the page's look -->
      <BookViewCleanTextCombo v-if="embedded" :icon="wordIcon('cleanText')" ref="cleanTextRef" v-bind="collapseAttrs('clean-text')" class="dropdown-host" />
      </div>
    </div>
    <div class="tb-zone tb-zone-center" :class="partClass('move')" data-toolbar-background>
      <!-- As the PDF toolbar: first, previous, the page box, next, last. In the continuous view they are first section, previous
           line, next line, last section; in the Pages view they are first page, previous page, the page box, next page, last page. -->
      <div class="tb-row">
      <button
        v-bind="collapseAttrs('section-jump')"
        :disabled="pagesView ? atFirstPage : !hasHeadings"
        :title="pagesView ? $t('pdfReader.firstPage') : $t('bookView.toolbar.navigateToPreviousSection')"
        @click="pagesView ? emit('goToPage', 1) : emit('navigateToPreviousSection')"
      >
        <component :is="drawn('firstPage', IconPdfFirstPage)" />
      </button>
      <button
        v-bind="collapseAttrs('line-step')"
        :disabled="pagesView && atFirstPage"
        :title="pagesView ? $t('pdfReader.prevPage') : $t('bookView.toolbar.prevLine')"
        @click="pagesView ? emit('goToPage', (pageNumber ?? 1) - 1) : emit('goToPreviousLine')"
      >
        <component :is="drawn('previous', IconChevronRight20Regular)" class="dir-icon" />
      </button>
      <ToolbarPageBox
        class="number-box"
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
        <component :is="drawn('next', IconChevronLeft20Regular)" class="dir-icon" />
      </button>
      <button
        v-bind="collapseAttrs('section-jump')"
        :disabled="pagesView ? atLastPage : !hasHeadings"
        :title="pagesView ? $t('pdfReader.lastPage') : $t('bookView.toolbar.navigateToNextSection')"
        @click="pagesView ? emit('goToPage', pageCount ?? 1) : emit('navigateToNextSection')"
      >
        <component :is="drawn('lastPage', IconPdfLastPage)" />
      </button>
      <span v-if="embedded" v-bind="collapseAttrs('next-note')" class="group-line" />
      <div v-if="embedded" v-bind="collapseAttrs('next-note')" class="ribbon-split">
        <button class="ribbon-split-main" data-test="ribbon-next-footnote" :title="$t('fastDocView.footnotesGroup.nextFootnote')" @click="emit('goToNote', 'footnote', true)"><IconWord name="footnote" /></button>
        <button class="ribbon-split-arrow" data-test="ribbon-next-footnote-menu" :title="$t('fastDocView.footnotesGroup.nextMenu')" aria-haspopup="menu" @mousedown.prevent @click="openNoteMenu"><IconChevronDown12Regular /></button>
        <ContextMenu ref="noteMenu" :items="noteMenuItems" />
      </div>
      </div>
      <div class="tb-row">
      <button
        v-bind="collapseAttrs('search')"
        :class="{ active: searchVisible && !replaceVisible }"
        :title="$t('fastDocView.search')"
        @click="emit('toggleSearch')"
      >
        <component :is="drawn('search', IconSearch20Regular)" />
      </button>
      <button v-if="embedded" v-bind="collapseAttrs('search')" :title="replaceTitle" data-test="ribbon-replace" :class="{ active: replaceVisible }" :aria-pressed="replaceVisible" @click="emit('toggleReplace')"><IconWord name="replace" /></button>
      <span v-if="embedded" v-bind="collapseAttrs('search')" class="group-line" />
      <!-- the Pages view's fit (menu as the PDF toolbar's fit menu): left of search, beside zoom -->
      <span v-if="pagesView" v-bind="collapseAttrs('pages-fit')" class="fdv-dropdown-host">
        <PdfIconDropdown :menu-title="$t('pdfReader.menuFit')" :options="fitOptions" :value="pagesFit ?? null" @select="emit('setPagesFit', $event)" />
      </span>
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
        <component :is="drawn('zoomOut', IconZoomOut20Regular)" />
      </button>
      <ToolbarZoomBox class="number-box" v-bind="collapseAttrs('zoom')" :value="zoom" :label="$t('pdfReader.zoomLevel')" @set="emit('setZoom', $event)" />
      <button
        v-bind="collapseAttrs('zoom')"
        :title="zoomInTitle"
        :disabled="zoom >= ZOOM_CONFIG.MAX && notesZoom >= ZOOM_CONFIG.MAX"
        @pointerdown="zoomRepeat.start(() => emit('zoomIn'))"
        @pointerup="zoomRepeat.stop"
        @pointerleave="zoomRepeat.stop"
        @pointercancel="zoomRepeat.stop"
      >
        <component :is="drawn('zoomIn', IconZoomIn20Regular)" />
      </button>
      </div>
    </div>
    <div class="tb-zone tb-zone-end" data-toolbar-background>
      <div class="tb-part" :class="partClass('notes')">
      <div class="tb-row">
      <!-- The notes split button (the clean-text combo's shared ToolbarSplitDropdown): the main half opens /
           closes the pane in the chosen place, the dropdown picks bottom / right / left (sides on a wide page only). -->
      <ToolbarSplitDropdown
        v-if="!pagesView"
        ref="notesPlaceMenu"
        :position="toolbarPosition"
        v-bind="collapseAttrs('notes')"
        class="dropdown-host fast-doc-view-notes-place"
        :active="notesVisible"
        :disabled="!hasNotes"
        :main-title="$t('fastDocView.notes')"
        :options-title="$t('fastDocView.notesPlace')"
        @toggle="emit('toggleNotes')"
      >
        <template #icon>
          <component :is="drawn('notesHidden', IconLayoutRowTwo20Regular)" v-if="!notesVisible" />
          <component :is="drawn('notesRight', IconLayoutColumnTwoFocusRight20Filled)" v-else-if="shownNotesPlace() === 'right'" />
          <component :is="drawn('notesLeft', IconLayoutColumnTwoFocusLeft20Filled)" v-else-if="shownNotesPlace() === 'left'" />
          <component :is="drawn('notesBottom', IconLayoutRowTwoFocusBottom20Filled)" v-else />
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
      </div>
      <div class="tb-row">
      <!-- the book view's sync-commentaries toggle (same icon and tooltips), for the notes pane -->
      <button
        v-if="!pagesView"
        v-bind="collapseAttrs('notes-sync')"
        :disabled="!hasNotes"
        :class="{ active: notesSync }"
        :title="notesSyncTitle"
        @click="emit('toggleNotesSync')"
      >
        <component :is="drawn('notesSync', IconTimeline20Filled)" v-if="notesSync" />
        <component :is="drawn('notesSync', IconTimeline20Regular)" v-else />
      </button>
      </div>
      <div class="tb-row">
      <!-- the book view's clean-text combo (Ctrl+D): the same global setting and options dropdown; last on the docked bar, beside "more" -->
      <BookViewCleanTextCombo v-if="!embedded" ref="cleanTextRef" v-bind="collapseAttrs('clean-text')" class="dropdown-host" />
      <button
        v-if="!embedded && readAloudSupported"
        v-bind="collapseAttrs('read-aloud')"
        :class="{ active: readAloudOpen }"
        :title="readAloudTitle"
        @click="emit('toggleReadAloud')"
      >
        <component :is="drawn('readAloud', IconReadAloud20Filled)" v-if="readAloudOpen" />
        <component :is="drawn('readAloud', IconReadAloud20Regular)" v-else />
      </button>
      </div>
      </div>
      <div class="tb-part ribbon-wrap" :class="partClass('file')" :style="partColumns('file')">
      <div class="tb-row">
      <button
        v-if="embedded && readAloudSupported"
        v-bind="collapseAttrs('read-aloud')"
        :class="{ active: readAloudOpen }"
        :title="readAloudTitle"
        @click="emit('toggleReadAloud')"
      >
        <component :is="drawn('readAloud', IconReadAloud20Filled)" v-if="readAloudOpen" />
        <component :is="drawn('readAloud', IconReadAloud20Regular)" v-else />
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
        <component :is="drawn('pdf', IconDocumentPdf20Regular)" />
      </ConversionActionButton>
      <!-- The file in whatever program the system opens it with (shell open, in the user's own process). -->
      <button
        v-if="!embedded"
        v-bind="collapseAttrs('open-in-default-app')"
        class="fast-doc-view-open-in-default-app"
        :title="$t('fastDocView.openInDefaultApp')"
        @click="emit('openInDefaultApp')"
      >
        <component :is="drawn('wordDocument', WordDocumentGlyph)" />
      </button>
      </div>
      </div>
    </div>
    <!-- "more": out of the flex flow, pinned to the toolbar's far end; shown once something collapsed
         (this toolbar has no row that lives only in "more"). In the ribbon: only while something does not fit, right after
         the last control shown (in the bar's own row: the room left over lies after it, at the ribbon's end). -->
    <Teleport :to="moreHost ?? undefined" :disabled="!moreHost">
    <div class="tb-more-column" :class="{ 'in-ribbon': embedded, 'single-row': singleRow }">
    <button
      v-if="!embedded || hasToolbarOverflow"
      ref="overflowButtonEl"
      class="overflow-btn"
      :title="$t('bookView.toolbar.more')"
      aria-haspopup="menu"
      @click="openMore"
    >
      <component :is="drawn('more', IconMoreHorizontal24Regular)" />
    </button>
    </div>
    </Teleport>
    <!-- The toolbar's "more" menu: the PDF toolbar's ContextMenu, items built from data (moreItems). -->
    <ContextMenu :ref="more.menuRef" :items="moreItems" drill-in />
  </div>
</template>

<style scoped>
/* the two rows of a group in the ribbon; on the docked bar no box of their own */
.tb-row, .tb-part, .tb-more-column { display: contents; }
.embedded .tb-part { display: flex; flex-direction: column; align-items: stretch; gap: 4px; }

.tb-more-column.in-ribbon { --toolbar-button-size: 26px; min-width: 26px; display: flex; flex-direction: column; gap: 4px; margin-inline-start: 2px; }
.embedded .number-box { margin-inline: 4px; }
.embedded .ribbon-part-empty { display: none !important; }
.embedded .ribbon-part-line { margin-inline-start: 4px; padding-inline-start: 4px; border-inline-start: 1px solid var(--border-color); }
/* in the ribbon's tab: groups of two rows, a line between them, no edge line of its own, nothing to drag */
.reading-toolbar.embedded.has-zones.toolbar-top {
  --toolbar-button-size: 26px;
  justify-content: flex-start;
  align-items: stretch;
  min-width: 0;
  height: 56px;
  padding: 0;
  cursor: default;
  touch-action: auto;
}
.reading-toolbar.embedded::after { display: none; }
/* the ribbon's single-line layout: each part one row */
.reading-toolbar.embedded.single-row.has-zones.toolbar-top { height: 26px; align-items: center; }
.reading-toolbar.embedded.single-row .tb-zone { flex-direction: row; align-items: center; gap: 1px; }
.reading-toolbar.embedded.single-row .tb-zone-start,
.reading-toolbar.embedded.single-row .ribbon-wrap { display: flex; flex-direction: row; align-items: center; gap: 1px; }
.embedded.single-row .tb-part { flex-direction: row; align-items: center; }
.reading-toolbar.embedded.single-row .tb-row { justify-content: flex-start; gap: 1px; }
.tb-more-column.in-ribbon.single-row { flex-direction: row; align-items: center; }
.reading-toolbar.embedded.has-zones.toolbar-top { background: none; } /* it reaches 6px past its controls, over the next line (ribbonWidth) */
.reading-toolbar.embedded .tb-zone { flex: 0 0 auto; flex-direction: column; align-items: stretch; justify-content: flex-start; gap: 4px; min-width: 0; }
.reading-toolbar.embedded .tb-zone-end { flex-direction: row; align-items: stretch; gap: 0; }
/* each row packed from the start: the part as wide as its longer row, no gaps spread between buttons */
.reading-toolbar.embedded .tb-row { display: flex; align-items: center; justify-content: flex-start; gap: 1px; height: 26px; }
/* a part that is one run of buttons, from the right, wrapped into the second row (partColumns) */
.reading-toolbar.embedded .tb-zone-start,
.reading-toolbar.embedded .ribbon-wrap { display: grid; align-content: start; justify-content: start; gap: 4px 0; }
.reading-toolbar.embedded .tb-zone-start .tb-row,
.reading-toolbar.embedded .ribbon-wrap .tb-row,
.reading-toolbar.embedded .tb-zone-start .fdv-dropdown-host { display: contents; }
.reading-toolbar.embedded .tb-zone .collapsible.collapsed { display: none; }
.tb-more-column.in-ribbon .overflow-btn { position: static; transform: none; }
.other-bar {
  display: none !important;
}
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
/* in the ribbon: lit in grey, as its other buttons */
.embedded button.active,
.in-ribbon button.active {
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
  color: var(--text-primary);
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
/* runs as its zone does (a row, or a column on a side toolbar) */
.fdv-commentary-buttons { display: flex; flex-direction: inherit; }
/* the "more" menu's colour input: present (so it can open its picker) but out of sight */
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
