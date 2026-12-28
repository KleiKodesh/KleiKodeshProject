/**
 * A commentary panel's search, whichever way the panel shows its commentary: the list's
 * (useCommentarySearch) or the whole commentary's in single mode (useBookViewSearch). The
 * search bars and the panel's view read this one; a match's flat index is a row of what the
 * panel shows. Changing the mode carries the query over.
 */
import { computed, watch, type Ref } from 'vue'
import type { useBookViewSearch } from '../useBookViewSearch'
import type { useCommentarySearch } from './useCommentarySearch'

type ListSearch = ReturnType<typeof useCommentarySearch>

export function usePanelSearch(
  isSingle: Ref<boolean>,
  list: ListSearch,
  single: ReturnType<typeof useBookViewSearch>,
  singleBookId: () => number | undefined,
) {
  const active = () => (isSingle.value ? single : list)

  watch(isSingle, (nowSingle) => {
    const from = nowSingle ? list : single
    const query = from.query.value
    from.clear()
    active().query.value = query
  }, { flush: 'sync' })

  return {
    /** What is searched: another text, and the find bar's next step starts from the reader's place again. */
    searchedText: computed(() => (isSingle.value ? singleBookId() : null)),
    query: computed({ get: () => active().query.value, set: (value: string) => { active().query.value = value } }),
    highlightQuery: computed(() => active().highlightQuery.value),
    highlightWords: computed(() => active().highlightWords.value),
    matches: computed(() => active().matches.value),
    matchCount: computed(() => active().matchCount.value),
    currentMatchIdx: computed({ get: () => active().currentMatchIdx.value, set: (value: number) => { active().currentMatchIdx.value = value } }),
    currentMatchFlatIndex: computed(() => (isSingle.value ? single.currentMatchLineIndex.value : list.currentMatchFlatIndex.value)),
    currentMatchOccurrence: computed(() => active().currentMatchOccurrence.value),
    next: () => active().next(),
    prev: () => active().prev(),
    clear: () => active().clear(),
    gotoNearestMatch: (direction?: 'forward' | 'backward') => active().gotoNearestMatch(direction),
  }
}

export type PanelSearch = ReturnType<typeof usePanelSearch>
