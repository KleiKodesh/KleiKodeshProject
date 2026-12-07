import { inject, provide, type InjectionKey } from 'vue'
import { useAppShellPane } from './useAppShellPane'
import type { Tab } from '@/stores/tabStore'

/**
 * Injection key for the pane-scoped navigation interface.
 * AppShell provides this via `provide(PANE_NAVIGATION_KEY, ...)`.
 * Feature components inject it via `usePaneNavigation()` to perform
 * tab operations that automatically target the correct pane.
 */
export interface PaneNavigation {
  updateActiveTab: (patch: Partial<Omit<Tab, 'id'>>) => void
  openTab: (partial: Omit<Tab, 'id'>) => Tab
  /**
   * Open a document either in a new tab or in-place in the active tab.
   * When `openInNewTab` is true (e.g. the user Ctrl/⌘-clicked an item) a fresh
   * tab is opened and focused; otherwise the active tab is updated in place.
   */
  openOrUpdateActiveTab: (patch: Partial<Omit<Tab, 'id'>>, openInNewTab?: boolean) => void
  /**
   * Follow a cross-reference to a book — the word-link path. Unlike
   * `openOrUpdateActiveTab` the choice is not the caller's: it depends on whether
   * the host has room for another tab. See useAppShellPane for the rule.
   */
  openBookTarget: (patch: Omit<Tab, 'id'>) => void
  navigateToDestination: (route: import('@/stores/tabStore').TabRoute, openInNewTab?: boolean) => void
  switchTab: (id: string) => void
  readonly activeTabId: string
  /**
   * The real tab a document opened in place from this page lands in. Usually the page's own
   * tab (activeTabId); a page drawn on a stand-in tab (the rail's side panel, a widget
   * window) has no real tab of its own, so here it is the shell's active tab.
   */
  readonly openTargetTabId: string
  /** Every open from this page gets a new tab (the desktop app's side panel): never write into openTargetTabId. */
  readonly opensNewTabs?: boolean
  readonly activeTab: Tab
  readonly tabs: Tab[]
  /**
   * False while this page is one pane of a split tab and the reader is in the OTHER pane:
   * window-wide keys (find, zoom, panels) are not this page's then. Absent = true.
   */
  readonly takesKeys?: boolean
}

export const PANE_NAVIGATION_KEY: InjectionKey<PaneNavigation> = Symbol('paneNavigation')

/**
 * Returns the navigation interface injected by the nearest AppShell (or a widget window's
 * stand-in tab). Falls back to the window's tabs when called outside a shell.
 */
export function usePaneNavigation(): PaneNavigation {
  const injected = inject(PANE_NAVIGATION_KEY, null)
  if (injected) return injected

  // Fallback: the window's tabs directly
  const pane = useAppShellPane()
  return {
    updateActiveTab: pane.updateActiveTab,
    openTab: pane.openTab,
    openOrUpdateActiveTab: pane.openOrUpdateActiveTab,
    openBookTarget: pane.openBookTarget,
    navigateToDestination: pane.navigateToDestination,
    switchTab: pane.switchTab,
    get activeTabId() { return pane.activeTabId.value },
    get openTargetTabId() { return pane.activeTabId.value },
    get activeTab() { return pane.activeTab.value },
    get tabs() { return pane.tabs.value },
    get takesKeys() { return pane.takesKeys.value },
  }
}

/** Provides `pane`'s tab operations to every page below (AppShell, and a split tab's second pane). */
export function providePaneNavigation(pane: ReturnType<typeof useAppShellPane>): void {
  provide(PANE_NAVIGATION_KEY, {
    updateActiveTab: pane.updateActiveTab,
    openTab: pane.openTab,
    openOrUpdateActiveTab: pane.openOrUpdateActiveTab,
    openBookTarget: pane.openBookTarget,
    navigateToDestination: pane.navigateToDestination,
    switchTab: pane.switchTab,
    get activeTabId() { return pane.activeTabId.value },
    get openTargetTabId() { return pane.activeTabId.value },
    get activeTab() { return pane.activeTab.value },
    get tabs() { return pane.tabs.value },
    get takesKeys() { return pane.takesKeys.value },
  })
}
