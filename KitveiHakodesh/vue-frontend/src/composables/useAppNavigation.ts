import { openFileRequest } from '@/features/file-explorer/openFileDialog'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useOpenFilePage } from '@/features/file-explorer/openFilePage'
import { useSettingsStore } from '@/stores/settingsStore'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { pickLocalFile, pickDbPath, getDbPathInfo } from '@/webview-host/bridge'
import { onDbPathChanged } from '@/webview-host/seforimDb'
import { useLocalFileStore } from '@/stores/localFileStore'
import type { TabRoute } from '@/stores/tabStore'
import { t } from '@/i18n'
import { useSeforimLibraryDownload } from '@/composables/useSeforimLibraryDownload'
import { useWidgetWindowStore, type WidgetId } from '@/features/widgets/widgetWindowStore'

/** Labels that open a widget window instead of navigating (old labels kept so every caller lands on the widget). */
const WIDGET_LABELS: Partial<Record<string, WidgetId>> = {
  מילון: 'dict',
  'לוח שנה': 'calendar',
  'מידות ושיעורים': 'ruler',
}

/**
 * Central navigation handler for all app destinations.
 * Tool pages (settings, dictionary, calendar…) route via navigateToDestination;
 * everything else uses updateActiveTab. Both navigate IN PLACE by default — a tab
 * shows one thing at a time, and nothing here is unique across tabs.
 * Side-effects (file picker, external links) are handled here too.
 *
 * Uses the PANE_NAVIGATION_KEY injection (AppShell's, or a widget window's stand-in tab),
 * falling back to the window's tabs outside a shell.
 */
export function useAppNavigation() {
  const pane = usePaneNavigation()
  const hostWindow = useHostWindow()
  const settings = useSettingsStore()
  const showOpenFilePage = useOpenFilePage()
  const libraryDownload = useSeforimLibraryDownload()
  const widgets = useWidgetWindowStore()

  const DESTINATION_ROUTES: Partial<Record<string, TabRoute>> = {
    'קטלוג הספרים': '/books',
    הגדרות: '/settings',
    'היברו-בוקס': '/hebrewbooks',
    'אתרים ותוספים': '/websites',
    'חיפוש קבצים': '/file-search',
    'חיפוש תוכן בקבצים אישיים': '/user-space-search',
    'חיפוש בספרי היברו-בוקס': '/hebrewbooks-search',
    'אזור אישי': '/user-space',
    'מחברות': '/notebooks',
  }

  // ── Shared side-effect actions ────────────────────────────────────────────

  /**
   * Opens the file picker. `initialDir` starts it in a specific folder — the home
   * page's frequent-folder tiles pass one; everything else opens where the shell
   * would.
   */
  async function handleFilePicker(newTab: boolean, initialDir = ''): Promise<void> {
    // The app's own dialog: dev only until the user says otherwise; else the Windows one.
    if (import.meta.env.DEV) {
      if (settings.fileExplorerAsPage) showOpenFilePage(pane, initialDir || undefined, newTab)
      else openFileRequest.value = { pane, newTab, folder: initialDir, hostWindow }
      return
    }
    const result = await pickLocalFile(newTab, initialDir)
    if (!result) return
    // Navigation is driven by push events in BOTH modes (pane-aware in localFileStore, so
    // the file opens once): hosted gets real C# pushes,
    // dev replays the same events after its service round-trips (see pickLocalFile). We must
    // NOT navigate again here or the file would open twice. The reply finalizes a
    // conversion whose placeholder is still up (cached hosted conversions push no
    // conversionReady; dev conversions finalize from the reply by design).
    useLocalFileStore().finalizeConvertingFromReply(result)
  }

  // NOTE: "זית" (Zayit) here refers to the external Zayit app (zayitapp.com) — a separate
  // Torah study program whose database this app can use. This is NOT this app's old name.
  // Do not rename or remove this URL.
  function handleExternalLink(): void {
    window.open('https://zayitapp.com/#/download', '_blank')
  }

  function handleDbPicker(): void {
    void (async () => {
      // Asked BEFORE the pick: a real library switch drops the book-id-keyed state.
      const previous = (await getDbPathInfo())?.path ?? ''
      const picked = await pickDbPath()
      if (picked) await onDbPathChanged(previous, picked)
    })()
  }

  // ── Public navigation functions ───────────────────────────────────────────

  async function navigate(label: string): Promise<void> {
    const widget = WIDGET_LABELS[label]
    if (widget) { widgets.open(widget); return }
    const destination = DESTINATION_ROUTES[label]
    if (destination) {
      pane.navigateToDestination(destination)
      return
    }
    if (label === 'חיפוש') {
      pane.updateActiveTab({ route: '/search', title: t('stores.tabTitle.search') })
      return
    }
    if (label === 'פתח קובץ') { await handleFilePicker(false); return }
    if (label === 'התקן כתבי הקודש') { handleExternalLink(); return }
    if (label === 'הורד מסד ספרים') { void libraryDownload.start(); return }
    if (label === 'בחר מסד ספרים' || label === 'בחר מסד נתונים') { handleDbPicker(); return }
  }

  async function navigateInNewTab(label: string): Promise<void> {
    const widget = WIDGET_LABELS[label]
    if (widget) { widgets.open(widget); return }
    const destination = DESTINATION_ROUTES[label]
    if (destination) {
      // openInNewTab=true: opens a new tab unless the current tab is home (/), in
      // which case it replaces in-place rather than leaving an empty home behind.
      pane.navigateToDestination(destination, true)
      return
    }
    if (label === 'חיפוש') {
      pane.openTab({ route: '/search', title: t('stores.tabTitle.search') })
      return
    }
    if (label === 'פתח קובץ') { await handleFilePicker(true); return }
    if (label === 'התקן כתבי הקודש') { handleExternalLink(); return }
    if (label === 'הורד מסד ספרים') { void libraryDownload.start(); return }
    if (label === 'בחר מסד ספרים' || label === 'בחר מסד נתונים') { handleDbPicker(); return }
  }

  /**
   * Opens the file dialog already pointed at `folderPath` — the frequent-folder
   * tiles' action. Ctrl/middle-click opens the chosen file in a new tab, matching
   * how every other tile treats the modifier.
   */
  function openFolderPicker(folderPath: string, newTab = false): Promise<void> {
    return handleFilePicker(newTab, folderPath)
  }

  return { navigate, navigateInNewTab, openFolderPicker }
}
