import { computed, type Component } from 'vue'
import { documentIcon, type DocumentIconKey } from '@/utils/documentIcons'
import { t } from '@/i18n'
import { useSettingsStore } from '@/stores/settingsStore'

/**
 * The one list of app destinations, in menu order.
 *
 * Both surfaces that offer them render this list: AppTitleBarNavDropdown (labelled
 * rows) and AppNavSidebar (icons only, label as the tooltip). They must always agree,
 * and every time they were separate copies they drifted. Icons come from the shared
 * table (utils/documentIcons) for the same reason - the home tiles and the tab strip
 * read it too.
 *
 * The label IS the routing key: useAppNavigation maps it to a route, so renaming one
 * here without renaming it there silently breaks that destination.
 */
export interface AppNavItem {
  /** Routing key (Hebrew, never translated). Display with `text`. */
  label: string
  /** The label in the UI language. */
  text: string
  icon: Component
  /** Undefined means "no explicit colour" - the icon inherits the surrounding text colour. */
  color: string | undefined
  shortcut: string
  /** One short line on what the destination is for (tooltip / home card subtitle). */
  description: string
}

function navItem(label: string, iconKey: DocumentIconKey, shortcut: string): AppNavItem {
  const icon = documentIcon(iconKey)
  const text = t(`layout.nav.${iconKey}.label`)
  const description = t(`layout.nav.${iconKey}.description`)
  return { label, text, icon: icon.icon24, color: icon.color || undefined, shortcut, description }
}

/** Search inside the HebrewBooks books in the user's own HebrewBooks folder: offered only once such a folder is chosen. */
const HEBREW_BOOKS_SEARCH = 'חיפוש בספרי היברו-בוקס'

const ALL_NAV_ITEMS: AppNavItem[] = [
  navItem('קטלוג הספרים', 'library', 'Alt+1'),
  navItem('חיפוש', 'search', 'Alt+2'),
  navItem('היברו-בוקס', 'hbooks', 'Alt+3'),
  navItem(HEBREW_BOOKS_SEARCH, 'hbooksSearch', 'Alt+8'),
  navItem('פתח קובץ', 'folder', 'Ctrl+O'),
  navItem('חיפוש קבצים', 'fileSearch', 'Alt+5'),
  navItem('אזור אישי', 'userSpace', 'Alt+6'),
  navItem('חיפוש תוכן בקבצים אישיים', 'userSpaceSearch', 'Alt+7'),
  // Notebooks: dev build only until they are ready (user, 2026-12-14: shown again in dev).
  ...(import.meta.env.DEV ? [navItem('מחברות', 'notebooks', '')] : []),
  // Dictionary, calendar and halachic units are not destinations any more: they are
  // widgets (features/widgets) and open from the title bar's widgets & tools menu.
  navItem('אתרים ותוספים', 'websites', 'Alt+9'),
]


/** The destinations to show. Reactive so callers that `.value` it keep working. */
export const APP_NAV_ITEMS = computed<AppNavItem[]>(() => {
  const hasHebrewBooksFolder = !!useSettingsStore().hebrewBooksLocalFolder
  return hasHebrewBooksFolder ? ALL_NAV_ITEMS : ALL_NAV_ITEMS.filter((item) => item.label !== HEBREW_BOOKS_SEARCH)
})

/**
 * Workspaces is deliberately NOT in the list above, and has no route at all: it is not a
 * destination but a picker, so its button opens `WorkspaceMenu` in place. It lives in the
 * title bar beside home and nowhere else - not on the rail, not in this menu. Adding it
 * back here would give it a tab again.
 */

/** Settings sits below a divider in both surfaces, so it is not part of the list above. */
export const APP_NAV_SETTINGS_ITEM: AppNavItem = navItem('הגדרות', 'settings', 'F1')
