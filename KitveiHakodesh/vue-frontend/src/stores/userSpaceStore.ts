/**
 * UserSpace's root folders - the ONLY thing it stores. Each root is a catalog
 * category or a folder on the computer; everything under a root is read live when the
 * user opens it (the catalog folder by folder from Core, the computer from the service), so a
 * root never goes stale and the stored list stays a handful of tiny records.
 *
 * The Word pane and the desktop app are two pages on one browser profile, so both write this list. Every change is therefore
 * applied to what is STORED (one transaction, `dbUpdate`), never written as this page's whole copy, and the page takes the
 * stored list back after each change and when another page changed it (webview-host/sharedData.ts).
 *
 * Only this store may access the `app-user-space` IDB database.
 */
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { dbGet, dbUpdate } from '@/utils/persistence'
import { folderDisplayName } from '@/utils/filePath'
import {
  addUserSpaceVolumeFolders, checkUserSpaceFolder, claimDefaultUserSpaceFolders, removeUserSpaceVolumeFolder, resolveUserSpaceVolumeFolders, userSpaceRootTitles,
  userSpaceVolumesStream, type UserSpaceFolderReason, type UserSpaceVolumeRef,
} from '@/webview-host/bridge'
import { logError, logged } from '@/utils/errorLog'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'

export type UserSpaceRoot =
  | { kind: 'catalog'; categoryId: number; title: string }
  /**
   * A folder on the computer. `volume`: kept by its drive's identity (any drive but the system drive) - `path` is where it was last
   * seen and follows the drive's letter; while the drive is not connected the root is hidden, not removed.
   */
  | { kind: 'computer'; path: string; title: string; volume?: UserSpaceVolumeRef }
  /** The whole catalog - every shelf the catalog page browses. */
  | { kind: 'catalogAll'; title: string }

const USER_SPACE_DB = 'app-user-space'
const ROOTS_KEY = 'roots'
/**
 * Default folders already added (lower-cased paths). Kept in the SAME database as the roots on purpose: every reset that clears
 * the roots clears this too, so the defaults come back after a reset - and a folder the user removes by hand stays removed
 * (it is still listed here) until one.
 */
const DEFAULTS_ADDED_KEY = 'defaultsAdded'
/**
 * Computer folders the user removed on purpose (lower-cased paths): recorded as a removal, never inferred from absence, so a
 * default root that is missing for any other reason (a lost write, a stale memory) comes back while a removed one stays removed.
 */
const DEFAULTS_REMOVED_KEY = 'defaultsRemoved'

/** A root's identity: no two roots point at the same category or the same folder. */
export function userSpaceRootKey(root: UserSpaceRoot): string {
  if (root.kind === 'catalogAll') return 'catalog:all'
  if (root.kind === 'computer' && root.volume) return `computer:volume:${root.volume.volumeId}:${root.volume.relativePath.toLowerCase()}`
  return root.kind === 'catalog' ? `catalog:${root.categoryId}` : `computer:${root.path.toLowerCase()}`
}

export const useUserSpaceStore = defineStore('userSpace', () => {
  const roots = ref<UserSpaceRoot[]>([])
  const loaded = ref(false)
  let defaultsAdded: string[] = []
  let removedFolders: string[] = []
  let loadFailed = false
  /** Hebrew names Core gives the default roots, by lower-cased folder path (see rootTitle). */
  const coreTitles = ref<Record<string, string>>({})
  let loading: Promise<void> | null = null
  /** Keys of roots kept by drive identity whose drive is not connected now: shown greyed (not removed) until it comes back. */
  const offline = ref<ReadonlySet<string>>(new Set())
  /** The drives were asked once: before that a root kept by identity is not shown at all (no flash of a wrong state). */
  const volumesKnown = ref(false)
  /** Old roots kept by path that sit on a drive other than the system drive: their drive identity, found at load (never stored -
   * no migration), so the service indexes them per drive like the new ones and a removal removes that index too. */
  const legacyVolumes = new Map<string, UserSpaceVolumeRef>()
  let volumesWatched = false
  let streamRetryMs = 1000

  /** The drive identity a computer root's per-drive index is kept by (its own, or the one found at load for an old root). */
  function volumeOf(root: UserSpaceRoot): UserSpaceVolumeRef | null {
    if (root.kind !== 'computer') return null
    return root.volume ?? legacyVolumes.get(userSpaceRootKey(root)) ?? null
  }

  /** False for a root whose drive is not connected (or not asked yet): its folder is not opened. */
  function isConnected(root: UserSpaceRoot): boolean {
    if (!(root.kind === 'computer' && root.volume)) return true
    return volumesKnown.value && !offline.value.has(userSpaceRootKey(root))
  }

  /** True once the drives were asked and this root's drive is not connected: shown greyed with a "not connected" mark. */
  function isOffline(root: UserSpaceRoot): boolean {
    return root.kind === 'computer' && !!root.volume && volumesKnown.value && offline.value.has(userSpaceRootKey(root))
  }

  /** Gives the service these folders kept by drive identity (it only ADDS: a list the page could not read never removes
   * anything there). Never throws. */
  function addVolumeFolders(volumes: UserSpaceVolumeRef[]) {
    if (loadFailed || !volumes.length) return
    addUserSpaceVolumeFolders(volumes).catch(logged('userSpaceStore: addUserSpaceVolumeFolders'))
  }

  /** The newest refreshVolumes: an older one that answers later knows fewer roots and is dropped. */
  let volumesRun = 0

  /** Where each root kept by drive identity is now: its path follows the drive's letter; one not connected is marked. Never throws. */
  async function refreshVolumes(): Promise<void> {
    const volumeRoots = roots.value.filter((r): r is Extract<UserSpaceRoot, { kind: 'computer' }> => r.kind === 'computer' && !!r.volume)
    if (!volumeRoots.length) { offline.value = new Set(); volumesKnown.value = true; return }
    const run = ++volumesRun
    let paths: string[]
    try { paths = await resolveUserSpaceVolumeFolders(volumeRoots.map((r) => r.volume!)) } catch (e) {
      // unanswered: the last known offline set stays, and the roots show (never vanish) - the next volume change asks again
      logError('userSpaceStore: resolveUserSpaceVolumeFolders', e)
      volumesKnown.value = true
      return
    }
    if (run !== volumesRun) return
    const gone = new Set<string>()
    const moved = new Map<string, string>()
    volumeRoots.forEach((r, i) => {
      const now = paths[i] ?? ''
      if (!now) gone.add(userSpaceRootKey(r))
      else if (now !== r.path) moved.set(userSpaceRootKey(r), now)
    })
    offline.value = gone
    volumesKnown.value = true
    if (moved.size) {
      changeRoots((list) => list.map((r) => (moved.has(userSpaceRootKey(r)) && r.kind === 'computer' ? { ...r, path: moved.get(userSpaceRootKey(r))! } : r)))
    }
  }

  /** Old roots kept by path on another drive: their identity, so the service indexes them per drive (not stored). Never throws. */
  async function findLegacyVolumes(): Promise<void> {
    const found: UserSpaceVolumeRef[] = []
    for (const r of roots.value) {
      if (r.kind !== 'computer' || r.volume || legacyVolumes.has(userSpaceRootKey(r))) continue
      try {
        const check = await checkUserSpaceFolder(r.path)
        if (check.covered && check.volume) { legacyVolumes.set(userSpaceRootKey(r), check.volume); found.push(check.volume) }
      } catch (e) { logError('userSpaceStore: checkUserSpaceFolder', e) }
    }
    addVolumeFolders(found)
  }

  /** Follows drives coming and going for as long as the app runs (the first frame comes at once); after the service restarts the
   * stream is opened again, waiting longer each time it fails (up to half a minute). */
  function watchVolumes() {
    if (volumesWatched) return
    volumesWatched = true
    // The stored list first: a folder another page removed must not be given back to the service.
    void reloadStored().then(() => {
      addVolumeFolders(roots.value.flatMap((r) => (r.kind === 'computer' && r.volume ? [r.volume] : [])))
      return findLegacyVolumes()
    })
    void (async () => {
      try {
        for await (const frame of userSpaceVolumesStream()) {
          void frame
          streamRetryMs = 1000
          await refreshVolumes()
        }
      } catch (e) {
        logError('userSpaceStore: volumes stream', e)
      } finally {
        volumesWatched = false
        const wait = streamRetryMs
        streamRetryMs = Math.min(streamRetryMs * 2, 30_000)
        setTimeout(() => watchVolumes(), wait)
      }
    })()
  }

  function ensureLoaded(): Promise<void> {
    if (loaded.value) return Promise.resolve()
    loading ??= Promise.all([
      dbGet<UserSpaceRoot[]>(USER_SPACE_DB, ROOTS_KEY),
      // Separate fallbacks: an unreadable memory of the defaults must not blank the roots (the next add would overwrite them).
      dbGet<string[]>(USER_SPACE_DB, DEFAULTS_ADDED_KEY).catch(logged('userSpaceStore: ensureLoaded', null)),
      dbGet<string[]>(USER_SPACE_DB, DEFAULTS_REMOVED_KEY).catch(logged('userSpaceStore: ensureLoaded', null)),
    ])
      .then(([stored, added, removed]) => {
        roots.value = stored ?? []
        defaultsAdded = added ?? []
        removedFolders = removed ?? []
      })
      .catch(() => {
        // An unreadable list is an empty one; the next add writes a fresh copy.
        roots.value = []
        // The memory of removals may be unread too: claiming defaults now could bring back
        // a folder the user removed, so no default is claimed this session.
        loadFailed = true
      })
      .finally(() => {
        loaded.value = true
        loading = null
        void resolveRootTitles()
        watchVolumes()
        onSharedChange(USER_SPACE_DB, reloadStored)
      })
    return loading
  }

  /** Takes the stored list when it differs from this page's (the other page changed it). */
  function takeRoots(stored: UserSpaceRoot[]) {
    if (JSON.stringify(stored) === JSON.stringify(roots.value)) return
    const known = new Set(roots.value.map(userSpaceRootKey))
    roots.value = stored
    void resolveRootTitles()
    // a root kept by drive identity that this page has not asked about: is its drive connected, and under which letter
    if (stored.some((r) => r.kind === 'computer' && r.volume && !known.has(userSpaceRootKey(r)))) void refreshVolumes()
  }

  /** Picks up what the other page (Word pane / desktop app) changed. Keeps this page's copy when the read fails. Never throws. */
  async function reloadStored(): Promise<void> {
    if (!loaded.value || loadFailed) return
    const before = changes
    try {
      const [stored, added, removed] = await Promise.all([
        dbGet<UserSpaceRoot[]>(USER_SPACE_DB, ROOTS_KEY),
        dbGet<string[]>(USER_SPACE_DB, DEFAULTS_ADDED_KEY),
        dbGet<string[]>(USER_SPACE_DB, DEFAULTS_REMOVED_KEY),
      ])
      // A change of this page made meanwhile, or still being written: what was read may lack it.
      if (changes !== before || writing > 0) return
      defaultsAdded = added ?? []
      removedFolders = removed ?? []
      takeRoots(stored ?? [])
    } catch (e) { logError('userSpaceStore: reloadStored', e) }
  }

  /** Asks Core for the names of the computer roots it has not been asked about yet. Never throws. */
  async function resolveRootTitles(): Promise<void> {
    const paths = roots.value.flatMap((r) => (r.kind === 'computer' && !(r.path.toLowerCase() in coreTitles.value) ? [r.path] : []))
    if (!paths.length) return
    let titles: string[]
    try { titles = await userSpaceRootTitles(paths) } catch { return }   // service not ready: not remembered, asked again next time
    const next = { ...coreTitles.value }
    paths.forEach((p, i) => { next[p.toLowerCase()] = titles[i] ?? '' })
    coreTitles.value = next
  }

  /**
   * The name a root shows: the Hebrew name Core gives a default root (Torat Emet), unless the stored title is no longer the
   * folder's own name (the root was renamed); every other root shows its stored title.
   */
  function rootTitle(root: UserSpaceRoot): string {
    if (root.kind !== 'computer') return root.title
    const own = coreTitles.value[root.path.toLowerCase()]
    return own && root.title === folderDisplayName(root.path) ? own : root.title
  }

  /** Changes made by this page so far, and those whose write has not landed yet (see reloadStored). */
  let changes = 0
  let writing = 0
  /** A write needed another try since then. */
  let retried = false
  /** The changes made since the last moment nothing was being written, in order (see changeStored). */
  const unsettled: { key: string; change: (stored: never[]) => unknown[] }[] = []

  /** One change of a stored list, applied inside one transaction to what is stored now; tried three times. Sent at once, so
   *  closing the page right after loses nothing; a retry makes the changes that followed again, or a late add would undo a
   *  remove that has landed. Never throws. */
  async function changeStored<T>(key: string, change: (stored: T[]) => T[]): Promise<T[] | null> {
    changes++
    writing++
    const mine = unsettled.push({ key, change: change as (stored: never[]) => unknown[] }) - 1
    const again = (stored: T[]) => unsettled.slice(mine).filter((c) => c.key === key).reduce((list, c) => c.change(list as never[]) as T[], stored)
    try {
      for (let attempt = 1; ; attempt++) {
        let result: T[] | null = null
        try {
          await dbUpdate<T[]>(USER_SPACE_DB, key, (stored) => (result = (attempt === 1 ? change : again)(stored ?? [])))
          announceSharedChange(USER_SPACE_DB)
          return result
        } catch (e) {
          logError(`userSpaceStore: changeStored ${key}, attempt ${attempt}`, e)
          if (attempt === 3) return null
          retried = true
          await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
        }
      }
    } finally {
      if (--writing === 0) {
        unsettled.length = 0
        // A retry landed after a later change showed its own list here: show what is stored now.
        if (retried) { retried = false; void reloadStored() }
      }
    }
  }

  /** Changes the roots here at once and in storage; `change` runs on both lists, so it must not assume they are the same. */
  function changeRoots(change: (list: UserSpaceRoot[]) => UserSpaceRoot[]) {
    roots.value = change(roots.value)
    const mine = changes + 1
    void changeStored<UserSpaceRoot>(ROOTS_KEY, change).then((stored) => {
      if (stored && rootsChange === mine) takeRoots(stored)   // a later change takes the list itself
    })
    rootsChange = mine
  }
  let rootsChange = 0

  function setRemoved(path: string, removed: boolean) {
    const change = (list: string[]) => (removed ? [...new Set([...list, path])] : list.filter((p) => p !== path))
    removedFolders = change(removedFolders)
    void changeStored<string>(DEFAULTS_REMOVED_KEY, change)
  }

  /** The stored list could not be read: which folders the user has, or removed, is not known this session. */
  const isUnreadable = () => loadFailed

  /** The user removed this computer folder on purpose (and did not add it again). */
  function isRemovedFolder(path: string): boolean {
    return removedFolders.includes(path.toLowerCase())
  }

  /** Adds a root at the end. False when it is already there. */
  function add(root: UserSpaceRoot): boolean {
    const key = userSpaceRootKey(root)
    if (roots.value.some((r) => userSpaceRootKey(r) === key)) return false
    changeRoots((list) => (list.some((r) => userSpaceRootKey(r) === key) ? list : [...list, root]))
    if (root.kind === 'computer' && root.volume) addVolumeFolders([root.volume])
    if (root.kind === 'computer') {
      setRemoved(root.path.toLowerCase(), false)   // added again on purpose: no longer a removed folder
      void resolveRootTitles()
    }
    return true
  }

  function addCatalogCategory(categoryId: number, title: string): boolean {
    return add({ kind: 'catalog', categoryId, title })
  }

  function addWholeCatalog(title: string): boolean {
    return add({ kind: 'catalogAll', title })
  }

  /** `volume`: the folder's drive identity from checkUserSpaceFolder (null on the system drive: kept by its path). */
  function addComputerFolder(path: string, volume: UserSpaceVolumeRef | null = null): boolean {
    return add(volume ? { kind: 'computer', path, title: folderDisplayName(path), volume } : { kind: 'computer', path, title: folderDisplayName(path) })
  }

  /**
   * Adds the default computer folders (the Torat Emet books, when installed), each ONCE: the ones already added before are
   * remembered in the roots' own database (see DEFAULTS_ADDED_KEY), so a folder the user removed by hand does not come back until
   * a reset clears that database. A folder the file search does not cover is treated like a user-added one: not added (and not
   * remembered, so it is checked again next time); it is returned so a page can show the same notice. One the user added by hand
   * is not added twice. Never throws.
   */
  async function claimDefaultFolders(): Promise<{ folder: string; reason: UserSpaceFolderReason }[]> {
    await ensureLoaded()
    const rejected: { folder: string; reason: UserSpaceFolderReason }[] = []
    if (loadFailed) return rejected
    await reloadStored()   // a default the user removed in the other page stays removed
    let found: string[]
    try {
      found = await claimDefaultUserSpaceFolders()
    } catch {
      return rejected   // a service that does not know the call (older than the app): no defaults, no error
    }
    const claimed: string[] = []   // saved together at the end: a reload in between must not lose them
    for (const folder of found) {
      const key = folder.toLowerCase()
      if (removedFolders.includes(key)) continue   // the user removed it on purpose
      if (roots.value.some((r) => r.kind === 'computer' && r.path.toLowerCase() === key)) {
        if (!defaultsAdded.includes(key)) claimed.push(key)
        continue
      }
      // Not a root and not removed on purpose: new, or a root that went missing (a stale memory) - it is added (again).
      let check: Awaited<ReturnType<typeof checkUserSpaceFolder>>
      try {
        check = await checkUserSpaceFolder(folder)
      } catch {
        continue   // unknown: not added, not remembered - checked again next time
      }
      if (!check.covered) {
        rejected.push({ folder, reason: check.reason })
        continue
      }
      await reloadStored()   // the checks took a while: another page may have removed it meanwhile
      if (removedFolders.includes(key)) continue
      addComputerFolder(folder, check.volume)   // false = a concurrent claim added it meanwhile
      claimed.push(key)
    }
    if (claimed.length) {
      const withClaimed = (list: string[]) => [...new Set([...list, ...claimed])]
      defaultsAdded = withClaimed(defaultsAdded)
      void changeStored<string>(DEFAULTS_ADDED_KEY, withClaimed)
    }
    return rejected
  }

  function remove(key: string) {
    const gone = roots.value.find((r) => userSpaceRootKey(r) === key)
    if (gone?.kind === 'computer') setRemoved(gone.path.toLowerCase(), true)
    changeRoots((list) => list.filter((r) => userSpaceRootKey(r) !== key))
    const goneVolume = gone ? volumeOf(gone) : null
    if (goneVolume && !loadFailed) removeUserSpaceVolumeFolder(goneVolume).catch(logged('userSpaceStore: removeUserSpaceVolumeFolder'))
    if (gone) legacyVolumes.delete(userSpaceRootKey(gone))
  }

  /** Moves a root to another root's place (the user dragged it there). */
  function move(fromKey: string, toKey: string) {
    changeRoots((current) => {
      const from = current.findIndex((r) => userSpaceRootKey(r) === fromKey)
      const to = current.findIndex((r) => userSpaceRootKey(r) === toKey)
      if (from < 0 || to < 0 || from === to) return current
      const list = [...current]
      const [moved] = list.splice(from, 1)
      list.splice(to, 0, moved!)
      return list
    })
  }

  /** True when a computer-folder root holds `folderPath` (the root itself or a folder inside it). */
  async function holdsFolder(folderPath: string): Promise<boolean> {
    await ensureLoaded()
    const target = folderPath.replace(/[\\/]+$/, '').toLowerCase()
    return roots.value.some((r) => {
      if (r.kind !== 'computer' || !isConnected(r)) return false
      const p = r.path.replace(/[\\/]+$/, '').toLowerCase()
      return target === p || target.startsWith(`${p}\\`) || target.startsWith(`${p}/`)
    })
  }

  return { roots, loaded, ensureLoaded, reloadStored, isRemovedFolder, isUnreadable, holdsFolder, rootTitle, isConnected, isOffline, addCatalogCategory, addWholeCatalog, addComputerFolder, claimDefaultFolders, remove, move }
})
