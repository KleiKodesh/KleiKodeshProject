import { shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { explorerCutPaths } from '@/webview-host/fileExplorerApi'

/**
 * The cut files, which wait on the clipboard to be moved: shown dim, as in Windows. The clipboard itself is asked, not remembered here: it
 * changes in other programs too, so also when the window is come back to.
 */
export function useCutItems() {
  const cut = shallowRef<ReadonlySet<string>>(new Set())
  let asked = 0
  async function readCut() {
    const mine = ++asked
    try {
      const paths = await explorerCutPaths()
      if (mine === asked) cut.value = new Set(paths.map((path) => path.toLowerCase()))
    } catch (err) { console.error('[file explorer] reading the cut files failed', err) }
  }
  void readCut()
  useEventListener(useHostWindow(), ['focus', 'copy', 'cut'], () => void readCut())
  return { cut, readCut }
}
