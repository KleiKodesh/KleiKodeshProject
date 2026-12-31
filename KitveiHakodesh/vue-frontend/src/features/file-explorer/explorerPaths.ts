import { t } from '@/i18n'

// Windows paths as the file explorer shows them. '' is This PC.

/** Windows' own name for it, to run a command on a drive. */
export const THIS_PC = '::{20D04FE0-3AEA-1069-A2D8-08002B30309D}'

/** The quick access page: the folders at hand and the files opened last, as Windows 11's Home. No folder of the disk. */
export const QUICK_ACCESS = '::quick-access'

export function joinPath(folder: string, name: string): string {
  return folder.endsWith('\\') ? folder + name : `${folder}\\${name}`
}

/** What the user typed or pasted, as a path: quotes and extra slashes off, "D:" is the drive itself. */
export function normalizePath(text: string): string {
  let path = text.trim().replace(/^"(.*)"$/, '$1').replace(/\//g, '\\')
  if (path.length > 3) path = path.replace(/\\+$/, '')
  if (/^[a-z]:\\?$/i.test(path)) path = `${path[0]!.toUpperCase()}:\\`
  return path
}

/** The path's steps from its drive (or network share) down, each with its own path. */
export function crumbsOf(path: string): { name: string; path: string }[] {
  if (!path) return []
  if (path === QUICK_ACCESS) return [{ name: t('fileExplorer.quickAccess'), path }]
  const root = /^\\\\[^\\]+\\[^\\]+/.exec(path)?.[0] ?? /^[a-z]:\\/i.exec(path)?.[0]
  if (!root) return [{ name: path, path }]
  const crumbs = [{ name: root.startsWith('\\\\') ? root : root.slice(0, 2), path: root }]
  for (const name of path.slice(root.length).split('\\').filter(Boolean))
    crumbs.push({ name, path: joinPath(crumbs[crumbs.length - 1]!.path, name) })
  return crumbs
}

/** The folder above; '' above a drive or a share. */
export function parentOf(path: string): string {
  const crumbs = crumbsOf(path)
  return crumbs[crumbs.length - 2]?.path ?? ''
}

export const samePath = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
