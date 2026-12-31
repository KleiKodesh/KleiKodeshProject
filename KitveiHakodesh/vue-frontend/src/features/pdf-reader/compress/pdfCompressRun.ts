import { computed, reactive, ref } from 'vue'
import { readPdfDrafts } from '../pdfDraft'
import { commitCompress, compressPdf, confirmCompress, discardCompress, undoCompress, type PdfCompressFrame } from './pdfCompressService'

/**
 * The app's one compression run (a file, or a folder's files one after another). It belongs to the app, not to the tab it was
 * started from: the reader goes on reading, and may close that tab. PdfCompressStatus shows it.
 */
export type CompressRowState = 'waiting' | 'running' | 'done' | 'skipped' | 'failed'
export interface CompressRow {
  path: string
  name: string
  state: CompressRowState
  originalBytes: number
  resultBytes: number
  savedPercent: number
  /** i18n key under pdfReader.compress.note, and the detail behind it. */
  note?: string
  detail?: string
  /** Set while the original is kept as a backup: it can be put back. */
  jobId?: string
}

/** An open viewer of a file: asked before the file is replaced, told after. */
export interface CompressViewer {
  path: () => string | null
  /** Unsaved edits, or work under way that will be. */
  hasUnsavedChanges: () => boolean
  /** No input for the moment the file changes place (Undo): what would be edited then is of the file that goes. */
  hold: (isHeld: boolean) => void
  reload: () => void
}

const rows = ref<CompressRow[]>([])
const running = ref(false)
const isStopped = ref(false)
/** Keep or Undo is being carried out. */
const settling = ref(false)
/** Why the last Keep or Undo did not work for a file (its note). */
const refused = ref<string | null>(null)
const frame = ref<PdfCompressFrame | null>(null)
/** The window it was started in (useAppWindowKey). */
const windowKey = ref('')
let abort: AbortController | null = null

const viewers = new Set<CompressViewer>()
/** Returns the unregister. */
export function registerCompressViewer(viewer: CompressViewer): () => void {
  viewers.add(viewer)
  return () => viewers.delete(viewer)
}
const viewersOf = (path: string) => [...viewers].filter((viewer) => viewer.path()?.toLowerCase() === path.toLowerCase())
const isBeingEdited = (path: string) => viewersOf(path).some((viewer) => viewer.hasUnsavedChanges())
/** At once: the viewers read the file piece by piece, and its pieces are other ones now. */
const reloadViewers = (path: string) => { for (const viewer of viewersOf(path)) viewer.reload() }

const finished = computed(() => rows.value.filter((row) => row.state !== 'waiting' && row.state !== 'running').length)
const current = computed(() => rows.value.find((row) => row.state === 'running') ?? null)
const kept = computed(() => rows.value.filter((row) => row.jobId))
/** Something to show: a run, or its result until it is answered. */
const isShown = computed(() => rows.value.length > 0)

/** How far the current file is, 0 to 1: compressing it is the first half, checking it the second. */
const share = computed(() => {
  const said = frame.value
  if (!said) return 0
  const part = said.pages ? said.page / said.pages : 0
  if (said.phase === 'Compressing') return part * 0.45
  if (said.phase === 'Writing') return 0.45
  return said.phase === 'Checking' ? 0.5 + part * 0.5 : 0
})
const percent = computed(() => rows.value.length ? Math.min(100, (100 * (finished.value + share.value)) / rows.value.length) : 0)

function leave(row: CompressRow, state: 'skipped' | 'failed', note: string, detail?: string) {
  Object.assign(row, { state, note, detail, resultBytes: row.originalBytes, savedPercent: 0 })
  if (state === 'failed') console.error(`[pdfCompress] ${row.path}: ${note}\n${detail ?? ''}`)
}

async function compressOne(row: CompressRow, signal: AbortSignal) {
  row.state = 'running'
  // Edits kept after a crash fit only the file they were made in: they are answered first (usePdfDraft)
  if ((await readPdfDrafts(row.path)).length) return leave(row, 'skipped', 'draft')
  let result: PdfCompressFrame | null = null
  for await (const said of compressPdf(row.path, signal)) {
    frame.value = said
    if (said.originalBytes) row.originalBytes = said.originalBytes
    if (said.done) result = said
  }
  if (!result) {
    if (signal.aborted) return leave(row, 'skipped', 'stopped')
    throw new Error('the service ended without a result')
  }
  const { status = 'Failed', jobId } = result
  if (status !== 'Compressed' || !jobId) {
    if (status.startsWith('Skipped')) return leave(row, 'skipped', `s${status.slice(1)}`)
    return leave(row, 'failed', status === 'VerifyFailed' ? 'verifyFailed' : 'failed', result.error)
  }
  // Stopped just as it ended, or edited meanwhile: the file stays as it is
  if (signal.aborted || isBeingEdited(row.path)) {
    await discardCompress(jobId)
    return leave(row, 'skipped', signal.aborted ? 'stopped' : 'edited')
  }
  try { await commitCompress(jobId) } catch (error) {
    await discardCompress(jobId).catch((e) => console.error('[pdfCompress] discard', e))
    throw error
  }
  // Edited in the moment it took: those edits belong to the original
  if (isBeingEdited(row.path)) {
    try { await undoCompress(jobId) } catch (error) {
      row.jobId = jobId      // still in place: Undo stays offered
      return refuse(Object.assign(row, { state: 'failed' as const }), 'undoFailed', error)
    }
    return leave(row, 'skipped', 'edited')
  }
  Object.assign(row, { state: 'done', note: 'done', jobId, resultBytes: result.resultBytes, savedPercent: result.savedPercent })
  reloadViewers(row.path)
}

/** False: a run is under way, or its result waits for Keep or Undo. */
export function startCompressRun(paths: string[], inWindow: string): boolean {
  if (running.value || settling.value || kept.value.length) return false
  windowKey.value = inWindow
  rows.value = paths.map((path) => reactive({
    path, name: path.split(/[\\/]/).pop() ?? path, state: 'waiting' as const, originalBytes: 0, resultBytes: 0, savedPercent: 0,
  }))
  running.value = true
  isStopped.value = false
  refused.value = null
  const { signal } = (abort = new AbortController())
  void (async () => {
    for (const row of rows.value) {
      frame.value = null
      if (signal.aborted) { leave(row, 'skipped', 'stopped'); continue }
      try { await compressOne(row, signal) } catch (error) {
        if (signal.aborted) leave(row, 'skipped', 'stopped')
        else leave(row, 'failed', 'failed', error instanceof Error ? error.stack ?? error.message : String(error))
      }
    }
    frame.value = null
    running.value = false
  })()
  return true
}

function stop() {
  isStopped.value = true
  abort?.abort()
}

function refuse(row: CompressRow, note: string, error: unknown) {
  refused.value = row.note = note
  row.detail = String(error)
  console.error(`[pdfCompress] ${note} ${row.path}`, error)
}

/** The result is put away; the backups that are left stay in their folder. */
function close() {
  if (!running.value) rows.value = []
}

/** Keeps the compressed files: the originals' backups are deleted. */
async function keep() {
  settling.value = true
  refused.value = null
  try {
    for (const row of kept.value) {
      try {
        await confirmCompress(row.jobId!)
        row.jobId = undefined
      } catch (error) { refuse(row, 'keepFailed', error) }
    }
    if (!kept.value.length) close()
  } finally { settling.value = false }
}

/** Puts the originals back, but never over a file edited since. */
async function undo() {
  settling.value = true
  refused.value = null
  try {
    for (const row of kept.value) {
      if (isBeingEdited(row.path)) { refused.value = row.note = 'undoEdited'; continue }
      const held = viewersOf(row.path)
      for (const viewer of held) viewer.hold(true)
      try {
        await undoCompress(row.jobId!)
        row.jobId = undefined
        leave(row, 'skipped', 'undone')
        reloadViewers(row.path)
      } catch (error) {
        refuse(row, 'undoFailed', error)
      } finally { for (const viewer of held) viewer.hold(false) }
    }
    if (!kept.value.length) close()
  } finally { settling.value = false }
}

export const pdfCompressRun = { rows, running, isStopped, settling, refused, frame, windowKey, finished, current, kept, isShown, percent, stop, close, keep, undo }
