import { useLocalFileStore } from '@/stores/localFileStore'
import { tabPatchForLocation } from '@/stores/navLocation'
import { useTabStore, type Tab } from '@/stores/tabStore'
import type { Visit } from '@/stores/visitHistory'

/**
 * Opens a history row in its window: in the tab on screen, or in a new one for Ctrl / middle click and for the rows opened
 * together, as Chrome's history page (OpenHistoryEntry kCurrentTab; history_list.ts openSelected). A document still in recents
 * comes back where the reader stopped, as from the address bar.
 */
export function openVisit(visit: Visit, windowKey: string, openInNewTab: boolean): void {
  const tabStore = useTabStore()
  tabStore.focusWindow(windowKey)
  const recent = tabStore.recentLocations.find((l) =>
    l.route === visit.route && l.bookId === visit.bookId && l.localFilePath === visit.localFilePath
    && l.localFileHbBookId === visit.localFileHbBookId && l.localFileName === visit.localFileName
    && l.searchQuery === visit.searchQuery && l.webUrl === visit.webUrl)
  // The whole location, as from the address bar (AddressBar onSelectLocation): nothing of the document the tab held stays.
  const place = (recent && tabStore.locationPatch(recent.id)) ?? tabPatchForLocation({ ...visit, id: '', recentStamp: 0 })
  const patch = { ...place, localFileVirtualUrl: undefined }
  let tabId = tabStore.activeTabId
  if (openInNewTab) tabId = tabStore.openTab(patch as Omit<Tab, 'id'>).id
  else tabStore.updateTab(tabId, patch)
  if ((visit.localFilePath || visit.localFileHbBookId) && (patch.route === '/pdf-view' || patch.route === '/html-view'))
    void useLocalFileStore().restoreTab(tabId, true)
}
