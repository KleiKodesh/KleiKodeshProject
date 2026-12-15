import { allHostWindows, onDetachedWindowOpened } from '@/composables/detachedWindow/hostWindow'
import { logError } from '@/utils/errorLog'
import { lsKeyOfRaw } from '@/utils/persistence'
import { serviceCallVoid, serviceStream } from './serviceClient'

/**
 * Data the Word panes and the desktop app share. Each is a page of its own with its own memory, on ONE browser profile, so
 * a page must (1) apply a change to what is STORED, never write its whole copy back, and (2) read again what another changed.
 *
 * This file is (2). A store calls `announceSharedChange(name)` after a save has landed, and `onSharedChange(name, reload)` to
 * read it again. The word goes through the service's pipe (SharedDataChanges.cs): every page registers there with a stream.
 * Two more signals run the same reloads, so a missed message never leaves a page stale: the browser's own `storage` event for
 * localStorage keys, and a window of this page getting the focus.
 *
 * `reload` must be cheap, must not save anything, and must change nothing when the stored data equals the page's.
 */

interface SharedChange { name: string; sender: string }
interface Listener { reload: () => unknown; ownsKey?: (key: string) => boolean }

/** This page's id among the registered ones: its own announcements come back too and are skipped. */
const PAGE_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
/** A burst (a slider dragged) is announced / reloaded once per this long. */
const BURST_MS = 60

const listeners = new Map<string, Set<Listener>>()
const reloadTimers = new Map<string, ReturnType<typeof setTimeout>>()
/** Names announced less than BURST_MS ago; true = changed again since. */
const justAnnounced = new Map<string, boolean>()
let started = false

/** This page saved `name` (call it once the save has landed): the other pages read it again. Never throws. */
export function announceSharedChange(name: string): void {
  if (typeof window === 'undefined') return
  if (justAnnounced.has(name)) { justAnnounced.set(name, true); return }
  justAnnounced.set(name, false)
  try { serviceCallVoid('announceSharedDataChange', { name, sender: PAGE_ID }) } catch (e) { logError('sharedData: announce', e) }
  setTimeout(() => {
    const again = justAnnounced.get(name)
    justAnnounced.delete(name)
    if (again) announceSharedChange(name)
  }, BURST_MS)
}

/**
 * Runs `reload` when another page changed `name`. `ownsKey`: the localStorage keys (unprefixed) the data lives in.
 * Returns the function that stops it.
 */
export function onSharedChange(name: string, reload: () => unknown, ownsKey?: (key: string) => boolean): () => void {
  const listener: Listener = { reload, ownsKey }
  const set = listeners.get(name) ?? new Set<Listener>()
  listeners.set(name, set.add(listener))
  start()
  return () => { set.delete(listener) }
}

function run(listener: Listener): void {
  Promise.resolve().then(listener.reload).catch((e: unknown) => logError('sharedData: reload', e))
}

function reloadEverything(): void {
  for (const set of listeners.values()) set.forEach(run)
}

function reloadSoon(name: string): void {
  if (reloadTimers.has(name)) return
  reloadTimers.set(name, setTimeout(() => {
    reloadTimers.delete(name)
    listeners.get(name)?.forEach(run)
  }, BURST_MS))
}

function start(): void {
  if (started || typeof window === 'undefined') return
  started = true
  const listenForFocus = (w: Window) => w.addEventListener('focus', reloadEverything)
  allHostWindows().forEach(listenForFocus)
  onDetachedWindowOpened(listenForFocus)
  window.addEventListener('storage', (e) => {
    const key = e.key === null ? null : lsKeyOfRaw(e.key)
    if (key === null) return
    for (const set of listeners.values()) for (const listener of set) if (listener.ownsKey?.(key)) run(listener)
  })
  void followService()
}

/**
 * Registers with the service for as long as the page lives; registers again when the service restarts (its first frame then
 * reloads everything), waiting longer each time it fails, up to half a minute.
 */
async function followService(): Promise<void> {
  let retryMs = 1000
  for (;;) {
    try {
      for await (const change of serviceStream<SharedChange>('sharedDataChangesStream')) {
        retryMs = 1000
        if (!change.name) reloadEverything()
        else if (change.sender !== PAGE_ID) reloadSoon(change.name)
      }
    } catch (e) {
      if (retryMs === 1000) logError('sharedData: stream', e)   // once per outage, not per retry
    }
    const wait = retryMs
    retryMs = Math.min(retryMs * 2, 30_000)
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}

/**
 * `work` while no other page (nor this one) holds the lock `name`: for steps that read, decide and write over several records,
 * which one transaction cannot cover. `ifFree`: null at once, without running, when it is held. Otherwise the wait is limited: a
 * Word pane put to sleep while holding a lock must not stop every save of the app, so after LOCK_WAIT_MS the work runs anyway.
 */
const LOCK_WAIT_MS = 2000
export async function withSharedLock<T>(name: string, work: () => Promise<T>): Promise<T>
export async function withSharedLock<T>(name: string, work: () => Promise<T>, options: { ifFree: true }): Promise<T | null>
export async function withSharedLock<T>(name: string, work: () => Promise<T>, options?: { ifFree: true }): Promise<T | null> {
  const locks = typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManager }).locks
  if (!locks) return work()
  const lockName = `kitvei-hakodesh.${name}`
  if (options?.ifFree) return await locks.request(lockName, { ifAvailable: true }, async (lock): Promise<T | null> => (lock ? await work() : null))
  let began = false
  try {
    return await locks.request(lockName, { signal: AbortSignal.timeout(LOCK_WAIT_MS) }, async (): Promise<T> => { began = true; return await work() })
  } catch (e) {
    if (began) throw e
    return work()
  }
}
