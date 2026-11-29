/**
 * The key a /fast-doc-view tab's per-file view state is saved under (TabState.fastDocViewFile): the same file
 * spelled two ways gets the same key. Windows paths: `/` and `\` alike, repeated separators one, `.` and `..`
 * segments resolved, no trailing separator, case ignored (NTFS names are case-insensitive), a `\\?\` prefix dropped.
 * An 8.3 short name (PROGRA~1) cannot be expanded here - the service has no canonical-path call - so a short and a
 * long spelling of one file are two keys (the worst case: that file opens at its top).
 */
export function fastDocViewFileKey(path: string): string {
  let rest = path.trim().replace(/\//g, '\\')
  if (rest.startsWith('\\\\?\\UNC\\')) rest = '\\\\' + rest.slice(8)
  else if (rest.startsWith('\\\\?\\')) rest = rest.slice(4)
  const isNetwork = rest.startsWith('\\\\')
  const segments: string[] = []
  for (const segment of rest.split('\\')) {
    if (segment === '' || segment === '.') continue
    if (segment === '..') { if (segments.length > (isNetwork ? 2 : 1)) segments.pop(); continue }
    segments.push(segment)
  }
  return ((isNetwork ? '\\\\' : '') + segments.join('\\')).toLowerCase()
}

/** Whether a saved per-file state belongs to `filePath`: saved for it (any spelling), or saved before the file was recorded. */
export function isSavedForFile(savedFile: string | undefined, filePath: string | null): boolean {
  if (savedFile == null) return true
  return filePath != null && fastDocViewFileKey(savedFile) === fastDocViewFileKey(filePath)
}
