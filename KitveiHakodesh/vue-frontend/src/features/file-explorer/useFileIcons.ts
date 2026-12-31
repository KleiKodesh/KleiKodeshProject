import { reactive } from 'vue'
import { explorerIcon } from '@/webview-host/fileExplorerApi'
import { documentIcon, iconKeyForFileName, type DocumentIcon } from '@/utils/documentIcons'

/**
 * The computer's own icons, each read from Windows once and kept while the app runs (nothing on disk): one for every file type, and
 * one for every folder or drive that has its own. A row gets the app's icon at once, and the computer's when it arrives; where
 * Windows gives none, the app's stays.
 */
export type RowIcon = { kind: 'windows'; url: string } | { kind: 'app'; icon: DocumentIcon }

/** By file type or folder path, with the size: the picture's address; '' = asked, or none. */
const icons = reactive(new Map<string, string>())
/** One address for every folder whose icon is the same (the key Windows' answer carries). */
const urlByKey = new Map<string, string>()

export function iconFor(path: string, isFolder: boolean, pixels: number): RowIcon {
  const name = path.slice(path.lastIndexOf('\\') + 1)
  const dot = name.lastIndexOf('.')
  const id = `${pixels}|${isFolder ? path : dot >= 0 ? name.slice(dot).toLowerCase() : ''}|${isFolder}`
  const url = icons.get(id)
  if (url) return { kind: 'windows', url }
  if (url === undefined) void ask(id, path, isFolder, pixels)
  return { kind: 'app', icon: documentIcon(isFolder ? 'folder' : iconKeyForFileName(name)) }
}

async function ask(id: string, path: string, isFolder: boolean, pixels: number) {
  // After the render that asked: a render must not change what it reads.
  await Promise.resolve()
  if (icons.has(id)) return
  icons.set(id, '')
  try {
    const { key, png } = await explorerIcon(path, isFolder, pixels)
    if (!png || !icons.has(id)) return
    const shared = `${pixels}|${key}`
    if (!urlByKey.has(shared)) urlByKey.set(shared, `data:image/png;base64,${png}`)
    icons.set(id, urlByKey.get(shared)!)
  } catch (err) {
    console.error('[file explorer] no icon for', path, err)
  }
}

/** Icons or default programs changed: ask again. */
export function clearFileIcons(): void {
  icons.clear()
  urlByKey.clear()
}
