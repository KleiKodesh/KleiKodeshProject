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
 */
import { computed, ref, shallowRef, type Ref } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { fastDocViewApi, isFastDocViewSourceChangedError, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import {
  fastDocViewEdit, fastDocViewParagraphText, fastDocViewSaveEdits, notebookFile,
  type FastDocViewEditAction, type FastDocViewEditResult,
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
}

/** A typing edit not sent: an earlier one failed, so its offsets count text the file does not hold (the page redraws). */
export class NotebookTypingSkipped extends Error {}

const BLOCKS_PER_REQUEST = 100
const SAVE_AFTER_MS = 2000
const JOURNAL_TO_DISK_AFTER_MS = 1000

/** One window's view of a notebook: the blocks it draws, and what it does before they are drawn again. */
interface NotebookView {
  blocks: Ref<NotebookBlock[]>
  /** Sends typing the view drew and did not send yet, so a redraw does not wipe it. */
  beforeRedraw: () => void
  onSaveError: (error: unknown) => void
  /** Edits this view drew that the file does not hold yet: its blocks are ahead of the file by these. */
  ahead: number
  /** To be drawn whole once the file holds its edits (another view's edit changed blocks while it was ahead). */
  stale: boolean
  /** A drawn edit of this view failed: its next ones are skipped until it is drawn from the file again. */
  failed: boolean
}

interface DrawnBlock { index: number; kind: string; html: string }

let nextKey = 0
const block = (kind: string, html: string): NotebookBlock => ({ kind, html, key: nextKey++ })
const empty = (): NotebookBlock[] => [block('paragraph', '')]

const sharedNotebooks = new Map<string, SharedNotebook>()
const keyOf = (where: NotebookLocation) => [where.folder, ...where.categoryPath, where.title].join('\u0001')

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

function createSharedNotebook(location: NotebookLocation, forget: () => void) {
  const summary = shallowRef<FastDocViewSummary | null>(null)
  const hasUnsavedEdits = ref(false)
  const isLoading = ref(false)
  const views = new Set<NotebookView>()
  let path: string | null = null
  /** Whether the file was looked for (open, or found missing: an empty page until the first edit). */
  let located = false
  /** Paragraph texts by block number as the file holds them - or, for paragraphs a view drew ahead, as they will be. */
  const paragraphTexts = new Map<number, string>()
  let queue: Promise<unknown> = Promise.resolve()

  /** Another view than `view` drew edits the file does not hold yet: the cached texts are that view's, not the file's. */
  const othersAhead = (view: NotebookView) => [...views].some((one) => one !== view && one.ahead > 0)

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
      if (!located) {
        isLoading.value = true
        try {
          const file = await notebookFile(location.folder, location.categoryPath, location.title, false)
          path = file.path
          located = true
          if (file.exists) { await openFile(file.path); return }
        } finally {
          isLoading.value = false
        }
      }
      if (summary.value) await reloadBlocks(await blockCount(), [view])
      else view.blocks.value = empty()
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
    if (views.size > 0) return Promise.resolve()
    return enqueue(async () => {
      if (views.size > 0) return               // opened again meanwhile: it stays open
      const open = summary.value
      try {
        if (open) await saveNow()
      } catch (error) {
        view.onSaveError(error)
      } finally {
        if (open) {
          const id = summary.value?.documentId ?? open.documentId     // a save reopens: a new id
          summary.value = null
          await fastDocViewApi.close(id).catch((error) => console.error('[notebooks] closing the document failed', error))
        }
        located = false
        paragraphTexts.clear()
        if (views.size === 0) forget()
      }
    })
  }

  async function openFile(filePath: string): Promise<void> {
    const opened = await fastDocViewApi.open(filePath)
    summary.value = opened
    const started = await fastDocViewEdit(opened.documentId, { action: 'start' })
    hasUnsavedEdits.value = started.hasEdits
    if (started.hasEdits) scheduleSave()
    await reloadBlocks(started.blockCount)
  }

  async function blockCount(): Promise<number> {
    return (await fastDocViewEdit(summary.value!.documentId, { action: 'flush' })).blockCount
  }

  /** Every block of `targets` drawn again (the count changed, a recovery, undo): notebooks are small, read in windows of 100. */
  async function reloadBlocks(count: number, targets: Iterable<NotebookView> = views): Promise<void> {
    const list = [...targets]
    if (list.length === 0) return
    for (const view of list) view.beforeRedraw()
    const id = summary.value!.documentId
    const drawn: DrawnBlock[] = []
    for (let first = 0; first < count; first += BLOCKS_PER_REQUEST)
      drawn.push(...await fastDocViewApi.blocks(id, first, Math.min(BLOCKS_PER_REQUEST, count - first)))
    for (const view of list) {
      view.blocks.value = drawn.map((one) => block(one.kind, one.html))
      view.failed = false
      view.stale = false
    }
    if (list.length === views.size) paragraphTexts.clear()
  }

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
    if (!textsKnown) {
      if (newLast !== oldLast) paragraphTexts.clear()        // the blocks after moved: their numbers changed
      else for (let index = first; index <= oldLast; index++) paragraphTexts.delete(index)
    }
    const list = caughtUp(targets)
    if (list.length === 0) return
    for (const view of list) view.beforeRedraw()
    const count = newLast - first + 1
    const drawn = count > 0 ? await fastDocViewApi.blocks(summary.value!.documentId, first, count) : []
    for (const view of list) view.blocks.value.splice(first, oldLast - first + 1, ...drawn.map((one) => block(one.kind, one.html)))
  }

  /** `view` draws an Enter or a join itself: its blocks [first, first + removed) become `html`; `texts` the new paragraphs' texts. */
  function drawLocally(view: NotebookView, first: number, removed: number, html: { kind: string; html: string }[], texts: [number, string][]): void {
    paragraphTexts.clear()
    for (const [index, text] of texts) paragraphTexts.set(index, text)
    view.blocks.value.splice(first, removed, ...html.map((one) => block(one.kind, one.html)))
  }

  /** The paragraph's text as the service counts edit offsets ('' for a notebook not made yet), after the edits queued before it. */
  function paragraphText(view: NotebookView, index: number): Promise<string> {
    const known = knownText(view, index)
    if (known !== undefined) return Promise.resolve(known)
    return enqueue(async () => {
      if (!summary.value) return ''
      // another view's drawn edits still to come: the cache holds its texts, so the file is asked (and not cached)
      if (othersAhead(view)) return fastDocViewParagraphText(summary.value.documentId, index)
      let text = paragraphTexts.get(index)
      if (text === undefined) {
        text = await fastDocViewParagraphText(summary.value.documentId, index)
        paragraphTexts.set(index, text)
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

  /** The last block an edit changes, counted in `view` before it: a join takes the next paragraph and the markup before it. */
  function lastBlockOf(view: NotebookView, action: FastDocViewEditAction): number {
    const blocks = view.blocks.value
    switch (action.action) {
      case 'text': case 'split': return action.block
      case 'replace': return action.endBlock
      case 'join': {
        let next = action.block + 1
        while (blocks[next]?.kind === 'other') next++
        return Math.min(next, blocks.length - 1)
      }
      default: return -1
    }
  }

  /**
   * Applies one edit made in `view` (making the notebook first when this is its first), then draws what changed.
   * `drawn`: `view` has drawn it already (typing: the paragraph's new text; an Enter or a join: after `drawLocally`).
   */
  function edit(view: NotebookView, action: FastDocViewEditAction, drawn?: { text?: string }): Promise<FastDocViewEditResult> {
    if (drawn?.text !== undefined && action.action === 'text') paragraphTexts.set(action.block, drawn.text)
    // Counted now, not when the edit's turn comes: the view may draw later edits (an Enter, a join) before then.
    const shape = { before: view.blocks.value.length, last: lastBlockOf(view, action) }
    if (drawn) view.ahead++
    return enqueue(async () => {
      try {
        if (drawn && view.failed) throw new NotebookTypingSkipped('An earlier typing edit failed.')
        return await applyEdit(view, action, !!drawn, shape)
      } catch (error) {
        if (drawn) {
          view.failed = true
          paragraphTexts.clear()
        }
        throw error
      } finally {
        if (drawn) view.ahead--
        // the file has caught up with this view: drawn whole when another view's edit changed blocks meanwhile
        if (view.ahead === 0 && view.stale && views.has(view) && summary.value)
          await reloadBlocks(await blockCount(), [view]).catch((error) => console.error('[notebooks] drawing the notebook again failed', error))
      }
    })
  }

  /**
   * `shape`: the view's block count and the edit's last block when it was made (for a drawn edit: after the view drew
   * it, so the file must reach that count). Edits the view drew later are not in the file yet: not counted here.
   */
  async function applyEdit(view: NotebookView, action: FastDocViewEditAction, drawn: boolean,
                           shape: { before: number; last: number }): Promise<FastDocViewEditResult> {
    let { before, last } = shape
    if (!summary.value) {
      if (drawn) throw new Error('An edit was drawn before its notebook was made.')
      const file = await notebookFile(location.folder, location.categoryPath, location.title, true)
      path = file.path
      located = true
      await openFile(file.path)
      before = view.blocks.value.length          // the notebook just made, drawn from its file
      last = views.has(view) ? lastBlockOf(view, action) : -1
    }
    let reopened = false
    let result: FastDocViewEditResult
    try {
      result = await fastDocViewEdit(summary.value!.documentId, action)
    } catch (error) {
      // Closed for idling, or the file changed on disk (Word saved it): open it again - the journal brings back
      // edits not saved yet (a file changed outside wins over them) - and make the edit on what is there now.
      if (!isFastDocViewSourceChangedError(error) || !path) throw error
      await openFile(path)
      reopened = true
      result = await fastDocViewEdit(summary.value!.documentId, action)
    }
    hasUnsavedEdits.value = result.hasEdits
    const others = [...views].filter((one) => one !== view)
    if (reopened || last < 0 || (drawn && result.blockCount !== before)) await reloadBlocks(result.blockCount)
    else if (!drawn && 'block' in action) await redrawRange(action.block, last, last + result.blockCount - before, views)
    else if (action.action === 'text') await redrawRange(action.block, action.block, action.block, others, true)
    else await reloadBlocks(result.blockCount, caughtUp(others))      // an Enter or a join another view drew
    if (result.hasEdits) scheduleSave()
    scheduleJournalToDisk()
    return result
  }

  function save(): Promise<void> {
    return enqueue(saveNow)
  }

  /** Writes the edits into the file now; the service reopens it (a new document id, the same blocks). */
  async function saveNow(): Promise<void> {
    if (!summary.value || !hasUnsavedEdits.value) return
    summary.value = await fastDocViewSaveEdits(summary.value.documentId)
    hasUnsavedEdits.value = false      // the saved file holds the same paragraphs: their texts stay known
    const started = await fastDocViewEdit(summary.value.documentId, { action: 'start' })
    const stale = [...views].filter((view) => view.ahead === 0 && view.blocks.value.length !== started.blockCount)
    if (stale.length > 0) await reloadBlocks(started.blockCount, stale)
  }

  /** Save failures are told once, by the first view. */
  const reportSaveError = (error: unknown) => {
    const first = views.values().next().value as NotebookView | undefined
    if (first) first.onSaveError(error)
    else console.error('[notebooks] save failed', error)
  }
  const scheduleSave = useDebounceFn(() => { void save().catch(reportSaveError) }, SAVE_AFTER_MS)

  const scheduleJournalToDisk = useDebounceFn(() => {
    void enqueue(async () => {
      if (summary.value && hasUnsavedEdits.value) await fastDocViewEdit(summary.value.documentId, { action: 'flush' })
    }).catch((error) => console.error('[notebooks] writing the edit journal to the disk failed', error))
  }, JOURNAL_TO_DISK_AFTER_MS)

  /** Every view drawn from the file again (after an IME composed in the DOM, or a drawn edit failed). */
  function reloadAll(): Promise<void> {
    return enqueue(async () => {
      if (summary.value) await reloadBlocks(await blockCount())
      else for (const view of views) view.blocks.value = empty()
    })
  }

  return {
    summary, hasUnsavedEdits, isLoading,
    attach, detach, edit, drawLocally, save, paragraphText, knownText, reloadAll,
    filePath: () => path,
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
    onSaveError: (error) => console.error('[notebooks] save failed', error),
    ahead: 0,
    stale: false,
    failed: false,
  }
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
        void next.detach(view)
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
    hasUnsavedEdits: computed(() => shared.value?.hasUnsavedEdits.value ?? false),
    isLoading: computed(() => shared.value?.isLoading.value ?? false),
    load, close,
    edit: (action: FastDocViewEditAction, drawn?: { text?: string }) => current().edit(view, action, drawn),
    drawLocally: (first: number, removed: number, html: { kind: string; html: string }[], texts: [number, string][]) =>
      current().drawLocally(view, first, removed, html, texts),
    save: () => shared.value?.save() ?? Promise.resolve(),
    paragraphText: (index: number) => current().paragraphText(view, index),
    knownText: (index: number) => shared.value?.knownText(view, index),
    reloadAll: () => shared.value?.reloadAll() ?? Promise.resolve(),
    filePath: () => shared.value?.filePath() ?? null,
    onSaveFailed: (handler: (error: unknown) => void) => { view.onSaveError = handler },
    onBeforeRedraw: (handler: () => void) => { view.beforeRedraw = handler },
  }
}
