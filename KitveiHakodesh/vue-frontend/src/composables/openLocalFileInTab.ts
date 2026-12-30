import { useTabStore } from '@/stores/tabStore'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { openLocalFile } from '@/webview-host/bridge'
import type { PaneNavigation } from './usePaneNavigation'

/**
 * Opens a file of the computer from a page that lists files (the personal area, the file explorer), in its tab or in a new one.
 * FastDocView types open straight off the path; the rest are authorized first and routed by what is served.
 */
export async function openLocalFileInTab(
  pane: PaneNavigation,
  file: { path: string; name: string; title?: string; isOtzariaAddin?: boolean },
  openInNewTab = false,
): Promise<void> {
  const tabStore = useTabStore()
  openInNewTab ||= !!pane.opensNewTabs
  const dot = file.name.lastIndexOf('.')
  const title = file.title || (dot > 0 ? file.name.substring(0, dot) : file.name)
  const ext = dot > 0 ? file.name.substring(dot).toLowerCase() : ''
  const route = opensInFastDocView(file.path) ? '/fast-doc-view' : ext === '.htm' || ext === '.html' ? '/html-view' : '/pdf-view'
  // Patched by id: the active tab may change while openLocalFile awaits.
  const targetTabId = openInNewTab ? pane.openTab({ route, title }).id : pane.openTargetTabId

  if (route === '/fast-doc-view') {
    tabStore.updateTab(targetTabId, {
      route,
      title,
      localFileName: file.name,
      localFilePath: file.path,
      localFileVirtualUrl: undefined,
      isOtzariaAddin: false,
    })
    return
  }
  const restored = await openLocalFile(file.path)
  if (!restored?.url) return
  const servedRoute = restored.kind === 'html' ? '/html-view' : restored.kind === 'pdf' ? '/pdf-view' : route
  tabStore.updateTab(targetTabId, {
    route: servedRoute as '/html-view' | '/pdf-view',
    title,
    localFileName: file.name,
    localFilePath: file.path,
    localFileVirtualUrl: restored.url,
    isOtzariaAddin: !!file.isOtzariaAddin,
  })
}
