/**
 * Notebook documents: the .docx under the notebooks folder, opened in FastDocView and edited through the service
 * (FastDocView docs/EDITING-PLAN.md).
 *
 * One document per notebook, shared by every window that shows it (VS Code's model: one text model, several editors).
 * The page draws every window, so the windows share one open copy in the service, one edit queue, one undo history and
 * one save; each window is a view with its own drawn blocks (`useNotebookDocument`). An edit drawn by one view (typing,
 * an Enter, a join) is drawn in the other views from the file after it is made; edits no view draws (paste, a selection
 * over paragraphs, undo) draw the blocks they changed in every view - only those, except undo / redo, which draw all.
 * A view that has drawn edits the file does not hold yet is "ahead": it is not spliced by other views' edits (its block
 * numbers differ) but drawn whole once the file has caught up with it.
 *
 * Nothing is written until the first edit: the file and its folders are made then (`notebookFile` with create). Edits
 * run one at a time, in order. The file is saved 2 s after the last edit (Word-compatible package swapped in), at once
 * on Ctrl+S and when its last view closes; the crash journal beside the app is forced to the disk 1 s after the last
 * edit (VS Code writes its backups 1 s after a change) and the next open replays it ("start").
 *
 * A .docx of the user's own files (`filePath`) is saved by itself only while AutoSave is on (settings, off by default): else
 * by Ctrl+S / File > Save, its copy held open with its edits (and undo) when no view shows it (`heldFile`: the close prompt).
 *
 * The open copy is never closed for idling while it is edited; a copy gone anyway (the service restarted) is opened
 * again on the next call, the journal bringing back what was not saved. When Word saves the file while edits are held,
 * the user chooses: keep this version (saved over the file) or take the file's (the edits dropped). A save while Word
 * holds the file without sharing is tried again every few seconds; undo goes on across saves.
 */
import { ServiceUnavailableError } from '@/webview-host/serviceAvailability'
import { computed, ref, shallowReactive, shallowRef, type Ref } from 'vue'
import type { PagedEditReach } from '@fast-doc-view-paged'
import { useDebounceFn } from '@vueuse/core'
import { acquireSharedOpen, type FastDocViewCellsMoved, type SharedOpenHandle } from '@/features/fast-doc-view/fastDocViewSharedOpens'
import { reachOf } from '@/features/fast-doc-view/fastDocViewEditReach'
import { alikeParagraphs, isPutIn, moveWaiting, paragraphNow, placeNow, spliceOf, throughEdit, type OpenedAgain, type ParagraphsNow, type PlaceOfEdit, type ViewBefore, type WaitingEdit } from '@/features/fast-doc-view/fastDocViewReopened'
import { FastDocViewEditSkipped, FastDocViewPlaceChanged, FastDocViewPlaceOutsideParagraph, FastDocViewTextChanged, FastDocViewDrawnEditTakenBack, type FastDocViewBeforeEdit } from '@/features/fast-doc-view/fastDocViewEditing'
import { madeAs, replacedBy, stepChangeOf, textChangeOf, thingPutBy, type FastDocViewReplacedRange, type FastDocViewSplice, type FastDocViewTextChanges } from '@/features/fast-doc-view/fastDocViewTextChange'
import { EDIT_TRAIL_ON, editTiming, editTrail } from '@/features/fast-doc-view/editTrail'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { typedServiceError } from '@/webview-host/serviceClient'
import { deleteNotebookFile } from '@/webview-host/bridge'
import { fastDocViewApi, isFastDocViewNotOpenError, isFastDocViewSourceChangedError, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import {
  FAST_DOC_VIEW_CHANGED_OUTSIDE, FAST_DOC_VIEW_FILE_BUSY, FAST_DOC_VIEW_PLACE_OUTSIDE_PARAGRAPH,
  fastDocViewEdit, fastDocViewKeptVersions, type FastDocViewSelectionSides, fastDocViewEditHistory, NO_EDIT_HISTORY, type FastDocViewEditHistory, fastDocViewFind, fastDocViewFindPlaces, fastDocViewCellPlaces, fastDocViewFindPlain, fastDocViewFindTexts, fastDocViewNoteProperties, fastDocViewParagraphLooks, fastDocViewQuickStyles, fastDocViewNoteText, fastDocViewParagraphText, fastDocViewSaveEditsAsCopy, fastDocViewSelectionCopy, type FastDocViewSelectionCopy, fastDocViewSaveEdits, notebookFile,
  type FastDocViewBlocksChange, type FastDocViewEditAction, type FastDocViewEditResult, type FastDocViewFindOptions, type FastDocViewPlainFind, type FastDocViewPlainFindMore, type FastDocViewNoteText, type FastDocViewSaveResult,
  fastDocViewHeaderFooterState, fastDocViewHeaderFooterText, NO_HEADERS_FOOTERS, NO_HEADER_FOOTER_TEXT, type FastDocViewHeaderFooterState, type FastDocViewHeaderFooterText,
  type FastDocViewNoteProperties, type FastDocViewParagraphLooks, type FastDocViewQuickStyle, DEFAULT_NOTE_PROPERTIES, NO_NOTE_TEXT,
} from '@/webview-host/notebooksApi'

export interface NotebookBlock {
  kind: string
  html: string
  /** New on every drawing from the file: the element is made again, so text the page drew ahead never stays. */
  key: number
}

export interface NotebookLocation {
  folder: string
  categoryPath: string[]
  title: string
  /** A .docx opened for editing from the user's files (not a notebook): edited in place, never made. */
  filePath?: string
}

/** An edit the view drew itself: the paragraph's new text (typing); `origin` names the drawing view to the copy's holders. */
/** `takeBack`: the edit failed and the file is as it was: true when the view took back what it drew, so that its next edits are made (FastDocViewEditingSession.edit). */
export interface NotebookDrawnEdit { text?: string; origin?: unknown; takeBack?: () => boolean }

/** A typing edit not sent: an earlier one failed, so its offsets count text the file does not hold (the page redraws). */
export class NotebookTypingSkipped extends FastDocViewEditSkipped {}

/** Why a notebook was not deleted: 'busy' (open in Word), 'noRecycleBin', 'cancelled' (No to Windows' own question), or the error's message. */
export class NotebookNotDeleted extends Error {}

const SAVE_AFTER_MS = 2000
/** The editor has sent what was typed by then (its own wait is at most 500 ms). */
const TYPING_SENT_AFTER_MS = 1000
/** An edit that found no service is asked for again after this (each try goes on for some 1.5 s itself: serviceClient.ts postRpc). */
const ASKED_AGAIN_AFTER_MS = 500
/** A save Word's lock refused is tried again after this. */
const SAVE_RETRY_AFTER_MS = 3000
/** Typing has the paragraphs' lengths read again after this many characters (they are the scroll bar's weights). */
const TYPED_BEFORE_OUTLINE = 300

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)
const isChangedOutside = (error: unknown) => messageOf(error).includes(FAST_DOC_VIEW_CHANGED_OUTSIDE)
const isFileBusy = (error: unknown) => messageOf(error).includes(FAST_DOC_VIEW_FILE_BUSY)

/** What a view tells its user about the shared notebook. */
/** 'recovered': a file of the user's own opened with edits an earlier session did not save. */
/** 'fileBusyNotSaved': a save the user asked for was refused, and none is tried again by itself (AutoSave off). */
/** 'undoDroppedReopened': the file was opened again (another program saved it), the undo and redo steps there were are of the text it had. */
/** 'rescuedEdits': unsaved edits of an earlier session, saved as a separate file (its path told): this file was changed outside since. */
/** 'keptVersion': other versions were kept beside the file (the newest's path told, and how many): a save cut short, or another program saving just then. */
export type NotebookNotice = 'droppedEdits' | 'keptVersion' | 'rescuedEdits' | 'fileBusy' | 'fileBusyNotSaved' | 'recovered' | 'undoDropped' | 'undoDroppedReopened'
const JOURNAL_TO_DISK_AFTER_MS = 1000
/** Typing that never pauses is forced to the disk all the same. */
const JOURNAL_TO_DISK_AT_MOST_MS = 5000

/** One window's view of a notebook: the blocks it draws, and what it does before they are drawn again. */
interface NotebookView {
  blocks: Ref<NotebookBlock[]>
  /** Sends typing the view drew and did not send yet, so a redraw does not wipe it. */
  beforeRedraw: () => void
  opensAgain?: (opened: Promise<ParagraphsNow>) => ViewBefore
  placeLost?: () => void
  /** The file was opened again: where what the view's edits go into is now (placeNow). */
  again?: OpenedAgain
  /** Everything typed sent, also what waits its turn in the view's editor. */
  flush: () => Promise<void>
  /** Inputs wait in the view's editor (FastDocViewEditorHooks.isBusy). */
  isBusy?: () => boolean
  /** Those that no edit has yet, as the editor told of them (inputsWait). */
  hasInputsWaiting: boolean
  onSaveError: (error: unknown) => void
  /** Word saved the file while edits are held: true keeps this version (saved over the file), false takes the file's. */
  keepMineOverChangedFile: () => boolean
  /** The user's version could not go over the file: saved beside it as `path`, then dropped here. */
  keptAsCopy: (kept: { path: string; textOnly: boolean; editedTextOnly: boolean; nothingToKeep: boolean }) => void
  /** `onEnd`: the notice is over, told to the user or not (its window closed before). */
  notify: (notice: NotebookNotice, path?: string, count?: number, onEnd?: (isTold: boolean) => void) => void
  /** The notebook was deleted (from any window): the view leaves it. */
  deleted: () => void
  /** Edits this view drew that the file does not hold yet: its blocks are ahead of the file by these. */
  ahead: number
  /** To be drawn whole once the file holds its edits (another view's edit changed blocks while it was ahead). */
  stale: boolean
  /** A drawn edit of this view failed: its next ones are skipped until it is drawn from the file again. */
  failed: boolean
  /** The edits were given up while this view was closing: what it still sends is dropped with them, also when another view has the file open by then. */
  discarded: boolean
  /** A view that draws no blocks here (FastDocViewPage) counts an edit's shape itself: its block count and the edit's last block. */
  shapeOf?: (action: FastDocViewEditAction) => { before: number; last: number }
  /** The blocks [first, end) it shows: those an edit changes come back drawn with its reply. */
  shownRange?: () => readonly [number, number] | null
  /** A view drawing no blocks here: told when it is to be drawn from the file again (it fetches what it shows). */
  redrawn?: () => void
}


/** Files whose unsaved edits were saved as a separate file (its path), not told yet: kept when the file's views go away. */
const rescuedPaths = new Map<string, string>()
/** Files whose unsaved edits could not be made again and were dropped, not told yet: told to the next view when none was left. */
const droppedEditsPaths = new Set<string>()
/** Files other versions were kept beside (their paths, newest first), not told yet. */
const keptVersionPaths = new Map<string, string[]>()
/** Those of them on the screen, or waiting for it: told only once the notice was closed or had its time. */
const tellingKept = new Set<string>()

let nextKey = 0
const block = (kind: string, html: string): NotebookBlock => ({ kind, html, key: nextKey++ })
const empty = (): NotebookBlock[] => [block('paragraph', '')]

const sharedNotebooks = shallowReactive(new Map<string, SharedNotebook>())
const keyOf = (where: NotebookLocation) => where.filePath ? `file\u0001${where.filePath}` : [where.folder, ...where.categoryPath, where.title].join('\u0001')

type SharedNotebook = ReturnType<typeof createSharedNotebook>

/** The notebook of `where`, shared with the views already showing it (or still closing: it is taken back). */
function acquire(where: NotebookLocation): SharedNotebook {
  const key = keyOf(where)
  let shared = sharedNotebooks.get(key)
  if (!shared) {
    shared = createSharedNotebook(where, () => { if (sharedNotebooks.get(key) === shared) sharedNotebooks.delete(key) })
    sharedNotebooks.set(key, shared)
  }
  return shared
}

/** The unsaved edits of a file of the user's own, whether a view shows it or not (a tab's close prompt). */
export function heldFile(where: NotebookLocation) {
  const held = () => sharedNotebooks.get(keyOf(where))
  return {
    hasUnsavedChanges: () => held()?.hasUnsaved() ?? false,
    pendingSave: () => held()?.afterPendingSave() ?? null,
    savesByItself: () => held()?.savesByItself() ?? false,
    save: async () => await held()?.saveHeld() !== false,
    discard: () => held()?.discard() ?? Promise.resolve(),
    revert: () => held()?.takeBack() ?? Promise.resolve(),
  }
}

/** AutoSave was turned on: what is unsaved in the user's files is saved now. */
export function saveHeldFiles(): void {
  for (const shared of sharedNotebooks.values()) if (shared.isUserFile && shared.savesByItself()) void shared.saveHeld()
}

function createSharedNotebook(location: NotebookLocation, forget: () => void) {
  const summary = shallowRef<FastDocViewSummary | null>(null)
  /** The notebook's hold on its editing copy (fastDocViewSharedOpens); follows the copy through saves. */
  let copy: SharedOpenHandle | null = null
  const hasUnsavedEdits = ref(false)
  const isLoading = ref(false)
  const views = new Set<NotebookView>()
  let path: string | null = null
  /** Whether the file was looked for (open, or found missing: an empty page until the first edit). */
  let located = false
  const settings = useSettingsStore()
  /** The user is asked about edits an earlier session did not save: nothing is written by itself until the answer. */
  let askingRecovered = false
  const savesByItself = () => !location.filePath || (settings.fastDocViewAutoSave && !askingRecovered)
  /** Typing a view drew, counted, and how much of it is known to be in the edit queue (the editor holds it up to half a second, or as long as a save runs): the rest is unsaved already. */
  const typed = ref(0), typedSent = ref(0)
  const sentUpTo = (count: number) => { typedSent.value = Math.max(typedSent.value, count) }
  /** Edits given and not answered yet (an Enter, a paste, bold): in no file, so unsaved, from the moment they are made. */
  const editsWaiting = ref(0)
  /** The replaces among them: they have no limit of time. */
  let replacesWaiting = 0
  const isReplace = (action: FastDocViewEditAction) => action.action === 'replacePlain' || action.action === 'replaceEach'
  /** Views in whose editor inputs wait (a key pressed before its caret landed): in no file either. */
  const viewsWaiting = ref(0)
  function inputsWait(view: NotebookView, areWaiting: boolean): void {
    if (view.hasInputsWaiting === areWaiting || (areWaiting && (!location.filePath || !views.has(view)))) return
    view.hasInputsWaiting = areWaiting
    viewsWaiting.value += areWaiting ? 1 : -1
  }
  const hasUnsaved = () => hasUnsavedEdits.value || editsWaiting.value > 0 || viewsWaiting.value > 0 || typed.value > typedSent.value
  /** Drawn edits that failed: what they drew is gone, and the user was told. */
  let editsLost = 0
  /** The view that closed last: it speaks for edits held with no view. */
  let lastView: NotebookView | undefined
  /** Saved under another name: this file keeps what it had, the edits are dropped once its last view leaves. */
  let savedElsewhere = false
  /** A notebook no view shows whose edits are neither in its file nor safe in the journal: held and saved again until they are; the app's close asks about it. */
  const isHeldUnsaved = ref(false)
  /** The file was deleted: an edit still queued never makes it again. */
  let deleted = false
  /** Paragraph texts by block number as the file holds them - or, for paragraphs a view drew ahead, as they will be. */
  const paragraphTexts = new Map<number, string>()
  let queue: Promise<unknown> = Promise.resolve()

  /** Another view than `view` drew edits the file does not hold yet: the cached texts are that view's, not the file's. */
  const othersAhead = (view: NotebookView) => [...views].some((one) => one !== view && one.ahead > 0)

  /** Edits given by any view so far: a text asked for before one is older than what it leaves in the cache. */
  let editsGiven = 0

  /** Runs `work` after every edit queued before it. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  /** A new view: drawn from the file after the edits queued before it (the other views' typing sent first). */
  function attach(view: NotebookView): Promise<void> {
    views.add(view)
    return enqueue(async () => {
      if (!views.has(view)) return
      endHold()
      view.discarded = false
      savedElsewhere = false               // shown again before its edits were dropped: they are this file's
      if (!located) {
        isLoading.value = true
        try {
          const file = location.filePath ? { path: location.filePath, exists: true } : await notebookFile(location.folder, location.categoryPath, location.title, false)
          path = file.path
          located = true
          if (file.exists) {
            const { recovered } = await openFile(file.path)
            if (recovered && location.filePath) {
              askingRecovered = true
              view.notify('recovered')
            }
            return
          }
          await tellKeptBeside(file.path)
        } catch (error) {
          located = false              // nothing is open: a view waiting its turn opens it itself, or is told why not (VS Code: textFileEditorModelManager.ts doResolve disposes the model)
          if (path) await tellKeptBeside(path)      // the file is gone or not to be opened: its kept version is all the more needed
          throw error
        } finally {
          isLoading.value = false
        }
      }
      if (summary.value) {
        tellRescued(view)
        await onOpenCopy(isThere)     // the service may have restarted meanwhile
        await reloadBlocks([view])
        if (askingRecovered && views.size === 1) view.notify('recovered')      // left unanswered: asked again
      } else view.blocks.value = empty()
    })
  }

  /**
   * A view closes: the last one saves what is unsaved and lets the document go, after the edits queued before. The
   * notebook stays in the registry until then, so a view that opens it meanwhile takes it back (its attach runs after
   * this in the same queue: no second copy in the service, nothing read before the save). A failed save is told to the
   * closing view.
   */
  function detach(view: NotebookView): Promise<void> {
    views.delete(view)
    inputsWait(view, false)      // (what waited was given at its flush, before it closed)
    lastView = view
    if (views.size > 0) return Promise.resolve()
    return enqueue(async () => {
      if (views.size > 0) return               // opened again meanwhile: it stays open
      sentUpTo(typed.value)
      if (savedElsewhere) return drop()
      try {
        if (summary.value && savesByItself()) await saveNow()
      } catch (error) {
        view.onSaveError(error)
      }
      // a user's file with edits not written (AutoSave off, Word holds it, a failed save): held until saved or given up
      // after a background write under way (two flushes on the copy at once would only wait on each other in the service)
      if (location.filePath && hasUnsavedEdits.value) { await journalWritten(); await journalToDisk() }
      else await letGoOnceSafe()
    })
  }

  /**
   * A notebook no view shows is let go once its edits are in the file, or in the journal on the disk, from which the next opening brings them back. In neither (its save and the journal
   * failed): the copy in the service is the only one there is, so it is held, saved again every few seconds, and the app's close asks about it.
   */
  async function letGoOnceSafe(): Promise<void> {
    await journalWritten()
    const isSafe = await journalToDisk().then(() => true, (error) => {
      if (isFastDocViewSourceChangedError(error)) return true      // the service has no copy any more (it was started again): the journal is all there is
      console.error('[notebooks] the edits of a closed notebook are in no file yet: it is held', error)
      return false
    })
    if (isSafe) return letGo()
    if (!isHeldUnsaved.value) {
      isHeldUnsaved.value = true
      const key = keyOf(location)
      useBookViewStore().registerDocumentGuard(`notebook\n${key}`, { key, title: location.title, hasUnsavedChanges: () => isHeldUnsaved.value, pendingSave: afterPendingSave, savesByItself, save: () => withoutWaiting(async () => await saveHeld() !== false), discard, revert: takeBack })
    }
    saveAgainLater()
  }

  function endHold(): void {
    if (!isHeldUnsaved.value) return
    isHeldUnsaved.value = false
    useBookViewStore().releaseDocumentGuards(`notebook\n${keyOf(location)}`, false)
  }

  /** The document closed and forgotten (no view shows it). */
  async function letGo(): Promise<void> {
    await journalWritten()
    endHold()
    if (summary.value) {
      const held = copy
      copy = journalPlace = null
      summary.value = null
      await held?.release().catch((error) => console.error('[notebooks] closing the document failed', error))
    }
    located = false
    paragraphTexts.clear()
    if (views.size === 0) forget()
  }

  /**
   * Saves now, told when it fails (false: edits are unsaved still). 'written': the file holds every edit; 'notWritten': none is left to save, another program's version stays in the file.
   * A document no view shows is let go then, and the user, who asked for the save, told what became of it.
   */
  function saveHeld(ready?: Promise<unknown>): Promise<'written' | 'notWritten' | false> {
    askingRecovered = false
    return whilePending((ready ? ready.then(sendTyped) : sendTyped()).then(() => enqueue<'written' | 'notWritten' | false>(async () => {
      let isWritten: boolean
      try {
        isWritten = await saveNow()
      } catch (error) {
        reportSaveError(error)
        return false
      }
      if (hasUnsavedEdits.value) return false
      if (views.size === 0) {
        tellOnce(lastView, true)
        await letGo()
      }
      return isWritten ? 'written' : 'notWritten'
    }), (error) => {
      reportSaveError(error)          // letters are missing: nothing is written and called saved
      return false as const
    }))
  }

  /** What the views typed and hold goes to the edit queue now; answers once it is there. Throws when a view could not send its own: it all stays unsent, so unsaved. */
  async function sendTyped(): Promise<void> {
    const count = typed.value
    await Promise.all([...views].map(async (view) => view.flush()))
    sentUpTo(count)
  }
  /** For a close: the save running now over, and what waits in the editors in the document too, so `hasUnsaved` is exact. Null: no save runs and nothing waits. */
  function afterPendingSave(): Promise<void> | null {
    const lost = editsLost
    if (!pendingSave && editsWaiting.value === 0 && ![...views].some((view) => view.isBusy?.())) return null
    return withoutWaiting(() => Promise.resolve(pendingSave).then(sendTyped)
      .catch((error) => console.error('[notebooks] sending the typing before a close failed', error))
      .then(() => enqueue(async () => { if (editsLost !== lost) throw new Error('What was typed could not be put in the document.') })))
  }

  /** The last save asked for, until it is over, however it ends (the edit queue runs them one after the other): closing its tab waits for it before it asks. */
  let pendingSave: Promise<void> | null = null
  function whilePending<T>(saving: Promise<T>): Promise<T> {
    const over = saving.then(() => {}, () => {}).finally(() => { if (pendingSave === over) pendingSave = null })
    pendingSave = over
    return saving
  }

  /** The unsaved edits given up, the file left as it is on the disk. */
  function discard(): Promise<void> {
    for (const view of views) view.discarded = true      // now: a view that closes may be gone when its turn comes, what it sent still waiting
    return enqueue(drop)
  }
  async function drop(): Promise<void> {
    await journalWritten()
    endHold()
    if (!summary.value) return
    hasUnsavedEdits.value = false
    sentUpTo(typed.value)
    // the journal goes with the edits (this closes the service's copy too)
    try {
      await fastDocViewEdit(summary.value.documentId, { action: 'revert' })
    } finally {
      const held = copy
      copy = journalPlace = null
      summary.value = null
      located = false              // a view that shows it meanwhile opens the file as it is on the disk
      paragraphTexts.clear()
      if (views.size === 0) forget()
      held?.retire()               // the service closed it: who else shows the file opens it again, as it is on the disk
      await held?.release().catch((error) => console.error('[notebooks] closing the document failed', error))
    }
  }

  /** The recovered edits stay: from here they are unsaved edits like any. */
  function keepRecovered(): void {
    askingRecovered = false
    if (hasUnsavedEdits.value) scheduleSave()
  }

  /** A view drew typing it has not sent yet. `composing`: an IME holds it until it ends. */
  function noteTyped(composing: boolean): void {
    if (!location.filePath) return
    typed.value++
    if (composing) return
    typedWhole = typed.value
    scheduleTypedSent()
  }
  /** `typed` up to here is no IME's any more: the editor may send it. */
  let typedWhole = 0
  const scheduleTypedSent = useDebounceFn(() => {
    if (pendingSave || editsWaiting.value > 0) { scheduleTypedSent(); return }      // the editor holds what comes after them until they are over
    sentUpTo(typedWhole)
  }, TYPING_SENT_AFTER_MS)

  /** The unsaved edits given up with the file still shown: it is opened again as it is on the disk. */
  function revertToFile(): Promise<void> {
    return enqueue(async () => {
      askingRecovered = false
      if (!summary.value || !path) return
      await fastDocViewEdit(summary.value.documentId, { action: 'revert' })
      hasUnsavedEdits.value = false
      fileStamp = null      // the same file, not the text it was
      await openAgain(path)
    })
  }

  /** The unsaved edits given up, its tab staying: what is shown is the file again. */
  async function takeBack(): Promise<void> {
    if (views.size === 0) return discard()
    // what waits in the editors goes with them, or it would come to the file opened again
    const count = typed.value
    await sendTyped().catch((error) => console.error('[notebooks] sending the typing before it is taken back failed', error))
    await revertToFile()
    sentUpTo(count)
  }

  /**
   * Save As: the document as it is now written to `targetPath`, which goes on with its undo when it is opened for editing; this file keeps
   * what it had when this was its only view.
   */
  function saveAs(targetPath: string): Promise<void> {
    return whilePending(sendTyped().then(() => enqueue(async () => {
      if (!summary.value) throw new Error('The file is not open.')
      const { value: saved } = await onOpenCopy((id) => fastDocViewSaveEditsAsCopy(id, { targetPath }))
      if (saved.undoDropped) firstView()?.notify('undoDropped')
      savedElsewhere = views.size <= 1
    })))
  }

  /** The page goes away (reload, the app closing): saved, or its edits forced to the journal the next open brings back. */
  function leave(): Promise<void> {
    return enqueue(async () => { if (savesByItself()) await saveNow(); else { await journalWritten(); await journalToDisk() } })
  }

  /** The first view, which speaks for the notebook (asks, tells). */
  const firstView = () => (views.values().next().value as NotebookView | undefined) ?? (location.filePath ? lastView : undefined)

  /** Told again to a view that comes after, until a user answers; dropped edits once, to a view still there (their journal is gone: never told again). */
  function tellRescued(view: NotebookView | undefined): void {
    tellOnce(view)
    const rescued = path ? rescuedPaths.get(path) : undefined
    if (rescued) view?.notify('rescuedEdits', rescued)
  }
  /** The part of it told once: dropped edits, versions kept beside the file. `isClosedToo`: to the view that closed last too (its notices show in the app's window). */
  function tellOnce(view: NotebookView | undefined, isClosedToo = false): void {
    const filePath = path
    if (!filePath || !view || !(views.has(view) || isClosedToo)) return
    if (droppedEditsPaths.delete(filePath)) view.notify('droppedEdits', undefined, undefined, (isTold) => { if (!isTold) droppedEditsPaths.add(filePath) })
    const kept = keptVersionPaths.get(filePath)
    if (!kept || tellingKept.has(filePath)) return
    tellingKept.add(filePath)
    view.notify('keptVersion', kept[0], kept.length, (isTold) => {
      tellingKept.delete(filePath)
      if (!isTold) return      // told to the next view
      const later = keptVersionPaths.get(filePath)!.filter((one) => !kept.includes(one))
      if (later.length) keptVersionPaths.set(filePath, later)      // kept by a save meanwhile: told after the next one
      else keptVersionPaths.delete(filePath)
      fastDocViewKeptVersions(filePath, kept).catch((error) => console.error('[notebooks] the kept versions will be told again', error))
    })
  }

  /** No file opened, so no "start" tells of them. */
  async function tellKeptBeside(filePath: string): Promise<void> {
    const kept = await fastDocViewKeptVersions(filePath).catch(() => [])
    if (!kept.length) return
    keptVersionPaths.set(filePath, kept)
    tellOnce(firstView())
  }

  /**
   * Counts the file's opens after its first: what a view chose before one is not known to be the same text after it. Counted once the views were told to
   * draw the new file (or the open failed): all that is chosen until then is chosen in the drawing of the old one.
   */
  let opens = 0
  /** Of those, the ones that may have opened another text: not the same file with as many blocks (the service was started again, the journal brought the edits back). */
  let otherTexts = 0
  /** The file the copy reads (FastDocViewSummary.fileStamp). */
  let fileStamp: string | null = null
  /**
   * Where the service's journal ended with the last edit it answered (FastDocViewEditResult.journalPlace); null: no copy is edited. Taken in the edit queue alone: an answer of a write to the disk,
   * which runs beside it, may be older. Given to the start after the service ended: what it took and did not answer is not brought back, and is sent again.
   */
  let journalPlace: string | null = null

  /** The copy has something to undo or redo. */
  let hasSteps = false

  async function openFile(filePath: string): Promise<{ recovered: boolean }> {
    const was = copy && { stamp: fileStamp, count: copy.summary.blockCount, hasEdits: hasUnsavedEdits.value }
    fileStamp = null      // (an open that fails leaves none)
    try { return await openCopyOf(filePath) } finally {
      if (was) {
        opens++
        if (!was.stamp || was.stamp !== fileStamp || was.count !== copy?.summary.blockCount || was.hasEdits !== hasUnsavedEdits.value) otherTexts++
      }
    }
  }
  /**
   * A file shown is opened again (another program wrote it, the service was started anew, the edits were given up). Its views are asked first for the paragraphs they stand in, and told where those are:
   * the caret goes there, and so do the letters on their way (`placeNow`). VS Code: a file read again comes as edits, the cursors go through them (modelService.ts updateModel, _computeEdits).
   */
  async function openAgain(filePath: string): Promise<void> {
    const from = opens, countBefore = copy?.summary.blockCount ?? 0
    const asked = [...views].map((view) => {
      let tell!: (now: ParagraphsNow) => void
      const told = new Promise<ParagraphsNow>((resolve) => { tell = resolve })
      return { view, tell, before: view.opensAgain?.(told) ?? { asked: [], count: countBefore } }
    })
    let isOpen = false
    try {
      await openFile(filePath)
      isOpen = true
    } finally {
      const id = summary.value?.documentId, count = copy?.summary.blockCount ?? 0
      const textOf = (block: number) => fastDocViewParagraphText(id!, block).catch(() => fastDocViewParagraphText(id!, block, true)).catch(() => undefined)      // (one with a field in it: refused for typing)
      for (const { view, tell, before } of asked) {
        const found: OpenedAgain['paragraphs'] = new Map(), known: OpenedAgain['known'] = []
        for (const was of before.asked) if (!found.has(was.block)) {
          const now = isOpen ? await paragraphNow(was, count, textOf) : null
          found.set(was.block, { now })
          known.push({ was: was.block, ours: was.inFile, now: now && now.block, file: now?.text ?? '' })
        }
        if (isOpen) for (const one of await alikeParagraphs(before, count, textOf)) if (!found.has(one.was)) known.push(one)
        view.again = { from, paragraphs: found, known, added: count - countBefore }
        tell(found)
      }
    }
  }
  const newOpenId = () => `notebook-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

  /**
   * The service was started again and knows the copy no more: the same file opened, its journal brought back to the last edit that was answered, is the text every view shows. They go on with it under
   * its new id, as after a save: nothing is drawn again, and the carets, what is selected and what waits stay. False: it is not known to be that text. VS Code sends again what the other side had not
   * acknowledged when it is connected anew (ipc.net.ts PersistentProtocol endAcceptReconnection); that one lived on, here the unanswered edit is taken out of the journal first.
   */
  async function goOnAsItWas(filePath: string): Promise<boolean> {
    const held = copy
    if (!held || !fileStamp || journalPlace === null) return false
    const { version, blockCount } = held.summary, opened = await fastDocViewApi.open(filePath, newOpenId())
    let isSame = false
    try {
      if (opened.fileStamp && opened.fileStamp !== fileStamp) return false
      const started = await fastDocViewEdit(opened.documentId, { action: 'start', journalPlace, version })
      noteStarted(filePath, started)
      isSame = started.fileStamp === fileStamp && started.journalPlace === journalPlace && started.version === version && started.blockCount === blockCount && copy === held
      if (!isSame) return false
      noteVersion = started.noteVersion ?? noteVersion
      held.replace({ ...held.summary, documentId: opened.documentId, stylesheet: opened.stylesheet, sectionsVersion: opened.sectionsVersion })
      summary.value = held.summary
      return true
    } finally {
      if (!isSame) await fastDocViewApi.close(opened.documentId).catch((error) => console.error('[notebooks] closing a copy opened again failed', error))
    }
  }

  async function openCopyOf(filePath: string, isRetry = false): Promise<{ recovered: boolean }> {
    const previous = copy
    // a stale copy (changed on disk, service restarted): the open below must not attach to it
    previous?.retire()
    // The file's one copy, shared with every FastDocView of it (they follow its saves and content changes, fastDocViewSharedOpens).
    const opened = await acquireSharedOpen(fastDocViewApi, filePath, newOpenId())
    copy = opened
    opened.tellsChanges(settled, recover)
    void previous?.release().catch((error) => console.error('[notebooks] closing the stale copy failed', error))
    summary.value = opened.summary
    let started: FastDocViewEditResult
    try {
      started = await startEditing(filePath, true)
    } catch (error) {
      // the copy another view held is of the file before it was written over (a Save As onto it): opened again, once
      if (isRetry || !isFastDocViewSourceChangedError(error)) throw error
      return openCopyOf(filePath, true)
    }
    hasUnsavedEdits.value = started.hasEdits
    if (started.hasEdits) scheduleSave()
    await reloadBlocks()
    fileStamp = started.fileStamp ?? null
    return { recovered: started.recovered && started.hasEdits }
  }

  /** What a start answered of the journal, and of the file's other versions, told to the user later. */
  function noteStarted(filePath: string, started: FastDocViewEditResult): void {
    hasSteps = started.canUndo || started.canRedo
    journalPlace = started.journalPlace ?? null
    if (started.droppedEdits) droppedEditsPaths.add(filePath)
    if (started.keptVersionPaths?.length) keptVersionPaths.set(filePath, started.keptVersionPaths)
    if (started.rescuedPath) rescuedPaths.set(filePath, started.rescuedPath)
  }

  /**
   * The service's copy takes edits from here, its journal attached, after an opening or a save alike; edits the journal brought back are told to the views
   * of the copy, what is said of the file's other versions to the user.
   */
  async function startEditing(filePath: string, isOpening = false): Promise<FastDocViewEditResult> {
    const started = await fastDocViewEdit(summary.value!.documentId, { action: 'start', journalPlace: journalPlace ?? undefined })
    noteStarted(filePath, started)
    if (copy && started.version !== copy.summary.version) copy.noteContentChanged({ kind: 'all', version: started.version, blockCount: started.blockCount })
    if (isOpening || started.rescuedPath) tellRescued(firstView())      // an opening also tells those of an earlier one, not answered yet
    else tellOnce(firstView())
    return started
  }

  /**
   * `call` on the open copy. A copy no longer open (the service restarted; the file changed on disk with nothing
   * unsaved) is opened again, and drawn whole unless it is the text it was (`goOnAsItWas`) - the journal brings back what was not saved - and `call` runs on it;
   * Word saving the file while edits are held asks the user first (`resolveChangedOutside`). `reopened` says it happened.
   */
  async function onOpenCopy<T>(call: (documentId: string) => Promise<T>): Promise<{ value: T; reopened: boolean }> {
    try {
      return { value: await call(summary.value!.documentId), reopened: false }
    } catch (error) {
      if (isChangedOutside(error)) await resolveChangedOutside()
      else if (isFastDocViewSourceChangedError(error) && path) {
        // VS Code keeps the undo: the new text goes in as an edit (modelService.ts updateModel). Here the steps are of the old file's bytes
        const hadSteps = hasSteps
        const isAsItWas = isFastDocViewNotOpenError(error) && await goOnAsItWas(path).catch(() => false)      // (opening it failed: the next opening does too, and is told)
        if (!isAsItWas) await openAgain(path)
        if (hadSteps && !hasSteps) firstView()?.notify('undoDroppedReopened')
        if (isAsItWas) return { value: await call(summary.value!.documentId), reopened: false }
      } else throw error
      return { value: await call(summary.value!.documentId), reopened: true }
    }
  }

  /** The edit that waits for the service now: asks again at once. */
  let askAgainNow: (() => void) | null = null
  /** The closes under way: while there is one, an edit that finds no service fails as it did, and is told. */
  let closesAsked = 0
  /**
   * An edit, asked for again for as long as the service is away: its letters stay drawn, what comes after it waits in the queue, and the app's banner tells that the service is away (serviceAvailability.ts). VS Code keeps
   * what the other side had not acknowledged and sends it again once it is there, for 3 hours (ipc.net.ts PersistentProtocol, ProtocolConstants.ReconnectionGraceTime); here as long as the document is open.
   */
  async function whenServiceIsBack<T>(call: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await call()
      } catch (error) {
        if (!(error instanceof ServiceUnavailableError) || closesAsked > 0) throw error
        await new Promise<void>((resolve) => { askAgainNow = resolve; setTimeout(resolve, ASKED_AGAIN_AFTER_MS) })
        askAgainNow = null
        if (closesAsked > 0) throw error
      }
    }
  }
  /** For a close, which would wait for ever: what waits for the service fails now, and so does what finds none until `work` is over. */
  async function withoutWaiting<T>(work: () => Promise<T>): Promise<T> {
    closesAsked++
    askAgainNow?.()
    try {
      return await work()
    } finally {
      closesAsked--
    }
  }

  /**
   * Word saved the file while this copy holds unsaved edits: the user keeps this version (written over the file) or
   * takes the file's (the edits dropped, the file opened again). Either way every view is drawn whole. With no view there is nobody to ask, so neither
   * version is written over: this one is put beside the file, as a save cut short is, and the next view told. A version meant to stay is dropped only once
   * it stands beside the file: when it cannot be written the error goes to the caller, and the edits stay held. Answers whether this version is in the file.
   */
  async function resolveChangedOutside(): Promise<boolean> {
    const id = summary.value!.documentId
    const view = views.size > 0 ? firstView() : undefined
    if (!view) {
      const kept = await fastDocViewSaveEditsAsCopy(id, { asKept: true })
      if (kept.nothingToKeep) droppedEditsPaths.add(path!)      // no text to put beside (whole paragraphs were deleted)
    } else if (view.keepMineOverChangedFile()) {
      // a FileBusy error goes to the caller: the save is tried again (saveNow)
      const saved = await fastDocViewSaveEdits(id, true)
      if (saved.summary) {
        adoptSaved(saved)
        await onOpenCopy(() => startEditing(path!))
        await reloadBlocks()
        return true
      }
      if (!saved.cannotOverwrite) return resolveChangedOutside()     // Word saved again meanwhile: asked again
      // the file's images, lists or styles changed too: this version cannot go over it. It is saved beside the file
      const kept = await fastDocViewSaveEditsAsCopy(id)
      view.keptAsCopy(kept)
    }
    await fastDocViewEdit(id, { action: 'revert' })
    hasUnsavedEdits.value = false
    await openAgain(path!)
    return false
  }

  /** Asks the copy for something small it holds in memory: fails when it is gone or its file changed. Never the journal's disk: reading does not depend on it. */
  const isThere = (documentId: string) => fastDocViewEditHistory(documentId)

  /**
   * `targets` drawn again from the file (the count changed, a recovery, undo), WINDOWED: each view resets to the file's
   * count and marks what it holds stale (redrawn -> FastDocView redrawFromFile); rows are read when shown. Nothing here
   * reads the blocks (the views have the file's count from the shared copy).
   */
  async function reloadBlocks(targets: Iterable<NotebookView> = views): Promise<void> {
    const all = [...targets]
    if (all.length === views.size) paragraphTexts.clear()
    for (const view of all) {
      view.beforeRedraw()
      view.failed = false
      view.stale = false
      view.redrawn?.()
    }
  }

  /** The view's block count: the shared copy's (the views read their blocks from it, windowed). */
  const countOf = (_view: NotebookView) => copy?.summary.blockCount ?? 0

  /** The views of `targets` that are not ahead of the file; those ahead are drawn whole once it has caught up. */
  function caughtUp(targets: Iterable<NotebookView>): NotebookView[] {
    return [...targets].filter((view) => {
      if (view.ahead > 0) view.stale = true
      return view.ahead === 0
    })
  }

  /**
   * Blocks [first, oldLast] became [first, newLast] in `targets`: only those are read and drawn again. `textsKnown`: the
   * paragraph texts are already right (typing another view drew and sent), so they stay known.
   */
  async function redrawRange(first: number, oldLast: number, newLast: number, targets: Iterable<NotebookView>, textsKnown = false): Promise<void> {
    editTrail('redraw', () => ({ first, oldLast, newLast, textsKnown }))
    if (!textsKnown) {
      // the blocks after moved: their numbers changed - or a view numbers them by an Enter or a join it drew that the file has yet to get
      if (newLast !== oldLast || [...views].some((view) => view.ahead > 0)) paragraphTexts.clear()
      // the known texts are few (shown rows): walk them, not a span that can be the whole book (an undo of a Replace All)
      else if (oldLast - first + 1 > paragraphTexts.size) { for (const index of [...paragraphTexts.keys()]) if (index >= first && index <= oldLast) paragraphTexts.delete(index) }
      else for (let index = first; index <= oldLast; index++) paragraphTexts.delete(index)
    }
    // each view fetches the change itself (the copy tells it, windowed); its typing not sent goes first
    for (const view of caughtUp(targets)) view.beforeRedraw()
  }
  /**
   * `view` drew an Enter, a join or a delete over paragraphs itself (in its own blocks): the `removed` blocks from `first` became `added`, and `texts` are the
   * paragraph texts it now knows there, by block. The texts of the paragraphs beside them stay known, so the next key can join with one of them at once.
   */
  function drawLocally(view: NotebookView, first: number, removed: number, added: number, texts: [number, string][]): void {
    editTrail('drawn locally', () => ({ first, removed, added, texts }))
    const before = paragraphTexts.get(first - 1), after = paragraphTexts.get(first + removed)
    paragraphTexts.clear()
    if (othersAhead(view)) return      // (as in edit)
    if (before !== undefined) paragraphTexts.set(first - 1, before)
    if (after !== undefined) paragraphTexts.set(first + added, after)
    for (const [index, text] of texts) paragraphTexts.set(index, text)
  }

  /** The paragraph's text as the service counts edit offsets ('' for a notebook not made yet), after the edits queued before it. */
  function paragraphText(view: NotebookView, index: number, keepsCodes = false): Promise<string> {
    const known = knownText(view, index)
    if (known !== undefined) return Promise.resolve(known)
    const givenBefore = editsGiven
    return enqueue(async () => {
      if (!summary.value) return ''
      // not cached: a text typed over must be the one the service refuses for a field
      if (keepsCodes) return (await onOpenCopy((id) => fastDocViewParagraphText(id, index, true))).value
      // another view's drawn edits still to come: the cache holds its texts, so the file is asked (and not cached)
      if (othersAhead(view)) return (await onOpenCopy((id) => fastDocViewParagraphText(id, index))).value
      let text = paragraphTexts.get(index)
      if (text === undefined) {
        text = (await onOpenCopy((id) => fastDocViewParagraphText(id, index))).value
        // an edit given since it was asked for: the cache holds what that leaves (redrawRange's textsKnown), never this older text
        if (editsGiven === givenBefore) paragraphTexts.set(index, text)
      }
      return text
    })
  }

  /**
   * The paragraph's text when known without asking the service ('' before the notebook is made); unknown to a view
   * while another view's drawn edits are not in the file yet (the cache is that view's then).
   */
  function knownText(view: NotebookView, index: number): string | undefined {
    if (!summary.value) return ''
    return othersAhead(view) ? undefined : paragraphTexts.get(index)
  }

  /**
   * The last block an edit changes, for a view with no shapeOf (it draws no blocks): counted on the copy's block count. A
   * join takes the next block (the view cannot see a markup block between; a view that can counts it in shapeOf).
   */
  function lastBlockOf(_view: NotebookView, action: FastDocViewEditAction): number {
    const count = copy?.summary.blockCount ?? 0
    switch (action.action) {
      case 'text': case 'split': case 'deleteBeside': case 'insertTable': case 'splitCell': case 'note': case 'insertNote': return action.block
      case 'table': return action.command.startsWith('delete') ? Math.min(action.block + 1, count - 1) : action.block
      case 'replace': case 'format': case 'style': case 'createStyle': case 'paragraph': case 'sortParagraphs': case 'replaceMatches': case 'replaceEach': case 'replacePlain': return action.endBlock
      case 'join': return Math.max(action.block, Math.min(action.block + 1, count - 1))
      default: return -1
    }
  }

  /** What `action` did to the text of its one block: as the file tells it (over cells each one's change, which the action does not say), else as the action does. */
  function textChangesOf(action: FastDocViewEditAction, isInOneBlock: boolean, { textChanges, isOfCells }: FastDocViewEditResult): FastDocViewTextChanges | 'none' | undefined {
    if (textChanges || isOfCells) return textChanges ?? undefined
    const change = textChangeOf(action, isInOneBlock)
    return change === undefined || change === 'none' ? change : [change]
  }

  /** The one change over paragraphs `action` made, for the other views' places; undefined: told as `textChanges`, or not known (markup kept between, a table's cell). */
  function replacedOf(action: FastDocViewEditAction, last: number, added: number, result: FastDocViewEditResult): FastDocViewReplacedRange | undefined {
    if (textChangesOf(action, last === ('block' in action && action.block) && added === 0, result) !== undefined || !('block' in action)) return undefined
    if (action.action === 'join') return added === -1 && result.caretOffset !== undefined ? replacedBy(action, { block: last, offset: result.caretOffset, places: result.caretPlacesBefore ?? undefined }) : undefined
    const replaced = replacedBy(action)
    return replaced?.endBlock === last && action.block + replaced.lines.length - 1 === last + added ? replaced : undefined
  }

  /** The edits given that put something in at a place and whose turn has not come. */
  const waitingEdits = new Set<WaitingEdit>()

  /** The place of `action`, an edit that puts something in at a place; null: another edit (one that takes text is refused by the editor, atTurn). A drawn one's text is in the cache already. */
  function placeOf(view: NotebookView, action: FastDocViewEditAction, drawn?: NotebookDrawnEdit): PlaceOfEdit | null {
    if (!('block' in action) || !isPutIn(action)) return null
    const { block } = action
    let text = drawn ? drawn.text : knownText(view, block)
    if (drawn && action.action === 'text' && text !== undefined) text = text.slice(0, action.offset) + text.slice(action.offset + action.text.length)
    if (drawn && action.action === 'split') {
      const first = paragraphTexts.get(block), second = paragraphTexts.get(block + 1)
      text = first === undefined || second === undefined ? undefined : first + second
    }
    const last = drawn && action.action === 'split' ? block + 1 : block      // (drawn: the paragraph is two already)
    const beside = ([[block - 1, block - 1], [block + 1, last + 1]] as const).flatMap(([at, here]): [number, string][] => {
      const known = drawn ? paragraphTexts.get(here) : knownText(view, here)
      return here < 0 || known === undefined ? [] : [[at, known]]
    })
    return { block, text, beside, opens, otherTexts }
  }

  function editAtTurn(atTurn: () => FastDocViewEditAction | null): FastDocViewEditAction {
    const action = atTurn()
    if (!action) throw new FastDocViewTextChanged('What the edit was for changed before its turn.')
    return action
  }

  /**
   * Applies one edit made in `view` (making the notebook first when this is its first), then draws what changed.
   * `drawn`: `view` has drawn it already (typing: the paragraph's new text; an Enter or a join: after `drawLocally`).
   * `atTurn`: asked when the edit's turn comes, after every edit queued before it (another view's too), for the edit to make then - null: none, it
   * throws; asked again when the file was opened again meanwhile. Moved by what other views did since, or refused by throwing: the editor's (editHere).
   * `beforeEdit`: done in the edit's turn before it, nothing queued after it made till both are over.
   */
  function edit(view: NotebookView, action: FastDocViewEditAction, drawn?: NotebookDrawnEdit, madeBy?: unknown, atTurn?: () => FastDocViewEditAction | null, beforeEdit?: FastDocViewBeforeEdit): Promise<FastDocViewEditResult> {
    const drawnText = action.action === 'text' ? drawn?.text : undefined
    if (action.action === 'text' && drawnText !== undefined) paragraphTexts.set(action.block, drawnText)
    const place = placeOf(view, action, drawn)
    // drawn while another view's drawing waits too: neither shows what the file will hold. Not drawn: what is known lacks it: asked again, after it
    if (action.action === 'deleteBeside' || (action.action === 'text' && (drawnText !== undefined ? othersAhead(view) : !drawn))) paragraphTexts.delete(action.block)
    // Counted now, not when the edit's turn comes: the view may draw later edits (an Enter, a join) before then.
    let shape = view.shapeOf?.(action) ?? { before: countOf(view), last: lastBlockOf(view, action) }
    if (drawn) view.ahead++
    editsGiven++
    const queued = performance.now()
    const waited: WaitingEdit | null = place && { view, action, place, isDrawn: !!drawn }
    if (waited) waitingEdits.add(waited)
    editsWaiting.value++
    if (isReplace(action)) replacesWaiting++
    const asked = action
    return enqueue(async () => {
      if (waited) waitingEdits.delete(waited)
      if (!drawn) editTiming(`waited in the edit queue ${action.action}`, queued)
      // the live test holds queued edits back here, or makes one fail (test builds only), after the shape was counted, as a slow service would
      // (awaited only while held: an await of nothing would still add a turn production does not have)
      const gate = import.meta.env.VITE_KH_TEST_HOOKS === '1' ? (globalThis as { __fdvEditGate?: Promise<void> | ((action: FastDocViewEditAction) => Promise<void>) }).__fdvEditGate : undefined
      let refusedByTest: unknown      // (thrown where the service's own refusal comes from: at its turn, below)
      if (gate) try { await (typeof gate === 'function' ? gate(action) : gate) } catch (error) { refusedByTest = error }
      try {
        if (drawn && view.failed) throw new NotebookTypingSkipped('An earlier typing edit failed.')
        if (beforeEdit) await beforeEdit(atTurn ? editAtTurn(atTurn) : action, copyNow)
        if (atTurn) {
          const now = editAtTurn(atTurn)
          if (now !== action) {
            const blocksOf = (one: FastDocViewEditAction) => 'block' in one ? ('endBlock' in one ? one.endBlock : one.block) - one.block : -1
            // moved by what other views did since: its blocks with it (counted when it was made, as above), else another edit, counted now
            if ('block' in now && 'block' in action && now.action === action.action && blocksOf(now) === blocksOf(action)) shape = { ...shape, last: shape.last + now.block - action.block }
            else shape = view.shapeOf?.(now) ?? { before: countOf(view), last: lastBlockOf(view, now) }
            // the text it was drawn with, or made on, is not the paragraph's any more
            drawn &&= { ...drawn, text: undefined }
          }
          action = now
        }
        if (gate && refusedByTest) throw refusedByTest
        return await applyEdit(view, action, drawn, shape, madeBy, atTurn, waited)
      } catch (error) {
        if (error instanceof FastDocViewDrawnEditTakenBack) {
          paragraphTexts.clear()
          throw error
        }
        if (drawn) {
          editsLost++
          paragraphTexts.clear()
        }
        // skipped, or its text changed before its turn: the file is as it was (not sent, or refused and, the file opened again, not sent once more)
        const isSent = !(error instanceof NotebookTypingSkipped || error instanceof FastDocViewTextChanged)
        // (failed from now on: a view drawn again meanwhile is the one the user sees)
        if (drawn) view.failed = true
        const isAsItWas = isSent && await tellIfChanged()
        if (drawn && isAsItWas && view.failed && drawn.takeBack?.()) {
          view.failed = false
          throw new FastDocViewDrawnEditTakenBack(error)
        }
        throw error
      } finally {
        editsWaiting.value--
        if (isReplace(asked)) replacesWaiting--
        if (drawn) view.ahead--
        // the file has caught up with this view: drawn whole when another view's edit changed blocks meanwhile
        if (view.ahead === 0 && view.stale && views.has(view) && summary.value)
          await reloadBlocks([view]).catch((error) => console.error('[notebooks] drawing the notebook again failed', error))
      }
    })
  }

  /**
   * An edit failed: the service may have changed the copy before it did, and says so by its version. That not known either: the views read
   * what they show again, and the reply tells them (useFastDocViewDocument.ts whenTold); one whose drawn edit failed is drawn again by its editor.
   * True: the file is as it was before the edit.
   */
  async function tellIfChanged(): Promise<boolean> {
    if (!copy) return false
    try {
      const { version, blockCount: count, journalPlace: place } = await fastDocViewEdit(copy.documentId, { action: 'flush' })
      journalPlace = place ?? null
      if (version === copy.summary.version) return true
      paragraphTexts.clear()
      copy.noteContentChanged({ kind: 'all', version, blockCount: count })
    } catch (error) {
      console.error('[notebooks] what a failed edit left in the file is not known', error)
      paragraphTexts.clear()
      await reloadBlocks(caughtUp([...views].filter((view) => !view.failed)))
    }
    return false
  }

  /**
   * `shape`: the view's block count and the edit's last block when it was made (for a drawn edit: after the view drew
   * it, so the file must reach that count). Edits the view drew later are not in the file yet: not counted here.
   */
  async function applyEdit(view: NotebookView, action: FastDocViewEditAction, drawnAs: NotebookDrawnEdit | undefined,
                           shape: { before: number; last: number }, madeBy?: unknown, atTurn?: () => FastDocViewEditAction | null, waited?: WaitingEdit | null): Promise<FastDocViewEditResult> {
    const drawn = !!drawnAs
    let { before, last } = shape
    const versionBefore = copy?.summary.version
    // the paragraphs a view's drawing of the edit added or took away
    const drawnShift = action.action === 'split' ? 1 : action.action === 'join' ? -1
      : action.action === 'replace' ? action.lines.length - 1 - (action.endBlock - action.block) : 0
    // the copy's blocks when the edit's turn comes (the edits queued before are in it, other views' too); drawn: as the view shows them
    if (copy) before = copy.summary.blockCount + (drawn ? drawnShift : 0)
    // a view with no shapeOf counts the edit's last block on the copy too, now (lastBlockOf), not when it was queued
    if (!drawn && copy && !view.shapeOf) last = lastBlockOf(view, action)
    if (!summary.value && (action.action === 'undo' || action.action === 'redo' || action.action === 'flush')) {
      // nothing to take back in a notebook not made yet: no file is made for it
      return { blockCount: view.blocks.value.length, version: 0, caretBlock: -1, hasEdits: false, canUndo: false, canRedo: false,
               recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
    }
    if (view.discarded) {
      return { blockCount: before, version: 0, caretBlock: -1, hasEdits: false, canUndo: false, canRedo: false,
               recovered: false, droppedEdits: false, unformattedRuns: 0, skippedTables: 0 }
    }
    if (deleted) throw new NotebookTypingSkipped('The notebook was deleted.')
    if (!summary.value) {
      if (drawn) throw new Error('An edit was drawn before its notebook was made.')
      // a user's own file that failed to open is never replaced by a new notebook
      if (location.filePath) throw new Error(`The file is not open: ${location.filePath}`)
      const file = await notebookFile(location.folder, location.categoryPath, location.title, true)
      path = file.path
      located = true
      await openFile(file.path)
      const made = view.shapeOf?.(action) ?? { before: countOf(view), last: views.has(view) ? lastBlockOf(view, action) : -1 }
      before = made.before          // the notebook just made, drawn from its file
      last = views.has(view) ? made.last : -1
    }
    // the copy gone (service restart) or Word saved the file: opened again / the user asked, then the edit is made on it
    editTrail('apply', () => ({ action, drawn: drawnAs?.text ?? null, cached: 'block' in action ? paragraphTexts.get(action.block) ?? null : null }))
    const sent = performance.now()
    let isTried = false, given = action
    const place = waited?.place, lastBehind = 'block' in action ? last - action.block : 0
    /** Its place found in a file opened since it was given; the edit as it was to be made on the file before. */
    let givenBefore: FastDocViewEditAction | null = null
    const { value: result, reopened } = await whenServiceIsBack(() => onOpenCopy(async (id) => {
      if (atTurn && isTried) given = action = editAtTurn(atTurn)
      isTried = true
      if (waited && place && place.opens !== opens) {
        if (!waited.action) throw new FastDocViewPlaceChanged('Where the edit was to be made is not known behind the edits made before it.')
        givenBefore = given = waited.action
        const moved = await placeNow(place, given, { again: view.again, count: copy?.summary.blockCount ?? 0, otherTexts, textOf: (block) => fastDocViewParagraphText(id, block) })
        if ('block' in moved) last = lastBehind + moved.block
        action = moved
      }
      // drawn here already, or with more drawn after it (its numbers are not the file's): nothing to bring
      const shown = drawn || view.ahead > 0 ? null : view.shownRange?.()
      return shown ? fastDocViewEdit(id, action, shown) : fastDocViewEdit(id, action)
    })).catch(async (error: unknown) => {
      if (error instanceof FastDocViewPlaceChanged) view.placeLost?.()
      if (EDIT_TRAIL_ON && 'block' in action) {
        const { block } = action
        const fileText = await onOpenCopy((id) => fastDocViewParagraphText(id, block)).then((r) => r.value, () => null)
        editTrail('refused', () => ({ action, fileText, message: String(error) }))
      }
      // the page's place and the file disagree: the service's typed error, with the block it was in (a range's own
      // paragraph); a block not told (or a reply from a service that does not type it yet): the edit's whole range
      const typed = typedServiceError(error)
      const message = String(error instanceof Error ? error.message : error)
      if ('block' in action && (typed?.code === FAST_DOC_VIEW_PLACE_OUTSIDE_PARAGRAPH
          || (!typed && message.startsWith(FAST_DOC_VIEW_PLACE_OUTSIDE_PARAGRAPH)))) {
        const told = Number(typed?.data.block ?? -1)
        const detail = typed?.data.detail ?? message
        if (Number.isInteger(told) && told >= 0) throw new FastDocViewPlaceOutsideParagraph(told, told, detail, error)
        throw new FastDocViewPlaceOutsideParagraph(action.block, Math.max(action.block, last), detail, error)
      }
      throw error
    })
    editTiming(`service call ${action.action}`, sent)
    const told = performance.now()
    const made = madeAs(action, result)
    hasUnsavedEdits.value = result.hasEdits
    hasSteps = result.canUndo || result.canRedo
    journalPlace = result.journalPlace ?? null
    const notesChanged = result.noteVersion !== undefined && result.noteVersion !== noteVersion && (action.action === 'note' ? 'text' : true)
    if (result.noteVersion !== undefined) noteVersion = result.noteVersion
    // the live test can have the next drawn Enter / join come back as a reopen would (test builds only): the 'all' path
    const testWhole = import.meta.env.VITE_KH_TEST_HOOKS === '1' && drawn && action.action !== 'text'
      && (globalThis as { __fdvNextDrawnEditWhole?: boolean }).__fdvNextDrawnEditWhole === true
    if (testWhole) (globalThis as { __fdvNextDrawnEditWhole?: boolean }).__fdvNextDrawnEditWhole = false
    // a version between: an earlier edit failed after it was made and could not be told (tellIfChanged), so where this one's blocks are is not
    // known. Beside the version `before` was counted at: a blocks reply may have told that edit while this one was out
    const isOneMissed = !!copy && result.version > (versionBefore ?? copy.summary.version) + 1
    const whole = reopened || testWhole || isOneMissed
    // An edit, an undo and a redo alike tell the blocks they changed and what else reads otherwise (VS Code textModel.ts _applyUndo / _applyRedo ->
    // _doApplyEdits send the same content-change events as an edit): every other block and page is kept. Drawn whole only when any block may look
    // otherwise (a style, a section), or the counts do not add up.
    const isStep = action.action === 'undo' || action.action === 'redo'
    const fileTold = result.blocksChanged ?? [], shift = drawn ? drawnShift : result.blockCount - before
    const own = last >= 0 && 'block' in action ? { first: action.block, oldLast: last, newLast: last + shift } : null
    // a header or footer has no block of its own: what it changed of the body is what the file tells (the blocks holding the sections' properties)
    const isBesideText = action.action === 'headerFooter' || action.action === 'linkHeaderFooter' || action.action === 'headerFooterText'
    const isTold = !whole && !fileTold.some((one) => one.isWhole) && (fileTold.length === 0 ? isStep || isBesideText ? shift === 0 : !!own
      : fileTold.reduce((sum, one) => sum + one.newLast - one.oldLast, 0) === shift && (!drawn || fileTold.length === 1))
    // Drawn here, or with blocks more or fewer: by the blocks the edit is of (the places in the blocks after them move by it), the file's wider range named beside them.
    // One change of text at a place too: the other views' places in its blocks go with their letters.
    const isAtPlace = !isStep && !!replacedBy(made)
    const cellsOf = (told: readonly FastDocViewBlocksChange[]) => (told.length > 0 && told.every((one) => one.cells) ? { added: told.reduce((sum, one) => sum + one.cells!.added, 0), removed: told.reduce((sum, one) => sum + one.cells!.removed, 0) } : undefined)
    const stepText = result.stepText, stepChange = isStep ? stepChangeOf(stepText) : null
    // (an undo over paragraphs: by those its text is of, as the edit it takes back)
    const overParagraphs = stepChange && 'replaced' in stepChange && fileTold.length === 1 ? stepChange : null
    const changes: { first: number; oldLast: number; newLast: number; reach?: PagedEditReach; changedBlocks?: readonly number[]; cells?: FastDocViewCellsMoved }[] | null = !isTold ? null
      : overParagraphs ? [{ first: overParagraphs.first, oldLast: overParagraphs.oldLast, newLast: overParagraphs.newLast, reach: reachOf(fileTold[0]!, overParagraphs), cells: cellsOf(fileTold) }]
      : fileTold.length === 0 ? own && !isStep ? [{ ...own, cells: cellsOf([]) }] : []
      : fileTold.length === 1 && own && (drawn || shift !== 0 || isAtPlace) ? [{ ...own, reach: reachOf(fileTold[0]!, own), cells: cellsOf(fileTold) }]
      : fileTold.map((one) => ({ first: one.first, oldLast: one.oldLast, newLast: one.newLast, reach: reachOf(one), changedBlocks: one.changedBlocks ?? undefined, cells: cellsOf([one]) }))
    // a letter or two moves no scroll bar; more text than a few lines since the lengths were last read does
    typedSinceOutline += made.action === 'text' ? made.text.length + made.length : 0
    const outlineKept = made.action === 'text' && result.outlineKept === true && typedSinceOutline < TYPED_BEFORE_OUTLINE
    if (!outlineKept) typedSinceOutline = 0
    // what it did to the text, told with the blocks the edit is of
    const text = isStep ? stepText && !(stepChange && 'replaced' in stepChange) ? 'none' : undefined : textChangesOf(made, !!own && own.first === own.oldLast && !drawn && shift === 0, result)
    const textToldOf = (one: { first: number; oldLast: number; newLast: number }) => text === 'none' ? { textChanges: text, changeIn: isStep ? stepChange && 'changes' in stepChange ? stepChange : undefined : thingPutBy(made) }
      : overParagraphs ? { replaced: overParagraphs.replaced }
      : isStep ? { isTextUnknown: true }
      : own && one.first === own.first && one.oldLast === own.oldLast ? { textChanges: text, replaced: replacedOf(made, last, shift, result) }
      // (a pasted table's cells: only the file knows which block they are in)
      : result.textChanges && one.first === one.oldLast && one.oldLast === one.newLast ? { textChanges: result.textChanges } : {}
    // what waits, and what is known of a file opened again, is numbered as the file before is: through the edit as it was given on that one, where it was
    const splices = givenBefore && 'block' in givenBefore ? null : changes?.map((one): FastDocViewSplice => {
      const { textChanges, changeIn, replaced } = textToldOf(one) as { textChanges?: FastDocViewTextChanges | 'none'; changeIn?: { block: number; changes: FastDocViewTextChanges }; replaced?: FastDocViewReplacedRange }
      return { first: one.first, oldLast: one.oldLast, newLast: one.newLast, replaced,
        textIn: (block) => changeIn?.block === block ? changeIn.changes : textChanges === undefined ? null : textChanges === 'none' || block === one.first ? textChanges : 'none' }
    }) ?? []
    if (givenBefore && 'block' in givenBefore && 'block' in action) {
      const added = own ? own.newLast - own.oldLast : 0, before = spliceOf(givenBefore, added), now = spliceOf(action, added)
      moveWaiting(waitingEdits, view, before)
      for (const { again } of views) if (again) throughEdit(again, before, now)
    } else {
      for (const splice of splices!) moveWaiting(waitingEdits, view, splice)
      if (!changes) moveWaiting(waitingEdits, view, null)
      for (const { again } of views) if (again) {
        for (const splice of splices!) throughEdit(again, null, splice)
        if (!changes) throughEdit(again, null, null)
      }
    }
    changes?.forEach((one, step) => copy?.noteContentChanged({ kind: 'blocks', version: result.version, ...one, ...textToldOf(one), origin: drawnAs?.origin, madeBy: madeBy ?? drawnAs?.origin,
      notesChanged: step === 0 && notesChanged, outlineKept, drawn: step === changes.length - 1 ? result.drawn ?? undefined : undefined }))
    // an edit made without its change told is between (isOneMissed): the content changed more than `madeBy` knows of
    if (!changes) copy?.noteContentChanged({ kind: 'all', version: result.version, blockCount: result.blockCount, notesChanged, origin: drawnAs?.origin, madeBy: isOneMissed ? undefined : madeBy ?? drawnAs?.origin, drawnShift: drawn ? drawnShift : undefined,
      cells: isOneMissed ? undefined : cellsOf(fileTold) })
    // (drawn whole: the headers with it, their text may be of a style that changed)
    const stories = changes && result.headerStories !== null ? result.headerStories ?? [] : null, othersShown = !changes || !!result.hasOtherHeaders
    if (othersShown || stories === null || stories.length > 0) copy?.noteContentChanged({ kind: 'headers', version: result.version, stories, othersShown })
    const others = [...views].filter((one) => one !== view)
    const unexpected = !whole && last >= 0 && drawn && result.blockCount !== before
    if (isStep) editTrail('undo / redo blocks', () => ({ action: action.action, changes: result.blocksChanged ?? null, whole: !changes }))
    if (!changes) editTrail('reload all', () => ({ action: action.action, reopened, testWhole, last, before, result: result.blockCount, isOneMissed, told: fileTold }))
    // a drawn edit the file counts otherwise than the view drew it: a bug (the live test fails on this error)
    if (unexpected) console.error('[notebooks] a drawn edit was counted otherwise by the file: the views are drawn whole again',
      { action, before, result: result.blockCount, copy: copy?.summary.blockCount ?? null, ahead: view.ahead })
    if (!changes || unexpected) {
      // A view with drawn edits still queued after this one is drawn whole only once the file has them all (the finally
      // in edit()): drawing it now from the file would drop rows and typing it drew and has not sent yet.
      const ready = [...views].filter((one) => {
        if (one.ahead <= (one === view && drawn ? 1 : 0)) return true
        one.stale = true
        return false
      })
      await reloadBlocks(ready)
    }
    // drawn by this view (a letter, an Enter, a join, lines typed over a selection): the others were told its blocks (noteContentChanged) and keep the rest
    else for (const one of changes) await redrawRange(one.first, one.oldLast, one.newLast, drawn ? others : views, drawn)
    editTiming(`views redrawn ${action.action}`, told)
    if (result.hasEdits) scheduleSave()
    scheduleJournalToDisk()
    return result
  }

  /** The copy's note version as the last edit reported it: a change tells the views to list the notes again. */
  let noteVersion: number | undefined
  /** Characters typed and deleted since a change last had the views read the outline and the lengths. */
  let typedSinceOutline = 0

  /** The note referenced `ordinal`-th in paragraph `block` (drawn, and its paragraphs' texts), after the edits queued before. */
  function noteText(block: number, ordinal: number): Promise<FastDocViewNoteText> {
    return enqueue(async () => {
      if (!summary.value) return NO_NOTE_TEXT
      return (await onOpenCopy((id) => fastDocViewNoteText(id, block, ordinal))).value
    })
  }

  /** The footnote and endnote properties (the "Footnote and Endnote" dialog), after the edits queued before; Word's defaults before the notebook is made. */
  function noteProperties(): Promise<FastDocViewNoteProperties> {
    return enqueue(async () => {
      if (!summary.value) return DEFAULT_NOTE_PROPERTIES
      return (await onOpenCopy((id) => fastDocViewNoteProperties(id))).value
    })
  }

  /** The headers and footers of the section holding `block`, after the edits queued before; none before the notebook is made. */
  function headerFooterState(block: number): Promise<FastDocViewHeaderFooterState> {
    return enqueue(async () => {
      if (!summary.value) return NO_HEADERS_FOOTERS
      return (await onOpenCopy((id) => fastDocViewHeaderFooterState(id, block))).value
    })
  }

  /** The header or footer `story` as it is edited in place, after the edits queued before. */
  function headerFooterText(story: number): Promise<FastDocViewHeaderFooterText> {
    return enqueue(async () => {
      if (!summary.value) return NO_HEADER_FOOTER_TEXT
      return (await onOpenCopy((id) => fastDocViewHeaderFooterText(id, story))).value
    })
  }

  /** Paragraph `block`'s resolved look (Home > Paragraph, the Paragraph dialog), after the edits queued before; null before the notebook is made. */
  function paragraphLooks(block: number, offset = 0, noteOrdinal = -1, partName?: string): Promise<FastDocViewParagraphLooks | null> {
    return enqueue(async () => {
      if (!summary.value) return null
      return (await onOpenCopy((id) => fastDocViewParagraphLooks(id, block, offset, noteOrdinal, partName))).value
    })
  }

  /** Home > Styles' gallery, after the edits queued before (a style the last edit added is in it); null before the notebook is made. */
  function quickStyles(): Promise<FastDocViewQuickStyle[] | null> {
    return enqueue(async () => {
      if (!summary.value) return null
      return (await onOpenCopy((id) => fastDocViewQuickStyles(id))).value
    })
  }

  /** The undo and redo steps (the ribbon's drop-downs), after the edits queued before. */
  function editHistory(): Promise<FastDocViewEditHistory> {
    return enqueue(async () => {
      if (!summary.value) return NO_EDIT_HISTORY
      return (await onOpenCopy((id) => fastDocViewEditHistory(id))).value
    })
  }

  /** Ctrl+S in `view`, which sent its typing before this, or `ready` is it on its way; the other windows' goes in too (VS Code: one model for all its editors). The save counts as asked for from now on. */
  function save(view: NotebookView, ready?: Promise<unknown>): Promise<void> {
    const count = typed.value
    const queued = () => { sentUpTo(count); return savedInTurn() }
    const others = [...views].filter((one) => one !== view)
    return whilePending(ready || others.length > 0 ? Promise.all([ready, ...others.map(async (one) => one.flush())]).then(queued)
      : queued())      // nothing to wait for: in the queue at once, before what is asked for next
  }
  const savedInTurn = () => enqueue(async () => { await saveNow() })

  /**
   * The notebook deleted, after the edits queued before (saved first: the Recycle Bin holds its last text). Refused: it
   * stays open as it was. Deleted: every view leaves it, and the next one that asks for this notebook starts a new one.
   * Answers the versions kept beside it, newest first: they stay, and the caller tells the user.
   */
  async function remove(permanent: boolean): Promise<string[]> {
    await sendTyped()      // what waits in another window goes first
    return enqueue(async () => {
      await journalWritten()
      if (!summary.value || !path) return []
      await saveNow()
      if (hasUnsavedEdits.value) throw new NotebookNotDeleted('busy')
      const id = summary.value.documentId
      const refused = await deleteNotebookFile(location.folder, path, permanent).catch(messageOf)
      if (refused) throw new NotebookNotDeleted(refused)
      deleted = true
      // the crash journal goes with the notebook (this closes the service's copy too)
      await fastDocViewEdit(id, { action: 'deleted' }).catch((error) => console.error('[notebooks] dropping the deleted notebook\'s journal failed', error))
      const held = copy
      copy = journalPlace = null
      summary.value = null
      forget()
      for (const view of [...views]) view.deleted()
      await held?.release().catch((error) => console.error('[notebooks] closing the deleted notebook failed', error))
      const kept = await fastDocViewKeptVersions(path, [], true).catch(() => [])
      keptVersionPaths.delete(path)
      return kept
    })
  }

  /** The saved file opened again: its copy is the one edited now (the undo history went over to it). */
  function adoptSaved(saved: FastDocViewSaveResult): void {
    // the copy's holders follow it to the new id (no reopen, no redraw)
    copy?.replace(saved.summary!)
    summary.value = saved.summary!
    fileStamp = saved.summary!.fileStamp ?? null
    if (!saved.historyKept) firstView()?.notify('undoDropped')      // the old text undo needs could not be kept (a full disk)
    hasUnsavedEdits.value = false      // the saved file holds the same paragraphs: their texts stay known
  }

  /** A save Word's lock refused: told once, tried again until it goes through. */
  let toldFileBusy = false

  /**
   * Writes the edits into the file now; the service reopens it (a new document id, the same blocks). Word saved the
   * file meanwhile: the user chooses whose version stays. Word holds the file: tried again in a few seconds. Answers whether the file holds this version now.
   */
  async function saveNow(): Promise<boolean> {
    await journalWritten()
    if (!summary.value || !hasUnsavedEdits.value) return true
    let saved: FastDocViewSaveResult
    isSaving = true
    try {
      saved = (await onOpenCopy((id) => fastDocViewSaveEdits(id))).value
      if (saved.changedOutside) {
        const isWritten = await resolveChangedOutside()
        toldFileBusy = false
        return isWritten
      }
    } catch (error) {
      if (!isFileBusy(error)) throw error
      if (!savesByItself()) {
        firstView()?.notify('fileBusyNotSaved')
        return false
      }
      if (!toldFileBusy) firstView()?.notify('fileBusy')
      toldFileBusy = true
      saveAgainLater()
      return false
    } finally { isSaving = false }
    toldFileBusy = false
    adoptSaved(saved)
    await onOpenCopy(() => startEditing(path!))      // (changed again since: opened again)
    return true
  }

  let nextSave: ReturnType<typeof setTimeout> | undefined
  /** One save waits at a time, whoever asks for it. */
  function saveAgainLater(): void {
    clearTimeout(nextSave)
    nextSave = setTimeout(() => { void whilePending(enqueue(saveAgain)).catch(reportSaveError) }, SAVE_RETRY_AFTER_MS)
  }

  /** The save after a refused one. What no view shows any more is let go then: a user's file once it is written, a notebook once its edits are safe. */
  async function saveAgain(): Promise<void> {
    if (!summary.value || !savesByItself()) return
    if (views.size > 0 || location.filePath) {
      await saveNow()
      if (views.size === 0 && !hasUnsavedEdits.value) await letGo()
      return
    }
    await saveNow().catch((error) => console.error('[notebooks] saving a held notebook failed', error))
    await letGoOnceSafe()
  }

  /** Save failures are told once, by the first view. */
  const reportSaveError = (error: unknown) => {
    const first = firstView()
    if (first) first.onSaveError(error)
    else console.error('[notebooks] save failed', error)
  }
  const scheduleSave = useDebounceFn(() => { if (savesByItself() && !savedElsewhere) void whilePending(savedInTurn()).catch(reportSaveError) }, SAVE_AFTER_MS)

  async function journalToDisk(): Promise<void> {
    if (summary.value && hasUnsavedEdits.value) await fastDocViewEdit(summary.value.documentId, { action: 'flush' })
  }
  /** A journal write to the disk under way (one at a time; the next is asked by the next edit's debounce). */
  let journalWriting: Promise<void> | null = null
  /**
   * The file is being written: the save closes the copy the journal belongs to, so a journal write that comes due waits for the
   * copy after it (VS Code: a save's discardBackup cancels the pending backup, workingCopyBackupTracker.ts; edits made
   * during the save schedule their own).
   */
  let isSaving = false
  /** The background journal write finished: a save, a discard, a removal or the last view's leaving waits for it first. */
  const journalWritten = (): Promise<void> => journalWriting ?? Promise.resolve()
  // Not in the edit queue: an undo or a key pressed meanwhile never waits for the disk (the first write also copies the
  // original). As VS Code's backups: their own IO queue (workingCopyBackupService.ts ioOperationQueues), scheduled after the
  // content changes (workingCopyBackupTracker.ts scheduleBackup), never in the edit path. The service writes beside the
  // edits: every edit made before the call is on the disk after it, one made meanwhile is the next write's.
  const scheduleJournalToDisk = useDebounceFn(() => {
    if (journalWriting || isSaving) { scheduleJournalToDisk(); return }
    journalWriting = journalToDisk()
      .catch((error) => console.error('[notebooks] writing the edit journal to the disk failed', error))
      .finally(() => { journalWriting = null })
  }, JOURNAL_TO_DISK_AFTER_MS, { maxWait: JOURNAL_TO_DISK_AT_MOST_MS })

  /**
   * A view found the copy `documentId` gone or changed on disk (a block read failed): the notebook brings it back, as
   * for its own calls - opened again (the journal keeps the edits), or the user asked when Word changed the file. The
   * views follow the copy it then holds (fastDocViewSharedOpens: retired / replaced). A copy already replaced: nothing.
   */
  function recover(documentId: string): Promise<void> {
    return enqueue(async () => {
      if (summary.value?.documentId !== documentId) return
      await onOpenCopy(isThere)
    })
  }

  /** The text and the clipboard HTML from [block, offset] to [endBlock, endOffset), after the edits queued before (copy / cut). */
  function selectionCopy(block: number, offset: number, endBlock: number, endOffset: number, sides?: FastDocViewSelectionSides): Promise<FastDocViewSelectionCopy> {
    return enqueue(() => copyNow(block, offset, endBlock, endOffset, sides))
  }
  async function copyNow(block: number, offset: number, endBlock: number, endOffset: number, sides?: FastDocViewSelectionSides): Promise<FastDocViewSelectionCopy> {
    return summary.value ? (await onOpenCopy((id) => fastDocViewSelectionCopy(id, block, offset, endBlock, endOffset, sides))).value : { text: '', html: '' }
  }

  /**
   * A find step on the copy as the edits queued before left it, in the same queue as the edits and the save (VS Code
   * searches the one text model, never a model being replaced): a save that reopens the file under a new id never has a
   * find on the old id in flight.
   */
  function find(options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number) {
    return enqueue(async () => {
      if (!summary.value) return { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }
      return (await onOpenCopy((id) => fastDocViewFind(id, options, fromBlock, maxBlocks))).value
    })
  }

  /** Where a find's matches are in the paragraphs `blocks`, as the edits queued before left them (in the same queue as `find`). */
  function findPlaces(options: FastDocViewFindOptions, blocks: readonly number[]) {
    return enqueue(async () => summary.value ? (await onOpenCopy((id) => fastDocViewFindPlaces(id, options, blocks))).value : [])
  }

  /** Consecutive blocks' texts for the page's own find, as the edits queued before left them (in the same queue as `find`). */
  function findTexts(fromBlock: number, maxBlocks: number, containing?: string) {
    return enqueue(async () => summary.value ? (await onOpenCopy((id) => fastDocViewFindTexts(id, fromBlock, maxBlocks, containing))).value
      : { texts: [], marks: [], edges: [], nextBlock: -1, reachedEnd: true })
  }

  /** A step of the page's own find, searched in the service (in the same queue as `find`): over soon (50 ms for a match, whatever it takes), so what is queued behind it goes on. */
  function findPlain(finder: string, find: FastDocViewPlainFind, ...range: [fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number, more?: FastDocViewPlainFindMore]) {
    return enqueue(async () => summary.value ? (await onOpenCopy((id) => fastDocViewFindPlain(id, finder, find, ...range))).value : { places: [], nextBlock: -1 })
  }

  /** Where the selected cells' text stands, as the edits queued before left it (in the same queue as `find`). */
  function cellPlaces(block: number, cells: number[], isCell: boolean) {
    return enqueue(async () => summary.value ? (await onOpenCopy((id) => fastDocViewCellPlaces(id, block, cells, isCell))).value : cells)
  }

  /** Resolves once every edit queued before has been made (and told to the copy's holders). */
  function settled(): Promise<void> {
    return enqueue(async () => {})
  }

  /** Every view drawn from the file again (after an IME composed in the DOM, or a drawn edit failed). */
  function reloadAll(): Promise<void> {
    return enqueue(async () => {
      if (summary.value) {
        await isThere(summary.value.documentId)      // a service that does not answer is told, not drawn from
        await reloadBlocks()
      }
      else for (const view of views) view.blocks.value = empty()
    })
  }

  return {
    summary, hasUnsavedEdits, isLoading,
    isUserFile: !!location.filePath, savesByItself, hasUnsaved, noteTyped, inputsWait, keepRecovered,
    /** The user was told where the rescued edits are. */
    rescuedTold: () => { if (path) rescuedPaths.delete(path) },
    attach, detach, edit, drawLocally, save, saveHeld, saveAs, discard, revertToFile, takeBack, leave, remove, paragraphText, knownText, reloadAll, recover, selectionCopy, noteText, noteProperties, headerFooterState, headerFooterText, paragraphLooks, quickStyles, editHistory, find, findPlaces, findPlain, cellPlaces, findTexts, settled,
    filePath: () => path,
    afterPendingSave,
    isSaved: () => !hasUnsaved() && !pendingSave,
    isReplacing: () => replacesWaiting > 0,
    opens: () => opens,
  }
}

/**
 * One window's view of a notebook (the notebook editor): its own drawn blocks over the document it shares with every
 * other window showing the same notebook.
 */
export function useNotebookDocument() {
  const blocks = ref<NotebookBlock[]>([])
  const view: NotebookView = {
    blocks,
    beforeRedraw: () => {},
    flush: () => Promise.resolve(),
    onSaveError: (error) => console.error('[notebooks] save failed', error),
    keepMineOverChangedFile: () => true,
    keptAsCopy: () => {},
    notify: () => {},
    deleted: () => {},
    hasInputsWaiting: false,
    ahead: 0,
    stale: false,
    failed: false,
    discarded: false,
  }
  /** This window's find, among those of the others on the same copy; a Replace All that reads its matches first is one of its own: another find may be typed meanwhile. */
  const finder = crypto.randomUUID()
  const shared = shallowRef<SharedNotebook | null>(null)
  let sharedKey: string | null = null

  function current(): SharedNotebook {
    if (!shared.value) throw new Error('No notebook is open.')
    return shared.value
  }

  /**
   * Shows the notebook of `where` (the file when it exists, else an empty page); the one shown before is let go (a
   * failed save of it is told, and does not stop this). A failed open leaves the view on no notebook, so asking again retries.
   */
  async function load(where: NotebookLocation): Promise<void> {
    const key = keyOf(where)
    if (key === sharedKey) return
    const previous = shared.value
    shared.value = null
    sharedKey = key
    if (previous) await previous.detach(view)    // its queued edits ran on these blocks: emptied only after
    if (sharedKey !== key) return                // another notebook was asked for meanwhile
    blocks.value = []
    view.ahead = 0
    view.stale = false
    view.failed = false
    const next = acquire(where)
    shared.value = next
    try {
      await next.attach(view)
    } catch (error) {
      if (sharedKey === key) {
        sharedKey = null
        shared.value = null
        Promise.resolve(next.detach(view)).catch((caught) => console.error('[Notebooks] detaching a failed shared copy failed', caught))
      }
      throw error
    }
  }

  /** The view closes: the document is saved and let go when no other view shows it. */
  async function close(): Promise<void> {
    const previous = shared.value
    shared.value = null
    sharedKey = null
    if (previous) await previous.detach(view)
    blocks.value = []
  }

  return {
    blocks,
    summary: computed(() => shared.value?.summary.value ?? null),
    hasUnsavedEdits: computed(() => shared.value?.hasUnsaved() ?? false),
    isLoading: computed(() => shared.value?.isLoading.value ?? false),
    load, close,
    edit: (action: FastDocViewEditAction, drawn?: NotebookDrawnEdit, madeBy?: unknown, atTurn?: () => FastDocViewEditAction | null, beforeEdit?: FastDocViewBeforeEdit) => current().edit(view, action, drawn, madeBy, atTurn, beforeEdit),
    drawLocally: (first: number, removed: number, added: number, texts: [number, string][]) =>
      current().drawLocally(view, first, removed, added, texts),
    isSaved: () => shared.value?.isSaved() ?? true,
    /** A replace is asked for and not over: what is asked after it waits. */
    isReplacing: () => shared.value?.isReplacing() ?? false,
    save: (ready?: Promise<unknown>) => shared.value?.save(view, ready) ?? Promise.resolve(ready).then(() => {}),
    /** Whether the file holds every edit now. */
    saveHeld: async (ready?: Promise<unknown>) => await (shared.value?.saveHeld(ready) ?? ready) === 'written',
    saveAs: (targetPath: string) => current().saveAs(targetPath),
    revertToFile: () => shared.value?.revertToFile() ?? Promise.resolve(),
    leave: () => shared.value?.leave() ?? Promise.resolve(),
    keepRecovered: () => shared.value?.keepRecovered(),
    rescuedTold: () => shared.value?.rescuedTold(),
    noteTyped: (composing: boolean) => shared.value?.noteTyped(composing),
    inputsWait: (areWaiting: boolean) => shared.value?.inputsWait(view, areWaiting),
    remove: (permanent: boolean) => shared.value?.remove(permanent) ?? Promise.resolve([]),
    paragraphText: (index: number, keepsCodes?: boolean) => current().paragraphText(view, index, keepsCodes),
    knownText: (index: number) => shared.value?.knownText(view, index),
    reloadAll: () => shared.value?.reloadAll() ?? Promise.resolve(),
    filePath: () => shared.value?.filePath() ?? null,
    opens: () => shared.value?.opens() ?? 0,
    /** The copy `documentId` failed a view's read (gone, changed on disk): brought back by the notebook (see recover). */
    recover: (documentId: string) => shared.value?.recover(documentId) ?? Promise.resolve(),
    selectionCopy: (block: number, offset: number, endBlock: number, endOffset: number, sides?: FastDocViewSelectionSides) =>
      shared.value?.selectionCopy(block, offset, endBlock, endOffset, sides) ?? Promise.resolve({ text: '', html: '' }),
    noteText: (block: number, ordinal: number) => shared.value?.noteText(block, ordinal) ?? Promise.resolve(NO_NOTE_TEXT),
    noteProperties: () => shared.value?.noteProperties() ?? Promise.resolve(DEFAULT_NOTE_PROPERTIES),
    headerFooterState: (block: number) => shared.value?.headerFooterState(block) ?? Promise.resolve(NO_HEADERS_FOOTERS),
    headerFooterText: (story: number) => shared.value?.headerFooterText(story) ?? Promise.resolve(NO_HEADER_FOOTER_TEXT),
    paragraphLooks: (block: number, offset?: number, noteOrdinal?: number, partName?: string) => shared.value?.paragraphLooks(block, offset, noteOrdinal, partName) ?? Promise.resolve(null),
    quickStyles: () => shared.value?.quickStyles() ?? Promise.resolve(null),
    editHistory: () => shared.value?.editHistory() ?? Promise.resolve(NO_EDIT_HISTORY),
    settled: () => shared.value?.settled() ?? Promise.resolve(),
    find: (options: FastDocViewFindOptions, fromBlock: number, maxBlocks: number) =>
      shared.value?.find(options, fromBlock, maxBlocks) ?? Promise.resolve({ hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true }),
    findPlaces: (options: FastDocViewFindOptions, blocks: readonly number[]) => shared.value?.findPlaces(options, blocks) ?? Promise.resolve([]),
    findPlain: (find: FastDocViewPlainFind, fromBlock: number, fromOffset: number, endBlock: number, endOffset: number, limit: number, more?: FastDocViewPlainFindMore) =>
      shared.value?.findPlain(more?.replaceText === undefined ? finder : `${finder} replace`, find, fromBlock, fromOffset, endBlock, endOffset, limit, more) ?? Promise.resolve({ places: [], nextBlock: -1 }),
    cellPlaces: (block: number, cells: number[], isCell: boolean) => shared.value?.cellPlaces(block, cells, isCell) ?? Promise.resolve(cells),
    findTexts: (fromBlock: number, maxBlocks: number, containing?: string) => shared.value?.findTexts(fromBlock, maxBlocks, containing) ?? Promise.resolve({ texts: [], marks: [], edges: [], nextBlock: -1, reachedEnd: true }),
    /** A view drawing no blocks (FastDocViewPage's editor): how it counts its edits' shapes, and its redraw from the file. */
    attachDrawer: (hooks: { shapeOf: NotebookView['shapeOf']; shownRange?: NotebookView['shownRange']; beforeRedraw: () => void; opensAgain?: NotebookView['opensAgain']; placeLost?: NotebookView['placeLost']; redrawn: () => void; flush: () => Promise<void>; isBusy?: () => boolean }) => {
      view.shapeOf = hooks.shapeOf
      view.shownRange = hooks.shownRange
      view.beforeRedraw = hooks.beforeRedraw
      view.opensAgain = hooks.opensAgain
      view.placeLost = hooks.placeLost
      view.flush = hooks.flush
      view.isBusy = hooks.isBusy
      view.redrawn = hooks.redrawn
    },
    onSaveFailed: (handler: (error: unknown) => void) => { view.onSaveError = handler },
    onBeforeRedraw: (handler: () => void) => { view.beforeRedraw = handler },
    /** Word saved the file while edits are held: `ask` returns true to keep this version, false to take the file's. */
    onChangedOutside: (ask: () => boolean, keptAsCopy: NotebookView['keptAsCopy']) => {
      view.keepMineOverChangedFile = ask
      view.keptAsCopy = keptAsCopy
    },
    onDeleted: (handler: () => void) => { view.deleted = handler },
    onNotice: (handler: NotebookView['notify']) => { view.notify = handler },
  }
}
