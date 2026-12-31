/**
 * A folder search's scope: folders (or single files) to read, less the folders and files skipped under them.
 * The same rules as Core UserSpaceFolderTextSearch.ListFiles, so the page can tell which results a scope holds
 * and whether a new scope adds anything to the ones already read. A folder named in `folders` that lies inside a skipped one is
 * searched all the same (its own box is checked).
 */
export interface SearchScope {
  folders: string[]
  skipped: string[]
}

export function norm(path: string): string {
  return path.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
}

/** The path itself or anything under it. */
export function isSameOrUnder(path: string, folder: string): boolean {
  const p = norm(path)
  const f = norm(folder)
  return p === f || (p.length > f.length && p.startsWith(f) && p[f.length] === '\\')
}

/** `skip` holds `folder` deeper inside it: it does not leave that folder out. */
function isInside(folder: string, skip: string): boolean {
  return isSameOrUnder(folder, skip) && norm(folder) !== norm(skip)
}

export function scopeIncludes(scope: SearchScope, path: string): boolean {
  return scope.folders.some((f) => isSameOrUnder(path, f) && !scope.skipped.some((k) => isSameOrUnder(path, k) && !isInside(f, k)))
}

/** `scopeIncludes` for many paths: the scope's paths are normalised once, here, not per path. */
export function scopeMatcher(scope: SearchScope): (path: string) => boolean {
  const skipped = scope.skipped.map(norm)
  const under = (p: string, f: string) => p === f || (p.length > f.length && p.startsWith(f) && p[f.length] === '\\')
  const folders = scope.folders.map(norm).map((folder) => ({ folder, skipped: skipped.filter((k) => folder === k || !under(folder, k)) }))
  return (path) => {
    const p = norm(path)
    return folders.some((f) => under(p, f.folder) && !f.skipped.some((k) => under(p, k)))
  }
}

/**
 * True when every file of `scope` was in one of `done`: each folder lies inside a done scope's folder, and
 * whatever that scope skipped inside it is skipped here too. Conservative: false means "maybe new files".
 */
export function scopeCoveredBy(scope: SearchScope, done: readonly SearchScope[]): boolean {
  return scope.folders.every((folder) =>
    scope.skipped.some((k) => norm(folder) === norm(k))   // skipped whole: adds nothing
      || done.some((d) =>
          scopeIncludes(d, folder)
          && d.skipped.every((k) => !isSameOrUnder(k, folder) || scope.skipped.some((k2) => isSameOrUnder(k, k2) && !isInside(folder, k2)))),
  )
}

/** One string per scope, for "did it change". */
export function scopeKey(scope: SearchScope): string {
  return JSON.stringify([scope.folders.map(norm).sort(), scope.skipped.map(norm).sort()])
}
