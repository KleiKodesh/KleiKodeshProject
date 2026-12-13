/**
 * The pages measured so far and the reading position, per document: leaving the tab and coming back shows the same
 * pages at the same place at once (the page index is data, not a live view), instead of measuring again from the block
 * the reader was at - which cuts the pages elsewhere. Shared by every PagedViewHost; the newest few documents only.
 *
 * A module of its own: `<script setup>` cannot export, and an editor (useFastDocViewPagedEditing) must be able to
 * drop a document's kept pages.
 */
import type { PagedViewSnapshot } from '@fast-doc-view-paged'

const SNAPSHOT_LIMIT = 12
const snapshots = new Map<string, PagedViewSnapshot>()

export function pagedSnapshotOf(documentKey: string): PagedViewSnapshot | undefined {
  return snapshots.get(documentKey)
}

export function rememberPagedSnapshot(documentKey: string, snapshot: PagedViewSnapshot): void {
  snapshots.delete(documentKey)
  snapshots.set(documentKey, snapshot)
  if (snapshots.size > SNAPSHOT_LIMIT) snapshots.delete(snapshots.keys().next().value!)
}

/** The document changed while its pages were not shown (an edit in the continuous view): its kept pages are laid out anew. */
export function forgetPagedSnapshot(documentKey: string): void {
  snapshots.delete(documentKey)
}
