/**
 * The biographies list, windowed: the search holds only ids (Core ranks them); a card's
 * content is asked for when its row is about to be shown (`ensureRows`) and kept in a
 * small LRU. A newer search drops the answer of an older one still on its way.
 */
import { computed, ref, shallowRef, watch, type Ref } from 'vue'
import { watchDebounced } from '@vueuse/core'
import {
  getBiographyCards, searchBiographies, MAX_CARDS_PER_CALL, type BiographyCard,
} from '@/webview-host/biographiesApi'

/** Cards held; a few screens' worth is plenty. */
const CAP = 600
const SEARCH_DEBOUNCE_MS = 150

export function useBiographyCards(query: Ref<string>, eraId: Ref<number | null>) {
  const ids = shallowRef<number[]>([])
  const searching = ref(false)
  const failed = ref(false)
  /** Bumped for every new result list: the scroller is re-keyed and starts at the top. */
  const generation = ref(0)

  const cards = new Map<number, BiographyCard>()
  const cardsVersion = ref(0)
  let searchSerial = 0

  function remember(card: BiographyCard) {
    cards.delete(card.id)
    cards.set(card.id, card)
    if (cards.size > CAP) cards.delete(cards.keys().next().value as number)
  }

  async function runSearch() {
    const serial = ++searchSerial
    searching.value = true
    try {
      const found = await searchBiographies(query.value, eraId.value)
      if (serial !== searchSerial) return
      failed.value = false
      ids.value = found
      generation.value++
    } catch (err) {
      if (serial !== searchSerial) return
      console.error('[biographies] search failed:', err)
      failed.value = true
      ids.value = []
    } finally {
      if (serial === searchSerial) searching.value = false
    }
  }

  // The era is a click: search at once. Typing waits for a pause.
  watch(eraId, runSearch)
  watchDebounced(query, runSearch, { debounce: SEARCH_DEBOUNCE_MS })
  void runSearch()

  /** Fetches the cards of rows [start, end) not held yet; resolves when they can be drawn. */
  async function ensureRows(start: number, end: number): Promise<void> {
    const missing = ids.value.slice(start, end).filter((id) => !cards.has(id))
    for (let i = 0; i < missing.length; i += MAX_CARDS_PER_CALL) {
      try {
        for (const card of await getBiographyCards(missing.slice(i, i + MAX_CARDS_PER_CALL))) remember(card)
      } catch (err) {
        console.error('[biographies] cards failed:', err)
      }
    }
    if (missing.length) cardsVersion.value++
  }

  /** The card of row `index`, when held. Reactive. */
  function cardAt(index: number): BiographyCard | undefined {
    void cardsVersion.value
    const id = ids.value[index]
    return id === undefined ? undefined : cards.get(id)
  }

  return {
    ids,
    count: computed(() => ids.value.length),
    searching,
    failed,
    generation,
    ensureRows,
    cardAt,
  }
}
