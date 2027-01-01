import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'
import { RESET_LS_KEY, sealForReset } from '@/features/settings/appResetState'
import { DB_SWITCH_LS_KEY, dbSwitchReleased, didStartDuringSwitch, sealForDbSwitch } from './dbSwitchCleanup'

/**
 * A full reset or a library switch done in ANOTHER page on this profile (the Word pane / the desktop app). Both raise a flag
 * in localStorage before they delete and take it down when everything is gone, and the browser tells this page of each
 * (`storage` event). From the flag on this page saves nothing, or it would write back from memory what is being deleted;
 * when the flag goes down it reloads and starts from the clean state.
 */

/** The other page died half way: reload anyway, and the start finishes the wipe (checkAndExecPending...). Long enough for a
 * library switch, whose flag waits for the service to restart. */
const GIVE_UP_MS = 120_000

/** Not over unsaved PDF or .docx edits: the browser would ask, and "stay" would leave this page saving nothing. It waits for them. */
export function reloadWhenSafe(): void {
  const bookViewStore = useBookViewStore()
  if (bookViewStore.unsavedTabIds().length > 0 || bookViewStore.replacingTabIds().length > 0) setTimeout(reloadWhenSafe, 2000)
  else window.location.reload()
}

const WIPES: Record<string, () => void> = {
  [RESET_LS_KEY]: sealForReset,
  [DB_SWITCH_LS_KEY]: () => {
    // Before the seal: the history list in memory holds the old library's entries, and its last write goes out on reload.
    useTabStore().pruneLibraryLocations()
    sealForDbSwitch()
  },
}

export function followWipesInOtherPages(): void {
  // Started in the middle of a switch (the start sealed this page): the same wait.
  if (didStartDuringSwitch()) {
    setTimeout(reloadWhenSafe, GIVE_UP_MS)
    void dbSwitchReleased().then(reloadWhenSafe)
  }
  window.addEventListener('storage', (e) => {
    const seal = e.key === null ? undefined : WIPES[e.key]
    if (!seal) return
    if (e.newValue === null) { reloadWhenSafe(); return }
    seal()
    setTimeout(reloadWhenSafe, GIVE_UP_MS)
    // The switching page is gone, with or without taking its flag down: no need to wait for the time to run out.
    if (e.key === DB_SWITCH_LS_KEY) void dbSwitchReleased().then(reloadWhenSafe)
  })
}
