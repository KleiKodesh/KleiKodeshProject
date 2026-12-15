import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { ref, computed, onMounted, watch, h } from 'vue'
import WebsiteFavicon from '@/features/websites/WebsiteFavicon.vue'
import OtzariaAddinIcon from '@/features/websites/OtzariaAddinIcon.vue'
import { displayHost } from '@/features/websites/websitesList'
import { storeToRefs } from 'pinia'
import { documentIcon, iconKeyForEntry } from '@/utils/documentIcons'
import { useSettingsStore } from '@/stores/settingsStore'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import { useTabStore } from '@/stores/tabStore'
import { sortedByPopularity, type RecentLocation } from '@/stores/recentLocations'
import type { TabRoute } from '@/stores/tabStore'
import {
  useFrequentFoldersStore,
  peekFrequentFolders,
  frequentFoldersRevision,
  isCatalogCategoryEntry,
  type FrequentFolderEntry,
} from '@/stores/frequentFoldersStore'
import { bookResumePath, HOME_CARD_PATH_SEPARATOR } from './homeResumePath'
import type { HomeSuggestionCard } from './homeSuggestionCard'

/**
 * The most folder and document cards shown between them. A flat count, never
 * derived from the pane width — see the README's budget rule.
 */
const MAX_HISTORY_CARDS = 18
/** The most folder cards ever shown, however much budget there is to go round. */
const MAX_FOLDER_CARDS = 6

export interface HomeHistoryCardActions {
  openRecent: (entry: RecentLocation, openInNewTab: boolean) => void
  openFolder: (path: string, openInNewTab: boolean) => void
  openCatalogCategory: (categoryId: number, openInNewTab: boolean) => void
}

/** Routes whose recents entries become home page cards (documents, not searches). */
const CARD_ROUTES = new Set<TabRoute>(['/book-view', '/pdf-view', '/html-view', '/fast-doc-view', '/web-view'])

/** The home page's document history, most used first (also the taskbar jump list's). */
export function homeRecentEntries(recentLocations: RecentLocation[]): RecentLocation[] {
  return sortedByPopularity(recentLocations.filter((l) => CARD_ROUTES.has(l.route)))
}

/** A history card's title: file titles show without their extension (a tab may carry the file name). */
export function homeRecentTitle(entry: RecentLocation): string {
  const title = catalogBookTitle(entry)
  if (entry.route === '/book-view' || entry.route === '/web-view') return title
  return title.replace(/(?<=.)\.[A-Za-z0-9]{1,5}$/, '')
}

/**
 * The history cards: frequently visited folders, then the reader's documents from
 * tabStore.recentLocations - the same list as the address bar dropdown, here ranked
 * by use (folders are file-system folders and book-catalog categories, ranked together).
 *
 * A book card's path is the full place it resumes to — category › book › TOC breadcrumb.
 */
export function useHomeHistoryCards(actions: HomeHistoryCardActions) {
  const frequentFoldersStore = useFrequentFoldersStore()
  const tabStore = useTabStore()
  const pathDisplay = useLocalPathDisplayStore()
  const { showRecentlyOpened, showFrequentFolders } = storeToRefs(useSettingsStore())

  // Already in memory (any visit after the first): render the cards in the first frame.
  const recentlyOpenedList = computed(() => homeRecentEntries(tabStore.recentLocations))
  const frequentFolderList = ref<FrequentFolderEntry[]>(peekFrequentFolders() ?? [])
  const loaded = ref(peekFrequentFolders() !== null)

  // Folders get half the budget or MAX_FOLDER_CARDS, whichever is lower — a
  // ceiling, not a reservation; the documents take whatever is left.
  const visibleFolders = computed(() => {
    if (!showFrequentFolders.value) return []
    const half = showRecentlyOpened.value ? Math.floor(MAX_HISTORY_CARDS / 2) : MAX_HISTORY_CARDS
    // Catalog entries without containsBooks predate the books-only rule — skip them.
    const shown = frequentFolderList.value.filter((e) => !isCatalogCategoryEntry(e) || e.containsBooks === true)
    return shown.slice(0, Math.min(MAX_FOLDER_CARDS, half))
  })

  const visibleRecents = computed(() => {
    if (!showRecentlyOpened.value) return []
    const room = MAX_HISTORY_CARDS - visibleFolders.value.length
    return recentlyOpenedList.value.slice(0, Math.max(0, room))
  })

  function recentPath(entry: RecentLocation): string {
    if (entry.route === '/book-view' && entry.bookId !== undefined) {
      return bookResumePath(entry.categoryPath ?? [], catalogBookTitle(entry), entry.tocPath)
    }
    if (entry.route === '/web-view' && entry.webUrl) return displayHost(entry.webUrl)
    return pathDisplay.pathOf(entry.localFilePath, false) || entry.localFilePath || entry.localFileName || ''
  }

  const recentCards = computed<HomeSuggestionCard[]>(() =>
    visibleRecents.value.map((entry) => {
      const icon = documentIcon(iconKeyForEntry(entry))
      return {
        key: `recent:${entry.id}`,
        title: homeRecentTitle(entry),
        path: recentPath(entry),
        icon: entry.route === '/web-view' && entry.webUrl
          ? () => h(WebsiteFavicon, { url: entry.webUrl! })
          : entry.isOtzariaAddin && entry.localFilePath
            ? () => h(OtzariaAddinIcon, { path: entry.localFilePath! })
            : icon.icon24,
        color: entry.route === '/web-view' || (entry.isOtzariaAddin && entry.localFilePath) ? undefined : icon.color,
        open: (openInNewTab) => actions.openRecent(entry, openInNewTab),
        pinning: {
          pinned: !!entry.pinned,
          togglePin: () => tabStore.toggleLocationPin(entry.id),
          remove: () => tabStore.forgetLocation(entry.id),
        },
      }
    }),
  )

  const folderCards = computed<HomeSuggestionCard[]>(() => {
    const icon = documentIcon('folder')
    return visibleFolders.value.map((entry) => ({
      key: `folder:${entry.path}`,
      title: isCatalogCategoryEntry(entry) ? entry.name : pathDisplay.titleOf(entry.path, true) || entry.name,
      path: isCatalogCategoryEntry(entry) ? entry.categoryTitles.join(HOME_CARD_PATH_SEPARATOR) : pathDisplay.pathOf(entry.path, true) || entry.path,
      icon: icon.icon24,
      color: icon.color,
      open: (openInNewTab) =>
        isCatalogCategoryEntry(entry)
          ? actions.openCatalogCategory(entry.categoryId, openInNewTab)
          : actions.openFolder(entry.path, openInNewTab),
      pinning: {
        pinned: !!entry.pinned,
        togglePin: () => (frequentFolderList.value = frequentFoldersStore.togglePin(entry.path)),
        remove: () => (frequentFolderList.value = frequentFoldersStore.removeEntry(entry.path)),
      },
    }))
  })

  // Torat Emet names are Core's to give (display time, one batch for the visible cards); stored entries stay as they are.
  watch(
    [visibleFolders, visibleRecents],
    ([folders, recents]) => {
      void pathDisplay.request([
        ...folders.filter((e) => !isCatalogCategoryEntry(e)).map((e) => ({ path: e.path, isFolder: true })),
        ...recents.map((e) => ({ path: e.localFilePath, isFolder: false })),
      ])
    },
    { immediate: true },
  )


  // Another page (Word pane / desktop app) changed the folders.
  watch(frequentFoldersRevision, () => {
    void frequentFoldersStore.getList().then((list) => (frequentFolderList.value = list))
  })

  onMounted(() => {
    // Not awaited by the page's focus logic — a cold first IndexedDB read is slow.
    void frequentFoldersStore.getList()
      .then((list) => (frequentFolderList.value = list))
      .finally(() => (loaded.value = true))
  })

  return { cards: computed(() => [...folderCards.value, ...recentCards.value]), loaded }
}
