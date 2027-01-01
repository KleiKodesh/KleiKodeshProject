import { lsGetRaw, lsSetRaw } from '@/utils/persistence'
import { clearStaleBookData, didStartDuringSwitch, finishDbSwitch, holdDbSwitch, KNOWN_LIBRARY_LS_KEY } from './dbSwitchCleanup'

const normalize = (path: string) => path.replace(/\//g, '\\').toLowerCase()
export const isSameLibrary = (a: string, b: string): boolean => normalize(a) === normalize(b)

let isSwitching = false
/** This page is changing the library itself, and wipes and reloads at the end of that (onDbPathChanged). */
export function libraryIsSwitching(on = true): void {
  isSwitching = on
}

/**
 * The library in use, as the service says. The one the stored tabs, recent books and last-read places belong to is
 * remembered; another one now means it changed while no page saw it (a download that ended with the app closed, a library
 * removed or installed, Setup): the same clean slate as a switch made here, then a reload.
 * Not while the chosen library's drive is only unplugged, nor in a page that started in the middle of another page's switch.
 */
export async function startCleanOnAnotherLibrary(library: { path: string; isOwn?: boolean; choiceAway?: boolean }): Promise<void> {
  if (isSwitching || library.choiceAway || didStartDuringSwitch()) return
  // Our own copy moves with the app's folder (a portable one on a stick): still the same library.
  const path = library.isOwn ? 'own' : library.path
  const known = lsGetRaw(KNOWN_LIBRARY_LS_KEY)
  // The same file, noted by its path (by a service that did not say it is ours).
  if (known === null || (library.isOwn && isSameLibrary(known, library.path))) { lsSetRaw(KNOWN_LIBRARY_LS_KEY, path); return }
  if (isSameLibrary(known, path)) return
  isSwitching = true
  await holdDbSwitch()
  // Another page may have done it while this one waited.
  if (lsGetRaw(KNOWN_LIBRARY_LS_KEY) === known) {
    // Before the wipe: one that fails is left to the next start, which must not find a change again.
    lsSetRaw(KNOWN_LIBRARY_LS_KEY, path)
    let wiped = true
    try { await clearStaleBookData() } catch (e) { wiped = false; console.error('[knownLibrary] wipe for another library failed, left to the reload:', e) }
    finishDbSwitch(wiped)
  }
  keepLaunchFiles()
  const { reloadWhenSafe } = await import('./wipesInOtherPages')
  reloadWhenSafe()
}

const LAUNCH_FILES_KEY = '__launchFilesAgain'
type LaunchEvents = Record<string, unknown>[]
const launchEvents = () => (window as { __webviewStartupEvents?: LaunchEvents }).__webviewStartupEvents

/** The files the app was launched with came once: the page after the reload opens them again. */
function keepLaunchFiles(): void {
  const events = launchEvents()
  if (Array.isArray(events) && events.length > 0) sessionStorage.setItem(LAUNCH_FILES_KEY, JSON.stringify(events))
}

/** The files the host was launched with, also after the reload of a clean slate. */
export function takeLaunchEvents(): LaunchEvents | undefined {
  const kept = sessionStorage.getItem(LAUNCH_FILES_KEY)
  sessionStorage.removeItem(LAUNCH_FILES_KEY)
  return launchEvents() ?? (kept ? (JSON.parse(kept) as LaunchEvents) : undefined)
}
