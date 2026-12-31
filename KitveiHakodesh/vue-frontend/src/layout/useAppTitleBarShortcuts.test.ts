// @vitest-environment jsdom
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useTabStore } from '@/stores/tabStore'
import { useAppTitleBarShortcuts } from './useAppTitleBarShortcuts'

beforeEach(() => setActivePinia(createPinia()))
afterEach(() => { document.body.innerHTML = '' })

it("Ctrl+E is the address bar's, but the document's in its edited text, in the Pages view too", () => {
  const toggleAddressBar = vi.fn()
  const tabs = useTabStore()
  const scope = effectScope()
  scope.run(() => useAppTitleBarShortcuts({
    pane: { activeTabId: ref(tabs.tabs[0]!.id), activeTab: ref(tabs.tabs[0]) } as never,
    titleBarVisible: ref(true), toggleAddressBar, toggleHistory: vi.fn(), toggleNavDropdown: vi.fn(), toggleWorkspaces: vi.fn(), toggleSplit: vi.fn(),
  }))
  // the two views' own elements (FastDocViewPage.vue, PagedViewHost.vue), in the page's
  const press = (view: string, isEdited: boolean) => {
    document.body.innerHTML = `<div class="fast-doc-view"><div class="${view}"${isEdited ? ' contenteditable="true"' : ''}><p>x</p></div></div>`
    toggleAddressBar.mockClear()
    document.querySelector('p')!.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e', ctrlKey: true, bubbles: true, cancelable: true }))
    return toggleAddressBar.mock.calls.length
  }
  for (const view of ['fast-doc-view-scroller', 'paged-view-scroll']) expect([press(view, false), press(view, true)]).toEqual([1, 0])
  scope.stop()
})
