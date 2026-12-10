import { onBeforeUnmount, type Ref } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'

// Per tab and box, in memory: pages unmount on every tab switch, and a search or filter box came
// back empty (issue #416). Not persisted - a reload starts empty.
const savedTexts = new Map<string, string>()

/**
 * Keeps a search / filter box's text across a tab switch: put back at once (call in setup, after
 * the ref exists), saved on unmount. `box` names the box on its page; add the document shown when
 * another document in the same tab should start empty. Returns the saved text, if any.
 * `restore: false` only returns it (the page puts it back itself); `tabId` when the page keys by its own tab.
 */
export function useTabText(box: string, text: Ref<string>, options: { restore?: boolean; tabId?: string } = {}) {
  const key = `${options.tabId ?? usePaneNavigation().activeTabId}|${box}`
  const saved = savedTexts.get(key)
  if (saved && options.restore !== false) text.value = saved
  onBeforeUnmount(() => {
    if (text.value) savedTexts.set(key, text.value)
    else savedTexts.delete(key)
  })
  return saved
}
