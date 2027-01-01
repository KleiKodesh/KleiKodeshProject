import { computed, shallowRef, watch } from 'vue'
import { frequentFoldersRevision, isCatalogCategoryEntry, useFrequentFoldersStore, type FrequentFolderEntry } from '@/stores/frequentFoldersStore'
import { samePath } from './explorerPaths'

export type QuickFolder = { path: string; name: string; pinned?: boolean }
/** As many as the home page's folder tiles; pinned ones are always shown. */
const FREQUENT_SHOWN = 6

/** Quick access: Desktop, Downloads and Documents (`own`, given by the caller), then the folders the reader opens files from most (the app's own count, as on the home page) and the pinned ones. */
export function useQuickFolders() {
  const store = useFrequentFoldersStore()
  const own = shallowRef<QuickFolder[]>([])
  const counted = shallowRef<QuickFolder[]>([])
  const frequent = computed(() => counted.value.filter((folder) => !own.value.some((other) => samePath(other.path, folder.path))))

  function show(list: FrequentFolderEntry[]) {
    const folders = list.filter((entry) => !isCatalogCategoryEntry(entry))
    counted.value = folders.filter((entry, i) => entry.pinned || i < FREQUENT_SHOWN)
  }
  const read = async () => show(await store.getList())
  const togglePin = (path: string) => show(store.togglePin(path))
  // Changed by another page (Word's pane or the app).
  watch(frequentFoldersRevision, () => void read())
  return { own, frequent, read, togglePin }
}
