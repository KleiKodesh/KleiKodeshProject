/**
 * One notebook's document: the .docx under the notebooks folder, opened in FastDocView and edited through the
 * service (FastDocView docs/EDITING-PLAN.md). Nothing is written until the first edit: the file and its folders
 * are made then (`notebookFile` with create). Edits run one at a time, in order (a fast typist's keys queue up);
 * the file is saved 2 s after the last one (Word-compatible package swapped in), at once on Ctrl+S and on close.
 * A crash journal beside the app keeps unsaved edits; the next open replays them ("start").
 */
import { ref, shallowRef } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { fastDocViewApi, isFastDocViewSourceChangedError, type FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import {
  fastDocViewEdit, fastDocViewParagraphText, fastDocViewSaveEdits, notebookFile,
  type FastDocViewEditAction, type FastDocViewEditResult,
} from '@/webview-host/notebooksApi'

export interface NotebookBlock {
  kind: string
  html: string
}

export interface NotebookLocation {
  folder: string
  categoryPath: string[]
  title: string
}

const BLOCKS_PER_REQUEST = 100
const SAVE_AFTER_MS = 2000

export function useNotebookDocument() {
  const summary = shallowRef<FastDocViewSummary | null>(null)
  /** The blocks as drawn; a notebook not made yet shows one empty paragraph. */
  const blocks = ref<NotebookBlock[]>([])
  const hasUnsavedEdits = ref(false)
  const isLoading = ref(false)
  let location: NotebookLocation | null = null
  let path: string | null = null
  const paragraphTexts = new Map<number, string>()
  let queue: Promise<unknown> = Promise.resolve()

  const EMPTY: NotebookBlock[] = [{ kind: 'paragraph', html: '' }]

  /**
   * Shows the notebook of `where`: the file when it exists, else an empty page (nothing written yet). In the edit queue,
   * after the edits made before it (they go to the notebook they were made in, which is saved and closed first).
   */
  function load(where: NotebookLocation): Promise<void> {
    return enqueue(async () => {
      await closeNow()
      location = where
      isLoading.value = true
      try {
        const file = await notebookFile(where.folder, where.categoryPath, where.title, false)
        path = file.path
        if (!file.exists) { blocks.value = [...EMPTY]; return }
        await openFile(file.path)
      } finally {
        isLoading.value = false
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

  /** Every block drawn again (the count changed, or a recovery): notebooks are small, read in windows of 100. */
  async function reloadBlocks(count: number): Promise<void> {
    const id = summary.value!.documentId
    const next: NotebookBlock[] = []
    for (let first = 0; first < count; first += BLOCKS_PER_REQUEST) {
      const window = await fastDocViewApi.blocks(id, first, Math.min(BLOCKS_PER_REQUEST, count - first))
      for (const block of window) next[block.index] = { kind: block.kind, html: block.html }
    }
    paragraphTexts.clear()
    blocks.value = next
  }

  async function reloadBlock(index: number): Promise<void> {
    const [block] = await fastDocViewApi.blocks(summary.value!.documentId, index, 1)
    paragraphTexts.delete(index)
    if (block) blocks.value[block.index] = { kind: block.kind, html: block.html }
  }

  /** The paragraph's text as the service counts edit offsets ('' for a notebook not made yet). */
  async function paragraphText(index: number): Promise<string> {
    if (!summary.value) return ''
    let text = paragraphTexts.get(index)
    if (text === undefined) {
      text = await fastDocViewParagraphText(summary.value.documentId, index)
      paragraphTexts.set(index, text)
    }
    return text
  }

  /** Runs `work` after every edit queued before it. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  /** Applies one edit (making the notebook first when this is its first), then draws what changed. */
  function edit(action: FastDocViewEditAction): Promise<FastDocViewEditResult> {
    return enqueue(async () => {
      if (!summary.value) {
        if (!location) throw new Error('No notebook is open.')
        const file = await notebookFile(location.folder, location.categoryPath, location.title, true)
        path = file.path
        await openFile(file.path)
      }
      const before = blocks.value.length
      let result: FastDocViewEditResult
      try {
        result = await fastDocViewEdit(summary.value!.documentId, action)
      } catch (error) {
        // Closed for idling, or the file changed on disk (Word saved it): open it again - the journal brings back
        // edits not saved yet (a file changed outside wins over them) - and make the edit on what is there now.
        if (!isFastDocViewSourceChangedError(error) || !path) throw error
        await openFile(path)
        result = await fastDocViewEdit(summary.value!.documentId, action)
      }
      hasUnsavedEdits.value = result.hasEdits
      if (result.blockCount !== before || action.action === 'undo' || action.action === 'redo') await reloadBlocks(result.blockCount)
      else if (result.caretBlock >= 0) await reloadBlock(result.caretBlock)
      if (result.hasEdits) scheduleSave()
      return result
    })
  }

  /** Writes the edits into the file now; the service reopens it (a new document id, the same blocks). */
  function save(): Promise<void> {
    return enqueue(saveNow)
  }

  async function saveNow(): Promise<void> {
    if (!summary.value || !hasUnsavedEdits.value) return
    summary.value = await fastDocViewSaveEdits(summary.value.documentId)
    hasUnsavedEdits.value = false
    paragraphTexts.clear()
    const started = await fastDocViewEdit(summary.value.documentId, { action: 'start' })
    if (started.blockCount !== blocks.value.length) await reloadBlocks(started.blockCount)
  }

  const scheduleSave = useDebounceFn(() => { void save().catch((error) => onSaveError(error)) }, SAVE_AFTER_MS)
  let onSaveError: (error: unknown) => void = (error) => console.error('[notebooks] save failed', error)

  /** Saves what is unsaved and lets the document go (after the edits queued before it). */
  function close(): Promise<void> {
    return enqueue(closeNow)
  }

  async function closeNow(): Promise<void> {
    const open = summary.value
    if (open) {
      try { await saveNow() } finally {
        const id = summary.value?.documentId ?? open.documentId     // a save reopens: a new id
        summary.value = null
        await fastDocViewApi.close(id).catch((error) => console.error('[notebooks] closing the document failed', error))
      }
    }
    blocks.value = []
    paragraphTexts.clear()
    path = null
    location = null
  }

  /** Every block drawn from the file again (after an IME composed in the DOM). */
  function reloadAll(): Promise<void> {
    return enqueue(async () => {
      if (summary.value) await reloadBlocks(blocks.value.length)
      else blocks.value = [...EMPTY]
    })
  }

  return {
    summary, blocks, hasUnsavedEdits, isLoading,
    load, edit, save, close, paragraphText, reloadAll,
    filePath: () => path,
    onSaveFailed: (handler: (error: unknown) => void) => { onSaveError = handler },
  }
}
