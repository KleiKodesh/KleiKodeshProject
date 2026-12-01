import { ref, watch } from 'vue'
import type { WatchSource } from 'vue'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { useInputListNavigation } from '@/composables/useInputListNavigation'

/**
 * The keyboard + reset boilerplate of a windowed results list under a search field: focus stays in the
 * field, its keydown (`onKeydown`) moves a highlight (`activeIndex`) through the list, and the scroller
 * (`scroller`, put on the WindowedScroller's ref) reveals the highlighted row - most rows have no element.
 * New results (`source` changes) are a new list: the highlight drops and `generation` bumps, to be the
 * scroller's `:key`, so it starts back at the top.
 */
export function useWindowedListNav(options: {
  source: WatchSource
  count: () => number
  onActivate: (index: number, openInNewTab: boolean) => void
}) {
  const scroller = ref<WindowedScrollerApi | null>(null)
  const generation = ref(0)

  const { activeIndex, onKeydown } = useInputListNavigation({
    getCount: options.count,
    onActivate: options.onActivate,
    scrollIntoView: (index) => scroller.value?.revealIndex(index),
  })

  watch(options.source, () => {
    activeIndex.value = -1
    generation.value++
  })

  return { scroller, generation, activeIndex, onKeydown }
}
