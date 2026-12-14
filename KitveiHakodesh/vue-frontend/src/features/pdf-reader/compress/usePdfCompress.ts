// Runs lossless compression for one file or a folder: service compresses into a temp file,
// pdf.js here verifies it against the original (pixels, text, outline, links, annotations,
// images), then the service swaps it in (original kept in the backup folder beside the app)
// or discards it. Every error goes to the console with full details.
import { ref, shallowRef } from 'vue'
import { getDocument } from 'pdfjs-dist'
import { PDF_RESOURCES_URL } from '../pdfResources'
import { verifyCompressedPdf, type VerifyCanvasFactory } from './pdfCompressVerify'
import {
  commitCompress, compressStatus, confirmCompress, discardCompress, readCompressFile, startCompress, undoCompress,
  type PdfCompressStatus,
} from './pdfCompressService'

export type CompressRowState = 'waiting' | 'compressing' | 'verifying' | 'done' | 'skipped' | 'failed'
export interface CompressRow {
  path: string
  name: string
  state: CompressRowState
  originalBytes: number
  resultBytes: number
  savedPercent: number
  /** i18n key suffix (skippedEncrypted, verifyFailed, ...) and detail for the report. */
  note?: string
  detail?: string
  jobId?: string
  committed?: boolean
}

/** How the compress check opens the original and the compressed file (also the PDF live test's compress path). */
export const openCompressPdf = (data: Uint8Array) => getDocument({
  data, cMapUrl: `${PDF_RESOURCES_URL}cmaps/`, cMapPacked: true,
  standardFontDataUrl: `${PDF_RESOURCES_URL}standard_fonts/`, wasmUrl: `${PDF_RESOURCES_URL}wasm/`,
  iccUrl: `${PDF_RESOURCES_URL}iccs/`,
})

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

export function usePdfCompress(hostDocument: () => Document) {
  const rows = ref<CompressRow[]>([])
  const running = ref(false)
  const verifyPage = shallowRef<{ page: number; pages: number } | null>(null)
  let cancelled = false

  const canvasFactory: VerifyCanvasFactory = {
    create(width, height) {
      const canvas = hostDocument().createElement('canvas')
      canvas.width = width
      canvas.height = height
      return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) }
    },
  }

  const open = openCompressPdf

  async function waitDone(jobId: string): Promise<PdfCompressStatus> {
    for (;;) {
      const s = await compressStatus(jobId)
      if (s?.error && !s.done) throw new Error(`pdfCompressStatus: ${s.error}`)
      if (s?.done) return s
      await delay(400)
    }
  }

  async function one(row: CompressRow) {
    row.state = 'compressing'
    const started = await startCompress(row.path)
    const jobId = started.jobId!
    row.jobId = jobId
    const s = await waitDone(jobId)
    row.originalBytes = s.originalBytes ?? 0
    row.resultBytes = s.resultBytes ?? row.originalBytes
    row.savedPercent = s.savedPercent ?? 0
    if (s.status !== 'Compressed') {
      row.state = s.status === 'Failed' ? 'failed' : 'skipped'
      row.note = s.status === 'Failed' ? 'failed' : (s.status ?? 'failed').replace(/^Skipped/, 'skipped')
      row.detail = s.error
      if (s.status === 'Failed') console.error(`[pdfCompress] ${row.path} failed:\n${s.error}`)
      row.resultBytes = row.originalBytes
      await discardCompress(jobId).catch((e) => console.error('[pdfCompress] discard', e))
      return
    }
    row.state = 'verifying'
    const [a, b] = [open(await readCompressFile(jobId, false)), open(await readCompressFile(jobId, true))]
    try {
      const [da, db] = await Promise.all([a.promise, b.promise])
      const v = await verifyCompressedPdf(da, db, { canvasFactory, scale: 2, onPage: (page, pages) => { verifyPage.value = { page, pages } } })
      if (!v.ok) {
        row.state = 'failed'
        row.note = 'verifyFailed'
        row.detail = `page ${v.page}: ${v.reason}`
        row.resultBytes = row.originalBytes
        console.error(`[pdfCompress] verification failed, original kept: ${row.path} page ${v.page}: ${v.reason}`)
        await discardCompress(jobId)
        return
      }
    } finally {
      verifyPage.value = null
      void a.destroy(); void b.destroy()
    }
    await commitCompress(jobId)
    row.committed = true
    row.state = 'done'
  }

  async function run(paths: string[]) {
    cancelled = false
    running.value = true
    rows.value = paths.map((path) => ({
      path, name: path.split(/[\\/]/).pop() ?? path, state: 'waiting', originalBytes: 0, resultBytes: 0, savedPercent: 0,
    }))
    try {
      for (const row of rows.value) {
        if (cancelled) break
        try { await one(row) } catch (e) {
          row.state = 'failed'
          row.note = 'failed'
          row.detail = e instanceof Error ? e.message : String(e)
          row.resultBytes = row.originalBytes
          console.error(`[pdfCompress] ${row.path}:`, e)
          if (row.jobId && !row.committed) await discardCompress(row.jobId).catch((x) => console.error('[pdfCompress] discard', x))
        }
      }
    } finally {
      running.value = false
    }
  }

  /** Keep the results: delete the backups. */
  async function confirmAll() {
    for (const r of rows.value) if (r.committed && r.jobId) {
      try { await confirmCompress(r.jobId); r.committed = false } catch (e) { console.error(`[pdfCompress] confirm ${r.path}:`, e) }
    }
  }

  /** Put every original back. */
  async function undoAll() {
    for (const r of rows.value) if (r.committed && r.jobId) {
      try { await undoCompress(r.jobId); r.committed = false; r.state = 'skipped'; r.note = 'undone'; r.resultBytes = r.originalBytes; r.savedPercent = 0 }
      catch (e) { console.error(`[pdfCompress] undo ${r.path}:`, e) }
    }
  }

  return { rows, running, verifyPage, run, confirmAll, undoAll, cancel: () => { cancelled = true } }
}
