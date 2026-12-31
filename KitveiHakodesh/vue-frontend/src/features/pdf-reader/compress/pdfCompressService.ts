// Transport to the service's pdfCompress* ops (Core PdfCompressJobs): the service compresses and checks the file.
import { serviceCall, serviceStream } from '@/webview-host/serviceClient'

export interface PdfCompressFrame {
  phase: 'Waiting' | 'Compressing' | 'Writing' | 'Checking' | ''
  page: number
  pages: number
  done: boolean
  /** Compressed | SkippedEncrypted | SkippedSigned | SkippedSmallGain | VerifyFailed | Failed */
  status?: string
  jobId?: string
  originalBytes: number
  resultBytes: number
  savedPercent: number
  error?: string
}

/** Compresses one file: progress, then a frame with `done`. Aborting ends the work in the service at once. */
export const compressPdf = (path: string, signal: AbortSignal) => serviceStream<PdfCompressFrame>('pdfCompressStream', { path }, signal)

async function call(op: string, jobId: string): Promise<void> {
  const reply = await serviceCall<{ ok?: boolean; error?: string }>(op, { jobId })
  if (!reply?.ok) throw new Error(`${op}: ${reply?.error ?? 'empty answer'}`)
}

/** The compressed file takes the original's place; the original is kept as a backup until confirm or undo. */
export const commitCompress = (jobId: string) => call('pdfCompressCommit', jobId)
export const discardCompress = (jobId: string) => call('pdfCompressDiscard', jobId)
export const confirmCompress = (jobId: string) => call('pdfCompressConfirm', jobId)
export const undoCompress = (jobId: string) => call('pdfCompressUndo', jobId)

export async function listFolderPdfs(path: string): Promise<string[]> {
  const r = await serviceCall<{ files?: string[]; error?: string }>('pdfCompressListFolder', { path })
  if (r?.error) throw new Error(`pdfCompressListFolder: ${r.error}`)
  return r?.files ?? []
}
