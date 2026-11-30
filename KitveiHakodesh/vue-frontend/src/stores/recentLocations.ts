import { toRaw } from 'vue'
import { dbDelete, dbGet, dbListEntriesWithPrefix, dbSet } from '@/utils/persistence'
import { locationKey, type NavLocation } from './navLocation'
import {
  capByPopularity,
  pinBudgetExhausted,
  scoreAfterVisit,
  sortByPopularity,
  VISIT_POINTS,
  type PopularityScored,
} from './popularityScore'
import { logged } from '@/utils/errorLog'

/**
 * The `app-recent-tabs` slice - locations the reader has visited, persisted per
 * workspace. ONE list behind TWO views:
 *   - the address bar dropdown shows it newest first (sortedByRecency);
 *   - the home page cards show its document entries most-used first (sortedByPopularity).
 *
 * Deliberately NOT tied to tabs. An entry is a self-describing location
 * (see navLocation.ts), so it outlives the tab that produced it, and removing one
 * has no effect on any open tab. Selecting one navigates the CURRENT tab, exactly
 * as an address bar does.
 *
 * Ranking and eviction are popularity (stores/popularityScore): a visit adds points
 * that decay over time; pinned entries stay. The cap keeps the most-used entries.
 *
 * TWO history lists - name them by what the user sees, never just "history":
 *   - Address bar dropdown + home page cards = this list (tabStore.recentLocations).
 *   - Back/Forward arrow menu = navHistory.ts, per tab, in memory only.
 */
const RECENT_DB = 'app-recent-tabs'

/** Bound on distinct documents (deduped by document, so not 50 visits). */
export const RECENT_LOCATIONS_MAX = 50

/** Pins may not fill the list, or a new document could never earn a place. */
const MAX_PINNED = RECENT_LOCATIONS_MAX - 4

/** A recents entry: a location plus its popularity (visits, decayed) and pin. */
export type RecentLocation = NavLocation & PopularityScored

interface PersistedRecentLocations {
  /** Kept as `tabs` for compatibility with lists written by earlier builds. */
  tabs: RecentLocation[]
}

function key(wsId: string): string {
  return `recent:${wsId}`
}

export function loadRecentLocations(wsId: string): Promise<RecentLocation[]> {
  return dbGet<PersistedRecentLocations>(RECENT_DB, key(wsId))
    .then((v) => withScores((v?.tabs ?? []).filter(isWellFormed)))
    .catch(logged('recentLocations: loadRecentLocations', []))
}

/**
 * Entries written before the list was ranked carry no score: each gets one visit.
 * Their recency stamp stands in for the visit time - smaller than any real time, so
 * they rank below anything visited since and keep their old order among themselves.
 */
function withScores(list: RecentLocation[]): RecentLocation[] {
  const now = Date.now()
  return list.map((l) =>
    Number.isFinite(l.score) && Number.isFinite(l.scoredAt) && Number.isFinite(l.lastVisitedAt)
      ? l
      : { ...l, score: VISIT_POINTS, scoredAt: now, lastVisitedAt: l.recentStamp },
  )
}

/**
 * Entries written by earlier builds were tab snapshots, not locations — they have
 * no recentStamp or route. Drop them rather than migrate: recents rebuilds itself
 * from ordinary use within minutes.
 */
function isWellFormed(loc: NavLocation): boolean {
  return !!loc && typeof loc.route === 'string' && (loc.route as string) !== '/txt-view' && typeof loc.recentStamp === 'number'
}

export function saveRecentLocations(wsId: string, locations: RecentLocation[]): Promise<void> {
  // IndexedDB structured-clones what it stores and cannot clone a Vue reactive
  // proxy, so unwrap to plain objects here rather than at each call site.
  return dbSet<PersistedRecentLocations>(RECENT_DB, key(wsId), { tabs: toPlain(locations) })
}

/** A deleted workspace's recents go with it. */
export function deleteRecentLocations(wsId: string): Promise<void> {
  return dbDelete(RECENT_DB, key(wsId)).catch(() => {/* non-fatal */})
}

/**
 * Records a visit: replaces any existing entry for the same DOCUMENT (so
 * revisiting a book updates its position and bumps it rather than stacking
 * duplicates), adds the visit's points, keeps its pin, then caps the list.
 */
export function recordVisit(locations: RecentLocation[], visit: NavLocation): RecentLocation[] {
  const docKey = locationKey(visit)
  const now = Date.now()
  const existing = locations.find((l) => locationKey(l) === docKey)
  const entry: RecentLocation = {
    ...visit,
    score: existing ? scoreAfterVisit(existing, now) : VISIT_POINTS,
    scoredAt: now,
    lastVisitedAt: now,
    ...(existing?.pinned ? { pinned: true } : {}),
    // Kept until the book view records this open's own (see tabStore.recordBookDetails).
    ...(existing?.categoryPath && existing.bookId === visit.bookId ? { categoryPath: existing.categoryPath } : {}),
  }
  const next = [entry, ...locations.filter((l) => locationKey(l) !== docKey)]
  return capByPopularity(next, now, {
    max: RECENT_LOCATIONS_MAX,
    maxPinned: MAX_PINNED,
    keyOf: locationKey,
    protectedKey: docKey,
    floorBelowCap: false,
  })
}

/** Flips a document's pin. Refused (list unchanged) when the pin budget is used up. */
export function togglePin(locations: RecentLocation[], docKey: string): RecentLocation[] {
  const target = locations.find((l) => locationKey(l) === docKey)
  if (!target) return locations
  if (!target.pinned && pinBudgetExhausted(locations, MAX_PINNED)) return locations
  return locations.map((l) => (l === target ? { ...l, pinned: !l.pinned } : l))
}

/** Most-recent-first: the address bar dropdown. */
export function sortedByRecency<T extends NavLocation>(locations: T[]): T[] {
  return [...locations].sort((a, b) => b.recentStamp - a.recentStamp)
}

/** Pinned first, then most-used: the home page cards. */
export function sortedByPopularity(locations: RecentLocation[]): RecentLocation[] {
  return sortByPopularity(locations, Date.now())
}

/**
 * Entries that point into the seforim library (books, and searches whose results and
 * positions are library ids) - dropped when the reader switches library. Local files,
 * HebrewBooks and sites mean the same in any library, so they stay, pins included.
 */
export function isLibraryDependent(loc: NavLocation): boolean {
  return loc.route === '/book-view' || loc.route === '/search'
}

/** Drops library-dependent entries from every workspace's stored list. */
export async function pruneStoredLibraryLocations(): Promise<void> {
  const entries = await dbListEntriesWithPrefix<PersistedRecentLocations>(RECENT_DB, 'recent:').catch(logged('recentLocations: pruneStoredLibraryLocations', []))
  await Promise.all(
    entries.map(([k, v]) => {
      const kept = (v?.tabs ?? []).filter((l) => !isLibraryDependent(l))
      return kept.length === (v?.tabs ?? []).length ? undefined : dbSet<PersistedRecentLocations>(RECENT_DB, k, { tabs: kept })
    }),
  )
}

/**
 * Deep-unwraps reactive proxies into plain objects and arrays (strings, numbers and
 * booleans pass through). A proxy can sit at any depth: an entry patched by spreading
 * a reactive entry carries its nested `position` as a proxy.
 */
function toPlain<T>(value: T): T {
  const raw = toRaw(value)
  if (Array.isArray(raw)) return raw.map(toPlain) as T
  if (raw && typeof raw === 'object') {
    const out: Record<string, unknown> = {}
    for (const k in raw) out[k] = toPlain((raw as Record<string, unknown>)[k])
    return out as T
  }
  return raw
}
