import { desktopOp } from './bridge'
import { serviceCall } from './serviceClient'

/**
 * What the file explorer page asks of the computer (Core ExplorerOperations). The app answers, not the installed service: only the
 * app has the user's mapped drives and access rights. In dev the service, run by the user, does. Only which folders are empty of files is asked of the service, whose index knows.
 */
export interface ExplorerEntry {
  name: string
  isFolder: boolean
  size: number
  modifiedMs: number
  createdMs?: number
  /** What Windows calls the type ("PDF Document"). */
  typeName: string
}

export interface ExplorerListing {
  entries: ExplorerEntry[]
  error?: 'notFound' | 'noAccess' | 'unavailable'
  /** Set while the index has not yet said which folders hold no file the app opens (`entries` then has them too): their names. */
  emptyFolders?: Promise<ReadonlySet<string>>
}

/** One of the user's own folders (Desktop, Downloads, Documents), or a drive. */
export interface ExplorerPlace {
  path: string
  name: string
  kind: 'folder' | 'drive'
}

export async function explorerList(path: string): Promise<ExplorerListing> {
  const r = await desktopOp<Partial<ExplorerListing>>('explorerList', { path })
  const listing: ExplorerListing = { entries: r?.entries ?? [], error: r?.error ?? undefined }
  const names = listing.entries.filter((entry) => entry.isFolder).map((entry) => entry.name)
  // The index is of the computer's own drives.
  if (!names.length || !/^[a-z]:/i.test(path)) return listing
  const asking = serviceCall<{ names?: string[] }>('foldersWithoutFiles', { folder: path, names }).then((answer) => new Set(answer?.names ?? []), (err) => {
    console.error('[file explorer] the index was not asked: every folder is shown', err)
    return new Set<string>()
  })
  // A folder never waits for an index that is only now opening.
  const empty = await Promise.race([asking, new Promise<null>((done) => setTimeout(done, INDEX_WAIT_MS, null))])
  return empty ? { ...listing, entries: withoutFolders(listing.entries, empty) } : { ...listing, emptyFolders: asking }
}
const INDEX_WAIT_MS = 100
export const withoutFolders = <T extends ExplorerEntry>(entries: T[], empty: ReadonlySet<string>) => (empty.size ? entries.filter((entry) => !entry.isFolder || !empty.has(entry.name)) : entries)

/** The page and its tree ask at the same moment: one question. */
let placesAsked: Promise<ExplorerPlace[]> | null = null
export function explorerPlaces(): Promise<ExplorerPlace[]> {
  return (placesAsked ??= desktopOp<{ places?: ExplorerPlace[] }>('explorerPlaces').then((r) => r?.places ?? []).finally(() => { placesAsked = null }))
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

// ── Doing (Core ExplorerActions) ─────────────────────────────────────────────

/** What became of one name in a folder: `entry` as it is now, none when it is not shown (gone, hidden, `isOther`: a file the app cannot open). */
export interface ExplorerChanged { name: string; entry?: ExplorerEntry | null; isOther: boolean; /** It came, went or was renamed; else only what is in it changed. */ cameOrWent: boolean }

interface Answer { ok: boolean; text?: string | null; version: number; isWhole: boolean; names?: ExplorerChanged[] }
interface Asked { kind: string; folder?: string; paths?: string[]; text?: string; id?: number; flag?: boolean }

const act = (asked: Asked, signal?: AbortSignal) => desktopOp<Answer>('explorerDo', { folder: '', paths: [], text: '', id: 0, flag: false, ...asked }, signal, { background: asked.kind.startsWith('watch') })

/** Runs a Windows command by its name; false when Windows does not offer it here. */
export const explorerVerb = async (folder: string, paths: string[], verb: string) => (await act({ kind: 'verb', folder, paths, text: verb })).ok
export const explorerRename = async (path: string, newName: string) => (await act({ kind: 'rename', paths: [path], text: newName })).ok
/** The new folder's path; null when it was not made. */
export const explorerNewFolder = async (folder: string, name: string) => (await act({ kind: 'newFolder', folder, text: name })).text ?? null
export const explorerTransfer = async (paths: string[], folder: string, copy: boolean) => (await act({ kind: 'transfer', folder, paths, flag: copy })).ok
/** To the Recycle Bin, or `forGood` after Windows' own question. */
export const explorerDelete = async (paths: string[], forGood: boolean) => (await act({ kind: 'delete', paths, flag: forGood })).ok
/** Puts the files on the clipboard into the folder; 'nothing' when there are none. */
export const explorerPaste = async (folder: string) => (await act({ kind: 'paste', folder })).text === 'nothing' ? 'nothing' : 'done'
/** The files on the clipboard that a paste would move: they were cut. None when they were copied. */
export const explorerCutPaths = async () => ((await act({ kind: 'cutPaths' })).text ?? '').split('\n').filter(Boolean)
/** Takes back the last file command (or an undo): '' when done. 'holdsOther': not done, a folder it would delete holds files not shown; `sure` does it. */
export const explorerUndo = async (redo: boolean, sure = false) => ((await act({ kind: redo ? 'redo' : 'undo', flag: sure })).text ?? '') as '' | 'nothing' | 'cannot' | 'stopped' | 'holdsOther'
/** A folder among these holds files the page does not show. */
export const explorerHoldsOther = async (paths: string[]) => (await act({ kind: 'holdsOther', paths })).text as 'yes' | 'no' | 'unknown'
/**
 * The folder's version and the names that changed since `known` (`isWhole`: not known which, read it all): at once when it is not `known`, else after a change or 20 seconds. `signal` when the folder is left: a waiting
 * question holds one of the browser's few connections, and those of folders left behind held up every other request.
 */
export const explorerWatch = async (folder: string, known: number, signal: AbortSignal) => act({ kind: 'watch', folder, id: known }, signal)
/** How many times drives came or went: at once when it is not `known`, else after a change or 20 seconds. */
export const explorerWatchDrives = async (known: number, signal: AbortSignal) => (await act({ kind: 'watchDrives', id: known }, signal)).version
/** These names in the folder, as they are now. */
export const explorerEntries = async (folder: string, names: string[]) => (await act({ kind: 'entries', folder, paths: names })).names ?? []
