import { useAppWindowKey } from '@/composables/appWindow'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PaneNavigation } from '@/composables/usePaneNavigation'
import { t } from '@/i18n'
import { useNavSidePanel } from '@/layout/useNavSidePanel'
import { navSidePanelTab } from '@/stores/navSidePanelTabs'
import { useSettingsStore } from '@/stores/settingsStore'
import { openFilePageAsked } from './openFilePicker'

/** Shows the open-file page: in the rail's side panel while that is on screen, else in a tab. `folder` undefined = where it was last; `hostWindow`: the app window it shows in, when that is not the caller's own. */
export function useOpenFilePage() {
  const settings = useSettingsStore()
  const sidePanel = useNavSidePanel()
  const windowKey = useAppWindowKey()
  const ownWindow = useHostWindow()
  return (pane: PaneNavigation, folder: string | undefined, newTab: boolean, hostWindow = ownWindow) => {
    if (settings.getNavSidebarVisible() && sidePanel.tryShow('פתח קובץ')) {
      if (folder !== undefined) navSidePanelTab(windowKey, '/file-explorer').explorerPath = folder
      openFilePageAsked.value = { hostWindow }
    } else {
      pane.openOrUpdateActiveTab({ route: '/file-explorer', title: t('stores.tabTitle.filePicker'), explorerPath: folder }, newTab)
      openFilePageAsked.value = { hostWindow, tabId: pane.activeTabId }
    }
  }
}
