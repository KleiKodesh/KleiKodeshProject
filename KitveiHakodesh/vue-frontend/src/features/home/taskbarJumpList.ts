import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { until, watchDebounced } from '@vueuse/core'
import { t } from '@/i18n'
import { useTabStore } from '@/stores/tabStore'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import type { RecentLocation } from '@/stores/recentLocations'
import type { Tab } from '@/stores/tabStore'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { displayHost } from '@/features/websites/websitesList'
import { homeRecentEntries, homeRecentTitle } from './useHomeHistoryCards'
import { bookResumePath } from './homeResumePath'

/** Windows shows about 10 recent items by default; the host also stops at what Windows allows. */
const MAX_ITEMS = 10

/**
 * The home page history in the taskbar button's right-click menu (desktop app only):
 * the page sends the list to the host whenever it changes (C# TaskbarJumpList), and an
 * item clicked there comes back as 'hostOpenRecentLocation' and opens in a new tab, as a
 * Ctrl+click on its home card does.
 */
export function installTaskbarJumpList(): void {
  const tabStore = useTabStore()
  const { showRecentlyOpened } = storeToRefs(useSettingsStore())

  const items = computed(() =>
    showRecentlyOpened.value
      ? homeRecentEntries(tabStore.recentLocations).slice(0, MAX_ITEMS).map((entry) => ({
          id: entry.id,
          title: homeRecentTitle(entry),
          description: entryPath(entry),
        }))
      : [],
  )

  // Debounced: a visit rewrites the list several times in a row (position, score).
  watchDebounced(
    () => JSON.stringify(items.value),
    () => window.chrome?.webview?.postMessage({
      id: '0',
      action: 'taskbarJumpList',
      category: t('webviewHost.taskbarJumpListCategory'),
      items: items.value,
    }),
    { debounce: 1000, maxWait: 5000, immediate: true },
  )

  onWebviewEvent((msg) => {
    if (msg.event === 'hostOpenRecentLocation' && typeof msg.id === 'string') void openRecentLocation(msg.id)
  })
}

/** The place an item shows on hover: a book's category › title › TOC place, a site's host, a file's path. */
function entryPath(entry: RecentLocation): string {
  if (entry.route === '/book-view' && entry.bookId !== undefined) {
    return bookResumePath(entry.categoryPath ?? [], catalogBookTitle(entry), entry.tocPath)
  }
  if (entry.route === '/web-view' && entry.webUrl) return displayHost(entry.webUrl)
  return entry.localFilePath || entry.localFileName || ''
}

/** Opens a history entry in a new tab, the way a home card does (HomePage openRecentEntry). */
async function openRecentLocation(id: string): Promise<void> {
  const tabStore = useTabStore()
  // A cold start launched from the jump list: the history arrives from IndexedDB a moment later.
  const find = () => tabStore.recentLocations.find((l) => l.id === id)
  const entry = find() ?? (await until(find).toBeTruthy({ timeout: 15_000 })) ?? undefined
  if (!entry) return
  if (entry.route === '/web-view' && entry.webUrl) {
    tabStore.openTab({ route: '/web-view', title: entry.title, webUrl: entry.webUrl })
    return
  }
  if (entry.route === '/book-view' && entry.bookId !== undefined) {
    // Resume where the reader stopped, as the home card does.
    const patch = tabStore.locationPatch(entry.id) ?? { route: '/book-view', title: entry.title, bookId: entry.bookId }
    tabStore.openTab(patch as Omit<Tab, 'id'>)
    return
  }
  void useLocalFileStore().openFromHistory(entry, true)
}
