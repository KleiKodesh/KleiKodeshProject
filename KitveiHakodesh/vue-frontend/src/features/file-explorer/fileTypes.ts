import type { ExplorerItem } from './useFileExplorer'

/** The file types the open-file dialog offers, as in the Windows dialog it replaces (LocalFileHandler.HandlePickFile), one kind at a time too. */
export const FILE_KINDS = {
  all: ['.pdf', '.doc', '.docx', '.docm', '.dot', '.dotx', '.dotm', '.htm', '.html', '.odt', '.rtf', '.txt', '.xml'],
  pdf: ['.pdf'],
  word: ['.doc', '.docx', '.docm', '.dot', '.dotx', '.dotm', '.odt', '.rtf', '.xml'],
  text: ['.txt'],
  web: ['.htm', '.html'],
}
export type FileKind = keyof typeof FILE_KINDS
export const patternsOf = (kind: FileKind) => FILE_KINDS[kind].map((extension) => `*${extension}`).join(';')

/** Folders always; every file the app opens for `all`. */
export function isOfKind(item: ExplorerItem, kind: FileKind): boolean {
  return kind === 'all' || item.isFolder || FILE_KINDS[kind].some((extension) => item.name.toLowerCase().endsWith(extension))
}

/** Windows' form of a size: three digits, cut off and not rounded ("47.1 MB"). */
export function sizeParts(bytes: number): { value: number; unit: 'bytes' | 'kb' | 'mb' | 'gb'; decimals: number } {
  const units = ['bytes', 'kb', 'mb', 'gb'] as const
  let value = bytes, unit = 0
  while (value >= 1000 && unit < units.length - 1) { value /= 1024; unit++ }
  const decimals = !unit || value >= 100 ? 0 : value >= 10 ? 1 : 2
  return { value: Math.floor(value * 10 ** decimals) / 10 ** decimals, unit: units[unit]!, decimals }
}
