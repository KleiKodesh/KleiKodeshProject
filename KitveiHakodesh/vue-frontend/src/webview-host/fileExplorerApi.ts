import { desktopOp } from './bridge'

/**
 * What the file explorer page asks of the computer (Core ExplorerOperations). The app answers, not the installed service: only the
 * app has the user's mapped drives and access rights. In dev the service, run by the user, does.
 */
export interface ExplorerEntry {
  name: string
  isFolder: boolean
  size: number
  modifiedMs: number
  /** What Windows calls the type ("PDF Document"). */
  typeName: string
}

export interface ExplorerListing {
  entries: ExplorerEntry[]
  /** Files in the folder the app cannot open: counted, not listed. */
  otherFiles: number
  error?: 'notFound' | 'noAccess' | 'unavailable'
}

export interface ExplorerPlace {
  path: string
  name: string
  kind: 'quick' | 'drive'
}

export async function explorerList(path: string): Promise<ExplorerListing> {
  const r = await desktopOp<Partial<ExplorerListing>>('explorerList', { path })
  return { entries: r?.entries ?? [], otherFiles: r?.otherFiles ?? 0, error: r?.error ?? undefined }
}

export async function explorerPlaces(): Promise<ExplorerPlace[]> {
  return (await desktopOp<{ places?: ExplorerPlace[] }>('explorerPlaces'))?.places ?? []
}

/** The folder itself or its nearest parent that exists; '' = This PC. */
export async function explorerNearest(path: string): Promise<string> {
  return (await desktopOp<{ path?: string }>('explorerNearest', { path }))?.path ?? ''
}

/** The icon Windows shows, PNG in base64; null when it gives none. Paths with the same key share an icon. */
export async function explorerIcon(path: string, isFolder: boolean, pixels: number): Promise<{ key: string; png: string | null }> {
  const r = await desktopOp<{ key?: string; png?: string | null }>('explorerIcon', { path, isFolder, pixels })
  return { key: r?.key ?? '', png: r?.png ?? null }
}
