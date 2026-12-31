import { computed, inject, type InjectionKey } from 'vue'
import type { TabRoute } from '@/stores/tabStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { isVstoEnvironment } from '@/webview-host/bridge'
import { APP_NAV_ITEMS, APP_NAV_SETTINGS_ITEM, type AppNavItem } from './appNavItems'

/**
 * The rail's destinations that can be shown in its side panel, by routing key (the nav
 * label). Actions that are not pages (the file picker) are absent: they stay actions.
 */
const NAV_SIDE_PANEL_ROUTES: Partial<Record<string, TabRoute>> = {
  'קטלוג הספרים': '/books',
  חיפוש: '/search',
  'היברו-בוקס': '/hebrewbooks',
  'חיפוש קבצים': '/file-search',
  'חיפוש תוכן בקבצים אישיים': '/user-space-search',
  'חיפוש בספרי היברו-בוקס': '/hebrewbooks-search',
  'אזור אישי': '/user-space',
  // Dev only, as the app's own open-file dialog; and only when the reader has it as a page (tryShow).
  ...(import.meta.env.DEV ? { 'פתח קובץ': '/file-explorer' } : {}),
  'מחברות': '/notebooks',
  'אתרים ותוספים': '/websites',
  הגדרות: '/settings',
}

const DEFAULT_ROUTE: TabRoute = '/books'
/** The page the panel showed before the open-file page: it comes back when that turns into a dialog. */
let routeBeforeFiles: TabRoute = DEFAULT_ROUTE

/** Is `route` one of the navigation pages (the ones the side panel can show). */
export function isNavPageRoute(route: string): boolean {
  return (Object.values(NAV_SIDE_PANEL_ROUTES) as string[]).includes(route)
}

/** Provided (true) by AppNavSidePanel to the page it draws. */
export const IN_NAV_SIDE_PANEL_KEY: InjectionKey<boolean> = Symbol('inNavSidePanel')

/** Is this page drawn in the rail's side panel (beside the main area) rather than in a tab. */
export function useIsInNavSidePanel(): boolean {
  return inject(IN_NAV_SIDE_PANEL_KEY, false)
}

/** The desktop app and dev only: the Word task pane is too narrow for a panel beside the page. */
export const isNavSidePanelAvailable = !isVstoEnvironment

/**
 * The rail's expand toggle and the page its side panel shows. While the panel is open, a
 * rail destination that is a page opens in the panel instead of in a tab.
 */
export function useNavSidePanel() {
  const settings = useSettingsStore()

  const isOpen = computed(() => isNavSidePanelAvailable && settings.navSidePanelOpen)
  // A stored route that is no longer a panel page (renamed, removed) falls back to the default.
  const route = computed<TabRoute>(() => {
    const stored = settings.navSidePanelRoute as TabRoute
    if (stored === '/file-explorer' && !settings.fileExplorerAsPage) return routeBeforeFiles
    return Object.values(NAV_SIDE_PANEL_ROUTES).includes(stored) ? stored : DEFAULT_ROUTE
  })

  function toggle() {
    settings.navSidePanelOpen = !settings.navSidePanelOpen
  }

  function routeOf(label: string): TabRoute | undefined {
    return NAV_SIDE_PANEL_ROUTES[label]
  }

  /** Shows `label` in the panel if the panel is open and the label is a page. Returns whether it did. */
  function tryShow(label: string): boolean {
    const target = routeOf(label)
    if (!isOpen.value || !target || (target === '/file-explorer' && !settings.fileExplorerAsPage)) return false
    if (target === '/file-explorer' && route.value !== target) routeBeforeFiles = route.value
    settings.navSidePanelRoute = target
    return true
  }

  /** The rail item whose page the panel shows (its name heads the panel). */
  const item = computed<AppNavItem | undefined>(() =>
    [...APP_NAV_ITEMS.value, APP_NAV_SETTINGS_ITEM].find((i) => routeOf(i.label) === route.value),
  )

  return { isOpen, route, item, toggle, tryShow }
}
