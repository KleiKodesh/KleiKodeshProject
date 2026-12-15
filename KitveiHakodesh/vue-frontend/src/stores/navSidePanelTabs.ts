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
import { effectScope, reactive, watch } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { useTabStore, withoutTransientFields, type Tab, type TabRoute } from './tabStore'
import { useWorkspaceStore } from './workspaceStore'

type SavedStandIns = Partial<Record<TabRoute, Tab>>

// Switching workspace reloads the page, so a stand-in never outlives its workspace here.
const standIns = new Map<string, Tab>()

/** The stand-in tab of `route`'s page in app window `windowKey`'s side panel. */
export function navSidePanelTab(windowKey: string, route: TabRoute): Tab {
  const id = `nav-side-panel:${windowKey}:${route}`
  const existing = standIns.get(id)
  if (existing) return existing

  const workspace = useWorkspaceStore()
  const storageId = workspace.storageId
  const key = `nav-side-panel.tabs:${storageId}:${windowKey}`
  const tab = reactive<Tab>({ title: '', ...lsGet<SavedStandIns>(key)?.[route], id, route })
  standIns.set(id, tab)
  useTabStore().addStandInTab(tab)
  // Written at once (sync): the last save of a closing page has no later tick to rely on.
  // A detached scope: the watcher outlives the panel that first asked for the tab.
  effectScope(true).run(() => watch(tab, () => {
    // Switched or deleted workspace, about to reload: nothing may bring its key back.
    if (workspace.storageId !== storageId) return
    lsSet(key, { ...lsGet<SavedStandIns>(key), [route]: withoutTransientFields(tab) })
  }, { deep: true, flush: 'sync' }))
  return tab
}
