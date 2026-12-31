import { onBeforeUnmount, watch, type Ref } from 'vue'
import { explorerWatch, type ExplorerChanged } from '@/webview-host/fileExplorerApi'

/** The open folder is watched: a change made anywhere shows. Only what changed is put in; the whole folder is read when that is not known. */
export function useFolderWatch(path: Ref<string>, explorer: { refresh: () => Promise<void>; apply: (folder: string, changes: ExplorerChanged[]) => boolean }) {
  let watching = new AbortController()
  onBeforeUnmount(() => watching.abort())
  watch(path, async (folder) => {
    watching.abort()
    const { signal } = (watching = new AbortController())
    if (!folder) return
    const here = () => !signal.aborted
    for (let version = 0; here(); ) {
      try {
        const now = await explorerWatch(folder, version, signal)
        if (here() && version && now.version !== version && (now.isWhole || !explorer.apply(folder, now.names ?? []))) {
          const began = performance.now()
          await explorer.refresh()
          // A folder that keeps changing (a download into thousands of files) is not read without a rest.
          const took = performance.now() - began
          if (took > 50) await new Promise((done) => setTimeout(done, Math.min(5000, took * 5)))
        }
        version = now.version
      } catch (err) {
        if (!here()) return
        console.error('[file explorer] watching failed', folder, err)
        await new Promise((done) => setTimeout(done, 5000))
      }
    }
  })
}
