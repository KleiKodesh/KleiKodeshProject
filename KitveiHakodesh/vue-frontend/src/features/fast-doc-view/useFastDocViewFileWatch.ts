import { onScopeDispose, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'

const RETRY_MS = 5000
/** Between a change told and the next question on the same copy (it was not opened again); each time twice as long, up to a minute. */
const AFTER_CHANGE_MS = 2000, AFTER_CHANGES_MS = 60_000

/**
 * The file of the document shown is watched, as VS Code watches those shown from outside its folders (editorService.ts handleVisibleEditorsChange): `changed` when another
 * program changed it. Asked anew when the window gets the focus, "since file events can be unreliable" (textFileEditorTracker.ts reloadVisibleTextFileEditors).
 */
export function useFastDocViewFileWatch(options: {
  api: FastDocViewApi
  /** The open copy shown, if any. */
  documentId: () => string | undefined
  changed: (documentId: string) => Promise<void>
  hostWindow: Window
}): void {
  let watching = new AbortController()

  async function start(documentId: string | undefined) {
    watching.abort()
    const { signal } = (watching = new AbortController())
    if (!documentId || !options.api.watchFile) return
    let seen = '', afterChange = AFTER_CHANGE_MS
    while (!signal.aborted) {
      let rest = 0
      try {
        const now = await options.api.watchFile(documentId, seen, signal)
        if (now.changed && !signal.aborted) {
          seen = now.stamp
          rest = afterChange
          afterChange = Math.min(afterChange * 2, AFTER_CHANGES_MS)
          await options.changed(documentId)
        }
      } catch (error) {
        if (signal.aborted) return
        console.error('[FastDocView] watching the file failed', error)
        rest = RETRY_MS
      }
      if (rest && !signal.aborted) await new Promise((done) => setTimeout(done, rest))
    }
  }

  watch(options.documentId, start, { immediate: true })
  useEventListener(options.hostWindow, 'focus', () => { void start(options.documentId()) })
  onScopeDispose(() => watching.abort())
}
