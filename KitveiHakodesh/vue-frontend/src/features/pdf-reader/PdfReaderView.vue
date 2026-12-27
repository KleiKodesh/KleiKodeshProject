<script setup lang="ts">
import { useTabFindBar } from '@/composables/useTabFindBar'
import { useUiChromeVisibility } from '@/composables/useUiChromeVisibility'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import { useWorkspaceDisplayRef } from '@/composables/useWorkspaceDisplayRef'
import { computed, nextTick, ref, watch, onMounted, onBeforeUnmount, useTemplateRef } from 'vue'
import { storeToRefs } from 'pinia'
import ReadingSearchBar from '@/components/ReadingSearchBar.vue'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { usePdfDocumentSearch } from './usePdfDocumentSearch'
import PdfReaderToolbar from './PdfReaderToolbar.vue'
import { usePdfScroller } from './usePdfScroller'
import { CursorTool } from './usePdfViewHistory'
import { disposeThumbnailEngine, thumbnailEngineFor } from './pdfThumbnailEngine'
import { usePdfZoomInput } from './usePdfZoomInput'
import { usePdfHandTool } from './usePdfHandTool'
import { usePdfPresentation } from './usePdfPresentation'
import PdfPropertiesDialog from './PdfPropertiesDialog.vue'
import PdfReadOnlyDialog from './PdfReadOnlyDialog.vue'
import PdfPrintChoiceDialog from './PdfPrintChoiceDialog.vue'
import AlertDialog from '@/components/AlertDialog.vue'
import PdfOrganizerWindow from '@/features/pdf-organizer/PdfOrganizerWindow.vue'
import type { OrganizerDocumentWork } from '@/features/pdf-organizer/usePdfOrganizer'
import PdfEditToolbar from './PdfEditToolbar.vue'
import { usePdfHighlightDelete } from './usePdfHighlightDelete'
import { usePdfEraser } from './usePdfEraser'
import { usePdfRegionTools } from './usePdfRegionTools'
import { usePdfOcrTextLayer } from './usePdfOcrTextLayer'
import PdfOcrTextLayerStatus from './PdfOcrTextLayerStatus.vue'
import PdfEditDialogs from './PdfEditDialogs.vue'
import { usePdfEditing } from './usePdfEditing'
import { usePdfNotes } from './usePdfNotes'
import { stagePageNumbers } from './pdfPageNumberStamp'
import PdfNotesOverlay from './PdfNotesOverlay.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { cancelPrintPdfFile, openUrlInSystemBrowser, printPdfFile, openLocalFile } from '@/webview-host/bridge'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { useTabStore } from '@/stores/tabStore'
import { findTocLineByTitle } from '@/webview-host/seforimApi'
import type { PdfOutlineEntry as BridgeOutlineEntry } from '@/stores/bookViewStore'
import { usePdfSave } from './usePdfSave'
import { usePdfDraft } from './usePdfDraft'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { usePdfPageEdits } from './usePdfPageEdits'
import { GivenUp } from '@/utils/inTurn'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import PdfReaderToc from './PdfReaderToc.vue'
import { PDF_SIDE_MODES, type PdfSideMode } from './pdfSideModes'
import ReaderSideBar from '@/components/sideBar/ReaderSideBar.vue'
import SideBarBookmarks from '@/components/sideBar/SideBarBookmarks.vue'
import PdfReaderComments from './PdfReaderComments.vue'
import PdfReaderThumbnails from './PdfReaderThumbnails.vue'
import PdfReaderSearchResults from './PdfReaderSearchResults.vue'
import { usePdfSearchResults, type PdfSearchHit } from './usePdfSearchResults'
import { usePdfComments, type PdfComment } from './usePdfComments'
import { pdfBookmarksKey, updateBookBookmarks, type BookBookmark } from '@/stores/bookBookmarks'
import BookmarkNameMenuRow from '@/components/sideBar/BookmarkNameMenuRow.vue'
import { usePdfOutline, type PdfOutlineNode } from './usePdfOutline'
import { usePdfOutlineEdit } from './usePdfOutlineEdit'
import { usePdfReaderOcr } from './usePdfReaderOcr'
import { pdfOcrSourceOf } from './pdfOcrService'
import PdfCompressDialog from './compress/PdfCompressDialog.vue'
import { listFolderPdfs } from './compress/pdfCompressService'
import { pickFolder } from '@/webview-host/bridge'
import PdfReaderOcrBar from './PdfReaderOcrBar.vue'
import PdfOcrResultPopup from './PdfOcrResultPopup.vue'
import { usePdfOcrStore } from '@/stores/pdfOcrStore'
import { t } from '@/i18n'
import { dismissToast, showToast } from '@/composables/useToast'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import SelectionToolbar from '@/components/SelectionToolbar.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useHostSearchStore } from '@/stores/hostSearchStore'
import { AnnotationEditorType } from './usePdfEditing'
import { usePdfReaderOutput } from './usePdfReaderOutput'
import { usePdfReaderContextMenu } from './usePdfReaderContextMenu'
import { usePdfReaderShortcuts } from './usePdfReaderShortcuts'
import { ScrollMode, SpreadMode, type ScalePreset } from './usePdfScroller'
import { usePdfExternalLinks } from './usePdfExternalLinks'
import PdfPasswordDialog from './PdfPasswordDialog.vue'
import { usePdfSelectionActions } from './usePdfSelectionActions'
import type { OcrScript } from './pdfOcrTypes'
import { findOutlineItem, type OutlineItemLike } from './findOutlineItem'
import type { CommentaryPanelsControls } from '@/features/book-view/commentary/commentaryPanelButtons'
import type { CommentarySlot } from '@/features/book-view/bookViewTypes'
import { hostDiagLog } from '@/webview-host/hostDiagLog'
import { streamedAddressOf } from '@/webview-host/fileStreamWorker'
import { oneSaveAtATime } from '@/utils/oneSaveAtATime'

/** The new PDF view: PDF.js's headless scroller with our own toolbar and the book view's search bar. */
const props = defineProps<{
  /** Null while the file is still being prepared (a HebrewBooks download): the view is up, empty, and opens it when it comes. */
  url: string | null
  fileName?: string | null
  filePath?: string | null
  /** The file the in-document search reads when there is no `filePath` (a HebrewBooks edition's downloaded copy). */
  searchPath?: string | null
  /** Opens at the outline entry matching this breadcrumb path (a section, "A · B"), when given. */
  outlineTarget?: string | null
  /** Opens at this 1-based page (an indexed folder search's PDF hit), when given. */
  initialPage?: number | null
  /** A folder search's query to open the search bar with (its PDF hit), read with that search's options. */
  initialSearch?: { query: string; maxWordDistance: number; requireOrdered: boolean; keepFocus?: boolean } | null
  /** The /pdf-view tab showing this view: registers it for the title bar and the close / leave guards. */
  tabId?: string | null
  /** The commentary panels around this PDF (PdfReaderPage): the toolbar's buttons for them. */
  commentaryPanels?: CommentaryPanelsControls | null
}>()

/** True while the document is being opened (not after it failed): PdfReaderPage shows the one loading bar for it. */
const emit = defineEmits<{
  loading: [loading: boolean]
  /** A Save As is about to point the tab at this file, which the view shows already. */
  savedAs: [filePath: string]
  progress: [percent: number]
  /** Open or close one of the commentary panels around the PDF. */
  toggleCommentary: [slot: CommentarySlot]
}>()

const container = ref<HTMLDivElement | null>(null)
const pdf = usePdfScroller(container)
/** How far the open is (usePdfScroller's steps to the first drawn page), for PdfReaderPage's bar. */
watch(() => pdf.loadProgress.value, (percent) => emit('progress', percent), { immediate: true })
watch(() => pdf.loading.value && !pdf.loadFailure.value, (loading) => emit('loading', loading))
// Page thumbnails (panel and organizer) share one engine per document: it renders behind this
// view's pages and takes their drawn canvases; a closed document's thumbnails are freed.
let detachThumbnails: (() => void) | null = null
watch([pdf.pdfDocument, pdf.viewer], ([doc, viewer], before) => {
  detachThumbnails?.()
  detachThumbnails = null
  if (before && before[0] && before[0] !== doc) disposeThumbnailEngine(before[0])
  if (doc && viewer) detachThumbnails = thumbnailEngineFor(doc).attachViewer(viewer, pdf.eventBus)
}, { immediate: true })
onBeforeUnmount(() => {
  detachThumbnails?.()
  disposeThumbnailEngine(pdf.pdfDocument.value)
})
const root = ref<HTMLDivElement | null>(null)
usePdfZoomInput(root, container, pdf)
const handTool = usePdfHandTool(container)
// Links in the pages: web links to the system browser, never this page.
usePdfExternalLinks(container)
const bodyEl = ref<HTMLDivElement | null>(null)
const presentation = usePdfPresentation(bodyEl, pdf)
pdf.viewHistory.setSuspended(() => presentation.active.value)
const showProperties = ref(false)
// Lossless compression (compress/): the files to compress while the dialog is open.
const compressPaths = ref<string[] | null>(null)
function compressThisFile() {
  if (!props.filePath) return
  if (saving.canSave.value) return showToast(t('pdfReader.compress.unsaved'))
  compressPaths.value = [props.filePath]
}
async function compressFolder() {
  try {
    const folder = await pickFolder(t('pdfReader.compressFolder'))
    if (!folder) return
    const files = await listFolderPdfs(folder)
    if (!files.length) return showToast(t('pdfReader.compress.noPdfs'))
    compressPaths.value = files
  } catch (e) {
    console.error('[pdfCompress] folder:', e)
  }
}
// The dialog closed: when this tab's own file was replaced, show it from disk (fresh URL).
function onCompressClosed(changed: boolean) {
  const own = !!props.filePath && !!compressPaths.value?.some((p) => p.toLowerCase() === props.filePath!.toLowerCase())
  compressPaths.value = null
  if (changed && own) saving.inTurn(openFromDisk).catch((error) => { if (!(error instanceof GivenUp)) console.error('[PdfReader] the compressed file could not be shown', error) })
}
// OCR: drag a box over the pages to read its text (script / force choices in the shared pdfOcrStore).
// OCR runs in the service: it reads the file itself while the view shows it unchanged, else the document's bytes.
const ocrSourceOf = pdfOcrSourceOf(() => props.filePath ?? null, () => saving.dirty.value || organizerDirty.value)
const ocr = usePdfReaderOcr(container, pdf, ocrSourceOf)
const pdfOcrStore = usePdfOcrStore()
// Editing bar: shown by the toolbar's edit toggle; hiding it leaves the active editor.
const editing = usePdfEditing(pdf)
const editBarVisible = ref(false)
const editBar = useTemplateRef<InstanceType<typeof PdfEditToolbar>>('editBar')
// Notes: speech bubbles on the pages, saved in the file as sticky notes (usePdfNotes).
const notes = usePdfNotes(pdf, container)
/** "Add note" (main toolbar, Alt+N, the more menu): note mode on / off - a click on a page places one. */
function onAddNoteButton() {
  notes.toggleNoteMode()
}
function toggleEditBar() {
  editBarVisible.value = !editBarVisible.value
  if (!editBarVisible.value) editing.stopEditing()
}
// The floating "highlight" button on a selection switches PDF.js to the highlight editor:
// show the editing bar with it, so the mode is visible and can be left (Esc / the bar).
// Not so for the menu / selection bar's "highlight": PDF.js still switches to its highlight
// editor (so the new mark can be selected, recoloured, removed), but our editing bar stays
// closed.
let quickHighlight = false
function highlightFromMenu() {
  // Only when a mode switch will follow: no page selection means PDF.js does nothing.
  quickHighlight = editing.mode.value === AnnotationEditorType.NONE && selectionActions.hasPageSelection()
  selectionActions.highlightSelection()
}
// A press anywhere outside PDF.js's highlight menu, or Esc, ends the highlight
// mode a menu "highlight" opened; a mode the user picked on the editing bar is left alone.
let inQuickHighlightMode = false
function endQuickHighlightMode() {
  inQuickHighlightMode = false
  if (pdf.viewer.value) pdf.viewer.value.annotationEditorMode = { mode: AnnotationEditorType.NONE }
}
// Click-outside, window-wide: only PDF.js's highlight menu (its edit toolbar and colour
// picker) keeps the mode.
const hostWindow = useHostWindow()
useEventListener(hostWindow, 'pointerdown', (e: PointerEvent) => {
  if (!inQuickHighlightMode) return
  if ((e.target as Element | null)?.closest('.editToolbar')) return
  endQuickHighlightMode()
}, { capture: true })
// Esc ends it too.
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (inQuickHighlightMode && e.key === 'Escape') endQuickHighlightMode()
})
// "Delete highlight" of a highlight saved in the file enters highlight mode for a moment
// (usePdfHighlightDelete): no bar, no quick mode for that.
let silentEditMode = false
const highlightDelete = usePdfHighlightDelete(pdf, (on) => { silentEditMode = on })
// The editing bar's eraser: deletes the marks under the pointer, saved ones too.
usePdfEraser(pdf, editing, highlightDelete)
function deleteHighlightsAt(rects: DOMRect[]): (() => void) | null {
  const targets = highlightDelete.find(rects)
  return highlightDelete.isEmpty(targets) ? null : () => void highlightDelete.remove(targets)
}
watch(editing.mode, (mode) => {
  if (silentEditMode) return
  if (mode !== AnnotationEditorType.HIGHLIGHT) inQuickHighlightMode = false
  if (quickHighlight) {
    if (mode === AnnotationEditorType.HIGHLIGHT) {
      quickHighlight = false
      inQuickHighlightMode = true
    }
    return
  }
  if (mode === AnnotationEditorType.NONE || editBarVisible.value) return
  editBarVisible.value = true
})

// The book view's toolbar setting: position, and shown / hidden (Ctrl+B, the title bar's toolbar button).
// Toolbar shown/hidden follows the reading toolbars' toggle (Ctrl+B, F9); its EDGE is the PDF viewer's own.
const { toolbarVisible } = storeToRefs(useBookViewStore())
const { pdfToolbarPosition: toolbarPosition } = storeToRefs(useSettingsStore())
const settingsStore = useSettingsStore()

// Table of contents: the PDF's outline in the readers' side panel (a dropdown from its
// toolbar button - SidePanel).
const outline = usePdfOutline(pdf.pdfDocument, pdf.pageNumber, pdf.loading)
// Outline editing; outlineEdit.buildSaveOutline() is what the save passes as saveDocument({ outline }).
const outlineEdit = usePdfOutlineEdit(outline, pdf.pdfDocument, pdf.pageNumber, ocrSourceOf)
const tocVisible = ref(false)
const tocToggleButton = ref<HTMLElement | null>(null)
// The panel's mode (outline, bookmarks, comments, thumbnails, search results): the last one used, shared by
// every PDF (and window) of the workspace; the table of contents until the reader picks another.
const sideMode = useWorkspaceDisplayRef<PdfSideMode>('pdfReader.sidePanelMode', 'outline')
const onSideModeChosen = () => {}
const hasOutline = () => outline.nodes.value.length > 0 || outlineEdit.canEdit.value || outlineEdit.generating.value
// The panel's open state and mode are part of the file's saved view (usePdfViewHistory).
// Only the open state is per file; the mode is the shared last-used one (above).
let isRestoringSidePanel = false
pdf.viewHistory.onRestoreSidePanel((open) => {
  isRestoringSidePanel = true
  tocVisible.value = open
  isRestoringSidePanel = false
})
/** A search result opened here: a contents panel restored beside it leaves the focus alone, until the reader opens or switches it. */
const tocKeepsFocus = ref(false)
watch([tocVisible, sideMode], () => { if (!isRestoringSidePanel) tocKeepsFocus.value = false }, { flush: 'sync' })
watch([tocVisible, sideMode], ([open, mode]) => pdf.viewHistory.saveSidePanel(open, mode), { flush: 'sync' })
// The hand tool is part of the file's saved view too, as in the old viewer (select 0 / hand 1).
pdf.viewHistory.onRestoreCursorTool((tool) => (handTool.enabled.value = tool === CursorTool.HAND))
watch(handTool.enabled, (on) => pdf.viewHistory.saveCursorTool(on ? CursorTool.HAND : CursorTool.SELECT), { flush: 'sync' })
const comments = usePdfComments(pdf, computed(() => tocVisible.value && sideMode.value === 'comments'), notes)
/** The folder search's query this PDF was opened with, read by that search's rules until the reader edits it. */
const openedSearch = ref<{ query: string; maxWordDistance: number; requireOrdered: boolean } | null>(null)
/**
 * The in-document search: done wholly in the service (usePdfDocumentSearch - PDFium, its index beside the app), as
 * FastDocView's; pdf.js only marks the matches on the pages it draws. The typed words are matched in order, next to each
 * other; operators, and a folder search's query opened here, in the library search's query language.
 */
const docSearch = usePdfDocumentSearch(pdf, {
  filePath: () => props.filePath ?? props.searchPath ?? null,
  openedSearchLanguage: (text) => (openedSearch.value?.query.trim() === text.trim() ? openedSearch.value : null),
})
const searchResults = usePdfSearchResults(pdf, docSearch)
const bookmarksOwner = computed(() => pdfBookmarksKey(props.filePath || props.url || ''))
/** The top of the view: page and the y there in PDF units (PDF.js's view location). */
let viewTop: { pageNumber: number; top?: number } | null = null
pdf.eventBus.on('updateviewarea', (e: { location?: { pageNumber: number; top?: number } }) => {
  if (e.location) viewTop = { pageNumber: e.location.pageNumber, top: e.location.top }
})
const readViewTop = () => viewTop ?? (pdf.pdfDocument.value ? { pageNumber: pdf.pageNumber.value } : null)
/** Scroll so PDF point (left, top) on the page is at the top-left of the view, keeping the zoom. */
function goToPoint(pageNumber: number, left: number | null, top: number | null) {
  const v = pdf.viewer.value
  if (!v) return
  pdf.jumpHistory.pushCurrentPosition()
  if (top == null) pdf.goToPage(pageNumber)
  else v.scrollPageIntoView({ pageNumber, destArray: [null, { name: 'XYZ' }, left, top, null] })
}
function onBookmarkSelect(bookmark: BookBookmark) {
  goToPoint(bookmark.lineId, null, bookmark.pdfTop ?? null)
}
async function onCommentSelect(c: PdfComment) {
  // A little above the annotation, so it is not flush against the top edge.
  goToPoint(c.pageIndex + 1, null, Math.max(c.rect[1] ?? 0, c.rect[3] ?? 0) + 20)
  // A note: its card, pinned, once its page is drawn.
  if (c.noteKey) return notes.pin(c.noteKey)
  // Then its popup, pinned (PDF.js's comment list): an editor's through PDF.js, a file
  // annotation's through its comment button on the page.
  const managers = editing.managers
  await managers.waitForEditorsRendered(c.pageIndex + 1)
  if (c.uid) return managers.selectComment(c.pageIndex, c.uid)
  const page = container.value?.querySelector(`.page[data-page-number="${c.pageIndex + 1}"]`)
  const annotation = page?.querySelector(`.annotationLayer [data-annotation-id="${CSS.escape(c.key)}"]`)
  const button = annotation?.nextElementSibling
  if (button?.classList.contains('annotationCommentButton')) (button as HTMLElement).click()
}
function onThumbnailSelect(n: number) {
  pdf.jumpToPage(n)
}
function onSearchHitSelect(hit: PdfSearchHit) {
  // The panel stays open, also when it floats: results are gone through one after another.
  searchResults.select(hit)
}
function toggleToc(toggleButton?: HTMLElement | null) {
  if (toggleButton) tocToggleButton.value = toggleButton
  tocVisible.value = !tocVisible.value
}
function onOutlineSelect(node: PdfOutlineNode) {
  // The side panel stays open (as the book view's), floating or not: the reader closes it.
  goToOutlineNode(node)
}
/** Shows an outline entry's place; false when it has none. */
function goToOutlineNode(node: PdfOutlineNode): boolean {
  if (node.dest) void pdf.goToDestination(node.dest)
  else if (node.url) void openUrlInSystemBrowser(node.url)
  else if (node.pageIndex != null) {
    pdf.jumpHistory.pushCurrentPosition()
    pdf.goToPage(node.pageIndex + 1)
  } else return false
  return true
}
/**
 * Ctrl+Left / Ctrl+Right: the next / previous outline entry from the current one, as the book
 * view's section keys. Entries that only open a web link are skipped.
 */
function goToAdjacentSection(direction: 'next' | 'previous') {
  const rows = outline.nodes.value.filter((node) => node.dest != null || node.pageIndex != null)
  if (!rows.length) return
  const current = rows.findIndex((node) => node.id === outline.activeNodeId.value)
  const target = direction === 'next'
    ? rows[current + 1]
    : current > 0 ? rows[current - 1] : undefined
  if (target) goToOutlineNode(target)
}

/** The first open: at mount, or when a download being prepared (url null until then) is done. */
let firstOpenDone = false
function openFirst(url: string) {
  firstOpenDone = true
  // One-shot jump to `outlineTarget` once the first document's initial view is set: it wins over
  // the saved place (the saved zoom and modes still apply).
  if (props.outlineTarget) {
    const target = props.outlineTarget
    pdf.eventBus.on('documentinit', () => {
      const doc = pdf.pdfDocument.value
      void doc?.getOutline().then((items) => {
        const item = items && doc === pdf.pdfDocument.value ? findOutlineItem(items as unknown as OutlineItemLike[], target) : null
        // The tab opens here: not a jump to come back from.
        if (item?.dest) void pdf.goToDestination(item.dest).then(() => pdf.jumpHistory.reset())
      })
    }, { once: true })
  }
  // One-shot jump to `initialPage`, as the outline target: it wins over the saved place.
  if (props.initialPage) {
    const page = props.initialPage
    pdf.eventBus.on('documentinit', () => {
      pdf.goToPage(page)
      pdf.jumpHistory.reset()
    }, { once: true })
  }
  hostDiagLog('open', `reader view opens: ${url.slice(0, 100)}`)
  void pdf.open(url, undefined, !!props.outlineTarget || !!props.initialPage)
}
onMounted(() => {
  if (props.url) openFirst(props.url)
})
// A Save As re-points the tab at the new file (new url) while this view already shows its bytes.
let adoptedUrl: string | null = null
watch(() => props.url, (url) => {
  if (!url || url === adoptedUrl) return
  // The page's one-shot props (outline target, page) are set in the same tick as the url: read them after it.
  if (!firstOpenDone) void nextTick(() => openFirst(url))
  else void pdf.open(url)
})

// Organize pages: its own window (features/pdf-organizer), on this tab's document; a save reloads it here.
const organizerOpen = ref(false)
// Page changes in the organizer not yet written: part of this tab's unsaved state (close / leave guard).
const organizerDirty = ref(false)
const organizerWindow = ref<InstanceType<typeof PdfOrganizerWindow> | null>(null)
function toggleOrganizer() {
  if (organizerOpen.value) organizerWindow.value?.requestClose()
  else organizerOpen.value = true
}
/**
 * The organizer writes the whole file, its pages in another order: the document shown here cannot stay after it, so nothing is made in it from the
 * start of the write till the new one is shown (LibreOffice takes no input while it stores: sfxbasemodel.cxx, SfxOwnFramesLocker), and what is
 * being made then goes in first. A wait that takes long is shown (LibreOffice: a status indicator, objserv.cxx SfxObjectShell::ExecFile_Impl; after 800 ms as at a
 * quit, unsavedQuitGuard.ts).
 */
const organizerWrites = ref(false)
const isWaitShown = ref(false)
const { start: showWaitSoon, stop: hideWait } = useTimeoutFn(() => { isWaitShown.value = true }, 800, { immediate: false })
async function writeOrganized(work: Parameters<OrganizerDocumentWork['write']>[0]): Promise<boolean> {
  saving.finishEditing()
  organizerWrites.value = true
  showWaitSoon()
  try {
    return await saving.inTurn(async (isGivenUp) => {
      if (!(await work(isGivenUp, (bytes, clearReadOnly) => saving.writeWhole(isGivenUp, props.filePath!, bytes, clearReadOnly)))) return false
      if (!isGivenUp()) await openFromDisk()      // (else what gave it up opens it)
      return true
    })
  } finally {
    hideWait()
    isWaitShown.value = organizerWrites.value = false
  }
}
// (`inert` stops the mouse and what has the focus; the viewer's keys are the window's)
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  const active = hostWindow.document.activeElement
  if (!organizerWrites.value || !(active === hostWindow.document.body || root.value?.contains(active)) || !root.value?.getClientRects().length) return
  // the app's own (closing the tab, another tab) are not the viewer's
  const isViewers = event.altKey ? /^Key/.test(event.code) : event.ctrlKey || event.metaKey ? /^Key[SZY]$/.test(event.code) : !/^F\d+$/.test(event.code)
  if (!isViewers) return
  event.preventDefault()
  event.stopImmediatePropagation()
}, { capture: true })
/** The file as it is on the disk now, in place of the document shown; false: it could not be opened, and the page tells so. */
async function openFromDisk(): Promise<boolean> {
  const url = props.url
  return !!url && await pdf.open(`${url}${url.includes('?') ? '&' : '?'}kk-saved=${Date.now()}`, pdf.viewState()) === 'shown'
}

// Search: the book view's ReadingSearchBar, driving the service's search (docSearch).
const searchVisible = ref(false)
/** The bar was opened by a hit from the side panel: it shows without taking the focus (the panel keeps it). */
const searchKeepsFocus = ref(false)
const query = docSearch.query
function onQueryChange(q: string) {
  // the bar also reports a text it was given: only another text is an edit
  if (q.trim() !== query.value.trim()) openedSearch.value = null
  query.value = q
}
let takenSearch: typeof props.initialSearch = null
// A folder search's hit opened here: its query in the open bar (like FastDocView), once the document is loaded.
watch(
  () => [props.initialSearch, pdf.pdfDocument.value] as const,
  ([search, doc]) => {
    // once: the document read again (a save) does not bring back a query the reader changed
    if (!search || !doc || search === takenSearch) return
    takenSearch = search
    searchKeepsFocus.value = !!search.keepFocus
    tocKeepsFocus.value = true
    searchVisible.value = true
    openedSearch.value = { query: search.query, maxWordDistance: search.maxWordDistance, requireOrdered: search.requireOrdered }
    query.value = search.query
  },
  { immediate: true },
)
// The bar's text and open state survive a tab switch (issue #416); put back once the document is loaded.
const findBar = useTabFindBar({ tabId: props.tabId, documentKey: props.filePath ?? props.url, query, visible: searchVisible, language: openedSearch })
const stopFindBarRestore = watch(() => pdf.pdfDocument.value, (doc) => {
  if (!doc) return
  if (!props.initialSearch) findBar.restore()
  queueMicrotask(() => stopFindBarRestore())
}, { immediate: true })
function closeSearch() {
  searchVisible.value = false
  searchKeepsFocus.value = false      // opened again by the reader: it takes the focus
  openedSearch.value = null
  docSearch.clear()
  container.value?.focus({ preventScroll: true })
}
function toggleSearch() {
  if (searchVisible.value) closeSearch()
  else searchVisible.value = true
}
/** Ctrl+F: open the bar (or refocus it) with the text selected in the pages, when there is one. */
function openSearchWithSelection() {
  const selected = contextMenu.selectedText().trim().replace(/\s+/g, ' ')
  if (selected && selected.length <= 200 && selected !== query.value) onQueryChange(selected)
  if (searchVisible.value) {
    const input = root.value?.querySelector<HTMLInputElement>('.search-bar .search-input')
    input?.focus()
    input?.select()
  }
  searchVisible.value = true
}
/** F3 / Shift+F3: the next / previous match of the current query. */
function findAgain(previous: boolean): boolean {
  if (!searchVisible.value || !query.value.trim()) return false
  docSearch.step(previous ? 'backward' : 'forward')
  return true
}
/** Why the document did not open, in the reader's words (pdfLoadErrors). */
const loadFailureText = computed(() => {
  const f = pdf.loadFailure.value
  if (!f) return ''
  if (f.kind === 'invalid') return t('pdfReader.load.invalid')
  if (f.kind === 'missing') return t('pdfReader.load.missing')
  if (f.kind === 'response') return t('pdfReader.load.response', { status: f.status ?? '' })
  if (f.kind === 'password') return t('pdfReader.load.passwordCancelled')
  return t('pdfReader.load.unknown', { message: f.message })
})
/** The search bar's note: nothing found once the whole document was searched. */
const findStatus = computed<{ text: string; danger: boolean } | null>(() =>
  query.value.trim() && !docSearch.isSearching.value && docSearch.matchCount.value === 0
    ? { text: t('pdfReader.findState.notFound'), danger: true }
    : null)

// Right-click / long-press menu, print, save and the keyboard - the old PDF viewer's.
const paneNavigation = usePaneNavigation()
const output = usePdfReaderOutput(pdf, () => props.fileName ?? null)

// Save (in place) / Save As, and the document's unsaved state (usePdfSave).
const tabStore = useTabStore()
const bookViewStore = useBookViewStore()
/** Writes the page numbers into the document: text annotations staged for the next Save (pdfPageNumberStamp). */
async function stampPageNumbersInDocument() {
  const doc = pdf.pdfDocument.value
  const { pageNumberPlace, pageNumberHebrew } = useSettingsStore()
  if (!doc || pageNumberPlace === 'none') return
  try {
    const { count } = await stagePageNumbers(doc, pageNumberPlace, pageNumberHebrew)
    showToast(t('pdfReader.pageNumbersStaged', { count }))
  } catch (error) {
    console.error('PDF page numbers: could not be put into the document', error)
    showToast(t('pdfReader.pageNumbersFailed'))
  }
}
const saving = usePdfSave(pdf, outlineEdit, notes, {
  filePath: () => props.filePath ?? null,
  fileName: () => props.fileName ?? null,
  url: () => props.url ?? null,
  onSavedAs: async (filePath, fileName) => {
    if (!props.tabId) return null
    const restored = await openLocalFile(filePath)
    adoptedUrl = restored?.url ?? null
    emit('savedAs', filePath)
    tabStore.updateTabWithoutHistory(props.tabId, {
      localFilePath: filePath,
      localFileName: fileName,
      title: fileName.replace(/\.pdf$/i, ''),
      localFileHbBookId: undefined,
      localFileHbBookTitle: undefined,
      ...(restored?.url ? { localFileVirtualUrl: restored.url } : {}),
    })
    // The old file's registration is given back by the tab ledger now that the new address is set
    // (tabFileRegistrations.ts): once, and only after the new one is registered.
    return restored?.url ?? null
  },
})

// Recovery draft of unsaved marks (a crash or kill cannot lose them); offered when the file reopens.
const draft = usePdfDraft(saving, () => props.filePath ?? null, (handler) => pdf.eventBus.on('documentinit', handler, { once: true }))
const draftOfferDesc = computed(() => {
  const offered = draft.offer.value
  return offered ? t('pdfReader.draft.desc', { name: props.fileName ?? '', time: new Date(offered.savedAt).toLocaleString() }) : ''
})

// Page selection and the thumbnails panel's Manage menu (copy / cut / delete / export selected).
/** What the organizer does to the document, among the viewer's own work on it. */
const organizerWork: OrganizerDocumentWork = { inTurn: (work) => { saving.finishEditing(); return saving.inTurn(work) }, extractPages: saving.extractPages, write: writeOrganized }
const pageEdits = usePdfPageEdits(pdf, saving, outlineEdit, {
  fileName: () => props.fileName ?? null,
  filePath: () => props.filePath ?? null,
  url: () => props.url ?? null,
})

if (import.meta.env.VITE_KH_TEST_HOOKS === '1') (globalThis as { __khPdfPages?: unknown }).__khPdfPages = { pageEdits }

// The OCR bar's "add text layer": OCR of the document or a page range into invisible text.
const ocrTextLayer = usePdfOcrTextLayer(pdf, pageEdits, ocrSourceOf)
// The editing bar's crop and blur-overlay tools (drag a rectangle on a page).
const regionTools = usePdfRegionTools(pdf, editing, pageEdits)

// The title bar's section path (tab.tocPath) and its outline dropdowns, from this view's outline.
const OUTLINE_SEPARATOR = ' · '
const outlineEntries = computed<BridgeOutlineEntry[]>(() => {
  const pathById = new Map<number, string>()
  return outline.nodes.value.map((node) => {
    const parentPath = node.parentId == null ? '' : (pathById.get(node.parentId as number) ?? '')
    const fullPath = parentPath ? parentPath + OUTLINE_SEPARATOR + node.text : node.text
    pathById.set(node.id as number, fullPath)
    return { id: node.id as number, text: node.text, fullPath, parentPath }
  })
})
if (props.tabId) {
  const tabId = props.tabId
  // No outline: "page X of Y" (the page label when the document has them), as the old viewer.
  watch([outline.activeNodeId, outlineEntries, pdf.pageNumber, pdf.pageCount, pdf.pageLabels], ([id]) => {
    const tab = tabStore.tabs.find((t) => t.id === tabId)
    if (!tab || tab.route !== '/pdf-view') return
    const tocPath = outlineEntries.value.length
      ? outlineEntries.value.find((e) => e.id === id)?.fullPath
      : pdf.pageCount.value
        ? t('pdfReader.pageOfTitle', { page: pdf.pageLabel(pdf.pageNumber.value), count: pdf.pageCount.value })
        : undefined
    if (tab.tocPath !== tocPath) tabStore.updateTabWithoutHistory(tabId, { tocPath })
  })
  bookViewStore.registerPdfBridge(tabId, {
    get outlineEntries() { return outlineEntries.value },
    navigateToEntry: (entry) => {
      const node = outline.nodes.value.find((n) => n.id === entry.id)
      if (node) onOutlineSelect(node)
    },
    hasUnsavedChanges: () => saving.dirty.value || organizerDirty.value,
    discardDraft: () => draft.discardDraft(),
    revert: async () => {
      // (the organizer's pages are of the document given up)
      organizerOpen.value = false
      organizerDirty.value = false
      await draft.discardDraft()
      // (at once: what still waits or runs on the document given up may take long, or for ever)
      await saving.giveUp()
      if (!await openFromDisk()) throw new Error(`the file could not be opened again: ${pdf.loadError.value ?? 'no address'}`)
    },
    asksUser: () => !props.filePath || saving.readOnlyPrompt.isOpen.value || !!organizerWindow.value?.asksUser(),
    save: oneSaveAtATime(() => saving.dirty.value || organizerDirty.value, async () => {
      saving.finishEditing()
      // The organizer's page changes first (they build on the open document, marks included), then what is left.
      // Its file already holds the viewer's marks, notes and outline (staged into the build): nothing is left to save.
      if (organizerDirty.value) return (await organizerWindow.value?.save()) === true
      if (!saving.dirty.value) return true
      return saving.save()
    }),
  })
  onBeforeUnmount(() => bookViewStore.unregisterPdfBridge(tabId))
}

// Print: the file as it is on disk (no unsaved marks), printed by the app host from disk in its
// own PDF engine with the system print dialog - the page never holds the file's bytes. A document
// with no file on disk (downloaded) prints from its address. Unsaved edits: the print choice dialog
// (save, then print the saved file - or print the file as it is).
// Dev browser (no host): the file opens in a new browser tab, printed from the browser's viewer.
const printChoiceOpen = ref(false)
const canPrintFile = () => !!pdf.pdfDocument.value
// Captured during setup: the window this viewer is drawn in (a detached window opens its tab there).
const printHostWindow = useHostWindow()
/**
 * Printing through a hidden frame of the page itself: the file in a frame, printed by the frame's own window.print().
 * The browser's print preview opens in the window the frame lives in, so the frame is created in THIS viewer's window
 * (printHostWindow), never in the hidden page host's own document (its preview would be invisible).
 * A frame may only be printed from this page when its content is same-origin:
 * - dev: the file's address already is (the dev server forwards /khs-file/... to the service);
 * - desktop app: the opened file is served from another origin (http://kitvei-localfile-open), so its address goes
 *   through the app's service worker (webview-host/fileStreamWorker.ts, public/khs-file-sw.js), which streams it from
 *   the page's own origin in ranges, without holding the file;
 * - no same-origin address (the worker is missing): nothing is printed here and the caller falls back to the desktop
 *   host's print. The whole file is never copied into the page (no blob).
 * Measured: the browser's print waits for its PDF viewer by itself (a 172 MB, 1827-page scan printed correctly), and a
 * print started through DevTools at the frame's onload came out blank, so never replace window.print() by a snapshot
 * call. Returns false when nothing could be printed this way, true once print() was called.
 */
let printFrame: HTMLIFrameElement | null = null
/** Stops listening for the host's 'printPreviewClosed' of the current print frame. */
let printFrameWatch: (() => void) | null = null
function removePrintFrame() {
  printFrameWatch?.()
  printFrameWatch = null
  printFrame?.remove()
  printFrame = null
}
onBeforeUnmount(removePrintFrame)
async function printViaFrame(): Promise<boolean> {
  const doc = pdf.pdfDocument.value
  if (!doc) { showToast(t('pdfReader.printNoFile')); return true }
  const win = printHostWindow
  const address = props.url ?? null
  let src: string | null = null
  try {
    if (address != null && new URL(address, win.location.href).origin === win.location.origin) src = address
  } catch { /* not an address */ }
  if (!src) src = await streamedAddressOf(address)
  if (!src) return false
  removePrintFrame()
  const frame = win.document.createElement('iframe')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;visibility:hidden'
  frame.src = src
  printFrame = frame
  return new Promise<boolean>((resolve) => {
    frame.addEventListener('load', () => {
      // Cancelled (the toolbar's X) while the frame was loading: the frame is already gone.
      if (printFrame !== frame) return resolve(true)
      // An error text instead of the PDF (the worker answers 404 / 502 as text): printing it would give a blank sheet.
      let loaded = ''
      try { loaded = frame.contentDocument?.contentType ?? '' } catch { /* not reachable */ }
      if (loaded.startsWith('text/')) {
        hostDiagLog('print', `the frame loaded ${loaded}, not a PDF`)
        if (printFrame === frame) removePrintFrame()
        return resolve(false)
      }
      let printReturnedAfter = 0
      try {
        frame.contentWindow?.focus()
        const calledAt = performance.now()
        frame.contentWindow?.print()
        printReturnedAfter = performance.now() - calledAt
      } catch (e) {
        console.error('[PdfReader] frame print failed', e)
        hostDiagLog('print', `frame print failed: ${(e as Error)?.name}: ${(e as Error)?.message}`)
        if (printFrame === frame) removePrintFrame()
        return resolve(false)
      }
      // The frame holds the whole document (~1 GB on a big scan) and must live while the preview is up: removing it
      // closes the preview (measured, right after it opened and after its pages showed). The page itself gets no
      // signal when the preview closes (measured: print() returns at once, afterprint goes to the PDF viewer inside the
      // frame, focus coming back is unreliable); the desktop host sees the preview page close and says so
      // (PrintPreviewWatch.cs, 'printPreviewClosed', on every close, also while minimized). The frame goes then.
      // print() that returned only after a while waited for the preview (a browser without the host).
      if (printReturnedAfter > 300) {
        hostDiagLog('print', `print() returned after ${Math.round(printReturnedAfter)} ms (the preview is closed): frame removed`)
        if (printFrame === frame) removePrintFrame()
        return resolve(true)
      }
      // Previews of other windows may still be up: which one closed is not told, so this frame goes only when none is
      // left open (removing a frame closes its preview).
      const stopWatching = onWebviewEvent((msg: { event?: string; stillOpen?: number }) => {
        if (msg?.event !== 'printPreviewClosed' || (msg.stillOpen ?? 0) > 0) return
        stopWatching()
        hostDiagLog('print', 'preview closed: frame removed')
        if (printFrame === frame) removePrintFrame()
      })
      // A frame removed another way (the next print, the viewer closing) stops listening too.
      printFrameWatch = stopWatching
      resolve(true)
    }, { once: true })
    win.document.body.appendChild(frame)
  })
}
/**
 * True from the print click until the print dialog is up: the toolbar's print button is then a turning X
 * (ConversionActionButton, as the export to Word) that cancels the preparation.
 */
const printing = ref(false)
let printCancelled = false
function cancelPrint() {
  printCancelled = true
  printing.value = false
  removePrintFrame()
  void cancelPrintPdfFile()
}
async function printFile() {
  if (printing.value) return
  printCancelled = false
  printing.value = true
  try {
    await printFileNow()
  } finally {
    printing.value = false
  }
}
async function printFileNow() {
  const doc = pdf.pdfDocument.value
  const url = props.url ?? null
  if (!doc || (!props.filePath && !url)) return showToast(t('pdfReader.printNoFile'))
  // The page's own frame first when the file has a same-origin address (dev, or the desktop app's service worker).
  // A password-protected file goes to the desktop host, which asks for the password.
  if (!pdf.openedPassword() && (await printViaFrame())) return
  if (printCancelled) return
  // Preparing a big file can take a while: say so, and Esc ends it.
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') void cancelPrintPdfFile() }
  printHostWindow.addEventListener('keydown', onKey, true)
  showToast(t('pdfReader.printPreparing'), { duration: 0 })
  let result: Awaited<ReturnType<typeof printPdfFile>>
  try {
    result = await printPdfFile(props.filePath ? { filePath: props.filePath } : { url: url! }, doc.numPages, pdf.openedPassword())
  } finally {
    printHostWindow.removeEventListener('keydown', onKey, true)
    dismissToast()
  }
  if (printCancelled) return
  if (result === 'unsupported') {
    // No desktop host (the browser, dev) and the frame could not print it: nothing else to try.
    showToast(t('pdfReader.printFailed'))
  } else if (typeof result === 'object') {
    console.error('[PdfReader] print failed', result.error)
    showToast(t(result.code === 'password' ? 'pdfReader.printPasswordProtected' : result.code === 'wrongpassword' ? 'pdfReader.printWrongPassword' : 'pdfReader.printFailed'))
  }
}
async function printDocument() {
  const doc = pdf.pdfDocument.value
  if (!doc) return
  if (!canPrintFile()) return printFile()
  if (doc.annotationStorage.size > 0 || saving.dirty.value) printChoiceOpen.value = true
  else await printFile()
}
async function onPrintChoice(choice: 'saveAndPrint' | 'withoutChanges' | 'cancel') {
  printChoiceOpen.value = false
  if (choice === 'saveAndPrint') {
    if (await saving.save()) await printFile()
  } else if (choice === 'withoutChanges') void printFile()
}
const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
// Highlight mode in a detached window (usePdfSelectionActions).
const selectionActions = usePdfSelectionActions({
  container,
  eventBus: pdf.eventBus,
  highlightMode: () => editing.mode.value === AnnotationEditorType.HIGHLIGHT,
})
const contextMenu = usePdfReaderContextMenu(container, contextMenuRef, {
  isBlocked: () => ocr.isActive.value || editing.mode.value !== AnnotationEditorType.NONE,
  copyPageAsImage: () => void output.copyPageAsImage(),
  searchInLibrary: (q) => paneNavigation.openBookTarget({ route: '/search', title: t('bookView.copy.searchTabTitle', { query: q }), searchQuery: q }),
  searchInCatalog: (q) => useHostSearchStore().openCatalogSearch(q),
  noteAtSelection: notes.noteAtSelection,
  noteAtPoint: notes.noteAtPoint,
  highlightSelection: highlightFromMenu,
  addBookmark: () => addBookmark(),
  deleteHighlightsAt,
})
// Add a bookmark at the current place (toolbar button, Ctrl+Shift+D): the app's dropdown
// (ContextMenu) under the toolbar's bookmark button - its heading the page, a name box under it
// (BookmarkNameMenuRow): saved on Enter or with a name, dropped when closed empty / Esc. The side
// panel is left as it is.
const namingBookmark = ref<BookBookmark | null>(null)
const bookmarkMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const bookmarkMenuItems = computed<ContextMenuItem[]>(() => namingBookmark.value
  ? [
      {
        type: 'component',
        component: BookmarkNameMenuRow,
        props: { title: t('pdfReader.panel.newBookmarkTitle', { page: namingBookmark.value.label }), done: onBookmarkNamed },
      },
    ]
  : [])
function addBookmark() {
  const loc = pdf.pdfDocument.value ? readViewTop() : null
  if (!loc) return
  const label = t('pdfReader.panel.page', { n: pdf.pageLabel(loc.pageNumber) ?? loc.pageNumber })
  namingBookmark.value = {
    id: Date.now(),
    lineId: loc.pageNumber,
    lineIndex: loc.pageNumber - 1,
    pdfTop: loc.top,
    label,
    tocPath: label,
  }
  // Under the button; collapsed into "more" (no size), at the top of the pages.
  const button = root.value?.querySelector<HTMLElement>('[data-pdf-bookmark-button]')?.getBoundingClientRect()
  const area = container.value?.getBoundingClientRect()
  const at = button && button.width > 0 ? { x: button.left, y: button.bottom + 3 } : area ? { x: area.left + area.width / 2, y: area.top + 8 } : null
  if (at) void nextTick(() => bookmarkMenu.value?.showAtPosition(at.x, at.y))
}
function onBookmarkNamed(name: string | null, keep: boolean) {
  const bookmark = namingBookmark.value
  namingBookmark.value = null
  if (!bookmark || !keep) return
  const named = name ? { ...bookmark, label: name } : bookmark
  void updateBookBookmarks(bookmarksOwner.value, (stored) => [...stored, named])
    .catch((error) => console.error('Saving bookmarks failed', error))
}
usePdfReaderShortcuts(root, container, pdf, {
  undoRedo: (redo) => {
    // Deliberate page-host check: the global `document` here, not the host window's.
    const pdfJsHasKeys = editing.mode.value !== AnnotationEditorType.NONE && root.value?.ownerDocument === document
    if (pdfJsHasKeys) return false
    if (redo) editing.redo()
    else editing.undo()
    return true
  },
  inPresentation: () => presentation.active.value,
  openSearch: openSearchWithSelection,
  findAgain,
  closeSearch: () => (searchVisible.value ? (closeSearch(), true) : false),
  presentation: () => void presentation.start(),
  print: () => void printDocument(),
  save: () => void (saving.canSave.value ? saving.save() : props.filePath ? undefined : saving.saveAs()),
  saveAs: () => void saving.saveAs(),
  setHandTool: (on) => { if (handTool.enabled.value !== on) handTool.toggle() },
  selectedText: contextMenu.selectedText,
  copyIntoWord: () => contextMenu.copyIntoWord(),
  searchSelection: () => contextMenu.searchSelection(),
  toggleEdit: toggleEditBar,
  // Esc: the bar's own step back first (panel, then section); on the main tools it closes.
  closeEditBar: () =>
    editBar.value?.back() || (editBarVisible.value && editing.mode.value === AnnotationEditorType.NONE ? (toggleEditBar(), true) : false),
  editVisible: () => editBarVisible.value,
  editTool: (tool) => {
    if (tool === 'image') editing.addImage()
    else if (tool === 'note') onAddNoteButton()
    else editing.setMode({ highlight: AnnotationEditorType.HIGHLIGHT, text: AnnotationEditorType.FREETEXT, draw: AnnotationEditorType.INK, signature: AnnotationEditorType.SIGNATURE }[tool])
  },
  toggleOcr: () => ocr.toggle(),
  ocrActive: () => ocr.isBarOpen.value || ocr.isActive.value,
  cycleOcrScript: () => pdfOcrStore.setScript(cycle<OcrScript>(['hebrew', 'rashi', 'mixed', 'english'], pdfOcrStore.script)),
  toggleOcrForce: () => pdfOcrStore.toggleSkipExistingText(),
  searchVisible: () => searchVisible.value,
  // The toolbar dropdowns' order (PdfReaderToolbar).
  cycleFit: () => pdf.setPreset(cycle<ScalePreset>(['page-width', 'auto', 'page-actual', 'page-fit'], pdf.preset.value)),
  cycleScroll: () => pdf.setScrollMode(cycle([ScrollMode.VERTICAL, ScrollMode.PAGE, ScrollMode.HORIZONTAL, ScrollMode.WRAPPED], pdf.scrollMode.value)),
  cycleSpread: () => pdf.setSpreadMode(cycle([SpreadMode.NONE, SpreadMode.ODD, SpreadMode.EVEN], pdf.spreadMode.value)),
  toggleOrganizer: () => { if (pdf.pdfDocument.value) toggleOrganizer() },
  properties: () => { if (pdf.pdfDocument.value) showProperties.value = true },
  addBookmark,
  toggleSideMode,
  adjacentSection: goToAdjacentSection,
})
/** The option after `current` in `options` (the first when `current` is not among them). */
/** For the commentary panels around the PDF (PdfReaderPage): the outline rows and the one the current page is in. */
defineExpose({ outlineNodes: outline.nodes, activeOutlineNodeId: outline.activeNodeId })
/**
 * The text book's line of the page shown, when the PDF's outline runs parallel to the book's TOC there: the page's
 * bookmark with its neighbours (outline order) looked up in Core; else null.
 */
async function shownBookLine(bookId: number): Promise<number | null> {
  const nodes = outline.nodes.value
  const at = nodes.findIndex((node) => node.id === outline.activeNodeId.value)
  if (at < 0) return null
  return findTocLineByTitle(bookId, nodes[at - 1]?.text ?? null, nodes[at]!.text, nodes[at + 1]?.text ?? null)
}
function cycle<V>(options: V[], current: V | null): V {
  return options[(options.indexOf(current as V) + 1) % options.length] as V
}
/**
 * The book view's panel keys (Ctrl+K contents, Ctrl+Shift+K search results, Ctrl+J comments): open
 * the side panel on that mode, or close it when it already shows it. The mode counts as the reader's choice.
 */
function toggleSideMode(mode: PdfSideMode, closeAnyMode = false) {
  if (!pdf.pdfDocument.value) return
  // closeAnyMode (Ctrl+K): an open panel closes whatever it shows.
  if (tocVisible.value && (closeAnyMode || sideMode.value === mode)) {
    tocVisible.value = false
    return
  }
  sideMode.value = mode
  onSideModeChosen()
  tocVisible.value = true
}
</script>

<template>
  <div ref="root" class="pdf-reader reading-frame" :class="`toolbar-at-${toolbarPosition}`" data-local-history :inert="organizerWrites">
    <PdfReaderToolbar
      v-if="toolbarVisible"
      :commentary-panels="commentaryPanels ?? null"
      @toggle-commentary="emit('toggleCommentary', $event)"
      :shown-book-line="shownBookLine"
      :file-path="filePath ?? null"
      :page-number="pdf.pageNumber.value"
      :page-count="pdf.pageCount.value"
      :page-label="pdf.pageLabels.value ? pdf.pageLabel(pdf.pageNumber.value) : null"
      :scale="pdf.scale.value"
      :preset="pdf.preset.value"
      :search-visible="searchVisible"
      :hand-tool="handTool.enabled.value"
      :edit-visible="editBarVisible"
      :note-active="notes.noteMode.value"
      :ocr-active="ocr.isBarOpen.value || ocr.isActive.value"
      :scroll-mode="pdf.scrollMode.value"
      :horizontal-direction="pdf.horizontalDirection.value"
      :spread-mode="pdf.spreadMode.value"
      @go-to-page="pdf.goToPage"
      @jump-to-page="pdf.jumpToPage"
      @go-to-page-text="pdf.goToPageLabel"
      @zoom-in="pdf.zoomIn"
      @zoom-out="pdf.zoomOut"
      @set-zoom="pdf.setScale($event / 100)"
      @set-preset="pdf.setPreset"
      @rotate="pdf.rotate"
      @toggle-search="toggleSearch"
      @toggle-hand-tool="handTool.toggle"
      @set-scroll-mode="pdf.setScrollMode"
      @set-horizontal-direction="pdf.setHorizontalDirection"
      @set-spread-mode="pdf.setSpreadMode"
      @presentation="presentation.start"
      @properties="showProperties = true"
      @compress="compressThisFile"
      @compress-folder="compressFolder"
      @stamp-page-numbers="stampPageNumbersInDocument"
      :printing="printing"
      @print="printDocument"
      @cancel-print="cancelPrint"
      @add-bookmark="addBookmark"
      @toggle-edit="toggleEditBar"
      @add-note="onAddNoteButton"
      @toggle-ocr="ocr.toggle"
      :organizer-open="organizerOpen"
      @toggle-organizer="toggleOrganizer"
      :toc-visible="tocVisible"
      :has-outline="pdf.pdfDocument.value != null"
      @toggle-toc="toggleToc"
      :can-save="saving.canSave.value"
      :dirty="saving.dirty.value"
      @save="saving.save"
      @save-as="saving.saveAs"
    />
    <div class="pdf-reader-row reading-frame-body">
    <ReaderSideBar
      v-if="tocVisible"
      v-model:mode="sideMode"
      :modes="PDF_SIDE_MODES"
      :toggle-button-el="tocToggleButton"
      @update:mode="onSideModeChosen"
      @close="tocVisible = false"
    >
        <template v-if="sideMode === 'outline'">
          <PdfReaderToc v-if="hasOutline()" :keep-focus="tocKeepsFocus" :outline="outline.nodes.value" :active-node-id="outline.activeNodeId.value" :edit="outlineEdit" @select="onOutlineSelect" />
          <div v-else class="pdf-side-empty">{{ $t('pdfReader.panel.noOutline') }}</div>
        </template>
        <SideBarBookmarks
          v-else-if="sideMode === 'bookmarks'"
          :owner="bookmarksOwner"
          :empty-text="$t('pdfReader.panel.noBookmarks')"
          @select="onBookmarkSelect"
        />
        <PdfReaderComments
          v-else-if="sideMode === 'comments'"
          :comments="comments.comments.value"
          :loading="comments.loading.value"
          :label-of="pdf.pageLabel"
          @select="onCommentSelect"
        />
        <PdfReaderSearchResults
          v-else-if="sideMode === 'search'"
          :hits="searchResults.hits.value"
          :searching="searchResults.searching.value"
          :has-query="searchResults.hasQuery.value"
          :current-match="docSearch.matchCount.value ? docSearch.currentMatch.value + 1 : 0"
          :snippet-of="searchResults.snippetOf"
          :label-of="pdf.pageLabel"
          :query="query"
          @select="onSearchHitSelect"
          @query-change="onQueryChange"
          @next="(previous) => query.trim() && docSearch.step(previous ? 'backward' : 'forward')"
        />
        <PdfReaderThumbnails
          v-else-if="pdf.pdfDocument.value"
          :keep-focus="tocKeepsFocus"
          :document="pdf.pdfDocument.value"
          :page-number="pdf.pageNumber.value"
          :rotation="pdf.rotation.value"
          :label-of="pdf.pageLabel"
          :edits="pageEdits"
          @select="onThumbnailSelect"
        />
    </ReaderSideBar>
    <div ref="bodyEl" class="pdf-reader-body" tabindex="-1">
      <PdfEditToolbar v-if="editBarVisible" ref="editBar" :editing="editing" :regions="regionTools" />
      <PdfEditDialogs :managers="pdf.editManagers" :scroller="pdf.viewer.value?.container ?? null" />
      <PdfNotesOverlay :notes="notes" :area="root" />
      <ReadingSearchBar
        history-key="pdf-reader-search"
        :visible="searchVisible"
        :keep-focus="searchKeepsFocus"
        :toolbar-position="toolbarPosition"
        :match-count="query.trim() && !docSearch.isSearching.value && docSearch.matchCount.value === 0 ? 0 : docSearch.matchCount.value || -1"
        :current-match="docSearch.currentMatch.value"
        :status-message="findStatus?.text ?? null"
        :status-danger="findStatus?.danger ?? false"
        :commentary-visible="false"
        :open-commentary-slots="[]"
        mode="content"
        :query="query"
        @close="closeSearch"
        @query-change="onQueryChange"
        @next="docSearch.step('forward')"
        @prev="docSearch.step('backward')"
      />
      <!-- PDFViewer needs an absolutely positioned scroll container holding a .pdfViewer element. -->
      <div
        ref="container"
        class="pdf-reader-scroller"
        :class="{ 'hand-tool': handTool.enabled.value, grabbing: handTool.dragging.value, 'ocr-mode': ocr.isActive.value, 'ocr-drawing': ocr.isDrawing.value, 'ocr-text-only': pdfOcrStore.textOnly, 'ocr-text-font': pdfOcrStore.textOnly && !!pdfOcrStore.textFont }"
        :style="pdfOcrStore.textFont ? { '--ocr-text-font': pdfOcrStore.textFont } : undefined"
        tabindex="-1"
      >
        <div class="pdfViewer" />
      </div>
      <ContextMenu ref="bookmarkMenu" :items="bookmarkMenuItems" />
      <PdfReaderOcrBar :ocr="ocr" :text-layer="ocrTextLayer" />
      <PdfOcrTextLayerStatus :layer="ocrTextLayer" />
      <div v-if="pdf.loadFailure.value" class="pdf-reader-error" role="alert">
        <div class="pdf-reader-error-box">
          <p class="pdf-reader-error-text">{{ loadFailureText }}</p>
          <button type="button" class="pdf-reader-error-retry" @click="pdf.retryOpen()">{{ $t('pdfReader.load.retry') }}</button>
        </div>
      </div>
    </div>
    </div>
    <PdfOcrResultPopup
      v-if="ocr.result.value"
      :result="ocr.result.value"
      :script="pdfOcrStore.script"
      :is-processing="ocr.isProcessing.value"
      :processing-progress="ocr.processingProgress.value"
      @dismiss="ocr.dismissResult"
      @start-new="ocr.startNew"
      @rerun="ocr.rerunWithForce"
      @update:script="pdfOcrStore.setScript"
    />
    <ContextMenu ref="contextMenuRef" :items="contextMenu.items.value" pin-buttons />
    <SelectionToolbar
      :container="container"
      :menu="contextMenuRef"
      :is-blocked="() => ocr.isActive.value || editing.mode.value !== AnnotationEditorType.NONE"
      :prepare="contextMenu.prepareForSelection"
    />
    <PdfPasswordDialog
      v-if="pdf.passwordRequest.value"
      :incorrect="pdf.passwordRequest.value.incorrect"
      @submit="pdf.passwordRequest.value?.submit($event)"
      @cancel="pdf.passwordRequest.value?.cancel()"
    />
    <AlertDialog v-if="pdf.scriptAlerts.value.length" :message="pdf.scriptAlerts.value[0]!" @close="pdf.scriptAlerts.value = pdf.scriptAlerts.value.slice(1)" />
    <PdfReadOnlyDialog v-if="saving.readOnlyPrompt.isOpen.value" @choose="saving.readOnlyPrompt.answer" />
    <PdfPrintChoiceDialog v-if="printChoiceOpen" :can-save="saving.canSave.value" @choose="onPrintChoice" />
    <PdfPropertiesDialog
      v-if="showProperties && pdf.pdfDocument.value"
      :document="pdf.pdfDocument.value"
      :file-name="fileName ?? null"
      :file-path="filePath ?? null"
      @close="showProperties = false"
    />
    <PdfCompressDialog v-if="compressPaths" :paths="compressPaths" @close="onCompressClosed" />
    <ConfirmDialog
      v-if="draft.offer.value"
      :title="t('pdfReader.draft.title')"
      :desc="draftOfferDesc"
      :confirm-label="t('pdfReader.draft.discard')"
      :extra-label="t('pdfReader.draft.saveCopy')"
      :cancel-label="t('pdfReader.draft.later')"
      enter-action="extra"
      @confirm="draft.discardOffer()"
      @extra="draft.restoreOfferAsCopy()"
      @cancel="draft.postponeOffer()"
    />
    <PdfOrganizerWindow
      v-if="organizerOpen && pdf.pdfDocument.value"
      ref="organizerWindow"
      :document="pdf.pdfDocument.value"
      :page-ids="saving.pageIds.value"
      :file-name="fileName ?? null"
      :file-path="filePath ?? null"
      :work="organizerWork"
      @close="organizerOpen = false"
      @dirty="organizerDirty = $event"
    />
    <div v-if="isWaitShown" class="pdf-reader-wait" role="status"><LoadingAnimation :text="$t('pdfOrganizer.saving')" /></div>
  </div>
</template>

<style scoped>
/* The frame (reading-frame, readingToolbar.css) places the toolbar at its edge. */
.pdf-reader {
  position: relative;
  height: 100%;
}
.pdf-reader-row {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 0;
}
.pdf-reader-wait {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg-primary) 70%, transparent);
}
.pdf-side-empty {
  padding: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
.pdf-reader-body {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
}
.pdf-reader-scroller {
  position: absolute;
  inset: 0;
  overflow: auto;
  touch-action: pan-x pan-y;
  outline: none;
  background: var(--bg-secondary, #e8e8e8);
}
.pdf-reader-scroller.hand-tool {
  cursor: grab;
  user-select: none;
}
.pdf-reader-scroller.hand-tool :deep(.textLayer) {
  cursor: inherit;
}
.pdf-reader-scroller.grabbing {
  cursor: grabbing;
}
.pdf-reader-scroller.ocr-mode,
.pdf-reader-scroller.ocr-mode :deep(*) {
  cursor: crosshair;
  user-select: none;
}
/* "Text layer only" (set in the OCR window, stays on after it closes): the page images are hidden and the text layer, normally clear
   over them, is drawn in colour (in the chosen font, if one is set). */
.pdf-reader-scroller.ocr-text-only :deep(.canvasWrapper canvas) {
  visibility: hidden;
}
.pdf-reader-scroller.ocr-text-only :deep(.textLayer :is(span, br)) {
  color: #1f4fd8 !important;
}
.pdf-reader-scroller.ocr-text-font :deep(.textLayer span) {
  font-family: var(--ocr-text-font), sans-serif !important;
}
.pdf-reader-scroller.ocr-drawing,
.pdf-reader-scroller.ocr-drawing :deep(*) {
  cursor: default;
}
/* OCR selection box (added by usePdfReaderOcr inside the scroller), as the old viewer's. */
.pdf-reader-scroller :deep(.pdf-reader-ocr-rect) {
  position: absolute;
  border: 2px dashed #0078d4;
  background: rgba(0, 120, 212, 0.12);
  pointer-events: none;
  z-index: 9000;
  box-shadow: 0 0 0 1px rgba(0, 120, 212, 0.3), inset 0 0 0 1px rgba(0, 120, 212, 0.2);
  border-radius: 2px;
  transition: box-shadow 100ms ease;
  box-sizing: content-box;
}
.pdf-reader-scroller :deep(.pdf-reader-ocr-rect.active) {
  box-shadow: 0 0 8px rgba(0, 120, 212, 0.4), inset 0 0 0 1px rgba(0, 120, 212, 0.3);
}
.pdf-reader-error {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  background: var(--bg-secondary, #e8e8e8);
}
.pdf-reader-error-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  max-width: 420px;
  padding: 16px;
  text-align: center;
}
.pdf-reader-error-text {
  margin: 0;
  font-size: 13px;
  color: var(--text-primary);
}
.pdf-reader-error-retry {
  height: 30px;
  padding: 0 14px;
  font-size: 12px;
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
  border-radius: 4px;
}
.pdf-reader-error-retry:hover {
  background: var(--control-bg-hover);
}
</style>
