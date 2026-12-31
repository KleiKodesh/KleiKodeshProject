import type { FolderSearchChunk, FolderSearchResults } from './folderSearchResults'

/**
 * The ONE folder search that runs at a time, for the whole app (every tab and window draw from the same page): reading files is as
 * heavy as the machine allows, so a second search would only slow both. A tab that asks for the search already running (same query and
 * options) does not start another: it attaches, gets the hits found so far and every one that follows. A tab that asks for a different
 * one waits for the user's answer (stop the running search, or keep it and drop the new one) - see useFolderTextSearch.admit.
 */

/** What an attached tab hears from the running search. */
export interface FolderRunListener {
  /** Hits found (and, when files were read again, which files' older hits are replaced). */
  batch(chunks: FolderSearchChunk[], superseded: { paths: string[]; from: number[] } | null): void
  /** The search's kept hits were replaced as a whole: what the owner holds now is all there is. */
  restart(): void
  progress(progress: { filesSearched: number; filesTotal: number; filesFailed: number }): void
  /** The search ended (finished, stopped or failed): its stored state is final. */
  end(): void
}

export interface ActiveFolderRun {
  /** The search's identity (folderSearchKey). */
  key: string
  /** The query as typed, for the message to a user who asks for another search. */
  query: string
  ownerTab: string
  /** An automatic update of a restored tab (no one asked for it): a search the user starts takes the place at once, without a question. */
  background: boolean
  /** The owner's results: a tab that attaches starts from what they hold. */
  results: FolderSearchResults
  /** What its catalog folders' rows are marked with. */
  matcher: () => Uint8Array | null
  listeners: Set<FolderRunListener>
  /** Stops the search (the owner keeps what it found, stored). */
  abort(): Promise<void>
}

let active: ActiveFolderRun | null = null

export function activeFolderRun(): ActiveFolderRun | null {
  return active
}

/** True when the run became THE running search; false when another one is running. */
export function claimFolderRun(run: ActiveFolderRun): boolean {
  if (active) return false
  active = run
  return true
}

export function releaseFolderRun(run: ActiveFolderRun): void {
  if (active !== run) return
  active = null
  for (const listener of [...run.listeners]) listener.end()
  run.listeners.clear()
}
