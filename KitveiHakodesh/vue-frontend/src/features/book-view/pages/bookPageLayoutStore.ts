// The Pages view's saved page index per book (and per text / font choices: the layout key), kept with the app's other
// browser-side state in IndexedDB. The encoded index is about 6 bytes a page (pagedLayoutCodec): a 3,000-page book is
// ~18 KB. The most recently used MAX_LAYOUTS are kept; older ones are dropped (a dropped book is simply laid out again).
import type { PagedLayoutStore } from '@/components/pagedView/PagedViewHost.vue'
import { dbDelete, dbGet, dbSet, dbUpdate } from '@/utils/persistence'
import { logged } from '@/utils/errorLog'

export const BOOK_PAGE_LAYOUTS_DATABASE = 'app-page-layouts'
const MAX_LAYOUTS = 300
/** Each saved layout's last use, by its key: the eviction order (one small record, not a read of every layout). */
const USE_INDEX = '#use'

/** The saved layouts of one book view's layout key (bookId|version|clean text|censor|font|teamim). */
export function bookPageLayoutStore(layoutKey: string): PagedLayoutStore {
  const keyOf = (paginatorKey: string) => `${layoutKey}|${paginatorKey}`
  return {
    async load(paginatorKey) {
      const key = keyOf(paginatorKey)
      const data = await dbGet<Uint8Array>(BOOK_PAGE_LAYOUTS_DATABASE, key)
      if (data) void markUsed(key).catch(logged('bookPageLayoutStore: markUsed'))
      return data ?? new Uint8Array(0)
    },
    async save(paginatorKey, data) {
      const key = keyOf(paginatorKey)
      await dbSet(BOOK_PAGE_LAYOUTS_DATABASE, key, data)
      const dropped = await markUsed(key)
      if (!dropped.length) return
      // Another window may have saved one of them again meanwhile (back in the index): that one stays.
      const uses = (await dbGet<Record<string, number>>(BOOK_PAGE_LAYOUTS_DATABASE, USE_INDEX)) ?? {}
      await Promise.all(dropped.filter((old) => !(old in uses)).map((old) => dbDelete(BOOK_PAGE_LAYOUTS_DATABASE, old)))
    },
  }
}

/** Records `key` as just used; returns the keys past the limit (the least recently used), removed from the index. */
async function markUsed(key: string): Promise<string[]> {
  let dropped: string[] = []
  await dbUpdate<Record<string, number>>(BOOK_PAGE_LAYOUTS_DATABASE, USE_INDEX, (uses) => {
    const next = { ...(uses ?? {}), [key]: Date.now() }
    const keys = Object.keys(next)
    dropped = keys.length > MAX_LAYOUTS ? keys.sort((a, b) => next[a]! - next[b]!).slice(0, keys.length - MAX_LAYOUTS) : []
    for (const old of dropped) delete next[old]
    return next
  })
  return dropped
}
