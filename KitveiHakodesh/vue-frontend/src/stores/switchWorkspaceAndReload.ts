import { lsGet, lsSet } from '@/utils/persistence'
import { swapStartupLayout, swapWindowLayout } from '@/webview-host/bridge'
import { logged } from '@/utils/errorLog'
import { useWorkspaceStore, windowLayoutKey } from './workspaceStore'
import { windowScopedId } from './windowScope'

/**
 * The desktop app: the windows of workspace `id` open at the next reload as they were when it was left.
 * Returns the layout of the windows open now ('' elsewhere).
 */
async function openNextIn(id: string): Promise<string> {
  if (!window.__khsPageHost) return ''
  return swapWindowLayout(lsGet<string>(windowLayoutKey(windowScopedId(id)))).catch(logged('switchWorkspace: window layout', ''))
}

/**
 * Switches to a workspace and reloads the page into it; nothing when it is active already or no longer exists.
 * The workspace being left keeps its windows as they are now, for when the reader comes back to it.
 */
export async function switchWorkspaceAndReload(id: string): Promise<void> {
  const store = useWorkspaceStore()
  if (id === store.activeId || !store.existsInSharedList(id)) return
  const left = store.storageId // before the wait: another switch may be made meanwhile
  // Before the switch: once it is made, nothing may hold up the reload (the open tabs are still the old workspace's).
  const layout = await openNextIn(id)
  if (layout) lsSet<string>(windowLayoutKey(left), layout)
  await store.switchWorkspace(id)
  // The whole page, on purpose (not this window): every window's tabs belong to the workspace, and the
  // page host closes and reopens its windows across a reload (PageReloading).
  window.location.reload()
}

/**
 * The app was started with a workspace to open (the taskbar menu, while it was closed): the page starts in it,
 * so the one the app was closed in never opens. Before the other stores load, whose data belongs to a workspace.
 */
export async function startInLaunchWorkspace(): Promise<void> {
  const id = window.__khsStartWorkspace
  const store = useWorkspaceStore()
  if (!id || id === store.activeId || !store.existsInSharedList(id)) return
  if (window.__khsPageHost) {
    // The windows waiting on screen are those the app was closed with: they are kept for that workspace.
    const layout = await swapStartupLayout(lsGet<string>(windowLayoutKey(windowScopedId(id)))).catch(logged('startInLaunchWorkspace: window layout', ''))
    if (layout) lsSet<string>(windowLayoutKey(store.storageId), layout)
  }
  await store.switchWorkspace(id)
  store.init()
}

/** The active workspace was deleted and the store moved to another one: reloads the page into that. */
export async function reloadAfterDelete(): Promise<void> {
  await openNextIn(useWorkspaceStore().activeId)
  window.location.reload()
}
