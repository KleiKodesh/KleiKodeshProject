import { useWorkspaceStore } from './workspaceStore'

/** Switches to a workspace and reloads the page into it; nothing when it is active already or no longer exists. */
export async function switchWorkspaceAndReload(id: string): Promise<void> {
  const store = useWorkspaceStore()
  if (id === store.activeId) return
  await store.switchWorkspace(id)
  if (store.activeId !== id) return
  // The whole page, on purpose (not this window): every window's tabs belong to the workspace, and the
  // page host closes and reopens its windows across a reload (PageReloading).
  window.location.reload()
}
