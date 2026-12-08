// Transport to the service's pdfCompress* ops (Core PdfCompressJobs). Every failure throws with
// the service's full error text; callers log it to the console.
import { serviceCall } from '@/webview-host/serviceClient'

export interface PdfCompressStatus {
  jobId?: string
  done?: boolean
  /** Compressed | SkippedEncrypted | SkippedSigned | SkippedSmallGain | Failed */
  status?: string
  originalBytes?: number
  resultBytes?: number
  savedPercent?: number
  imagesReencoded?: number
  duplicatesMerged?: number
  elapsedMs?: number
  backupPath?: string
  error?: string
}

async function call(op: string, args: object): Promise<PdfCompressStatus> {
  const r = await serviceCall<PdfCompressStatus>(op, args)
  if (!r) throw new Error(`${op}: empty answer`)
  if (r.error) throw new Error(`${op}: ${r.error}`)
  return r
}

export const startCompress = (path: string) => call('pdfCompressStart', { path })
export const compressStatus = (jobId: string) => serviceCall<PdfCompressStatus>('pdfCompressStatus', { jobId })
export const commitCompress = (jobId: string) => call('pdfCompressCommit', { jobId })
export const discardCompress = (jobId: string) => call('pdfCompressDiscard', { jobId })
export const confirmCompress = (jobId: string) => call('pdfCompressConfirm', { jobId })
export const undoCompress = (jobId: string) => call('pdfCompressUndo', { jobId })

export async function readCompressFile(jobId: string, result: boolean): Promise<Uint8Array> {
  const r = await serviceCall<{ bytes?: Uint8Array; error?: string }>('pdfCompressRead', { jobId, result })
  if (!r?.bytes) throw new Error(`pdfCompressRead: ${r?.error ?? 'no bytes'}`)
  return r.bytes
}

export async function listFolderPdfs(path: string): Promise<string[]> {
  const r = await serviceCall<{ files?: string[]; error?: string }>('pdfCompressListFolder', { path })
  if (r?.error) throw new Error(`pdfCompressListFolder: ${r.error}`)
  return r?.files ?? []
}
