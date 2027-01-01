/**
 * The Pages view of a page that only reads: what another window or tab changes in the document is laid out and drawn again here at once, from the changed page on. (VS Code: one model, every editor of it is told of its
 * changes: textModelResolverService.ts doCreateReferencedObject.) A page that edits has more to keep, its caret and what is typed in it: useFastDocViewPagedEditing.ts.
 */
import { onScopeDispose } from 'vue'
import type { PagedEditReach } from '@fast-doc-view-paged'
import { isNoReach } from './fastDocViewEditReach'
import { logged } from '@/utils/errorLog'

export function useFastDocViewPagedFollowing(options: {
  /** The Pages view; null while it is not shown. */
  pages: () => {
    blocksChanged(first: number, oldLast: number, newLast: number, reach: PagedEditReach): Promise<unknown>
    blocksRefetched(first: number, last: number): Promise<unknown>
    blocksChangedInPlace(pairs: readonly number[], reach: PagedEditReach): Promise<unknown>
  } | null
  onBlocksChanged: (listener: (first: number, oldLast: number, newLast: number, typedHere: boolean, refetchOnly: boolean, changedBlocks: readonly number[] | undefined, reach: PagedEditReach) => void) => () => unknown
}): void {
  onScopeDispose(options.onBlocksChanged((first, oldLast, newLast, _typedHere, refetchOnly, changed, reach) => {
    const pages = options.pages()
    if (!pages) return      // (laid out from the text as it is when they are shown)
    // (no block of its own, first past oldLast: only what it reaches)
    const pairs = oldLast !== newLast ? undefined : oldLast < first ? [] : changed
    const drawn = refetchOnly ? pages.blocksRefetched(first, oldLast)
      : !pairs ? pages.blocksChanged(first, oldLast, newLast, reach)
      : pairs.length > 0 || !isNoReach(reach) ? pages.blocksChangedInPlace(pairs, reach) : null
    drawn?.catch(logged('FastDocView: laying out the pages after a change elsewhere'))
  }))
}
