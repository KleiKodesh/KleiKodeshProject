import { computed, reactive, ref, shallowRef, watch, type Ref } from 'vue'
import type { LocalFileSearchResult, LocalFileSearchSortOrder } from '@/features/local-file-search/useLocalFileSearch'
import { explorerEntries } from '@/webview-host/fileExplorerApi'
import type { ExplorerItem } from './useFileExplorer'
import type { SortColumn, SortKey } from './useExplorerItems'

/** A file the search found, as an item of the list. */
export interface FoundItem extends ExplorerItem { hit: LocalFileSearchResult }
/** What was found, for the list: a row is asked for when it is drawn, and is undefined until it is there. */
export interface FoundList { count: number; itemAt: (index: number) => FoundItem | undefined; typeNames: string[] }

/** The orders the index has; it knows no size and no date of creation. It gives dates newest first, the others from the first letter on. */
const ORDERS: Partial<Record<SortKey, LocalFileSearchSortOrder>> = { relevance: 'relevance', name: 'fileName', modified: 'date', type: 'fileType', path: 'fullPath' }

/** The type column has room for it from the start, and does not widen when the first types arrive. */
const COMMON_LONG_TYPE = 'Microsoft Word Document'
/** Seen rows whose size and type are kept. */
const FACTS_KEPT = 5000

/** The search's results in the folder list's own views. The index knows names and dates; size and type are read for the rows drawn, no others. */
export function useFoundItems(results: Ref<(LocalFileSearchResult | undefined)[]>, rowsVersion: Ref<number>, loadRow: (index: number) => void, order: Ref<LocalFileSearchSortOrder>) {
  /** Kept from one search to the next: a file found again stands as it was, not blank and filled anew at every letter. */
  let facts = new Map<string, { size: number; typeName: string; realName?: string }>()
  let wanted = new Set<string>()
  const factsVersion = ref(0)
  /** Of the rows seen; it grows, so a column does not jump while scrolling. */
  const typeNames = new Set<string>([COMMON_LONG_TYPE])
  /** Counts the lists: another one starts at its top. */
  const listNumber = ref(0)
  const index = ref(-1)
  const chosen = shallowRef<FoundItem | null>(null)

  async function readFacts() {
    const paths = [...wanted], into = facts
    wanted = new Set()
    try {
      const found = await explorerEntries('', paths)
      if (into !== facts) return
      for (const { name, entry } of found) {
        if (!entry) continue
        into.set(name, { size: entry.size, typeName: entry.typeName, realName: entry.name })
        typeNames.add(entry.typeName)
      }
      factsVersion.value++
    } catch (err) { console.error('[file explorer] reading the found files failed', err) }
  }
  // ── What was renamed or deleted here: the index learns of it moments later, so these rows are put right on the spot ──
  /** By the row's place in the index's answer: the names it had, the first one first. */
  let names = new Map<number, LocalFileSearchResult[]>()
  /** The rows whose file is gone, in order. */
  let gone: number[] = []
  const changes = ref(0)
  async function recheck() {
    const mine = names, all = [...mine.values()].flat()
    if (!all.length) return
    const there = new Set((await explorerEntries('', all.map((hit) => hit.fullPath))).filter((one) => one.entry || one.isOther).map((one) => one.name))
    if (mine !== names) return
    const lost: number[] = []
    for (const [at, hits] of mine) {
      const now = hits.find((hit) => there.has(hit.fullPath))
      if (now) results.value[at] = now
      else lost.push(at)
    }
    gone = lost.sort((a, b) => a - b)
    choose(-1)
    changes.value++
  }
  /** After a rename or a delete of the chosen row: it is asked what became of the file. */
  async function changed(item: FoundItem, newName?: string) {
    const at = results.value.indexOf(item.hit)
    if (at < 0) return
    const hits = names.get(at) ?? [item.hit]
    if (newName) hits.push({ ...item.hit, fileName: newName, fullPath: `${item.hit.path}\\${newName}` })
    names.set(at, hits)
    await recheck()
  }

  /** The other way round: the index's rows from the last to the first. */
  const turned = ref(false)
  const count = () => results.value.length - gone.length
  function itemAt(place: number): FoundItem | undefined {
    let at = turned.value ? count() - 1 - place : place
    for (const lost of gone) if (lost <= at) at++
    const hit = results.value[at]
    if (!hit) {
      if (at >= 0 && at < results.value.length) queueMicrotask(() => loadRow(at))
      return undefined
    }
    let known = facts.get(hit.fullPath)
    if (!known) {
      facts.set(hit.fullPath, (known = { size: -1, typeName: '' }))
      if (!wanted.size) queueMicrotask(() => void readFacts())
      wanted.add(hit.fullPath)
    }
    return { name: hit.addinName || hit.displayName || known.realName || hit.fileName, path: hit.fullPath, isFolder: false, modifiedMs: hit.modifiedDate, ...known, hit }
  }
  // The rows fill in the same array: a new object tells the list to draw them.
  const list = computed<FoundList>(() => {
    void rowsVersion.value
    void factsVersion.value
    void turned.value
    void changes.value
    return { count: count(), itemAt, typeNames: [...typeNames] }
  })
  function choose(at: number) {
    index.value = at
    chosen.value = at < 0 ? null : itemAt(at) ?? null
  }
  watch(results, () => {
    if (facts.size > FACTS_KEPT) { facts = new Map(); wanted = new Set() }
    names = new Map()
    gone = []
    listNumber.value++
    choose(-1)
  }, { flush: 'sync' })
  // Chosen by a key before its row was there.
  watch(list, () => { if (index.value >= 0 && !chosen.value) choose(index.value) })

  const sortBy = computed(() => (Object.keys(ORDERS) as SortKey[]).find((key) => ORDERS[key] === order.value)!)
  const descending = computed(() => (order.value === 'date') !== turned.value)
  const canSort = (key: SortKey) => !!ORDERS[key]
  /** The same one again turns it round; the best matches always come first. */
  function sort(key: SortKey, down = sortBy.value === key ? !descending.value : false) {
    if (!ORDERS[key]) return
    const turn = key !== 'relevance' && down !== (key === 'modified')
    if (ORDERS[key] === order.value && turn !== turned.value) { listNumber.value++; choose(-1) }
    turned.value = turn
    order.value = ORDERS[key]!
  }
  /** The title the arrow stands over. */
  const column = computed<SortColumn | null>(() => (sortBy.value === 'name' || sortBy.value === 'modified' || sortBy.value === 'type' ? sortBy.value : null))
  return reactive({ list, listNumber, index, chosen, choose, sortBy, column, descending, canSort, sort, changed, recheck })
}
