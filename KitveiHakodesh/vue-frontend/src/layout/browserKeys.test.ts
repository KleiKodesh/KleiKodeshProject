// @vitest-environment jsdom
// The browsers' keys in the desktop app (a tab strip): shortcutRegistry.ts, the RULE at its top.
import { createPinia, setActivePinia } from 'pinia'
import { computed, effectScope, ref, type EffectScope } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/webview-host/bridge', async (original) => ({ ...(await original<object>()), hasNativeChromeTabs: true }))
vi.mock('@/utils/persistence', async (original) => ({
  ...(await original<object>()),
  idbTabsGet: async () => null, idbTabsSet: async () => {}, idbTabsDelete: async () => {}, idbTabsDeleteByPrefix: async () => {},
}))

import { lsSet } from '@/utils/persistence'
import { useTabStore } from '@/stores/tabStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { comboProblem } from '@/shortcuts/shortcutCombo'
import { isAppShortcutKey } from '@/features/websites/siteFrameShortcutKeys'
import { useAppTitleBarShortcuts } from './useAppTitleBarShortcuts'

let scope: EffectScope
const calls = { closeTab: vi.fn(), closeAllTabs: vi.fn(), goHome: vi.fn(), address: vi.fn() }
beforeEach(() => {
  localStorage.clear()
  setActivePinia(createPinia())
  Object.values(calls).forEach((f) => f.mockClear())
  const tabs = useTabStore()
  scope = effectScope()
  scope.run(() => useAppTitleBarShortcuts({
    pane: { activeTabId: computed(() => tabs.activeTabId), activeTab: computed(() => tabs.tabs.find((t) => t.id === tabs.activeTabId)), ...calls } as never,
    titleBarVisible: ref(true), toggleAddressBar: calls.address, toggleHistory: vi.fn(), toggleNavDropdown: vi.fn(), toggleWorkspaces: vi.fn(), toggleSplit: vi.fn(),
  }))
})
afterEach(() => scope.stop())

function press(code: string, mods: KeyboardEventInit = {}) {
  const e = new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...mods })
  document.body.dispatchEvent(e)
  return e.defaultPrevented
}
const ctrl = { ctrlKey: true }, ctrlShift = { ctrlKey: true, shiftKey: true }

it('Ctrl+Shift+W closes all tabs, and the browser does not get the key', () => {
  expect(press('KeyW', ctrlShift)).toBe(true)
  expect(calls.closeAllTabs).toHaveBeenCalledTimes(1)
  expect(calls.closeTab).not.toHaveBeenCalled()
  press('KeyX', ctrlShift)
  expect(calls.closeAllTabs).toHaveBeenCalledTimes(2)
})

it('Ctrl+F4 and Ctrl+W close the tab, Alt+Home goes home, Ctrl+L and Ctrl+E open the address bar', () => {
  press('F4', ctrl); press('KeyW', ctrl)
  expect(calls.closeTab).toHaveBeenCalledTimes(2)
  press('Home', { altKey: true })
  expect(calls.goHome).toHaveBeenCalledTimes(1)
  press('KeyG', ctrl)
  expect(calls.goHome).toHaveBeenCalledTimes(1)
  press('KeyL', ctrl); press('KeyE', ctrl)
  expect(calls.address).toHaveBeenCalledTimes(2)
})

it('Ctrl+N opens a window; Ctrl+Shift+PageUp / PageDown move the tab, stopping at the ends', () => {
  const tabs = useTabStore()
  const first = tabs.activeTabId
  const second = tabs.openTab({ route: '/search', title: 's' }).id
  const order = () => tabs.tabsIn('').map((t) => t.id)
  const before = order()
  expect(before.indexOf(second)).toBeGreaterThan(before.indexOf(first))
  press('PageUp', ctrlShift)
  expect(order()).toEqual([second, first])
  press('PageUp', ctrlShift)
  expect(order()).toEqual([second, first])
  press('PageDown', ctrlShift)
  expect(order()).toEqual([first, second])
  const windows = tabs.extraWindowKeys.length
  expect(press('KeyN', ctrl)).toBe(true)
  expect(tabs.extraWindowKeys.length).toBe(windows + 1)
})

it('Ctrl+Shift+T after "close all tabs" brings them all back, in their order and pinned as they were, in one step', () => {
  const tabs = useTabStore()
  const shown = () => tabs.tabsIn('').filter((t) => t.route !== '/').map((t) => [t.title, t.bookId, !!t.pinned])
  for (const bookId of [1, 2, 3]) tabs.openTab({ route: '/book-view', title: `b${bookId}`, bookId, ...(bookId === 1 ? { pinned: true } : {}) })
  const before = shown()
  expect(before.length).toBe(3)
  tabs.closeAllTabs()
  expect([shown(), tabs.tabsIn('').length]).toEqual([[], 1])
  tabs.closeAllTabs() // only the home tab is left: nothing to remember
  expect(tabs.closedTabs.length).toBe(1)
  press('KeyT', ctrlShift)
  expect(shown()).toEqual(before)
  expect(tabs.closedTabs.length).toBe(0)
})

it('Ctrl+G / F3 step the search of the open book, with Shift backwards', () => {
  const tabs = useTabStore(), books = useBookViewStore()
  tabs.openTab({ route: '/book-view', title: 'b', bookId: 1 })
  const seen = [['KeyG', ctrl], ['KeyG', ctrlShift], ['F3', {}], ['F3', { shiftKey: true }]] as const
  expect(seen.map(([code, mods]) => { press(code, mods); return books.findAgainSignal.direction })).toEqual(['forward', 'backward', 'forward', 'backward'])
  expect(books.findAgainSignal.count).toBe(4)
})

it('a reader key on another page is kept from the browser', () => {
  for (const [code, mods] of [['KeyD', ctrl], ['KeyG', ctrl], ['F3', {}]] as const) expect(press(code, mods)).toBe(true)
})

it('a new default never takes a key the user gave to another row in an earlier version', () => {
  expect(useShortcutsStore().combosFor('go.openFile')).toEqual(['Ctrl+KeyO', 'Alt+Digit4'])
  lsSet('shortcuts.bindings', { 'nav.workspaces': ['Ctrl+KeyO'] })
  setActivePinia(createPinia())
  const shortcuts = useShortcutsStore()
  expect(shortcuts.combosFor('go.openFile')).toEqual(['Alt+Digit4'])
  expect(shortcuts.isOverridden('go.openFile')).toBe(false)
  expect(shortcuts.idsFor(new KeyboardEvent('keydown', { code: 'KeyO', ctrlKey: true }))).toEqual(['nav.workspaces'])
})

it('the keys can be chosen in Settings and reach the app from a website', () => {
  for (const combo of ['Ctrl+Shift+KeyW', 'Ctrl+F4', 'Alt+Home']) expect(comboProblem(combo)).toBeNull()
  expect(isAppShortcutKey('Home', false, true)).toBe(true)
  expect(isAppShortcutKey('KeyW', true, false, true)).toBe(true)
})
