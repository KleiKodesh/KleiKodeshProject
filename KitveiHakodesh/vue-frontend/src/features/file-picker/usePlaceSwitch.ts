import { nextTick } from 'vue'
import { storeToRefs } from 'pinia'
import { t } from '@/i18n'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { useOpenFilePage } from './openFilePage'
import { askOpenFile, type OpenFileRequest } from './openFilePicker'

/** From the dialog's own window to a page of the tab and back; kept for the next time. */
export function usePlaceSwitch(o: { request: () => OpenFileRequest; page: boolean; inPanel: boolean; hostWindow: HostWindow; folder: () => string; close: () => void }) {
  const { filePickerAsPage } = storeToRefs(useSettingsStore())
  const tabStore = useTabStore()
  const showOpenFilePage = useOpenFilePage()
  const tabId = o.request().pane.activeTabId
  const { hostWindow } = o

  return function switchPlace() {
    const { pane, newTab, hostWindow: asker } = o.request(), folder = o.folder()
    filePickerAsPage.value = !o.page
    if (!o.page) {
      o.close()
      showOpenFilePage(pane, folder, newTab, asker)
      return
    }
    // The tab goes back to what it showed before; one opened for this page goes with it.
    if (o.inPanel) { void askOpenFile({ pane, newTab: false, folder, hostWindow }); return }
    const ownTab = !tabStore.canGoBack(tabId) && tabStore.tabs.length > 1
    if (tabStore.canGoBack(tabId)) tabStore.goHistory(tabId, -1)
    else if (ownTab) tabStore.closeTab(tabId)
    else pane.updateActiveTab({ route: '/', title: t('stores.tabTitle.home') })
    // After the page that comes back has taken the focus: the dialog is the last to take it.
    void nextTick(() => hostWindow.requestAnimationFrame(() => void askOpenFile({ pane, newTab: ownTab, folder, hostWindow })))
  }
}
