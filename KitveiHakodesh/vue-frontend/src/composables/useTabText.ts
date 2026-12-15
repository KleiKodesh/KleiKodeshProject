import { onBeforeUnmount, onScopeDispose, type Ref } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'

// Per tab and box, in memory: pages unmount on every tab switch, and a search or filter box came
// back empty (issue #416). Not persisted - a reload starts empty -
// unless the box asks for it (`persist`: kept on the tab itself, Tab.boxTexts, and gone with it).
const savedTexts = new Map<string, string>()

/**
 * Keeps a search / filter box's text across a tab switch: put back at once (call in setup, after
 * the ref exists), saved on unmount. `box` names the box on its page; add the document shown when
 * another document in the same tab should start empty. Returns the saved text, if any.
 * `restore: false` only returns it (the page puts it back itself); `tabId` when the page keys by its own tab.
 * `persist`: the text also comes back after a restart.
 */
export function useTabText(box: string, text: Ref<string>, options: { restore?: boolean; tabId?: string; persist?: boolean } = {}) {
  const tabId = options.tabId ?? usePaneNavigation().activeTabId
  const key = `${tabId}|${box}`
  const tabStore = options.persist ? useTabStore() : null
  const saved = tabStore ? tabStore.tabOrStandIn(tabId)?.boxTexts?.[box] : savedTexts.get(key)
  if (saved && options.restore !== false) text.value = saved
  function save() {
    if (tabStore) {
      const before = tabStore.tabOrStandIn(tabId)?.boxTexts
      if ((before?.[box] ?? '') !== text.value) tabStore.updateTab(tabId, { boxTexts: { ...before, [box]: text.value } })
    } else if (text.value) savedTexts.set(key, text.value)
    else savedTexts.delete(key)
  }
  if (tabStore) onScopeDispose(registerPositionCapture(save, tabId))
  onBeforeUnmount(save)
  return saved
}
