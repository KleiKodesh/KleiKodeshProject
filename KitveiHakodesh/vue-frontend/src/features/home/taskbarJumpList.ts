import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { until, watchDebounced } from '@vueuse/core'
import { t } from '@/i18n'
import { useTabStore } from '@/stores/tabStore'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useWorkspaceStore } from '@/stores/workspaceStore'
import { switchWorkspaceAndReload } from '@/stores/switchWorkspaceAndReload'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import type { RecentLocation } from '@/stores/recentLocations'
import type { Tab } from '@/stores/tabStore'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { displayHost, websiteForUrl, websitesRef } from '@/features/websites/websitesList'
import { sendTaskbarJumpList, sendTaskbarJumpListIcons, type TaskbarJumpListItem } from '@/webview-host/bridge'
import { rasterizeDocumentIcon } from '@/webview-host/rasterizeTabIcons'
import { rasterizeSiteIcon, siteTabIconKey } from '@/webview-host/rasterizeSiteTabIcons'
import { iconKeyForEntry, isDocumentIconKey } from '@/utils/documentIcons'
import { homeRecentEntries, homeRecentTitle } from './useHomeHistoryCards'
import { bookResumePath } from './homeResumePath'

/** Windows shows about 10 recent items by default; the host also stops at what Windows allows. */
const MAX_ITEMS = 10

/**
 * Windows draws the workspaces (the menu's tasks) first and gives the history the room that is
 * left on the screen, so a long list of them must stop somewhere.
 */
const MAX_WORKSPACES = 10

/**
 * The home page history and the workspaces in the taskbar button's right-click menu (desktop
 * app only): the page sends both to the host whenever they change (C# TaskbarJumpList). A
 * history item clicked there comes back as 'hostOpenRecentLocation' and opens in a new tab, as
 * a Ctrl+click on its home card does; a workspace comes back as 'hostSwitchWorkspace'.
 */
export function installTaskbarJumpList(): void {
  const tabStore = useTabStore()
  const workspaceStore = useWorkspaceStore()
  const { showRecentlyOpened } = storeToRefs(useSettingsStore())

  const items = computed((): TaskbarJumpListItem[] =>
    showRecentlyOpened.value
      ? homeRecentEntries(tabStore.recentLocations).slice(0, MAX_ITEMS).map((entry) => ({
          id: entry.id,
          title: homeRecentTitle(entry),
          description: entryPath(entry),
          iconKey: entryIconKey(entry),
        }))
      : [],
  )

  // A single workspace leaves nothing to switch to.
  const workspaces = computed((): TaskbarJumpListItem[] =>
    workspaceStore.workspaces.length > 1
      ? workspaceStore.workspaces.slice(0, MAX_WORKSPACES).map((ws) => ({
          id: ws.id,
          title: t('webviewHost.taskbarJumpListWorkspace', { name: ws.name }),
          description: '',
          iconKey: 'apps',
        }))
      : [],
  )

  // Icon keys already drawn for the host this session: each is drawn at most once, even when
  // saving it failed there (the item then keeps the app icon).
  const iconsSent = new Set<string>()

  // Debounced: a visit rewrites the list several times in a row (position, score).
  watchDebounced(
    () => JSON.stringify([items.value, workspaces.value]),
    async () => {
      const missing = await sendTaskbarJumpList(t('webviewHost.taskbarJumpListCategory'), items.value, workspaces.value)
        .catch((e: unknown) => { console.error('taskbarJumpList: send failed', e); return [] })
      const toDraw = missing.filter((key) => !iconsSent.has(key))
      if (!toDraw.length) return
      toDraw.forEach((key) => iconsSent.add(key))
      const icons = await Promise.all(toDraw.map(async (key) => ({ key, pngs: await drawIcon(key) })))
      sendTaskbarJumpListIcons(icons.filter((i): i is { key: string; pngs: string[] } => i.pngs !== null))
    },
    { debounce: 1000, maxWait: 5000, immediate: true },
  )

  onWebviewEvent((msg) => {
    if (msg.event === 'hostOpenRecentLocation' && typeof msg.id === 'string') void openRecentLocation(msg.id)
    if (msg.event === 'hostSwitchWorkspace' && typeof msg.id === 'string') void switchWorkspaceAndReload(msg.id)
  })
}

/** The jump list's icon sizes: Windows draws 16 px at 100% and picks the 32 px one when scaled up. */
const ICON_SIZES_PX = [16, 32]

/** An entry's icon, as its tab shows it: a website's own icon, else its document kind's. */
function entryIconKey(entry: RecentLocation): string {
  if (entry.route === '/web-view' && entry.webUrl) {
    const site = websiteForUrl(entry.webUrl, websitesRef.value)
    if (site) return siteTabIconKey(site)
  }
  return iconKeyForEntry(entry)
}

/** Draws one icon key at every jump list size; null when it can't be drawn. */
async function drawIcon(key: string): Promise<string[] | null> {
  if (key.startsWith('site:')) {
    const site = websitesRef.value.find((s) => siteTabIconKey(s) === key)
    return site ? rasterizeSiteIcon(site, ICON_SIZES_PX) : null
  }
  if (!isDocumentIconKey(key)) return null
  const pngs = await Promise.all(ICON_SIZES_PX.map((px) => rasterizeDocumentIcon(key, px)))
  return pngs.every((p): p is string => !!p) ? pngs : null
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
