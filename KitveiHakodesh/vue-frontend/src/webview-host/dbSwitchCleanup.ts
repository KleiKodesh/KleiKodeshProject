/**
 * Forget everything keyed to the books of the old seforim DB.
 *
 * Book ids are assigned per database, so after the reader points the app at a
 * different library every stored id means something else — or nothing. The recent
 * books tiles are the visible symptom (a tile opens the wrong book, or fails), but
 * the same ids are also held by the last-read positions, the restored tabs, and the
 * search and TOC caches, so all of them are dropped together.
 *
 * A sequencer across IndexedDB, localStorage and the page lifecycle, like
 * `resetEverything` in features/settings/appResetState — and for the same reason it
 * lives beside the DB path it reacts to rather than inside any one store: no single
 * store owns book ids.
 *
 * What is deliberately KEPT: theme, fonts, shortcuts, workspaces, and everything
 * about local files and HebrewBooks. Switching library is not a request to lose them.
 * Settings are kept too, with the two exceptions called out below: the only settings that
 * store ids of the library.
 */
import {
  lsDelete,
  lsDeleteRaw,
  lsGetRaw,
  lsKeys,
  lsSetRaw,
  dropDatabase,
  sealDatabase,
  sealLocalStorageKeys,
} from '@/utils/persistence'

/**
 * Marks a switch as started, so a crash between the wipe and the reload is
 * recovered on the next boot. Unprefixed to match `__pendingReset`, whose pattern
 * this follows: both must be readable before anything else initialises.
 */
export const DB_SWITCH_LS_KEY = '__pendingDbSwitch'

/** The library (its path, or that it is our own) the stored book ids belong to (knownLibrary.ts). Gone with them; the next start writes the new one. */
export const KNOWN_LIBRARY_LS_KEY = '__knownLibrary'

/** Held by the switching page from before the flag goes up until the page is gone: a flag with no holder is from a page that died. */
const SWITCH_LOCK = 'kitvei-hakodesh.dbSwitch'
const locks = () => (typeof navigator === 'undefined' ? undefined : (navigator as { locks?: LockManager }).locks)

/** This page switches the library: resolves once the others can tell. Never released here; the browser does it with the page.
 *  The wait is limited: a Word pane put to sleep while holding it must not stop the switch. */
export function holdDbSwitch(): Promise<void> {
  const manager = locks()
  if (!manager) return Promise.resolve()
  return new Promise((resolve) => {
    setTimeout(resolve, 2000)
    manager.request(SWITCH_LOCK, () => { resolve(); return new Promise<never>(() => {}) }).catch(() => resolve())
  })
}

/** Resolves when no page holds the switch any more: it finished, or died. Never resolves where the browser has no locks. */
export function dbSwitchReleased(): Promise<void> {
  const manager = locks()
  return manager ? manager.request(SWITCH_LOCK, () => {}).then(() => {}) : new Promise(() => {})
}

/** Runs `work` holding the lock; false, without running it, when another page switches or finishes a wipe right now. */
async function ifNobodySwitches(work: () => Promise<void>): Promise<boolean> {
  const manager = locks()
  if (manager) return manager.request(SWITCH_LOCK, { ifAvailable: true }, async (lock) => { if (lock) await work(); return lock !== null })
  if (dbSwitchMsLeft() > 0) return false
  await work()
  return true
}

/** This page started while another switched, or finished a wipe: it is sealed, and reloads when that is over (wipesInOtherPages). */
let startedDuringSwitch = false
export const didStartDuringSwitch = (): boolean => startedDuringSwitch

/** How long a switch may take, the service's restart included. The flag holds its start time; an older one is from a page that died. */
const SWITCH_MAX_MS = 120_000
/** Value of a flag whose wipe is owed to the next start, whatever the time. */
const WIPE_OWED = '1'

/** How much longer a switch may take, by its flag alone (a browser without locks); 0 = none is running. */
function dbSwitchMsLeft(): number {
  const age = Date.now() - Number(lsGetRaw(DB_SWITCH_LS_KEY) ?? 0)
  return age >= 0 && age < SWITCH_MAX_MS ? SWITCH_MAX_MS - age : 0
}

/**
 * Databases dropped whole, because every entry in them is book-scoped or is cheap to
 * rebuild from ordinary use. `app-recently-opened` is NOT here — it mixes seforim
 * books with local-file and HebrewBooks tiles the reader may have pinned, so it is
 * pruned by key instead (see below).
 *
 * `app-recent-tabs` does hold local-file locations too, but it is a rolling 50-entry
 * visit list with no pinning, rebuilt within minutes of normal reading; its own
 * loader already drops entries it cannot make sense of. Pruning it by key would also
 * need the active workspace's in-memory list cleared to stick, which the seal makes
 * unnecessary — so the whole-database drop is the simpler correct choice here.
 */
const STALE_DATABASES = [
  'app-lastread',
  'app-tabs',
  'app-search-cache',
  // The Pages view's saved page index, keyed by book id.
  'app-page-layouts',
] as const

/**
 * localStorage keys holding book ids, or positions into results derived from them.
 *
 * `tabs:` — the open tab list per workspace; every /book-view tab carries a bookId.
 * `nav-side-panel.tabs:` — the side panel's pages, which hold the catalog folder they were left in.
 * `search.scroll:` — a scroll index into a search result set that no longer exists.
 * All are matched by prefix because they are per-workspace / per-tab.
 */
const STALE_LS_PREFIXES = ['tabs:', 'nav-side-panel.tabs:', 'search.scroll:'] as const

/**
 * A setting that is book-id-keyed: the commentary book ids whose word-link
 * markers the reader hid. It is cleared with the rest, against the general rule that
 * settings survive — after a switch those ids address different commentaries, so
 * keeping it hides markers on books the reader never chose.
 */
const HIDDEN_WORD_LINK_MARKERS_KEY = 'text.hiddenWordLinkMarkers'
/** The user's order of the catalog's top shelves: category ids of the old library. */
const CATALOG_ROOT_ORDER_KEY = 'books.rootOrder'

/** This page saves none of the old library's data any more, until it reloads. */
export function sealForDbSwitch(): void {
  STALE_DATABASES.forEach(sealDatabase)
  STALE_LS_PREFIXES.forEach(sealLocalStorageKeys)
  // Pruned, not dropped (clearStaleBookData); no visit of the old library may come after that.
  sealDatabase('app-visit-history')
}

/**
 * Wipe the stale data. Call BEFORE reloading onto the new DB — the reload is what
 * makes the surviving stores refetch, and a store that reloads first would write
 * its stale in-memory copy back out.
 */
// `reloadFollows` is false only on the boot recovery path: no store has initialised yet,
// so nothing is pending to seal against, and the session that follows must persist.
export async function clearStaleBookData(reloadFollows = true): Promise<void> {
  scheduleDbSwitchCleanup()
  // Imported lazily so a switch never forces the lazy-loaded store to initialise
  // earlier than it otherwise would.
  const { pruneStoredLibraryLocations, isLibraryDependent } = await import('@/stores/recentLocations')
  const { pruneLibraryVisits } = await import('@/stores/visitHistory')
  // The live list first: its next write (at the latest, the flush on unload) must not
  // bring the old library's entries back. Absent on the boot recovery path.
  if (reloadFollows) {
    const { useTabStore } = await import('@/stores/tabStore')
    useTabStore().pruneLibraryLocations()
  }
  // Sealed BEFORE the drops, not after: the stores owning this data hold in-memory
  // copies and re-persist them on any mutation, so a watcher firing mid-wipe would
  // recreate a database that had just been deleted. See sealDatabase.
  // Not on the recovery path: a seal is never lifted, and the session that follows must save.
  if (reloadFollows) sealForDbSwitch()
  await Promise.all([
    // Recents (address bar dropdown + home page cards): pruned, not dropped — keeps the
    // reader's local files, HebrewBooks and sites, pins included.
    pruneStoredLibraryLocations(),
    pruneLibraryVisits(isLibraryDependent),
    ...STALE_DATABASES.map((name) => dropDatabase(name)),
  ])
  // lsKeys returns app-namespace keys unprefixed, so they are removed with lsDelete
  // (which re-applies the namespace) rather than the raw variant used for the flag.
  for (const key of lsKeys()) {
    if (STALE_LS_PREFIXES.some((prefix) => key.startsWith(prefix))) lsDelete(key)
  }
  lsDelete(HIDDEN_WORD_LINK_MARKERS_KEY)
  lsDelete(CATALOG_ROOT_ORDER_KEY)
  lsDeleteRaw(KNOWN_LIBRARY_LS_KEY)
  // MUST come last, for the same reason as in appResetState: the flag is the only
  // record that a wipe was owed, so clearing it before the drops finish would mean
  // a crash mid-wipe leaves nothing for the next boot to pick up. With a reload to follow it stays up until
  // finishDbSwitch: the other pages reload when it goes down, and must not land on the old library.
  if (!reloadFollows) lsDeleteRaw(DB_SWITCH_LS_KEY)
}

/** The service answers from the new library: takes the flag down, which also makes the other pages reload onto it. A wipe that
 *  failed is left to the start that follows (checkAndExecPendingDbSwitchCleanup), which then takes the flag down. */
export function finishDbSwitch(wiped: boolean): void {
  if (wiped) lsDeleteRaw(DB_SWITCH_LS_KEY)
  else lsSetRaw(DB_SWITCH_LS_KEY, WIPE_OWED)
}

/** Arm the crash-safety net — synchronous localStorage write, zero IDB cost. */
function scheduleDbSwitchCleanup(): void {
  lsSetRaw(DB_SWITCH_LS_KEY, String(Date.now()))
}

/**
 * Call once at boot, before any store reads its persisted state. Synchronous
 * localStorage check — zero cost on normal boots, because a completed switch has
 * already cleared the flag.
 *
 * Unlike the full reset's recovery this does NOT reload afterwards: it runs before
 * the stores initialise, so they read the already-cleaned state on this very boot.
 */
export async function checkAndExecPendingDbSwitchCleanup(): Promise<void> {
  if (lsGetRaw(DB_SWITCH_LS_KEY) === null) return
  // Holding the lock, so the other pages wait for the end of it instead of starting a wipe of their own.
  const mine = await ifNobodySwitches(async () => {
    if (lsGetRaw(DB_SWITCH_LS_KEY) === null) return   // another page finished it meanwhile
    try {
      await clearStaleBookData(false)
    } catch {
      // Drop the flag so a persistently failing wipe cannot stall every launch —
      // booting with stale recent books beats not booting at all. Sealed for this
      // session, so nothing stale that survived can be written back.
      sealForDbSwitch()
      lsDeleteRaw(DB_SWITCH_LS_KEY)
    }
  })
  // The flag is the other page's to take down. This page saves nothing of the old library and reloads when that happens.
  if (!mine) { startedDuringSwitch = true; sealForDbSwitch() }
}
