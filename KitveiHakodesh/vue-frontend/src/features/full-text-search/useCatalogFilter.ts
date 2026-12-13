import { reactive, shallowRef, toRaw } from 'vue'
import { getBookCategoryChains, getCategoryChains, getCategoryContents, type BookSelectionRule, type CategoryChainStep } from '@/webview-host/seforimApi'
import { summaryBook } from '@/stores/bookSummaries'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import type { BookRow } from '@/webview-host/queries.types'

/**
 * The full-text-search filter over the LIBRARY catalog, without the catalog in memory:
 *   - the tree loads lazily, one folder per expand (Core GetCategoryContents); book rows are
 *     summaryBook objects, so only rendered rows fetch titles;
 *   - the selection is a small set of RULES ('c<categoryId>' | 'b<bookId>' -> checked), each with
 *     its ancestor category chain. No rule = everything checked. A book's state is its own rule,
 *     else its deepest category's rule, else the library rule ('c-1'), else checked;
 *   - book category chains (Core GetBookCategoryChains) are fetched only for books the page has
 *     in hand: result books (tallies) and rendered @-list rows.
 *
 * Normalization keeps the boxes identical to the old "set of checked book ids" model: whenever
 * every non-empty child of a folder is uniformly checked (or unchecked), the folder's rules
 * collapse into one rule on the folder - so a folder is "checked" exactly when all its books
 * are, "unchecked" when none are, and indeterminate otherwise.
 */

export const LIBRARY_ID = -1

export interface FilterRule {
  checked: boolean
  /** Ancestor category ids, root first: a category's ancestors (not itself); a book's categories. */
  chain: number[]
}

/** A rule as persisted / sent: key + verdict + chain. */
export type SavedFilterRule = [key: string, checked: boolean, chain: number[]]

const LIBRARY_KEY = `c${LIBRARY_ID}`
const CHAIN_BATCH = 2000

export interface CategoryCheckState { checked: boolean; indet: boolean }

export function useCatalogFilter() {
  // ── The lazy tree ───────────────────────────────────────────────────────────
  const rootNode = reactive<CategoryNode>({ id: LIBRARY_ID, parentId: null, title: '', level: -1, children: [], books: [] }) as CategoryNode
  const loading = shallowRef(false)
  /** Loaded folders by id, and each one's ancestor chain (root first, without the library). */
  const nodeById = new Map<number, CategoryNode>([[LIBRARY_ID, rootNode]])
  const nodeChains = new Map<number, number[]>([[LIBRARY_ID, []]])
  const folderLoads = new Map<number, Promise<void>>()

  function fetchFolder(node: CategoryNode): Promise<void> {
    let load = folderLoads.get(node.id)
    if (!load) {
      load = (async () => {
        const contents = await getCategoryContents(node.id === LIBRARY_ID ? null : node.id)
        const chain = node.id === LIBRARY_ID ? [] : [...(nodeChains.get(node.id) ?? []), node.id]
        node.children = contents.folders.map((f) => {
          const child = reactive<CategoryNode>({
            id: f.id,
            parentId: node.id === LIBRARY_ID ? null : node.id,
            title: f.title,
            level: node.level + 1,
            bookCount: f.bookCount,
            children: [],
            books: [],
          }) as CategoryNode
          nodeById.set(f.id, child)
          nodeChains.set(f.id, chain)
          return child
        })
        node.books = contents.bookIds.map((id) => summaryBook(id) as unknown as BookRow)
      })()
      load.catch(() => folderLoads.delete(node.id))
      folderLoads.set(node.id, load)
    }
    return load
  }

  async function loadFolder(node: CategoryNode): Promise<boolean> {
    try {
      await fetchFolder(node)
      return true
    } catch (err) {
      console.error('[useCatalogFilter] folder load failed:', err)
      return false
    }
  }

  async function loadTop() {
    if (folderLoads.has(LIBRARY_ID)) return
    loading.value = true
    await loadFolder(rootNode)
    loading.value = false
  }

  /** Loads every folder along a category chain (root first); the deepest node reached. */
  async function loadChain(chain: readonly number[]): Promise<CategoryNode | null> {
    let node: CategoryNode = rootNode
    if (!(await loadFolder(node))) return null
    for (const id of chain) {
      const next = node.children.find((c) => c.id === id)
      if (!next || !(await loadFolder(next))) return null
      node = next
    }
    return node
  }

  /** A loaded folder's ancestor chain (root first, without the library). */
  function chainOfNode(node: CategoryNode): number[] {
    return nodeChains.get(node.id) ?? []
  }
  /** The category chain of a book filed in this loaded folder. */
  function bookChainIn(node: CategoryNode): number[] {
    return node.id === LIBRARY_ID ? [] : [...chainOfNode(node), node.id]
  }

  // ── Book category chains (only for books in hand) ──────────────────────────────
  const bookChains = new Map<number, number[] | null>()
  const pendingChains = new Map<number, Promise<void>>()
  const chainsVersion = shallowRef(0)

  /** Books whose chain a running search stream will send (its BookFlags follow-up frame). */
  const streamExpected = new Set<number>()

  /** Fetches the chains of the books among these not held yet. A book a running search stream
   *  will send waits for that frame instead; one the frame could not answer is fetched then. */
  function requestChains(ids: Iterable<number>): Promise<void> {
    const waits = new Set<Promise<void>>()
    const missing: number[] = []
    let streamed: number[] | null = null
    for (const id of ids) {
      if (bookChains.has(id)) continue
      const held = pendingChains.get(id)
      if (held) {
        waits.add(held)
        if (streamExpected.has(id)) (streamed ??= []).push(id)
      }
      else missing.push(id)
    }
    for (let i = 0; i < missing.length; i += CHAIN_BATCH) {
      const batch = missing.slice(i, i + CHAIN_BATCH)
      const load = (async () => {
        try {
          const found = new Map((await getBookCategoryChains(batch)).map((row) => [row.bookId, row.categoryIds]))
          for (const id of batch) bookChains.set(id, found.get(id) ?? null)
          chainsVersion.value++
        } catch (err) {
          console.error('[useCatalogFilter] chain fetch failed:', err)
        } finally {
          for (const id of batch) pendingChains.delete(id)
        }
      })()
      for (const id of batch) pendingChains.set(id, load)
      waits.add(load)
    }
    const all = Promise.all(waits).then(() => {})
    if (!streamed) return all
    // A stream frame (or the stream's end) woke them: the ones still due from a later frame wait
    // again; the ones it could not answer are fetched now.
    return all.then(() => {
      const left = streamed!.filter((id) => !bookChains.has(id))
      return left.length ? requestChains(left) : undefined
    })
  }

  /**
   * One search stream's chains (Core sends each new result book's chain on the follow-up frame
   * after its hits frame): `expect` the books of a hits frame, `provide` the frame's rows, `end`
   * when the stream stops. Until its row lands, requestChains / chainOf wait for it instead of
   * asking Core; an empty row (Core could not read it) or a stream that ends first leaves the book
   * to the usual fetch. Holds nothing beyond the stream.
   */
  function streamChains() {
    let settle: (() => void) | null = null
    let waiting: Promise<void> | null = null
    const mine = new Set<number>()
    // Books whose row this stream already sent (Core sends each book once per search): never expected
    // again, so an empty row (a failed read) is left to the usual fetch instead of waiting for a row
    // that will not come.
    const answered = new Set<number>()
    const release = (id: number) => {
      if (!mine.delete(id)) return
      streamExpected.delete(id)
      if (pendingChains.get(id) === waiting) pendingChains.delete(id)
    }
    const flushWaiters = () => {
      const done = settle
      settle = null
      waiting = null
      done?.()
    }
    return {
      expect(ids: Iterable<number>) {
        for (const id of ids) {
          if (bookChains.has(id) || pendingChains.has(id) || answered.has(id)) continue
          if (!waiting) waiting = new Promise<void>((resolve) => { settle = resolve })
          mine.add(id)
          streamExpected.add(id)
          pendingChains.set(id, waiting)
        }
      },
      provide(rows: readonly { bookId: number; categoryIds: number[] }[] | null | undefined) {
        if (!rows?.length) return
        for (const row of rows) {
          if (row.categoryIds.length && !bookChains.has(row.bookId)) bookChains.set(row.bookId, row.categoryIds)
          answered.add(row.bookId)
          release(row.bookId)
        }
        // Every waiter re-checks: a book still unanswered is fetched by its requestChains.
        if (mine.size === 0) flushWaiters()
        else {
          const done = settle
          waiting = new Promise<void>((resolve) => { settle = resolve })
          for (const id of mine) pendingChains.set(id, waiting)
          done?.()
        }
        // New chains drawn; rows whose book was left unanswered ask again (chainOf queues them).
        chainsVersion.value++
      },
      end() {
        for (const id of [...mine]) release(id)
        answered.clear()
        flushWaiters()
        chainsVersion.value++
      },
    }
  }

  /** A book's chain, or undefined after asking for it (reactive); null = the library lacks it. */
  function chainOf(id: number): number[] | null | undefined {
    void chainsVersion.value
    if (bookChains.has(id)) return bookChains.get(id)
    queueChain(id)
    return undefined
  }

  // Drawn rows ask one by one; every id asked in the same tick goes in ONE request.
  let chainQueue = new Set<number>()
  let chainFlush: Promise<void> | null = null
  function queueChain(id: number) {
    if (pendingChains.has(id)) return
    chainQueue.add(id)
    chainFlush ??= Promise.resolve().then(() => {
      const ids = chainQueue
      chainQueue = new Set()
      chainFlush = null
      return requestChains(ids)
    })
  }
  /** Held chain, no fetch, not reactive. */
  function heldChain(id: number): number[] | null | undefined {
    return bookChains.get(id)
  }

  // ── Rules ─────────────────────────────────────────────────────────────────────
  const rules = shallowRef<ReadonlyMap<string, FilterRule>>(new Map())

  /** State inherited along a chain (deepest category rule, else library rule, else checked). */
  function inherited(map: ReadonlyMap<string, FilterRule>, chain: readonly number[]): boolean {
    for (let i = chain.length - 1; i >= 0; i--) {
      const r = map.get(`c${chain[i]}`)
      if (r) return r.checked
    }
    return map.get(LIBRARY_KEY)?.checked ?? true
  }

  function bookStateIn(map: ReadonlyMap<string, FilterRule>, id: number, chain: readonly number[] | null | undefined): boolean {
    const own = map.get(`b${id}`)
    if (own) return own.checked
    return inherited(map, chain ?? [])
  }

  /** A book's box. `chain` given for tree rows; @-list rows read the fetched chain. */
  function bookChecked(id: number, chain?: readonly number[]): boolean {
    return bookStateIn(rules.value, id, chain ?? chainOf(id))
  }

  /** An @-list row's box: undefined until its chain is known (fetched per drawn row, batched per tick). */
  function listBookChecked(id: number): boolean | undefined {
    const chain = chainOf(id)
    if (chain === undefined) return undefined
    return bookStateIn(rules.value, id, chain)
  }

  function categoryStateIn(map: ReadonlyMap<string, FilterRule>, node: CategoryNode): CategoryCheckState & { eff: boolean } {
    if (node.id === LIBRARY_ID) {
      const eff = map.get(LIBRARY_KEY)?.checked ?? true
      let indet = false
      for (const [key, r] of map) if (key !== LIBRARY_KEY && r.checked !== eff) { indet = true; break }
      return { eff, indet, checked: eff && !indet }
    }
    // A folder with no books counts nothing (as the old book-count boxes did).
    if (node.bookCount === 0) return { eff: false, indet: false, checked: false }
    const own = map.get(`c${node.id}`)
    const eff = own ? own.checked : inherited(map, chainOfNode(node))
    let indet = false
    for (const r of map.values()) if (r.checked !== eff && r.chain.includes(node.id)) { indet = true; break }
    return { eff, indet, checked: eff && !indet }
  }

  function categoryState(node: CategoryNode): CategoryCheckState {
    const { checked, indet } = categoryStateIn(rules.value, node)
    return { checked, indet }
  }

  /** The select-all box. */
  function selectAllState(): CategoryCheckState {
    return categoryState(rootNode)
  }

  function deleteBelow(map: Map<string, FilterRule>, categoryId: number) {
    if (categoryId === LIBRARY_ID) { map.clear(); return }
    for (const [key, r] of map) if (r.chain.includes(categoryId)) map.delete(key)
  }

  /** Sets a rule, dropping it when it only repeats what it inherits. */
  function putRule(map: Map<string, FilterRule>, key: string, checked: boolean, chain: number[]) {
    if (key === LIBRARY_KEY) {
      if (checked) map.delete(key)
      else map.set(key, { checked, chain: [] })
      return
    }
    map.delete(key)
    if (inherited(map, chain) !== checked) map.set(key, { checked, chain })
  }

  /**
   * Walks up from the folder at the end of `chain` (then each ancestor, then the library):
   * while every non-empty child of a folder is uniformly checked or unchecked, the folder's
   * rules collapse into one. Loads a folder along the chain if it is not loaded yet.
   */
  async function normalize(chain: readonly number[]) {
    // Stops at the top-level folders: never folds into the library rule, which would also
    // cover the shelf the tree hides (its books stay checked, as they always were).
    for (let depth = chain.length; depth >= 1; depth--) {
      const folder = await loadChain(chain.slice(0, depth))
      if (!folder || !(await loadFolder(folder))) return
      const map = rules.value
      const bookChain = bookChainIn(folder)
      let uniform: boolean | null = null
      let mixed = false
      const take = (state: boolean) => {
        if (uniform === null) uniform = state
        else if (uniform !== state) mixed = true
      }
      for (const child of folder.children) {
        if (child.bookCount === 0) continue
        const s = categoryStateIn(map, child)
        if (s.indet) { mixed = true; break }
        take(s.eff)
        if (mixed) break
      }
      if (!mixed) for (const book of folder.books) { take(bookStateIn(map, book.id, bookChain)); if (mixed) break }
      // (Assigned inside `take`: TS cannot follow that, so re-read it typed.)
      const verdict = uniform as boolean | null
      if (mixed || verdict === null) return
      const next = new Map(map)
      deleteBelow(next, folder.id)
      putRule(next, `c${folder.id}`, verdict, chainOfNode(folder))
      rules.value = next
    }
  }

  // ── Mutations ─────────────────────────────────────────────────────────────────
  // Serialized: each mutation (with its normalize, which may await folder loads) runs after
  // the previous one finished, so a fast second click never interleaves with the first.
  let queue: Promise<void> = Promise.resolve()
  /** Bumped once per FINISHED selection change (after its normalize): what the hit filter re-asks Core on. */
  const selectionVersion = shallowRef(0)
  function enqueue(job: () => void | Promise<void>): Promise<void> {
    const run = queue
      .then(job)
      .catch((err) => console.error('[useCatalogFilter] selection change failed:', err))
      .finally(() => { selectionVersion.value++ })
    queue = run
    return run
  }

  function setCategory(node: CategoryNode, checked: boolean): Promise<void> {
    // A folder with no books has nothing to select (its box never changes).
    if (node.bookCount === 0) return Promise.resolve()
    return enqueue(async () => {
      const next = new Map(rules.value)
      deleteBelow(next, node.id)
      putRule(next, `c${node.id}`, checked, node.id === LIBRARY_ID ? [] : chainOfNode(node))
      rules.value = next
      if (node.id !== LIBRARY_ID) await normalize(chainOfNode(node))
    })
  }

  function setBook(id: number, chain: number[], checked: boolean) {
    const next = new Map(rules.value)
    putRule(next, `b${id}`, checked, chain)
    rules.value = next
  }

  /** Toggles a book; its chain is the tree row's, or fetched (an @-list row). */
  function toggleBook(id: number, treeChain?: number[]): Promise<void> {
    return enqueue(() => toggleBookNow(id, treeChain))
  }
  async function toggleBookNow(id: number, treeChain?: number[]) {
    let chain: number[] | null | undefined = treeChain ?? heldChain(id)
    if (chain === undefined) {
      await requestChains([id])
      chain = heldChain(id)
    }
    if (!chain) return
    setBook(id, chain, !bookChecked(id, chain))
    await normalize(chain)
  }

  function checkAll() { return enqueue(() => { rules.value = new Map() }) }
  function uncheckAll() { return enqueue(() => { rules.value = new Map([[LIBRARY_KEY, { checked: false, chain: [] }]]) }) }

  /** The @ list's "check what is shown". */
  function checkVisible(ids: number[]): Promise<void> {
    return enqueue(() => checkVisibleNow(ids))
  }
  async function checkVisibleNow(ids: number[]) {
    await requestChains(ids)
    const next = new Map(rules.value)
    const chains = new Map<string, number[]>()
    for (const id of ids) {
      const chain = heldChain(id)
      if (!chain) continue
      putRule(next, `b${id}`, true, chain)
      chains.set(chain.join('/'), chain)
    }
    rules.value = next
    // Deepest chains first, so a collapsed folder is seen by its parent's pass.
    for (const chain of [...chains.values()].sort((a, b) => b.length - a.length)) await normalize(chain)
  }

  /** The rules as Core takes them. */
  function coreRules(): BookSelectionRule[] {
    const list: BookSelectionRule[] = []
    for (const [key, r] of rules.value) {
      const id = Number(key.slice(1))
      list.push(key[0] === 'b' ? { bookId: id, checked: r.checked } : { categoryId: id, checked: r.checked })
    }
    return list
  }

  function saveRules(): SavedFilterRule[] {
    return [...rules.value].map(([key, r]) => [key, r.checked, [...toRaw(r.chain)]])
  }
  /**
   * Restores saved rules. Saved chains are not trusted (the library may have changed): each
   * category's chain is read again from Core (getCategoryChains, one call), each book's too
   * (getBookCategoryChains); rules whose ids no longer exist are dropped; then each chain
   * is normalized.
   */
  function restoreRules(saved: SavedFilterRule[] | undefined): Promise<void> {
    return enqueue(async () => {
      const entries = (saved ?? []).filter(([key]) => typeof key === 'string' && /^[cb]-?\d+$/.test(key))
      const bookIds = entries.filter(([key]) => key[0] === 'b').map(([key]) => Number(key.slice(1)))
      await requestChains(bookIds)
      const next = new Map<string, FilterRule>()
      // Every category's chain in one call (the orphan folder needs none).
      const categoryIdOf = (key: string): number | null =>
        key[0] !== 'c' || key === LIBRARY_KEY ? null : Number(key.slice(1))
      const toRead = [...new Set(entries
        .map(([key]) => categoryIdOf(key))
        .filter((id): id is number => id !== null && id !== -999999))]
      let readChains: (CategoryChainStep[] | undefined)[] = []
      try {
        readChains = await getCategoryChains(toRead)
      } catch {
        readChains = []
      }
      const stepsById = new Map(toRead.map((id, i) => [id, readChains[i]]))
      const categoryChains = entries.map(([key]) => {
        const id = categoryIdOf(key)
        if (id === null) return null
        const steps = id === -999999 ? [{ id }] : stepsById.get(id)
        if (!steps) return undefined
        // The steps end with the category itself; its rule's chain is its ancestors.
        return steps.length && steps[steps.length - 1]!.id === id ? steps.slice(0, -1).map((s) => s.id) : undefined
      })
      const toNormalize: number[][] = []
      entries.forEach(([key, checked], i) => {
        if (key === LIBRARY_KEY) { next.set(key, { checked: !!checked, chain: [] }); return }
        if (key[0] === 'b') {
          const chain = heldChain(Number(key.slice(1)))
          if (!chain) return
          next.set(key, { checked: !!checked, chain })
          toNormalize.push(chain)
          return
        }
        const chain = categoryChains[i]
        if (!chain) return
        next.set(key, { checked: !!checked, chain })
        toNormalize.push(chain)
      })
      rules.value = next
      for (const chain of toNormalize.sort((a, b) => b.length - a.length)) await normalize(chain)
    })
  }

  return {
    rootNode,
    loading,
    loadTop,
    loadFolder,
    loadChain,
    chainOfNode,
    bookChainIn,
    requestChains,
    streamChains,
    chainOf,
    heldChain,
    chainsVersion,
    rules,
    selectionVersion,
    bookChecked,
    listBookChecked,
    categoryState,
    selectAllState,
    setCategory,
    toggleBook,
    checkAll,
    uncheckAll,
    checkVisible,
    coreRules,
    saveRules,
    restoreRules,
  }
}

export type CatalogFilter = ReturnType<typeof useCatalogFilter>
