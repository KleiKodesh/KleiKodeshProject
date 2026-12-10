/**
 * One notebook's document: the .docx under the notebooks folder, opened in FastDocView and edited through the
 * service (FastDocView docs/EDITING-PLAN.md). Nothing is written until the first edit: the file and its folders
 * are made then (`notebookFile` with create). Edits run one at a time, in order. Typing is drawn by the page first
 * and sent after (`edit` with the text the page shows): only edits the page cannot draw (Enter, joins, undo) draw
 * blocks again from the file. The file is saved 2 s after the last edit (Word-compatible package swapped in), at
 * once on Ctrl+S and on close; the crash journal beside the app is forced to the disk 1 s after the last edit
 * (VS Code writes its backups 1 s after a change) and the next open replays it ("start").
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
  /** New on every drawing from the file: the element is made again, so text the page drew ahead never stays. */
  key: number
}

export interface NotebookLocation {
  folder: string
  categoryPath: string[]
  title: string
}

const BLOCKS_PER_REQUEST = 100
/** A typing edit not sent: an earlier one failed, so its offsets count text the file does not hold (the page redraws). */
export class NotebookTypingSkipped extends Error {}

const SAVE_AFTER_MS = 2000
const JOURNAL_TO_DISK_AFTER_MS = 1000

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
  /** A typing edit failed: the ones queued after it are skipped until the blocks are drawn from the file again. */
  let typingFailed = false
  /** Called before blocks are drawn again: the page sends typing it drew and did not send yet, so it is not wiped. */
  let beforeRedraw: () => void = () => {}

  let nextKey = 0
  const block = (kind: string, html: string): NotebookBlock => ({ kind, html, key: nextKey++ })
  const empty = (): NotebookBlock[] => [block('paragraph', '')]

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
        if (!file.exists) { blocks.value = empty(); return }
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
    beforeRedraw()
    const id = summary.value!.documentId
    const next: NotebookBlock[] = []
    for (let first = 0; first < count; first += BLOCKS_PER_REQUEST) {
      const window = await fastDocViewApi.blocks(id, first, Math.min(BLOCKS_PER_REQUEST, count - first))
      for (const drawn of window) next[drawn.index] = block(drawn.kind, drawn.html)
    }
    paragraphTexts.clear()
    typingFailed = false
    blocks.value = next
  }

  async function reloadBlock(index: number): Promise<void> {
    beforeRedraw()
    const [drawn] = await fastDocViewApi.blocks(summary.value!.documentId, index, 1)
    paragraphTexts.delete(index)
    if (drawn) blocks.value[drawn.index] = block(drawn.kind, drawn.html)
  }

  /**
   * The paragraph's text as the service counts edit offsets ('' for a notebook not made yet). Read after the edits
   * queued before it, so it is never older than what the page sent.
   */
  function paragraphText(index: number): Promise<string> {
    const known = knownText(index)
    if (known !== undefined) return Promise.resolve(known)
    return enqueue(async () => {
      if (!summary.value) return ''
      let text = paragraphTexts.get(index)
      if (text === undefined) {
        text = await fastDocViewParagraphText(summary.value.documentId, index)
        paragraphTexts.set(index, text)
      }
      return text
    })
  }

  /** The paragraph's text when known without asking the service (the page types into it only then); '' before the notebook is made. */
  function knownText(index: number): string | undefined {
    return summary.value ? paragraphTexts.get(index) : ''
  }

  /** Runs `work` after every edit queued before it. */
  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = queue.then(work, work)
    queue = run.catch(() => undefined)
    return run
  }

  /**
   * Applies one edit (making the notebook first when this is its first), then draws what changed. `drawnText`: a
   * "text" edit the page has already drawn (typing), whose paragraph now shows this text: it is not drawn again.
   */
  function edit(action: FastDocViewEditAction, drawnText?: string): Promise<FastDocViewEditResult> {
    if (drawnText !== undefined && action.action === 'text') paragraphTexts.set(action.block, drawnText)
    return enqueue(async () => {
      if (drawnText !== undefined && typingFailed) throw new NotebookTypingSkipped('An earlier typing edit failed.')
      try {
        return await applyEdit(action, drawnText)
      } catch (error) {
        if (drawnText !== undefined) {
          typingFailed = true
          paragraphTexts.clear()
        }
        throw error
      }
    })
  }

  async function applyEdit(action: FastDocViewEditAction, drawnText: string | undefined): Promise<FastDocViewEditResult> {
    if (!summary.value) {
      if (!location) throw new Error('No notebook is open.')
      if (drawnText !== undefined) throw new Error('Typing was drawn before its notebook was made.')
      const file = await notebookFile(location.folder, location.categoryPath, location.title, true)
      path = file.path
      await openFile(file.path)
    }
    let reopened = false
    const before = blocks.value.length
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
    if (result.blockCount !== before || reopened || action.action === 'undo' || action.action === 'redo') await reloadBlocks(result.blockCount)
    else if (result.caretBlock >= 0 && drawnText === undefined) await reloadBlock(result.caretBlock)
    if (result.hasEdits) scheduleSave()
    scheduleJournalToDisk()
    return result
  }

  /** Writes the edits into the file now; the service reopens it (a new document id, the same blocks). */
  function save(): Promise<void> {
    return enqueue(saveNow)
  }

  async function saveNow(): Promise<void> {
    if (!summary.value || !hasUnsavedEdits.value) return
    summary.value = await fastDocViewSaveEdits(summary.value.documentId)
    hasUnsavedEdits.value = false      // the saved file holds the same paragraphs: their texts stay known
    const started = await fastDocViewEdit(summary.value.documentId, { action: 'start' })
    if (started.blockCount !== blocks.value.length) await reloadBlocks(started.blockCount)
  }

  const scheduleSave = useDebounceFn(() => { void save().catch((error) => onSaveError(error)) }, SAVE_AFTER_MS)
  let onSaveError: (error: unknown) => void = (error) => console.error('[notebooks] save failed', error)

  const scheduleJournalToDisk = useDebounceFn(() => {
    void enqueue(async () => {
      if (summary.value && hasUnsavedEdits.value) await fastDocViewEdit(summary.value.documentId, { action: 'flush' })
    }).catch((error) => console.error('[notebooks] writing the edit journal to the disk failed', error))
  }, JOURNAL_TO_DISK_AFTER_MS)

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
      else blocks.value = empty()
    })
  }

  return {
    summary, blocks, hasUnsavedEdits, isLoading,
    load, edit, save, close, paragraphText, knownText, reloadAll,
    filePath: () => path,
    onSaveFailed: (handler: (error: unknown) => void) => { onSaveError = handler },
    onBeforeRedraw: (handler: () => void) => { beforeRedraw = handler },
  }
}
