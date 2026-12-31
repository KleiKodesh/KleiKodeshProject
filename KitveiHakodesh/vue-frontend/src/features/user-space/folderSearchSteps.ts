import { isCatalogPath } from './catalogPaths'
import { isSameOrUnder } from './folderSearchScope'
import { isSamePath } from './userSpaceIndexRules'
import type { FolderSearchChunk } from './folderSearchResults'

/** One part of a search: a folder, or folders of one kind searched together. */
export interface SearchStep {
  /** Through its folder index, through the library's index, or file by file. */
  kind: 'index' | 'catalog' | 'files'
  folders: string[]
  /** What of the same kind of place (disk or catalog) is left out inside them, another step's folder too. */
  skipped: string[]
}

/**
 * The search folder by folder, in the order given, which is the order of the results. Files picked by name (`together`) are searched in
 * one go per kind, and folders read file by file that follow each other in one listing.
 */
export function searchSteps(search: { folders: readonly string[]; skipped: readonly string[]; together?: boolean }, indexed: readonly string[]): SearchStep[] {
  const steps: SearchStep[] = []
  for (const folder of search.folders) {
    const kind = isCatalogPath(folder) ? 'catalog' : indexed.includes(folder) ? 'index' : 'files'
    const joined = search.together ? steps.find((s) => s.kind === kind) : kind === 'files' ? steps.at(-1) : undefined
    if (joined?.kind === kind) joined.folders.push(folder)
    else steps.push({ kind, folders: [folder], skipped: [] })
  }
  for (const step of steps) {
    const isInCatalog = step.kind === 'catalog'
    const inner = search.folders.filter((f) => !step.folders.includes(f) && step.folders.some((own) => isSameOrUnder(f, own) && !isSamePath(f, own)))
    step.skipped = [...search.skipped, ...inner].filter((path) => isCatalogPath(path) === isInCatalog)
  }
  return steps
}

/** Which step a file belongs to: the one with the innermost folder around it, of all steps or of one kind; undefined = none. */
export function stepOfPath(steps: readonly SearchStep[], kind?: SearchStep['kind']): (path: string) => number | undefined {
  const folders = steps.flatMap((step, group) => (kind && step.kind !== kind ? [] : step.folders.map((folder) => ({ folder, group }))))
    .sort((a, b) => b.folder.length - a.folder.length)
  const known = new Map<string, number | undefined>()
  return (path) => {
    if (!known.has(path)) known.set(path, folders.find((f) => isSameOrUnder(path, f.folder))?.group)
    return known.get(path)
  }
}

/** An index search's chunk (its hits have no text yet) divided by the steps its files belong to; whole when they are all of one. */
export function chunkByStep(chunk: FolderSearchChunk, groupOf: (path: string) => number): FolderSearchChunk[] {
  const groups = chunk.paths.map(groupOf)
  if (new Set(groups).size <= 1) return [{ ...chunk, group: groups[0] }]
  const hitsOf = new Map<number, number[]>()
  for (let hit = 0; hit < chunk.count; hit++) {
    const group = groups[chunk.pathOfHit[hit]!]!
    const hits = hitsOf.get(group)
    if (hits) hits.push(hit)
    else hitsOf.set(group, [hit])
  }
  return [...hitsOf].map(([group, hits]) => {
    const paths: string[] = []
    const newIndex = new Map<number, number>()
    const pathOfHit = Int32Array.from(hits, (hit) => {
      const old = chunk.pathOfHit[hit]!
      let index = newIndex.get(old)
      if (index === undefined) {
        newIndex.set(old, (index = paths.length))
        paths.push(chunk.paths[old]!)
      }
      return index
    })
    const count = hits.length
    return {
      ...chunk, group, count, paths, pathOfHit,
      blocks: Int32Array.from(hits, (hit) => chunk.blocks[hit]!),
      flags: Uint8Array.from(hits, (hit) => chunk.flags[hit]!),
      textEnds: new Int32Array(count),
      markEnds: new Int32Array(count),
      ...(chunk.relevances ? { relevances: Float32Array.from(hits, (hit) => chunk.relevances![hit]!) } : {}),
      ...(chunk.lineIdHighs ? { lineIdHighs: Int32Array.from(hits, (hit) => chunk.lineIdHighs![hit]!) } : {}),
      ...(chunk.lineIdLows ? { lineIdLows: Int32Array.from(hits, (hit) => chunk.lineIdLows![hit]!) } : {}),
      hitIndexes: Int32Array.from(hits, (hit) => (chunk.hitBase ?? 0) + hit),
    }
  })
}
