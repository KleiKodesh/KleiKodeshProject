/**
 * The stand-in tabs of the rail's side panel (AppNavSidePanel): one per page and app window, each
 * with its own lasting id, so a page switched away from comes back as it was left - as a tab does -
 * also after the panel was closed or the app restarted. The pages themselves are never kept alive.
 *
 * A stand-in is NOT in the tab list (tabStore.tabs): the strip, the saved session, recents,
 * Back/Forward and "close all" never see it. It is only registered with the store
 * (tabStore.addStandInTab), so what a page saves on "its" tab by id reaches it.
 *
 * Saved per storage id and window, in its own localStorage record (workspaceStore deletes it with
 * the workspace). What a page saves by tab id elsewhere (view state, results) uses the same id.
 */
import { effectScope, reactive, watch, type EffectScope } from 'vue'
import { lsDelete, lsGet, lsKeys, lsSet } from '@/utils/persistence'
import { useTabStore, withoutTransientFields, type Tab, type TabRoute } from './tabStore'
import { useWorkspaceStore } from './workspaceStore'
import { deleteAllStateForTab, getTabViewState } from './tabStatePersistence'

type SavedStandIns = Partial<Record<TabRoute, Tab>>

// Switching workspace reloads the page, so a stand-in never outlives its workspace here.
const standIns = new Map<string, { tab: Tab; saving: EffectScope }>()

const tabIdOf = (windowKey: string, route: string) => `nav-side-panel:${windowKey}:${route}`
const recordKey = (storageId: string, windowKey: string) => `nav-side-panel.tabs:${storageId}:${windowKey}`

/** The stand-in tab of `route`'s page in app window `windowKey`'s side panel. */
export function navSidePanelTab(windowKey: string, route: TabRoute): Tab {
  const id = tabIdOf(windowKey, route)
  const existing = standIns.get(id)
  if (existing) return existing.tab

  const workspace = useWorkspaceStore()
  const storageId = workspace.storageId
  const key = recordKey(storageId, windowKey)
  const tab = reactive<Tab>({ title: '', ...lsGet<SavedStandIns>(key)?.[route], id, route })
  const saving = effectScope(true)
  standIns.set(id, { tab, saving })
  useTabStore().addStandInTab(tab)
  // Written at once (sync): the last save of a closing page has no later tick to rely on.
  // A detached scope: the watcher outlives the panel that first asked for the tab.
  saving.run(() => watch(tab, () => {
    // Switched or deleted workspace, about to reload: nothing may bring its key back.
    if (workspace.storageId !== storageId) return
    lsSet(key, { ...lsGet<SavedStandIns>(key), [route]: withoutTransientFields(tab) })
  }, { deep: true, flush: 'sync' }))
  return tab
}

/**
 * The reader closed app window `windowKey`: its number goes to the next new window, which must not
 * start with this one's panel. Call after the window's pages unmounted (their last save comes first).
 */
export function forgetNavSidePanelTabs(windowKey: string): void {
  const storageId = useWorkspaceStore().storageId
  const key = recordKey(storageId, windowKey)
  const routes = new Set(Object.keys(lsGet<SavedStandIns>(key) ?? {}))
  for (const { tab } of standIns.values()) if (tab.id === tabIdOf(windowKey, tab.route)) routes.add(tab.route)
  for (const route of routes) {
    const id = tabIdOf(windowKey, route)
    standIns.get(id)?.saving.stop()
    standIns.delete(id)
    useTabStore().removeStandInTab(id)
    // After the search pages' own last save, which reads this record before it writes: this read is behind theirs.
    void getTabViewState(id).catch(() => null).then(() => deleteAllStateForTab(id))
  }
  lsDelete(key)
  // The search pages' query and scroll mirrors, keyed `<name>:<storageId>:<tab id>`.
  const mirrors = `:${storageId}:${tabIdOf(windowKey, '')}`
  for (const k of lsKeys()) if (k.includes(mirrors)) lsDelete(k)
}
