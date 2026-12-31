/**
 * Frequently visited folders store.
 *
 * Tracks two kinds of folder, ranked together by popularity rather than
 * recency: file-system folders the user opens files from (the home card reopens
 * the file dialog there) and book-catalog categories the user enters (the home
 * card reopens the catalog at that category).
 *
 * Ranked by popularity rather than recency — see stores/popularityScore for the
 * scoring model shared with the recently-opened files.
 *
 * Only this store may access the `app-frequent-folders` IDB database.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { dbGet, dbUpdate } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { folderDisplayName } from '@/utils/filePath'
import {
  capByPopularity,
  decayEntry,
  pinBudgetExhausted,
  scoreAfterVisit,
  sortByPopularity,
  VISIT_POINTS,
  type PopularityScored,
} from '@/stores/popularityScore'

// ── Types ─────────────────────────────────────────────────────────────────────

export interface FileSystemFolderEntry extends PopularityScored {
  /** Absent on file-system folders (also on lists written before catalog categories existed). */
  kind?: 'fileSystem'
  /** Absolute folder path. Also the entry's identity. */
  path: string
  /** Display name — the folder's own last segment. */
  name: string
}

export interface CatalogCategoryFolderEntry extends PopularityScored {
  kind: 'catalogCategory'
  /** The entry's identity: catalogCategoryKey(categoryId). */
  path: string
  /** Display name — the category's own title. */
  name: string
  categoryId: number
  /** Category titles from the catalog root down to this category, inclusive. */
  categoryTitles: string[]
  /**
   * Always true when written — callers track only categories holding books
   * directly. Entries without it predate that rule and are not shown.
   */
  containsBooks: true
}

export type FrequentFolderEntry = FileSystemFolderEntry | CatalogCategoryFolderEntry

/** Identity of a catalog-category entry — prefixed so it never collides with a file-system path. */
export function catalogCategoryKey(categoryId: number): string {
  return `catalog-category:${categoryId}`
}

export function isCatalogCategoryEntry(entry: FrequentFolderEntry): entry is CatalogCategoryFolderEntry {
  return entry.kind === 'catalogCategory'
}

const FREQUENT_FOLDERS_DB = 'app-frequent-folders'
const LIST_KEY = 'list'

const FREQUENT_FOLDERS_MAX = 30

/**
 * Pins may not fill the whole list. Without this, pinning every slot would leave
 * no room for a newly visited folder to accumulate a score, so it could never
 * earn a tile however often it was opened.
 */
const MAX_PINNED = FREQUENT_FOLDERS_MAX - 4

/** This store's cap, on the shared popularity rules. */
function capList(
  list: FrequentFolderEntry[],
  now: number,
  protectedPath?: string,
): FrequentFolderEntry[] {
  return capByPopularity(list, now, {
    max: FREQUENT_FOLDERS_MAX,
    maxPinned: MAX_PINNED,
    keyOf: (e) => e.path,
    protectedKey: protectedPath,
  })
}

// ── In-memory cache ───────────────────────────────────────────────────────────
// null means not yet loaded from IDB. At most FREQUENT_FOLDERS_MAX tiny objects.

let _cache: FrequentFolderEntry[] | null = null
let _loadPromise: Promise<FrequentFolderEntry[]> | null = null

function ensureLoaded(): Promise<FrequentFolderEntry[]> {
  if (_cache !== null) return Promise.resolve(_cache)
  if (_loadPromise) return _loadPromise
  _loadPromise = dbGet<FrequentFolderEntry[]>(FREQUENT_FOLDERS_DB, LIST_KEY)
    .then((entries) => {
      _cache = entries ?? []
      _loadPromise = null
      return _cache
    })
    .catch(() => {
      // A failed read must not wedge the loader — an empty list is a valid state
      // and the next visit will write a fresh one.
      _cache = []
      _loadPromise = null
      return _cache
    })
  return _loadPromise
}

/** The list right now, or null before the first IDB read finishes. */
export function peekFrequentFolders(): FrequentFolderEntry[] | null {
  return _cache
}

/** Bumped when another page (Word pane / desktop app), or a folder pinned in the file dialog, changed the list: a view showing it asks for it again. */
export const frequentFoldersRevision = ref(0)

let changes = 0
let writing = 0

/** One change, applied to the list in memory at once and to the STORED one in one transaction (another page writes it too). */
function change(apply: (list: FrequentFolderEntry[]) => FrequentFolderEntry[]): void {
  if (_cache !== null) _cache = apply(_cache)
  const mine = ++changes
  writing++
  let stored: FrequentFolderEntry[] | null = null
  dbUpdate<FrequentFolderEntry[]>(FREQUENT_FOLDERS_DB, LIST_KEY, (list) => (stored = apply(list ?? [])))
    .then(() => {
      if (stored && mine === changes) _cache = stored
      announceSharedChange(FREQUENT_FOLDERS_DB)
    })
    .catch(() => {
      // Losing a visit count is not worth surfacing to the user.
    })
    .finally(() => { writing-- })
}

async function reloadStored(): Promise<void> {
  if (_cache === null) return
  const before = changes
  const stored = (await dbGet<FrequentFolderEntry[]>(FREQUENT_FOLDERS_DB, LIST_KEY)) ?? []
  if (changes !== before || writing > 0 || JSON.stringify(stored) === JSON.stringify(_cache)) return
  _cache = stored
  frequentFoldersRevision.value++
}

/**
 * Forgets the in-memory list. The database itself is driver-owned, so a reset
 * drops it with `dropDatabase`; this clears the cache that would otherwise be
 * written straight back out on the next visit.
 */
export function resetFrequentFoldersCache(): void {
  _cache = null
  _loadPromise = null
}

// ── Store ─────────────────────────────────────────────────────────────────────

export const useFrequentFoldersStore = defineStore('frequentFolders', () => {
  onSharedChange(FREQUENT_FOLDERS_DB, reloadStored)

  /** The retained folders, most popular first. One IDB read on first call. */
  function getList(): Promise<FrequentFolderEntry[]> {
    return ensureLoaded().then((list) => sortByPopularity(list, Date.now()))
  }

  /**
   * Adds a visit's points to the entry keyed `key`, creating it with `fresh` when
   * absent. `fresh` also supplies the descriptive fields, recomputed on every
   * visit rather than carried forward: the stored ones are only as fresh as the
   * visit that created them.
   *
   * Fire-and-forget: neither the first load nor the IDB write is awaited.
   */
  function trackVisit(key: string, fresh: (now: number) => FrequentFolderEntry): void {
    const now = Date.now()

    const bump = (list: FrequentFolderEntry[]): FrequentFolderEntry[] => {
      const existing = list.find((e) => e.path === key)
      const entry: FrequentFolderEntry = existing
        ? {
            ...decayEntry(existing, now),
            ...fresh(now),
            pinned: existing.pinned,
            score: scoreAfterVisit(existing, now),
            scoredAt: now,
            lastVisitedAt: now,
          }
        : fresh(now)
      return capList([entry, ...list.filter((e) => e.path !== key)], now, key)
    }

    void ensureLoaded().then(() => change(bump))
  }

  /** Record that a file was opened from `folderPath`. */
  function trackFolderVisit(folderPath: string): void {
    if (!folderPath) return
    trackVisit(folderPath, (now) => ({
      path: folderPath,
      name: folderDisplayName(folderPath),
      score: VISIT_POINTS,
      scoredAt: now,
      lastVisitedAt: now,
    }))
  }

  /** Record that the user entered a book-catalog category. */
  function trackCatalogCategoryVisit(categoryId: number, categoryTitles: string[]): void {
    if (categoryTitles.length === 0) return
    const key = catalogCategoryKey(categoryId)
    trackVisit(key, (now) => ({
      kind: 'catalogCategory',
      path: key,
      name: categoryTitles[categoryTitles.length - 1]!,
      categoryId,
      categoryTitles,
      containsBooks: true,
      score: VISIT_POINTS,
      scoredAt: now,
      lastVisitedAt: now,
    }))
  }

  /**
   * Toggles the pinned state of a folder and persists. Returns the updated list
   * (most popular first), or an empty list if the cache has not loaded yet.
   *
   * Pinning is refused once MAX_PINNED is reached — silently accepting it would
   * let the cap drop the pin again on the next write, which reads as the pin not
   * having stuck.
   */
  function togglePin(path: string): FrequentFolderEntry[] {
    if (_cache === null) return []
    const now = Date.now()
    const target = _cache.find((e) => e.path === path)
    if (target && !target.pinned && pinBudgetExhausted(_cache, MAX_PINNED)) {
      return sortByPopularity(_cache, now)
    }
    const pinned = !target?.pinned
    change((list) => capList(
      list.map((e) => (e.path === path ? { ...e, pinned } : e)),
      now,
      // A pin toggle must not evict the folder being toggled.
      path,
    ))
    return sortByPopularity(_cache, now)
  }

  /**
   * Pins a folder that may not be in the list yet, or takes its pin away (one never opened from then leaves the list). False: there
   * are as many pins as the list takes (MAX_PINNED). Views showing the list are told.
   */
  async function setFolderPin(folderPath: string, pinned: boolean): Promise<boolean> {
    const list = await ensureLoaded()
    const now = Date.now()
    const isIt = (e: FrequentFolderEntry) => e.path.toLowerCase() === folderPath.toLowerCase()
    if (pinned && !list.some((e) => isIt(e) && e.pinned) && pinBudgetExhausted(list, MAX_PINNED)) return false
    change((stored) => {
      if (stored.some(isIt)) return capList(stored.map((e) => (isIt(e) ? { ...e, pinned } : e)), now)
      if (!pinned) return stored
      const entry: FileSystemFolderEntry = { path: folderPath, name: folderDisplayName(folderPath), score: 0, scoredAt: now, lastVisitedAt: now, pinned: true }
      return capList([entry, ...stored], now, folderPath)
    })
    frequentFoldersRevision.value++
    return true
  }

  /**
   * Removes a folder and persists. Returns the updated list (most popular
   * first), or an empty list if the cache has not loaded yet.
   *
   * The folder can reappear if the user opens files from it again — this clears
   * the accumulated score, it does not blacklist the path.
   */
  function removeEntry(path: string): FrequentFolderEntry[] {
    if (_cache === null) return []
    const now = Date.now()
    change((list) => capList(list.filter((e) => e.path !== path), now))
    return sortByPopularity(_cache, now)
  }

  return { getList, trackFolderVisit, trackCatalogCategoryVisit, togglePin, setFolderPin, removeEntry }
})
