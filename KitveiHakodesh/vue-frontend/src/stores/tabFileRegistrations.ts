/**
 * Which file each tab holds a host registration for, and the ONE release that goes with it.
 *
 * The host counts registrations per file (LocalFileHandler: an HTML folder's origin, an opened PDF): every served
 * address it hands out (restoreLocalFile, the open events) is one count, and disposeLocalFileHost gives one back.
 * Before this ledger only closing a tab gave a count back, so a tab that moved to another file in place (the address
 * bar, a catalog row, recents, Back/Forward, Save As) kept its earlier files registered for good - an HTML folder
 * then could never give its page origin up.
 *
 * The rule, kept in one place:
 * - a tab gets a new served address (localFileVirtualUrl changes to a non-empty value) -> it now holds that file;
 *   the file it held before is released only NOW, after the new one is registered (the same file re-registered -
 *   a reload, Back to it - nets to one count, and never touches zero in between);
 * - a tab leaves files altogether (no localFilePath any more: home, a book, a cancelled conversion) -> released;
 * - a tab goes away (closed, all closed, moved out) -> released.
 * So each tab releases each registration exactly once, and only when it really drops it. Back/Forward to a file
 * clears the address and re-serves it through restoreLocalFile (tabStore.showLocationWithoutRecording), which is a
 * new registration like any other. Unsaved-PDF guards run before a tab's fields change, so nothing here releases a
 * file whose leaving was refused.
 */
import { watch, type Ref } from 'vue'
import { disposeLocalFileHost } from '@/webview-host/bridge'

interface TabFileFields {
  id: string
  localFileVirtualUrl?: string
  localFilePath?: string
}

interface Seen {
  url: string
  path: string
}

export function trackTabFileRegistrations(tabs: Ref<TabFileFields[]>, release: (filePath: string) => void = disposeLocalFileHost): {
  held: () => ReadonlyMap<string, string>
} {
  const heldByTab = new Map<string, string>()
  let seen = new Map<string, Seen>(tabs.value.map((tab) => [tab.id, { url: tab.localFileVirtualUrl ?? '', path: tab.localFilePath ?? '' }]))

  function drop(tabId: string) {
    const old = heldByTab.get(tabId)
    if (old === undefined) return
    heldByTab.delete(tabId)
    release(old)
  }

  function hold(tabId: string, filePath: string) {
    const old = heldByTab.get(tabId)
    heldByTab.set(tabId, filePath)
    if (old !== undefined) release(old)
  }

  watch(
    () => tabs.value.map((tab) => [tab.id, tab.localFileVirtualUrl ?? '', tab.localFilePath ?? ''] as const),
    (now) => {
      const next = new Map<string, Seen>()
      for (const [id, url, path] of now) {
        next.set(id, { url, path })
        const before = seen.get(id)
        if (url && path && url !== before?.url) hold(id, path)
        else if (!path) drop(id)
      }
      for (const id of seen.keys()) if (!next.has(id)) drop(id)
      seen = next
    },
    // Every change on its own: a cleared address followed by a new one in the same task is still a new registration.
    { flush: 'sync' },
  )

  return { held: () => heldByTab }
}
