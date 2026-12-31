import { defineStore } from 'pinia'
import { ref, computed, toRaw } from 'vue'
import { useSearchCacheStore } from './searchCacheStore'
import { deleteRecentLocations } from './recentLocations'
import { lsGet, lsSet, lsDelete, lsKeys, idbTabsDeleteByPrefix, idbDeleteByPrefix } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { windowId, windowScopedId } from './windowScope'
import { t } from '@/i18n'

/**
 * Disk names owned here. `tabsList` is exported because `tabStore` writes the list
 * this store's teardown deletes — it lives here rather than in `tabStore` because
 * the key is workspace-scoped, and because `tabStore` already imports this module
 * (the reverse would close a cycle).
 */
const KEYS = {
  SETTINGS_WORKSPACES: 'workspaces.list',
  // The active workspace of a window other than the first; the first window's is
  // `activeId` inside the shared list, as before there were several windows.
  windowActive: (win: string) => `workspaces.active@${win}`,
} as const
/** Takes a STORAGE id (`windowScopedId`), not a bare workspace id. */
export const tabsListKey = (storageId: string) => `tabs:${storageId}`
/** The desktop app's windows of a workspace and where each was when it was left (the host's text). Takes a STORAGE id. */
export const windowLayoutKey = (storageId: string) => `window-layout:${storageId}`

/**
 * The disk name of a display setting each workspace keeps for itself, so a layout choice in
 * one workspace never changes another. Keyed by the workspace only: every window and the Word
 * pane share it. Not under `workspaces.`: a settings reset must clear these, like every other
 * display preference.
 */
export function workspaceDisplayKey(name: string): string {
  return `ws-display:${useWorkspaceStore().activeId}:${name}`
}

export interface Workspace {
  id: string
  name: string
  createdAt: number
}

export interface WorkspaceList {
  workspaces: Workspace[]
  activeId: string
}

/** localStorage keys shaped `<prefix>:<storageId>:...` besides the tab list: per-tab search mirrors and per-workspace display state. */
const STORAGE_ID_KEY_PREFIXES = ['search.scroll', 'folder-search.scroll', 'folder-search.query', 'hb-search.scroll', 'hb-search.query', 'nav-side-panel.tabs', 'ws-display']

/**
 * Forget everything persisted under one storage id (a workspace in one window, see
 * `windowScopedId`): its tab list (localStorage, removed synchronously) and every
 * per-tab and per-book state beneath it (app-tabs), its search-cache pins and recents.
 *
 * Lives here rather than in the storage driver because the `tab:` / `book:` key
 * shapes and the fact that a workspace spans two storage systems are app knowledge,
 * not storage mechanics.
 */
function deleteStorageIdData(storageId: string): Promise<void> {
  lsDelete(tabsListKey(storageId))
  lsDelete(windowLayoutKey(storageId))
  // Per-tab search mirrors (localStorage) and the folder search's tab pointers (IDB).
  // And the display state the workspace kept for itself (workspaceDisplayKey).
  for (const prefix of STORAGE_ID_KEY_PREFIXES) {
    // The plain id's display state is the workspace's own, shared by every window: only
    // deleteWorkspaceData removes it. A `ws@win` one is what older builds kept per window.
    if (prefix === 'ws-display' && !storageId.includes('@')) continue
    for (const key of lsKeys().filter((k) => k.startsWith(`${prefix}:${storageId}:`))) lsDelete(key)
  }
  return Promise.all([
    idbDeleteByPrefix(`folder:tab:${storageId}:`),
    idbTabsDeleteByPrefix(`tab:${storageId}:`),
    idbTabsDeleteByPrefix(`book:${storageId}:`),
    // Its tabs' search-cache pins (owner = storageId:tab) go with them.
    useSearchCacheStore().unpinAllWithPrefix(`${storageId}:`),
    // Recents are shared per workspace now; this removes only a list older builds kept per window.
    ...(storageId.includes('@') ? [deleteRecentLocations(storageId)] : []),
  ]).then(() => {})
}

/** A deleted workspace goes from every window: the first window's data and each other window's. */
function deleteWorkspaceData(wsId: string): Promise<void> {
  // Recents and display state are the workspace's own: shared by every window and the Word pane.
  const recentsGone = deleteRecentLocations(wsId)
  for (const key of lsKeys().filter((k) => k.startsWith(`ws-display:${wsId}:`))) lsDelete(key)
  // Another window's storage ids (`wsId@win`), found from any key that carries one: a window
  // may hold display or search keys for the workspace without a saved tab list.
  const otherWindows = new Set<string>()
  for (const key of lsKeys()) {
    for (const prefix of ['tabs', ...STORAGE_ID_KEY_PREFIXES]) {
      if (key.startsWith(`${prefix}:${wsId}@`)) otherWindows.add(key.slice(prefix.length + 1).split(':')[0]!)
    }
  }
  return Promise.all([recentsGone, ...[wsId, ...otherWindows].map(deleteStorageIdData)]).then(() => {})
}

const DEFAULT_WS_ID = 'default'
const DEFAULT_WS_NAME = t('stores.defaultWorkspace')

function makeId(): string {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7)
}

export const useWorkspaceStore = defineStore('workspace', () => {
  const workspaces = ref<Workspace[]>([])
  const activeId = ref<string>(DEFAULT_WS_ID)

  const activeWorkspace = computed(() => workspaces.value.find((w) => w.id === activeId.value))
  /**
   * The workspace this page loaded with: its tabs and recents are this one's until the page is gone.
   * A switch only changes `activeId` and reloads the page, and the page saves once more on its way out
   * (persistenceFlush.ts): under `activeId` that save would put its tabs in the workspace switched to.
   */
  const loadedId = ref<string>(DEFAULT_WS_ID)
  /** The id this window's tabs and per-tab state are stored under (see windowScope). Recents use the plain workspace id. */
  const storageId = computed(() => windowScopedId(loadedId.value))

  // Synchronous — workspaces list is in localStorage
  function init() {
    const saved = lsGet<WorkspaceList>(KEYS.SETTINGS_WORKSPACES)
    if (saved && saved.workspaces.length > 0) {
      workspaces.value = saved.workspaces
      // A window other than the first keeps its own choice; a new one starts where the
      // first window is.
      const own = windowId ? lsGet<string>(KEYS.windowActive(windowId)) : null
      const wanted = own ?? saved.activeId
      activeId.value = saved.workspaces.some((w) => w.id === wanted) ? wanted : saved.workspaces[0]!.id
    } else {
      const def: Workspace = { id: DEFAULT_WS_ID, name: DEFAULT_WS_NAME, createdAt: Date.now() }
      workspaces.value = [def]
      activeId.value = DEFAULT_WS_ID
      persist()
    }
    loadedId.value = activeId.value
  }

  /**
   * Save one display setting of this workspace (see `workspaceDisplayKey`). Skipped once the
   * workspace is no longer the one the page loaded with (switched or deleted here: the page is
   * about to reload) or another window deleted it - a write then would land in the wrong
   * workspace, or bring back keys nothing removes.
   */
  function saveDisplaySetting<T>(name: string, value: T): void {
    if (activeId.value !== loadedId.value || !existsInSharedList(activeId.value)) return
    lsSet(workspaceDisplayKey(name), value)
  }

  // The list is shared by every window: another window may have added, renamed or
  // removed a workspace since this one loaded, so each change starts from what is
  // stored, never from this window's copy alone.
  function reloadSharedList() {
    const saved = lsGet<WorkspaceList>(KEYS.SETTINGS_WORKSPACES)
    if (saved && saved.workspaces.length > 0 && JSON.stringify(saved.workspaces) !== JSON.stringify(workspaces.value)) workspaces.value = saved.workspaces
  }
  // One added, renamed or deleted in another page (Word pane / desktop app) shows in this page's menu.
  onSharedChange(KEYS.SETTINGS_WORKSPACES, reloadSharedList, (key) => key === KEYS.SETTINGS_WORKSPACES)

  /**
   * Whether the workspace still exists in the list every window shares. Read from storage,
   * not this window's copy: another window may have deleted it, and a write for it here
   * would bring an orphan back.
   */
  function existsInSharedList(id: string): boolean {
    const saved = lsGet<WorkspaceList>(KEYS.SETTINGS_WORKSPACES)
    return (saved?.workspaces ?? workspaces.value).some((w) => w.id === id)
  }

  /** The page's own workspace was deleted here and the page is about to reload: a save now would bring its keys back. */
  function isLoadedDeleted(): boolean {
    return activeId.value !== loadedId.value && !existsInSharedList(loadedId.value)
  }

  function persist() {
    const stored = lsGet<WorkspaceList>(KEYS.SETTINGS_WORKSPACES)
    lsSet<WorkspaceList>(KEYS.SETTINGS_WORKSPACES, {
      workspaces: toRaw(workspaces.value).map((w) => toRaw(w)),
      // Only the first window owns the shared `activeId`.
      activeId: windowId ? (stored?.activeId ?? activeId.value) : activeId.value,
    })
    if (windowId) lsSet<string>(KEYS.windowActive(windowId), activeId.value)
    announceSharedChange(KEYS.SETTINGS_WORKSPACES)
  }

  /**
   * This window is closing for good while other windows stay open: forget its tabs,
   * per-tab state and recents in every workspace. The first window's are the plain
   * workspace keys, so they go too - the window is gone, not just hidden.
   */
  async function discardWindowData(): Promise<void> {
    reloadSharedList()
    if (windowId) lsDelete(KEYS.windowActive(windowId))
    await Promise.all(workspaces.value.map((w) => deleteStorageIdData(windowScopedId(w.id))))
  }

  async function createWorkspace(name: string): Promise<Workspace> {
    reloadSharedList()
    const ws: Workspace = {
      id: makeId(),
      name: name.trim() || t('stores.workspace'),
      createdAt: Date.now(),
    }
    workspaces.value.push(ws)
    persist()
    return ws
  }

  async function renameWorkspace(id: string, name: string) {
    reloadSharedList()
    const ws = workspaces.value.find((w) => w.id === id)
    if (ws) {
      ws.name = name.trim() || ws.name
      persist()
    }
  }

  async function deleteWorkspace(id: string) {
    reloadSharedList()
    if (workspaces.value.length <= 1) return
    const idx = workspaces.value.findIndex((w) => w.id === id)
    if (idx === -1) return
    workspaces.value.splice(idx, 1)
    if (activeId.value === id) {
      activeId.value = workspaces.value[0]!.id
    }
    persist()
    await deleteWorkspaceData(id)
  }

  async function switchWorkspace(id: string) {
    reloadSharedList()
    if (!workspaces.value.some((w) => w.id === id)) return
    activeId.value = id
    persist()
  }

  return {
    workspaces,
    activeId,
    activeWorkspace,
    loadedId,
    storageId,
    existsInSharedList,
    isLoadedDeleted,
    saveDisplaySetting,
    init,
    discardWindowData,
    createWorkspace,
    renameWorkspace,
    deleteWorkspace,
    switchWorkspace,
  }
})
