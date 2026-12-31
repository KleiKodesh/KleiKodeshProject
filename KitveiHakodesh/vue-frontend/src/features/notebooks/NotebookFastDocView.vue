<script setup lang="ts">
/**
 * A notebook in FastDocViewPage: the real page (notes, fields, tables, pictures, headings, outline, search, Pages
 * view...) in editing mode (fastDocViewEditing), typed on its windowed scroller (useFastDocViewEditor). The notebook's
 * document (useNotebookDocument) owns the file's shared copy: it opens it (the journal replayed by "start"), makes every
 * edit, saves it, asks when Word changed it, brings a lost copy back, and is let go when this closes; the page attaches
 * to the same copy once the notebook opened it and follows its saves and changes.
 *
 * A notebook not made yet shows an empty page (the Pages view's, which the editor opens in) to type in: the first key makes the file (the edits typed meanwhile go
 * in order), then the page shows it with the caret where the typing ended. The editor's ribbon shows over it at once
 * (useNotebookDraftRibbon): a press makes the notebook as the first key does and runs on the editor once it is up.
 */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useBookViewStore } from '@/stores/bookViewStore'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import FastDocViewPage from '@/features/fast-doc-view/FastDocViewPage.vue'
import FastDocViewRibbon from '@/features/fast-doc-view/ribbon/FastDocViewRibbon.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { rememberEditing } from '@/features/fast-doc-view/fastDocViewFileEditing'
import { failureText, isRefusal } from '@/features/fast-doc-view/fastDocViewRefusals'
import { provideFileSaving } from '@/features/fast-doc-view/fastDocViewFileSaving'
import { pickDocxSavePath, revealFileInFolder } from '@/webview-host/bridge'
import { useTabStore } from '@/stores/tabStore'
import { provideNotebookDelete, provideRibbonTab } from '@/features/fast-doc-view/ribbon/fastDocViewRibbon'
import type { FastDocViewRibbonContext } from '@/features/fast-doc-view/ribbon/fastDocViewRibbon'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { paperSurface } from '@/components/pagedView/paperSurface'
import { useSettingsStore } from '@/stores/settingsStore'
import { openingLook } from '@/features/fast-doc-view/fastDocViewDefaultView'
import type { PagedFit } from '@fast-doc-view-paged'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { useNotebookDraftRibbon, type NotebookDraftLooks, type NotebookRibbonCommand } from './useNotebookDraftRibbon'
import type { FastDocViewEditingSession, FastDocViewEditorHooks } from '@/features/fast-doc-view/fastDocViewEditing'
import { NotebookNotDeleted, saveHeldFiles, useNotebookDocument, type NotebookLocation } from './useNotebookDocument'
import { fastDocViewKeptVersions, type FastDocViewRunFormat } from '@/webview-host/notebooksApi'
import { useNotebookNotices } from './useNotebookNotices'

const props = defineProps<{ location: NotebookLocation; /** The tab of a file of the user's own: Save As moves it to the new file. */ tabId?: string }>()
const emit = defineEmits<{ /** The notebook was deleted (here or in another window): nothing left to show. */ deleted: []; /** The user's own file cannot be edited. */ openFailed: [] }>()

const hostWindow = useHostWindow()
// windowed: the page reads the blocks it shows from the shared copy; the notebook never reads them all
const notebook = useNotebookDocument()
/** A file of the user's own opened with edits an earlier session did not save (a crash): restored or dropped, as the PDF page asks. */
const askingRecovered = ref(false)
/** Edits an earlier session did not save, kept as this separate file: the file itself was changed in another program since. */
const rescuedPath = ref<string | null>(null)
function rescuedTold() {
  rescuedPath.value = null
  notebook.rescuedTold()
}
function openRescued() {
  const localFilePath = rescuedPath.value!
  rescuedTold()
  const localFileName = localFilePath.replace(/^.*[\\/]/, '')
  useTabStore().openTab({ route: '/fast-doc-view', title: localFileName.replace(/\.docx$/i, ''), localFileName, localFilePath })
}
const { reportSaveFailed, messageOf } = useNotebookNotices(notebook, () => !!props.location.filePath, () => { askingRecovered.value = true }, (path) => { rescuedPath.value = path })
function keepRecovered() {
  askingRecovered.value = false
  notebook.keepRecovered()
}
function dropRecovered() {
  askingRecovered.value = false
  notebook.revertToFile().catch(reportSaveFailed)
}

/** The page's session, once the notebook's file is open (null: not opened yet, or no file until the first edit). */
const session = shallowRef<FastDocViewEditingSession | null>(null)

// ---- A notebook not made yet: typed as plain lines at their end, each input one edit in order; the first makes the file ----

const draft = ref<string[]>([''])
/** The draft's lines as drawn: runs of one look each (B/I/U pressed on the ribbon or by their keys, as Word's caret formatting). */
interface DraftRun { text: string; looks: NotebookDraftLooks }
const draftRuns = ref<DraftRun[][]>([[]])
const draftLooks = ref<NotebookDraftLooks>({ bold: false, italic: false, underline: false })
/** Formatted text was typed: every later text says its look outright (plain text typed after bold would take the bold run's). */
let draftFormatted = false
/** Bumped after an IME composed in the draft: its lines are drawn anew (the IME changed the DOM Vue draws). */
const draftKey = ref(0)
const draftElement = ref<HTMLElement | null>(null)
/**
 * The draft's page as the Pages view will draw it, so nothing moves at the hand-over: the template's A4 (NotebookTemplate.cs),
 * at the zoom and on the paper this tab has (FastDocViewPage restores the same), a fit counted as the Pages view counts it
 * (pagedView.ts fitZoom: the page and a 16 px gap at each side).
 */
const DRAFT_PAGE_WIDTH = 11906 / 15, DRAFT_PAGE_HEIGHT = 16838 / 15, DRAFT_PAGE_GAP = 16, DRAFT_PAGE_MARGIN = 96, TEXT_FIT_PADDING = 12
const draftFit = ref<PagedFit | null>('auto')
const draftOwnZoom = ref(1)
const draftPaper = ref<string>()
const draftTabStore = useTabStore()
draftTabStore.getTabViewState(usePaneNavigation().activeTabId).then((saved) => {
  const chosen = useSettingsStore().fastDocViewDefaultLook
  const look = openingLook(chosen && saved?.fastDocViewFile ? null : saved, chosen)     // a new notebook is another file: the default, once one is set
  draftFit.value = look.pagesFit
  draftOwnZoom.value = look.zoom / 100
  draftPaper.value = saved?.fastDocViewPagesPaper
}).catch((error) => console.error('[notebooks] reading the tab\'s zoom failed', error))
const draftPages = ref<HTMLElement | null>(null)
const { width: draftRoom, height: draftRoomHeight } = useHostElementSize(draftPages)
const draftZoom = computed(() => {
  if (draftFit.value === null) return draftOwnZoom.value
  if (draftRoom.value <= 0) return 1
  const width = draftRoom.value / (DRAFT_PAGE_WIDTH + 2 * DRAFT_PAGE_GAP)
  const zoom = draftFit.value === 'width' ? width
    : draftFit.value === 'page' ? Math.min(width, draftRoomHeight.value / (DRAFT_PAGE_HEIGHT + 2 * DRAFT_PAGE_GAP))
      : draftFit.value === 'text' ? draftRoom.value / (DRAFT_PAGE_WIDTH - 2 * DRAFT_PAGE_MARGIN + 2 * TEXT_FIT_PADDING)
        : Math.min(width, 1)
  return Math.min(5, Math.max(0.1, zoom))
})
const draftPaperLook = computed(() => paperSurface(draftPaper.value))
/** The page coming up failed: its message shows, the draft over it does not. */
const isDraftHidden = ref(false)
/** Where the draft stands under the ribbon: kept there, over the page coming up, until the editor takes over. */
const draftTop = ref(0)
const settings = useSettingsStore()
/** A press beside the page or under it: the caret at the draft's end, as a press on the page. */
function focusDraft() {
  draftElement.value?.focus({ preventScroll: true })
  caretToDraftEnd()
}
const rootElement = ref<HTMLElement | null>(null)
let draftEdits: Promise<unknown> = Promise.resolve()
let pendingDraftEdits = 0
/** The page is being shown with the notebook just made: keys typed until its editor takes them are kept, then replayed. */
/**
 * The hand-over runs (reactive: the draft stays shown over the page coming up, and keeps the focus until the editor takes it - every
 * input reaches it as beforeinput, keyboards without keydown too (an IME, an on-screen keyboard, dictation)).
 */
const handingOver = ref(false)
const typedMeanwhile: { type: string; data: string | null }[] = []
const LOW_SURROGATE = /[\uDC00-\uDFFF]/
const HIGH_SURROGATE_START = /^[\uD800-\uDBFF]/
let stopHandOverKeys: (() => void) | null = null
let draftComposing = false

// ---- The ribbon over the draft: its presses make the notebook, then run on the editor's ribbon once it is up ----

const draftRibbon = useNotebookDraftRibbon(pressRibbon, draftLooks)
const pressedMeanwhile: NotebookRibbonCommand[] = []
/** The page's ribbon actions (set by the page) and whether its editor took the notebook over: presses run then. */
let pageRibbon: FastDocViewRibbonContext | null = null
let handedOver = false

function pressRibbon(command: NotebookRibbonCommand) {
  if (pageRibbon && handedOver) {
    runPressed([command])
    return
  }
  pressedMeanwhile.push(command)
  if (session.value || pendingDraftEdits > 0) return          // being made / handed over: run when the editor is up
  // nothing typed yet: the notebook made as the first key makes it ("start": the file made and opened, no edit and no
  // undo step), then handed over the same way
  if (!notebook.summary.value || !notebook.filePath()) sendDraftEdit({ action: 'start' })
  else showMadeNotebook()
}
function runPressed(commands: NotebookRibbonCommand[]) {
  if (!pageRibbon) {
    if (commands.length) console.warn(`[notebooks] ${commands.length} ribbon press(es) dropped: the page has no ribbon actions`)
    return
  }
  for (const command of commands) {
    try { command(pageRibbon) } catch (error) { console.error('[notebooks] a ribbon press made before the editor was up failed', error) }
  }
}

/** The page's editor, once it is up: its typing not sent goes to the notebook before it closes or saves on leaving. */
let editorHooks: FastDocViewEditorHooks | null = null

function sessionFor(filePath: string, startCaret?: { block: number; offset: number }, startFormat?: FastDocViewRunFormat): FastDocViewEditingSession {
  return {
    filePath,
    startCaret,
    startFormat,
    edit: notebook.edit,      // (itself: an argument left out here would be an edit made without it - a cut deleted that no clipboard holds)
    opens: () => notebook.opens(),
    drawLocally: (first, removed, added, texts) => notebook.drawLocally(first, removed, added, texts),
    paragraphText: (block, keepsCodes) => notebook.paragraphText(block, keepsCodes),
    knownText: (block) => notebook.knownText(block),
    save: (ready) => notebook.save(ready).catch(reportSaveFailed),
    isSaved: () => notebook.isSaved(),
    noteTyped: (composing) => notebook.noteTyped(composing),
    inputsWait: (areWaiting) => notebook.inputsWait(areWaiting),
    isLocked: () => savingAs.value,
    reloadAll: () => notebook.reloadAll(),
    recoverCopy: (documentId) => notebook.recover(documentId),
    selectionText: (block, offset, endBlock, endOffset, sides) => notebook.selectionText(block, offset, endBlock, endOffset, sides),
    selectionHtml: (block, offset, endBlock, endOffset, sides) => notebook.selectionHtml(block, offset, endBlock, endOffset, sides),
    noteText: (block, ordinal) => notebook.noteText(block, ordinal),
    noteProperties: () => notebook.noteProperties(),
    headerFooterState: (block) => notebook.headerFooterState(block),
    headerFooterText: (story) => notebook.headerFooterText(story),
    paragraphLooks: (block, offset, noteOrdinal, partName) => notebook.paragraphLooks(block, offset, noteOrdinal, partName),
    quickStyles: () => notebook.quickStyles(),
    editHistory: () => notebook.editHistory(),
    settled: () => notebook.settled(),
    find: (options, fromBlock, maxBlocks) => notebook.find(options, fromBlock, maxBlocks),
    findPlaces: (options, blocks) => notebook.findPlaces(options, blocks),
    findPlain: (find, ...range) => notebook.findPlain(find, ...range),
    cellPlaces: (block, cells, isCell) => notebook.cellPlaces(block, cells, isCell),
    findTexts: (fromBlock, maxBlocks, containing) => notebook.findTexts(fromBlock, maxBlocks, containing),
    attachEditor: (editor) => {
      editorHooks = editor
      notebook.attachDrawer(editor)
    },
    takeTypedMeanwhile: () => {
      endHandOver()
      const typed = typedMeanwhile.splice(0)
      console.debug(`[notebooks] the editor took ${typed.length} key(s) typed while the notebook was made`)
      return typed
    },
    ribbonReady: (ribbon) => { pageRibbon = ribbon },
    openFailed: () => { isDraftHidden.value = true },
    handedOver: (caretPlaced) => {
      handedOver = true
      const pressed = pressedMeanwhile.splice(0)
      // no caret to act at: the presses are dropped (never run at an unknown place)
      if (caretPlaced) runPressed(pressed)
      else if (pressed.length) console.warn(`[notebooks] ${pressed.length} ribbon press(es) dropped: the editor placed no caret`)
    },
  }
}

/** The editor's typing not sent (an IME too) to the notebook now: before a close, a save on leaving, another notebook. */
// Every flush still running (kept when the editor goes): a close or save queues after all of them.
let pendingFlush: Promise<void> = Promise.resolve()
function flushEditor(): Promise<void> {
  const flushed = editorHooks?.flush() ?? Promise.resolve()
  pendingFlush = Promise.all([pendingFlush.catch(() => undefined), flushed]).then(() => undefined)
  return pendingFlush
}

watch(() => [props.location.folder, props.location.title, props.location.categoryPath.join('/'), props.location.filePath], async () => {
  const flushed = flushEditor()
  editorHooks = null
  session.value = null
  draft.value = ['']
  draftRuns.value = [[]]
  draftLooks.value = { bold: false, italic: false, underline: false }
  draftFormatted = false
  endHandOver()
  typedMeanwhile.length = 0
  pressedMeanwhile.length = 0
  pageRibbon = null
  handedOver = false
  const where = props.location
  // the last notebook's keys queued before it is let go (a select-all cut reads its range first)
  await flushed.catch((error) => console.error('[notebooks] the last notebook\'s typing was not saved', error))
  if (where !== props.location) return
  try {
    await notebook.load(where)
  } catch (error) {
    console.error('[notebooks] open failed', error)
    showToast(t(where.filePath ? 'notebooks.openFileFailed' : 'notebooks.openFailed', { message: messageOf(error) }), { variant: 'error' })
    if (where.filePath && where === props.location) emit('openFailed')     // shown for reading
    return
  }
  if (where !== props.location) return
  const path = notebook.filePath()
  if (path && notebook.summary.value) session.value = sessionFor(path)
}, { immediate: true })

/** The caret stays at the draft's end (typing there is all a notebook not made yet takes). */
function caretToDraftEnd() {
  const element = draftElement.value
  const selection = hostWindow.getSelection()
  if (!element || !selection || hostWindow.document.activeElement !== element) return
  const range = selection.rangeCount ? selection.getRangeAt(0) : null
  const last = element.lastElementChild ?? element
  // the end of the last line's last run (the end of an earlier run of that line is not the draft's end)
  const endNode = last.lastChild?.lastChild ?? last.lastChild ?? last
  if (range?.collapsed && (range.endContainer === endNode || range.endContainer === endNode.parentNode) && range.endOffset === (range.endContainer === endNode ? (endNode.textContent ?? '').length : range.endContainer.childNodes.length)) return
  selection.selectAllChildren(last)
  selection.collapseToEnd()
}
useEventListener(hostWindow.document, 'selectionchange', caretToDraftEnd)

/** `text` typed at the draft's end: its lines become paragraphs (a paste, an IME's text, a key). */
function typeIntoDraft(text: string) {
  text.split(/\r\n?|\n/).forEach((line, index) => {
    if (index > 0) {
      const last = draft.value.length - 1
      sendDraftEdit({ action: 'split', block: last, offset: draft.value[last]!.length })
      draft.value.push('')
      draftRuns.value.push([])
    }
    if (!line) return
    const last = draft.value.length - 1
    const offset = draft.value[last]!.length
    const looks = { ...draftLooks.value }
    if (looks.bold || looks.italic || looks.underline) draftFormatted = true
    // formatted: written with its look in the same edit (one undo step, as a plain key), never formatted afterwards
    if (draftFormatted) sendDraftEdit({ action: 'text', block: last, offset, length: 0, text: line, ...looks })
    else sendDraftEdit({ action: 'text', block: last, offset, length: 0, text: line })
    draft.value[last] += line
    const runs = draftRuns.value[last]!
    const end = runs.at(-1)
    if (end && end.looks.bold === looks.bold && end.looks.italic === looks.italic && end.looks.underline === looks.underline) end.text += line
    else runs.push({ text: line, looks })
  })
}
/** The draft's last `size` characters gone from its drawn runs. */
function trimDraftRuns(line: number, size: number) {
  const runs = draftRuns.value[line]!
  while (size > 0 && runs.length) {
    const end = runs.at(-1)!
    const cut = Math.min(size, end.text.length)
    end.text = end.text.slice(0, end.text.length - cut)
    size -= cut
    if (!end.text) runs.pop()
  }
}

function onDraftInput(event: InputEvent) {
  if (event.isComposing || event.inputType === 'insertCompositionText') return     // the IME finishes first (compositionend)
  event.preventDefault()
  // the notebook is being handed to its editor: the input is kept for the editor to replay (never typed into a draft gone)
  if (handingOver.value) {
    const data = event.data ?? event.dataTransfer?.getData('text/plain') ?? null
    typedMeanwhile.push({ type: event.inputType, data })
    return
  }
  const lines = draft.value
  const last = lines.length - 1
  const type = event.inputType
  if (type === 'insertText' || type === 'insertFromPaste' || type === 'insertFromDrop' || type === 'insertReplacementText')
    typeIntoDraft(event.data ?? event.dataTransfer?.getData('text/plain') ?? '')
  else if (type === 'insertParagraph' || type === 'insertLineBreak') typeIntoDraft('\n')
  else if (type === 'deleteContentBackward' && lines[last]!.length === 0 && last > 0) {
    sendDraftEdit({ action: 'join', block: last - 1 })
    lines.pop()
    draftRuns.value.pop()
  } else if (type === 'deleteContentBackward' && lines[last]!.length > 0) {
    const size = LOW_SURROGATE.test(lines[last]!.at(-1)!) ? 2 : 1
    sendDraftEdit({ action: 'text', block: last, offset: lines[last]!.length - size, length: size, text: '' })
    lines[last] = lines[last]!.slice(0, -size)
    trimDraftRuns(last, size)
  }
  nextTick(caretToDraftEnd).catch((error) => console.error('[Notebooks] placing the draft caret failed', error))
}
const shortcuts = useShortcutsStore()
const DRAFT_FORMAT_KEYS = ['doc.format.bold', 'doc.format.italic', 'doc.format.underline'] as const
/** Ctrl+B / I / U in the draft: the typing look, as the ribbon's buttons (the keys the editor takes for them). */
function onDraftFormatKey(event: KeyboardEvent) {
  const id = shortcuts.which(event, DRAFT_FORMAT_KEYS)
  if (!id) return
  event.preventDefault()
  event.stopPropagation()
  draftRibbon.formatting.toggle(id === 'doc.format.bold' ? 'bold' : id === 'doc.format.italic' ? 'italic' : 'underline')
}
function onDraftCompositionStart() {
  draftComposing = true
}
function onDraftCompositionEnd(event: CompositionEvent) {
  draftComposing = false
  draftKey.value++          // the lines drawn anew: the IME's own DOM goes
  if (handingOver.value) {
    if (event.data) typedMeanwhile.push({ type: 'insertText', data: event.data })
    return
  }
  typeIntoDraft(event.data)
  nextTick(() => {
    draftElement.value?.focus()
    caretToDraftEnd()
  }).catch((error) => console.error('[Notebooks] placing the draft caret after an IME failed', error))
}

function sendDraftEdit(action: Parameters<typeof notebook.edit>[0]) {
  pendingDraftEdits++
  draftEdits = draftEdits.then(() => notebook.edit(action)).catch((error) => {
    console[isRefusal(error) ? 'warn' : 'error']('[notebooks] typing in a new notebook failed', error)
    showToast(failureText(error, t), { variant: 'error', duration: 6000 })
    // the notebook was not made: the ribbon presses waiting for it go (never run long after, on a later key)
    if (!notebook.summary.value) pressedMeanwhile.length = 0
  }).finally(() => {
    // every input is in the file (and no IME composing): the page shows it, the caret where the typing ended
    if (--pendingDraftEdits > 0 || draftComposing || session.value) return
    showMadeNotebook()
  })
}
/** The notebook just made shown in the page, the caret where the draft's typing ended (the keys typed meanwhile kept). */
function showMadeNotebook() {
  const path = notebook.filePath()
  if (!path || !notebook.summary.value || session.value) return
  beginHandOver()
  // the draft's looks go on in the editor as its caret format, said outright once any look was used (the run before the
  // caret, or a new paragraph's mark, may look otherwise)
  const looks = draftLooks.value
  const pressed = draftFormatted || looks.bold || looks.italic || looks.underline
  session.value = sessionFor(path, { block: draft.value.length - 1, offset: draft.value.at(-1)!.length }, pressed ? { ...looks } : undefined)
}

// Keys typed while the page comes up (the draft is gone, the editor not focused yet): kept for the editor to replay.
// Listened until the editor takes them (its caret placed), however long the page takes to come up - never cut off by a
// timer, which dropped the keys typed after it (VS Code never drops a key: input goes to the model whenever it comes) -
// and only for keys aimed at the notebook.
function beginHandOver() {
  isDraftHidden.value = false
  draftTop.value = draftPages.value?.offsetTop ?? 0
  handingOver.value = true
  stopHandOverKeys?.()
  const stopListening = useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (!handingOver.value || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
    const target = event.target as Node | null
    if (target !== hostWindow.document.body && !(target && rootElement.value?.contains(target))) {
      console.warn('[notebooks] a key typed while the notebook was handed over went elsewhere', { key: event.key, target: (target as Element | null)?.outerHTML?.slice(0, 120) ?? String(target) })
      return
    }
    const input = event.key === 'Enter' ? { type: 'insertParagraph', data: null }
      : event.key === 'Backspace' ? { type: 'deleteContentBackward', data: null }
        : event.key.length === 1 || HIGH_SURROGATE_START.test(event.key) ? { type: 'insertText', data: event.key } : null
    if (!input) return
    event.preventDefault()
    typedMeanwhile.push(input)
  }, { capture: true })
  stopHandOverKeys = stopListening
}
function endHandOver() {
  handingOver.value = false
  stopHandOverKeys?.()
  stopHandOverKeys = null
}

provideRibbonTab()

/**
 * What a save asked for by the user waits for: the typing sent, and this window's replaces, one not sent yet too. Held up for a second by a replace, this one's or another
 * window's of the same file, it says so (VS Code tells of a slow save after 3 s, textFileEditorModel.ts doSave; that a replace holds it up cannot happen there).
 */
const ownTabId = usePaneNavigation().activeTabId
// the tab was left and is shown again while its replace runs: nothing is drawn before that is over, so the question comes here too
useBookViewStore().afterReplaces([ownTabId], () => {})
function saveInTurn<T>(save: (ready: Promise<unknown>) => Promise<T>): Promise<T> {
  const store = useBookViewStore(), own = store.runningReplacesOf([ownTabId])
  if (own.length === 0 && !notebook.isReplacing()) return save(flushEditor())
  const told = setTimeout(() => {
    if (store.runningReplacesOf([ownTabId]).length > 0) showToast(t('fastDocView.findReplace.saveWaits'), { duration: 6000 })
    else if (notebook.isReplacing()) showToast(t('fastDocView.findReplace.saveWaitsElsewhere'), { duration: 6000 })
  }, 1000)
  return save(Promise.all(own.map((one) => one.over)).then(flushEditor)).finally(() => clearTimeout(told))
}

// ---- A file of the user's own: File > Save / Save As, the AutoSave switch ----
if (props.location.filePath) provideFileSaving({
  unsaved: notebook.hasUnsavedEdits,
  save: () => {
    saveInTurn(notebook.saveHeld)
      .then((saved) => { if (saved) showToast(t('fastDocView.saveFile.saved')) })
      .catch(reportSaveFailed)
  },
  saveAs: () => { saveFileAs().catch(reportSaveFailed) },
  autoSave: computed(() => settings.fastDocViewAutoSave),
  setAutoSave: (on) => {
    settings.fastDocViewAutoSave = on
    if (!on) return
    showToast(t('fastDocView.saveFile.autoSaveOn'), { duration: 5000 })
    saveHeldFiles()
  },
})
/** The new file is being written: no input until the tab shows it (typed meanwhile, it would be in neither file). */
const savingAs = ref(false)
async function saveFileAs() {
  const from = props.location.filePath!
  const target = await pickDocxSavePath(from)
  if (!target) return
  if (target.toLowerCase() === from.toLowerCase()) {
    if (await saveInTurn(notebook.saveHeld)) showToast(t('fastDocView.saveFile.saved'))
    return
  }
  await saveInTurn((ready) => ready)      // before the page takes no input: Escape may be needed to stop a replace
  savingAs.value = true
  try {
    await nextTick()
    await flushEditor()
    await notebook.saveAs(target)
  } catch (error) {
    savingAs.value = false
    throw error
  }
  showToast(t('fastDocView.saveFile.saved'))
  rememberEditing(target, true)
  const localFileName = target.replace(/^.*[\\/]/, '')
  const tabStore = useTabStore()
  const tab = tabStore.tabs.find((one) => one.id === props.tabId)
  // the tab goes on in the new file (this page is made again for it), unless it went elsewhere meanwhile
  if (tab?.route === '/fast-doc-view' && tab.localFilePath === from) tabStore.updateTabWithoutHistory(tab.id, { localFilePath: target, editingFile: target, localFileName, title: localFileName.replace(/\.docx$/i, '') })
}

// ---- Delete Notebook (the ribbon's More tab): asked first, the Recycle Bin or for good ----
const askingDelete = ref(false)
let putCaretBack: (() => void) | undefined
/** Answered with a key that may still be held: its repeats are not typed in the text. */
let answerKeyHeld = false
if (!props.location.filePath) provideNotebookDelete({        // a file of the user's own is no notebook: not deleted from here
  available: computed(() => !!session.value),
  ask: (caret) => { putCaretBack = caret; askingDelete.value = true },
})
// the caret stays in the text behind the dialog: nothing is typed there while it asks
useEventListener(hostWindow, 'beforeinput', (event: InputEvent) => {
  if (!askingDelete.value) return
  event.preventDefault()
  event.stopImmediatePropagation()
}, { capture: true })
useEventListener(hostWindow, 'keyup', () => { answerKeyHeld = false }, { capture: true })
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  if (!event.repeat) { answerKeyHeld = false; return }
  if (!answerKeyHeld) return
  event.preventDefault()
  event.stopImmediatePropagation()
}, { capture: true })
async function endDeleteQuestion() {
  askingDelete.value = false
  answerKeyHeld = true
  await nextTick() // the dialog gives the focus back first
  putCaretBack?.()
  putCaretBack = undefined
}
notebook.onDeleted(() => emit('deleted'))
async function deleteNotebook(permanent: boolean) {
  await endDeleteQuestion()
  try {
    await flushEditor()
    const path = notebook.filePath()
    const kept = await notebook.remove(permanent)
    const onEnd = (isTold: boolean) => {
      if (isTold) fastDocViewKeptVersions(path!, kept).catch((error) => console.error('[notebooks] the kept versions will be told again', error))
    }
    if (kept.length) showToast(t('notebooks.delete.keptVersions', { count: kept.length }), { duration: 10000, stays: true, onEnd, onClick: () => { void revealFileInFolder(kept[0]!) } })
  } catch (error) {
    const reason = messageOf(error)
    if (error instanceof NotebookNotDeleted && reason === 'cancelled') return
    console.error('[notebooks] deleting the notebook failed', error)
    const known = error instanceof NotebookNotDeleted && (reason === 'busy' || reason === 'noRecycleBin')
    showToast(known ? t(`notebooks.delete.${reason}`) : t('notebooks.delete.failed', { message: reason }), { variant: 'error', duration: 6000 })
  }
}

// Leaving the notebook / the app closing: the editor's typing first, then saved (the journal keeps the edits when this cannot finish).
onBeforeUnmount(() => {
  endHandOver()
  // Vue does not wait for an unmount: the close runs on its own, queued after every edit the flush made
  flushEditor().then(() => notebook.close()).catch(reportSaveFailed)
})
/** Typing counts as unsaved from the key itself: a close right after it asks too. */
function noteTyped(event: Event) {
  if (!(event.target as HTMLElement | null)?.closest?.('[contenteditable="true"]')) return      // the search bar, a switch
  notebook.noteTyped(event.type === 'input' && !!(event as InputEvent).isComposing)
}
useEventListener(hostWindow, 'pagehide', () => {
  flushEditor().then(() => notebook.leave()).catch(reportSaveFailed)
})

const paneNavigation = usePaneNavigation()
useEventListener(hostWindow, 'keydown', saveNow)
function saveNow(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.code !== 'KeyS' || event.defaultPrevented || savingAs.value) return
  // nothing has the focus (just opened, a dialog answered): the pane that takes the page keys saves, never behind an open dialog
  const { document } = hostWindow
  const inside = !!rootElement.value?.contains(event.target as Node | null)
  if (!inside && (event.target !== document.body || paneNavigation.takesKeys === false || document.querySelector('[aria-modal="true"]'))) return
  event.preventDefault()
  saveInTurn(notebook.save).catch(reportSaveFailed)
}
</script>

<template>
  <div class="notebook-fast-doc-view" ref="rootElement" :inert="savingAs" @input="noteTyped" @compositionend="noteTyped">
    <ConfirmDialog
      v-if="askingDelete" :title="$t('notebooks.delete.title', { title: props.location.title })" :desc="$t('notebooks.delete.text')"
      :extra-label="$t('notebooks.delete.recycle')" :confirm-label="$t('notebooks.delete.permanent')" enter-action="extra" take-focus
      @extra="deleteNotebook(false)" @confirm="deleteNotebook(true)" @cancel="endDeleteQuestion"
    />
    <!-- Enter, Escape and a click beside it keep the edits: only Delete drops them -->
    <ConfirmDialog
      v-if="askingRecovered" :title="$t('fastDocView.saveFile.recoveredTitle')" :desc="$t('fastDocView.saveFile.recoveredText', { name: props.location.title })"
      :extra-label="$t('fastDocView.saveFile.recoveredRestore')" :confirm-label="$t('fastDocView.saveFile.recoveredDiscard')" enter-action="extra" take-focus
      @extra="keepRecovered" @confirm="dropRecovered" @cancel="keepRecovered"
    />
    <ConfirmDialog
      v-if="rescuedPath" :title="$t('notebooks.rescued.title')" :desc="$t('notebooks.rescued.text', { name: props.location.title, path: rescuedPath })"
      :extra-label="$t('notebooks.rescued.open')" :cancel-label="$t('components.close')" no-confirm enter-action="cancel" take-focus
      @extra="openRescued" @cancel="rescuedTold"
    />
    <!-- keyed by the file: FastDocViewPage reads its file once -->
    <FastDocViewPage v-if="session" :key="session.filePath" :editing="session" />
    <!-- the editor's ribbon over a notebook not made yet (same component and actions; a press makes the notebook) -->
    <FastDocViewRibbon
      v-if="!session && !notebook.isLoading.value && !props.location.filePath"
      preparing :formatting="draftRibbon.formatting" :clipboard="draftRibbon.clipboard" :editing="draftRibbon.editing" :notes="draftRibbon.notes" :paragraph="draftRibbon.paragraph" :styles="draftRibbon.styles" :table="draftRibbon.table"
    />
    <div
      v-if="(!session && !notebook.isLoading.value && !props.location.filePath) || handingOver"
      ref="draftPages" class="notebook-draft-pages" :class="{ 'is-handing-over': handingOver }" :style="handingOver ? { top: `${draftTop}px`, opacity: isDraftHidden ? 0 : 1 } : undefined" @mousedown.self.prevent="focusDraft"
    >
      <div
        ref="draftElement"
        class="notebook-draft word-document"
        :class="[{ 'is-empty': draft.length === 1 && !draft[0], flat: settings.fastDocViewFlatPages }, draftPaperLook.class]"
        :style="[{ zoom: draftZoom }, draftPaperLook.style]"
        :data-placeholder="$t('notebooks.editorPlaceholder')"
        contenteditable="true"
        spellcheck="true"
        dir="rtl"
        @beforeinput="onDraftInput"
        @compositionstart="onDraftCompositionStart"
        @compositionend="onDraftCompositionEnd"
        @keydown="onDraftFormatKey"
      ><p v-for="(runs, index) in draftRuns" :key="`${draftKey}-${index}`"><template v-if="runs.length"><span
        v-for="(run, at) in runs" :key="at" :class="{ 'draft-bold': run.looks.bold, 'draft-italic': run.looks.italic, 'draft-underline': run.looks.underline }"
      >{{ run.text }}</span></template><template v-else>{{ '\u200b' }}</template></p></div>
    </div>
  </div>
</template>

<style scoped>
.notebook-fast-doc-view {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}
/* the draft while the editor comes up: still seen, over the page being drawn under it (no blank, no zoom settling), untouchable; it keeps the focus and takes the keys */
.notebook-draft-pages.is-handing-over {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
}
/* the Pages view's look (PagedViewHost.vue, pagedView.ts): the paper follows the theme on the grey around it */
.notebook-draft-pages {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable; /* the page's zoom follows the width: never the scrollbar's coming and going */
  background: var(--bg-secondary);
}
/* hidden scrollbars: centred as the Pages view that takes over is (main.css .reading-scroller) */
:root.scrollbars-hidden .notebook-draft-pages {
  padding-inline-start: calc(2 * var(--hidden-scrollbar-shift, 0px));
}
/* the template's page and text (NotebookTemplate.cs): A4, 2.54 cm margins, 14 pt, 1.25 of the font's single line (1.15) */
.notebook-draft {
  position: relative;
  box-sizing: border-box;
  width: calc(11906px / 15);
  min-height: calc(16838px / 15);
  margin: 16px auto;
  padding: 96px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
  font-family: 'Frank Ruehl Libre', 'Times New Roman', serif;
  font-size: 14pt;
  line-height: 1.4375;
  outline: none;
  caret-color: var(--accent-color);
}
.notebook-draft ::selection {
  background: color-mix(in srgb, var(--accent-color) 28%, transparent);
}
.notebook-draft.flat { box-shadow: none; }
.notebook-draft p {
  margin: 0 0 6pt;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.draft-bold { font-weight: bold; }
.draft-italic { font-style: italic; }
.draft-underline { text-decoration: underline; }
.notebook-draft.is-empty::before {
  content: attr(data-placeholder);
  position: absolute;
  inset-inline: 96px;
  color: var(--text-secondary);
  opacity: 0.7;
  font-style: italic;
  pointer-events: none;
}
</style>
