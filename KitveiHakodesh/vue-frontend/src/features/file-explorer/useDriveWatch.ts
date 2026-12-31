import { onBeforeUnmount } from 'vue'
import { explorerWatchDrives } from '@/webview-host/fileExplorerApi'
import { clearFileIcons } from './useFileIcons'

const listeners = new Set<() => void>()
let watching: AbortController | null = null

/** One question for all who listen: it holds one of the browser's few connections. */
async function run({ signal }: AbortController) {
  for (let version = 0; !signal.aborted; ) {
    try {
      const now = await explorerWatchDrives(version, signal)
      if (signal.aborted) return
      if (version && now !== version) {
        // Another card in the same reader has a name and an icon of its own.
        clearFileIcons()
        for (const told of [...listeners]) told()
      }
      version = now
    } catch (err) {
      if (signal.aborted) return
      console.error('[file explorer] watching the drives failed', err)
      await new Promise((done) => setTimeout(done, 5000))
    }
  }
}

/** While the component is shown: `changed` when a drive, a stick or a card came or went. */
export function useDriveWatch(changed: () => void) {
  listeners.add(changed)
  if (!watching) void run((watching = new AbortController()))
  onBeforeUnmount(() => {
    listeners.delete(changed)
    if (listeners.size) return
    watching?.abort()
    watching = null
  })
}
