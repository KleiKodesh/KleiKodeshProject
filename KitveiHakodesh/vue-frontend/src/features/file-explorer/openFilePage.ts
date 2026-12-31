import { useAppWindowKey } from '@/composables/appWindow'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PaneNavigation } from '@/composables/usePaneNavigation'
import { t } from '@/i18n'
import { useNavSidePanel } from '@/layout/useNavSidePanel'
import { navSidePanelTab } from '@/stores/navSidePanelTabs'
import { useSettingsStore } from '@/stores/settingsStore'
import { openFilePageAsked } from './openFileDialog'

/** Shows the open-file page: in the rail's side panel while that is on screen, else in a tab. `folder` undefined = where it was last. */
export function useOpenFilePage() {
  const settings = useSettingsStore()
  const sidePanel = useNavSidePanel()
  const windowKey = useAppWindowKey()
  const hostWindow = useHostWindow()
  return (pane: PaneNavigation, folder: string | undefined, newTab: boolean) => {
    if (settings.getNavSidebarVisible() && sidePanel.tryShow('פתח קובץ')) {
      if (folder !== undefined) navSidePanelTab(windowKey, '/file-explorer').explorerPath = folder
      openFilePageAsked.value = { hostWindow }
    } else {
      pane.openOrUpdateActiveTab({ route: '/file-explorer', title: t('stores.tabTitle.fileExplorer'), explorerPath: folder }, newTab)
      openFilePageAsked.value = { hostWindow, tabId: pane.activeTabId }
    }
  }
}
