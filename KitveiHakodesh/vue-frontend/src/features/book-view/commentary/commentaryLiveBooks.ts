import type { ComputedRef, InjectionKey } from 'vue'

/**
 * Ids of the commentary books that have content on the line(s) now selected, provided by
 * the book view to its filter trees. `null` = no line selected, nothing to compare with.
 * A tree row for a book outside the set is shown slightly greyed.
 */
export const commentaryLiveBookIdsKey: InjectionKey<ComputedRef<Set<number> | null>> =
  Symbol('commentaryLiveBookIds')
