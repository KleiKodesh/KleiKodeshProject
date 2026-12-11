import type { FastDocViewApi, FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { fastDocViewFileKey } from './fastDocViewFileKey'
import { logged } from '@/utils/errorLog'

/**
 * One open service copy per file for every FastDocView in the page (all windows, tabs, views):
 * the first view to open a file opens it in the service, later views of the same file attach to
 * that copy, and the last one to let go closes it. A copy found stale (the file changed on disk,
 * the service forgot the id) is `retire`d: the next open of that file opens a fresh copy, and the
 * stale one closes once its last holder lets go.
 *
 * `group` keeps copies apart that must not mix (a notebook's editing copy vs read-only views).
 */
interface SharedOpen {
  key: string
  /** The open still running, or done. */
  opened: Promise<FastDocViewSummary>
  documentId: string | null
  /** Views holding (or waiting for) this copy. */
  holders: number
  /** openIds of the waiters, for cancelling the service's open when every waiter gave up. */
  openIds: Set<string>
  /** The openId the service's open runs under (the one `cancelOpen` must name). */
  creatorOpenId: string
  retired: boolean
}

const registries = new WeakMap<FastDocViewApi, { byKey: Map<string, SharedOpen>; byId: Map<string, SharedOpen> }>()

function registryOf(api: FastDocViewApi) {
  let registry = registries.get(api)
  if (!registry) registries.set(api, (registry = { byKey: new Map(), byId: new Map() }))
  return registry
}

/** Opens `path` or attaches to its open copy. Every resolved open must be matched by one `releaseSharedOpen`. */
export function acquireSharedOpen(api: FastDocViewApi, path: string, openId: string, group = ''): Promise<FastDocViewSummary & { attached: boolean }> {
  const registry = registryOf(api)
  const key = `${group}\u0000${fastDocViewFileKey(path)}`
  let entry = registry.byKey.get(key)
  if (!entry) {
    const created: SharedOpen = { key, opened: null!, documentId: null, holders: 0, openIds: new Set(), creatorOpenId: openId, retired: false }
    created.opened = api.open(path, openId).then(
      (summary) => {
        created.documentId = summary.documentId
        registry.byId.set(summary.documentId, created)
        return summary
      },
      (error: unknown) => {
        if (registry.byKey.get(key) === created) registry.byKey.delete(key)
        throw error
      },
    )
    registry.byKey.set(key, created)
    entry = created
  }
  const shared = entry
  shared.holders++
  shared.openIds.add(openId)
  return shared.opened.then(
    (summary) => {
      shared.openIds.delete(openId)
      // a later view attaching to a copy already open: its sections may have grown since the open reply
      // (a scan reports them once per copy), so it asks for them
      return { ...summary, attached: shared.creatorOpenId !== openId }
    },
    (error: unknown) => { shared.openIds.delete(openId); shared.holders--; throw error },
  )
}

/**
 * A waiter gives up on an open still running (another file opened, the page went away). The service's open is
 * cancelled only when no other view waits for it. The waiter's promise still settles: a resolved one is released.
 */
export function cancelSharedOpen(api: FastDocViewApi, openId: string): void {
  const registry = registryOf(api)
  for (const entry of registry.byKey.values()) {
    if (!entry.openIds.has(openId)) continue
    entry.openIds.delete(openId)
    if (entry.openIds.size === 0 && entry.documentId == null) {
      // every waiter gave up: the service's open stops, and the next open of the file starts afresh
      registry.byKey.delete(entry.key)
      void api.cancelOpen?.(entry.creatorOpenId).catch(logged('fastDocViewSharedOpens: cancelOpen'))
    }
    return
  }
}

/** One holder lets go of `documentId`; the last one closes it in the service. */
export function releaseSharedOpen(api: FastDocViewApi, documentId: string): Promise<void> {
  const entry = registryOf(api).byId.get(documentId)
  if (!entry) return api.close(documentId)   // not opened through here
  if (--entry.holders > 0) return Promise.resolve()
  return closeEntry(api, entry)
}

/** The copy behind `documentId` is stale: the next open of its file opens a fresh one. */
export function retireSharedOpen(api: FastDocViewApi, documentId: string): void {
  const registry = registryOf(api)
  const entry = registry.byId.get(documentId)
  if (!entry || entry.retired) return
  entry.retired = true
  if (registry.byKey.get(entry.key) === entry) registry.byKey.delete(entry.key)
}

function closeEntry(api: FastDocViewApi, entry: SharedOpen): Promise<void> {
  const registry = registryOf(api)
  if (registry.byKey.get(entry.key) === entry) registry.byKey.delete(entry.key)
  if (entry.documentId == null) return Promise.resolve()
  registry.byId.delete(entry.documentId)
  return api.close(entry.documentId)
}

/** A save handed the copy a new id (the saved file opened again): holders keep it under that id. */
export function replaceSharedOpenId(api: FastDocViewApi, oldId: string, newId: string): void {
  const registry = registryOf(api)
  const entry = registry.byId.get(oldId)
  if (!entry || oldId === newId) return
  registry.byId.delete(oldId)
  entry.documentId = newId
  entry.opened = entry.opened.then((summary) => ({ ...summary, documentId: newId }))
  registry.byId.set(newId, entry)
}

/** For tests: how many views hold the copy of `documentId` (0 when it is closed). */
export function sharedOpenHolders(api: FastDocViewApi, documentId: string): number {
  return registryOf(api).byId.get(documentId)?.holders ?? 0
}
