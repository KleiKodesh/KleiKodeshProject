import { computed, shallowRef, watch } from 'vue'
import { useTabStore } from '@/stores/tabStore'
import { explorerEntries } from '@/webview-host/fileExplorerApi'
import type { ExplorerItem } from './useFileExplorer'

/** As many as Windows' Home shows. */
const SHOWN = 20

/** The files opened last in the app, the last one first. */
export function useRecentFiles() {
  const store = useTabStore()
  const paths = computed(() => [...new Set([...store.recentLocations].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt).map((location) => location.localFilePath).filter((file): file is string => !!file))].slice(0, SHOWN))
  const files = shallowRef<ExplorerItem[]>([])
  let asked = 0
  /** Read from the disk: those that are gone are left out. */
  async function read() {
    const mine = ++asked, wanted = paths.value
    try {
      const found = wanted.length ? await explorerEntries('', wanted) : []
      if (mine === asked) files.value = found.flatMap(({ name, entry }) => (entry && !entry.isFolder ? [{ ...entry, path: name }] : []))
    } catch (err) { console.error('[file explorer] reading the recent files failed', err) }
  }
  /** `shown`: they are on screen, so a file opened now joins them. */
  const readWhile = (shown: () => boolean) => watch([shown, () => paths.value.join('\n')], ([on]) => { if (on) void read() }, { immediate: true })
  return { paths, files, read, readWhile }
}
