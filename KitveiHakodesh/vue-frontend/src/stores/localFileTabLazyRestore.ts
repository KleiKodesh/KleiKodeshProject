import { watch } from 'vue'
import { useTabStore } from './tabStore'
import { useLocalFileStore } from './localFileStore'

/**
 * Session restore for the local-file tabs (/pdf-view, /html-view) that survived from
 * the previous session, done lazily.
 *
 * Restoring a file tab is real work — a HebrewBooks download or a virtual-host grant
 * on the C# side — so at boot only the tab the reader actually sees is
 * restored. Every other persisted file tab keeps its title and icon in the strip and
 * is restored through the same `restoreTab` path the first time it becomes active.
 * Closing a tab that was never restored is safe: its view never mounted and nothing
 * was registered for it. Tabs opened later in the session are not this module's
 * business — their own open path fills the URL in.
 */
export function restoreLocalFileTabsLazily(): void {
  const tabStore = useTabStore()
  const localFileStore = useLocalFileStore()
  // A tab that already has its URL was opened this session (a launch file applied
  // at boot, see main.ts); only the persisted ones come back without it.
  const awaitingRestore = new Set(
    tabStore.tabs
      .filter((t) => (t.route === '/pdf-view' || t.route === '/html-view') && !t.localFileVirtualUrl)
      .map((t) => t.id),
  )
  if (awaitingRestore.size === 0) return

  // On screen: the active tab, and in a split tab its other pane too. The pane is a tab of
  // its own (`splitOf`) that never becomes the active one by being visible.
  function shownIds(): string[] {
    const activeId = tabStore.activeTabId
    const hostId = tabStore.tabs.find((t) => t.id === activeId)?.splitOf ?? activeId
    return tabStore.tabs.filter((t) => t.id === hostId || t.splitOf === hostId).map((t) => t.id)
  }

  function restoreShown(ids: string[]) {
    for (const id of ids) if (awaitingRestore.delete(id)) void localFileStore.restoreTab(id)
  }

  // The tabs on screen now, before any watcher exists: with `immediate: true` the
  // callback below would run inside `watch()` itself, before `stop` is assigned, and a
  // session whose only file tab is the active one (one PDF open) then threw on `stop()`.
  restoreShown(shownIds())
  if (awaitingRestore.size === 0) return

  const stop = watch(
    () => shownIds().join(),
    () => {
      restoreShown(shownIds())
      if (awaitingRestore.size === 0) stop()
    },
  )
}
