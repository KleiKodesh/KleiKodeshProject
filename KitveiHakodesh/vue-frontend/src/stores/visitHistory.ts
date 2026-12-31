/**
 * The history: every document the reader opened, one record per visit, as Chrome's history. The third
 * list beside recentLocations.ts (one row per document, 50 at most) and navHistory.ts (Back / Forward).
 *
 * Owns the `app-visit-history` database. One history for the whole profile, whatever the workspace, as Chrome's is one
 * for all its windows; the Word panes and the desktop app share it. Read from the newest visit back, a page at a
 * time by cursor: never the whole list in memory.
 *
 * From Chromium (2e1ddd3dc1): visits older than 90 days go (history_backend.h kExpireDaysThreshold); one row per
 * address and day, at its latest visit (browsing_history_service.cc MergeDuplicateResults); deleting a row deletes
 * that address's visits of that day (RemoveVisits, SetTimeRangeForOneDay); pages of 150 visits (constants.ts).
 */
import { isDatabaseSealed, plainForStorage } from '@/utils/persistence'
import { logError } from '@/utils/errorLog'
import { announceSharedChange } from '@/webview-host/sharedData'
import { locationKey, type NavLocation } from './navLocation'
import { dayStart, matchesQuery, nextDayStart, parseQuery } from './visitHistoryRules'

export const VISIT_HISTORY_DB = 'app-visit-history'
const STORE = 'visits'
const BY_KEY = 'key_time'
const EXPIRE_DAYS = 90
export const VISITS_PER_PAGE = 150

export interface Visit extends Omit<NavLocation, 'id' | 'position' | 'recentStamp'> {
  /** When, in ms; also the record's key, so two visits never share one. */
  time: number
  /** The document visited; a site's page by its full address. */
  key: string
}

let db: IDBDatabase | null = null

function openDb(): Promise<IDBDatabase> {
  if (db) return Promise.resolve(db)
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VISIT_HISTORY_DB, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'time' }).createIndex(BY_KEY, ['key', 'time'])
    }
    request.onsuccess = () => {
      const opened = request.result
      // Another page deletes this database (a reset there): an open connection would block it.
      opened.onversionchange = () => { opened.close(); if (db === opened) db = null }
      db = opened
      resolve(opened)
    }
    request.onerror = () => reject(request.error)
  })
}

/** Runs `work` in one transaction; resolves once it has landed, with what `work` handed to `done`. */
async function inTransaction<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore, done: (value: T) => void) => void): Promise<T | undefined> {
  const transaction = (await openDb()).transaction(STORE, mode)
  return new Promise((resolve, reject) => {
    let result: T | undefined
    transaction.oncomplete = () => resolve(result)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
    work(transaction.objectStore(STORE), (value) => { result = value })
  })
}

/** Writes run one after another: a title that arrives right after its visit finds the visit stored. */
let writes: Promise<unknown> = Promise.resolve()
function write(where: string, work: () => Promise<unknown>): void {
  if (typeof indexedDB === 'undefined') return
  writes = writes
    .then(() => (isDatabaseSealed(VISIT_HISTORY_DB) ? undefined : work()))
    .catch((e: unknown) => logError(`visitHistory: ${where}`, e))
}

const visitKey = (location: NavLocation) =>
  location.route === '/web-view' && location.webUrl ? `web:${location.webUrl}` : locationKey(location)

let hasExpiredOld = false

export function addVisit(location: NavLocation): void {
  const { id: _id, position: _position, recentStamp: _stamp, ...place } = location
  const visit: Visit = plainForStorage({ ...place, key: visitKey(location), time: Date.now() })
  write('addVisit', () => inTransaction('readwrite', (store) => {
    if (!hasExpiredOld) {
      hasExpiredOld = true
      store.delete(IDBKeyRange.upperBound(Date.now() - EXPIRE_DAYS * 86_400_000))
    }
    const add = () => {
      const taken = store.getKey(visit.time)
      taken.onsuccess = () => {
        if (taken.result === undefined) { store.add(visit); return }
        visit.time++
        add()
      }
    }
    add()
  }))
}

/** What became known after the document opened (its own title, a book's shelves), put on its latest visit. */
export function patchLatestVisit(location: NavLocation, change: (visit: Visit) => Partial<Visit>): void {
  const key = visitKey(location)
  write('patchLatestVisit', () => inTransaction('readwrite', (store) => {
    const request = store.index(BY_KEY).openCursor(IDBKeyRange.bound([key, 0], [key, Infinity]), 'prev')
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor) cursor.update(plainForStorage({ ...(cursor.value as Visit), ...change(cursor.value as Visit) }))
    }
  }))
}

export interface VisitReader {
  /** The next rows, newest first; null when `cancel` came first. */
  next: () => Promise<Visit[] | null>
  finished: () => boolean
  cancel: () => void
}

/** Reads the history back from now; with a query, only the visits it matches. */
export function readVisits(query: string): VisitReader {
  const parsed = parseQuery(query)
  let before = Infinity
  let day = 0
  let seenThatDay = new Set<string>()
  let isFinished = false
  let isCancelled = false

  async function next(): Promise<Visit[] | null> {
    await writes
    const rows: Visit[] = []
    let taken = 0
    await inTransaction<void>('readonly', (store) => {
      const request = store.openCursor(IDBKeyRange.upperBound(before, true), 'prev')
      request.onsuccess = () => {
        if (isCancelled) return
        const cursor = request.result
        if (!cursor) { isFinished = true; return }
        const visit = cursor.value as Visit
        before = visit.time
        if (matchesQuery(visit, parsed)) {
          taken++
          const visitDay = dayStart(visit.time)
          if (visitDay !== day) { day = visitDay; seenThatDay = new Set() }
          if (!seenThatDay.has(visit.key)) { seenThatDay.add(visit.key); rows.push(visit) }
        }
        if (taken < VISITS_PER_PAGE) cursor.continue()
      }
    })
    return isCancelled ? null : rows
  }

  return { next, finished: () => isFinished, cancel: () => { isCancelled = true } }
}

/** Deletes these rows: every visit to each one's document on its day. Resolves to the documents with no visit left. */
export async function deleteVisitRows(rows: readonly Visit[]): Promise<Set<string>> {
  await writes
  const gone = await inTransaction<Set<string>>('readwrite', (store, done) => {
    const index = store.index(BY_KEY)
    // What is left is asked only once every row's visits are deleted.
    let open = rows.length
    for (const { key, time } of rows) {
      const request = index.openKeyCursor(IDBKeyRange.bound([key, dayStart(time)], [key, nextDayStart(time)], false, true))
      request.onsuccess = () => {
        const cursor = request.result
        if (!cursor) {
          if (--open === 0) countGone(store, new Set(rows.map((row) => row.key)), done)
          return
        }
        store.delete(cursor.primaryKey)
        cursor.continue()
      }
    }
  })
  announceSharedChange(VISIT_HISTORY_DB)
  return gone ?? new Set()
}

/** Deletes every visit from `since` on (0: the whole history). Resolves to the documents with no visit left. */
export async function deleteVisitsSince(since: number): Promise<Set<string>> {
  await writes
  const gone = await inTransaction<Set<string>>('readwrite', (store, done) => {
    const keys = new Set<string>()
    const request = store.openCursor(IDBKeyRange.lowerBound(since))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) { countGone(store, keys, done); return }
      keys.add((cursor.value as Visit).key)
      cursor.delete()
      cursor.continue()
    }
  })
  announceSharedChange(VISIT_HISTORY_DB)
  return gone ?? new Set()
}

function countGone(store: IDBObjectStore, keys: Set<string>, done: (gone: Set<string>) => void): void {
  const gone = new Set<string>()
  done(gone)
  for (const key of keys) {
    const request = store.index(BY_KEY).getKey(IDBKeyRange.bound([key, 0], [key, Infinity]))
    request.onsuccess = () => { if (request.result === undefined) gone.add(key) }
  }
}

/** Another library: visits that hold ids of the old one go; files, HebrewBooks and sites stay. Runs although sealed. */
export async function pruneLibraryVisits(isLibraryVisit: (visit: Visit) => boolean): Promise<void> {
  await writes
  await inTransaction<void>('readwrite', (store) => {
    const request = store.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      if (isLibraryVisit(cursor.value as Visit)) cursor.delete()
      cursor.continue()
    }
  })
}
