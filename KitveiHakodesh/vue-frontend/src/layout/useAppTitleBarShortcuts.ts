import { WIDGET_ITEMS } from '@/features/widgets/widgetItems'
import { useTabStore } from '@/stores/tabStore'
import { useWidgetWindowStore, type WidgetId } from '@/features/widgets/widgetWindowStore'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { isTextEditingKey } from './textEditingKey'
import { computed, onScopeDispose, type ComputedRef, type Ref } from 'vue'
import { hasHostBridge } from '@/webview-host/seforimDb'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { isFromWebsiteFrame } from '@/features/websites/websiteFrameSource'
import { sendFastDocViewCommand } from '@/composables/fastDocViewCommands'
import { useEventListener } from '@vueuse/core'
import { explorerKey } from '@/features/file-explorer/explorerKeys'
import { useAppNavigation } from '@/composables/useAppNavigation'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useThemeStore } from '@/theme/themeStore'
import { toggleFullscreen, hasNativeChromeTabs } from '@/webview-host/bridge'
import { hasTabStrip } from '@/webview-host/tabMode'
import { closeTabList, toggleTabList } from './tabListSwitcher'
import { toggleReadingMode, toggleScrollbarsHidden } from '@/composables/useUiChromeVisibility'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { useAppShellPane } from '@/composables/useAppShellPane'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useAppWindowKey } from '@/composables/appWindow'

type Pane = ReturnType<typeof useAppShellPane>

/**
 * Every keyboard shortcut owned by the title bar, in two groups:
 *
 *   Page — tab operations, book-view panels, navigation within the page.
 *   App-wide — fullscreen, widgets, scrollbars and the like.
 *
 * Page shortcuts get the first try; an app-wide one runs when no page shortcut took the key.
 *
 * The keys are the user's: each action is a shortcut id from `@/shortcuts/shortcutRegistry`,
 * and the shortcuts store says which id a keydown is (the user may have re-bound it in
 * Settings). Only the fixed rows (Ctrl+Tab, Ctrl+F, Ctrl+U) are matched by code here.
 *
 * Quick-nav and F1 go through `navigateInNewTab` with the destination names, so they stay
 * in sync with the home tiles and the nav dropdown — see `useAppNavigation`. Settings is the
 * one destination unique per window (the tab store's `SINGLE_TAB_ROUTES`).
 */
export function useAppTitleBarShortcuts(options: {
  pane: Pane
  /** Shift+F9 toggles this. Shared ref from `useUiChromeVisibility`. */
  titleBarVisible: Ref<boolean>
  /** Ctrl+L / Ctrl+E. Owned by the component because the
   *  address bar's visibility drives its template. */
  toggleAddressBar: () => void
  /** Ctrl+H. The history beside the address bar. */
  toggleHistory: () => void
  /** Ctrl+M. Owned by the component for the same reason. */
  toggleNavDropdown: () => void
  /** F8. Owned by the component, which holds the picker's open state. */
  toggleWorkspaces: () => void
  /** Ctrl+\: the active tab's split view, on (what it last showed, else home) or off. */
  toggleSplit: () => void
}) {
  // The window this is drawn in (an extra app window draws its own, hostWindow.ts).
  const hostWindow = useHostWindow()
  const appWindowKey = useAppWindowKey()
  const { pane, titleBarVisible } = options
  const bookViewStore = useBookViewStore()
  const settingsStore = useSettingsStore()
  const themeStore = useThemeStore()
  const { navigateInNewTab } = useAppNavigation()
  const widgets = useWidgetWindowStore()

  const tabStore = useTabStore()
  // Split view: the page keys go to the pane the reader is in (tabStore keyTabOf), the tab keys to the tab.
  const keyTabId = computed(() => tabStore.keyTabOf(pane.activeTabId.value))
  const activeTab = computed(() => tabStore.tabs.find((t) => t.id === keyTabId.value) ?? pane.activeTab.value)
  const isBookViewActive = computed(() => activeTab.value?.route === '/book-view')
  const isFastDocViewActive = computed(() => activeTab.value?.route === '/fast-doc-view')

  // Shortcut keys pressed inside an iframe, replayed into the top-level keydown pipeline.
  // The replayed event reaches the handlers below like any keydown.
  //  - App frames (HTML/txt viewer, PDF.js) post 'iframeKeydown' (JsBridge.IframeScrollScript).
  //  - A Torah website's frame: hosted, the host takes the keys and pushes 'siteFrameShortcut'
  //    (AppViewerSiteShortcuts.cs); in dev the dev proxy's injected forwarder posts 'iframeKeydown'.
  //    Hosted, an 'iframeKeydown' from a website frame is refused: no app script runs there, so
  //    it could only be the site itself faking app shortcuts.
  {
    const replay = (d: { code: string; key?: string; repeat?: boolean; ctrlKey?: boolean; shiftKey?: boolean; metaKey?: boolean; altKey?: boolean }) =>
      hostWindow.dispatchEvent(
        new hostWindow.KeyboardEvent('keydown', {
          code: d.code,
          key: d.key ?? '',
          repeat: !!d.repeat,
          ctrlKey: !!d.ctrlKey,
          shiftKey: !!d.shiftKey,
          metaKey: !!d.metaKey,
          altKey: !!d.altKey,
          bubbles: true,
          cancelable: true,
        }),
      )
    useEventListener(hostWindow, 'message', (e: MessageEvent) => {
      if (!e.data || e.data.type !== 'iframeKeydown') return
      if (hasHostBridge && isFromWebsiteFrame(e.source)) return
      replay(e.data)
    })
    onScopeDispose(onWebviewEvent((msg) => {
      // The host pushes these to the page, not to a window: the window the reader is in takes them.
      if (msg.event === 'siteFrameShortcut' && useTabStore().focusedWindow === appWindowKey)
        replay(msg as unknown as Parameters<typeof replay>[0])
    }))
  }

  const shortcuts = useShortcutsStore()

  /** Quick-nav destinations by shortcut id (useAppNavigation's destination names). */
  const QUICK_NAV: Record<string, string> = {
    'go.catalog': 'קטלוג הספרים',
    'go.search': 'חיפוש',
    'go.hebrewBooks': 'היברו-בוקס',
    'go.openFile': 'פתח קובץ',
    'go.fileSearch': 'חיפוש קבצים',
    'go.userSpace': 'אזור אישי',
    'go.userSpaceSearch': 'חיפוש תוכן בקבצים אישיים',
    'go.hebrewBooksSearch': 'חיפוש בספרי היברו-בוקס',
    'go.websites': 'אתרים ותוספים',
  }

  const PANE_IDS = [
    'go.settings', 'nav.workspaces', 'nav.back', 'nav.forward', 'pages.close', 'pages.closeAll',
    'tabs.close', 'tabs.closeAll', 'tabs.new', 'tabs.mode', 'tabs.list', 'tabs.reopenClosed', 'tabs.next', 'tabs.previous', 'tabs.moveNext', 'tabs.movePrevious', 'windows.new', 'view.toolbar', 'nav.addressBar', 'nav.history', 'nav.home',
    'view.appBar', 'view.splitView', 'view.theme', 'nav.mainMenu', 'nav.sidebar', ...Object.keys(QUICK_NAV),
  ] as const
  const BOOK_IDS = ['book.commentaryBottom', 'book.commentaryRight', 'book.commentaryLeft', 'book.toc', 'book.searchPanel', 'book.markers', 'book.findNext', 'book.findPrevious'] as const
  const DOC_IDS = ['doc.notes', 'doc.toc', 'doc.searchPanel', 'doc.findNext', 'doc.findPrevious'] as const
  /** Reader keys; while another view is active they are still swallowed. */
  const READER_IDS: readonly string[] = [...BOOK_IDS, ...DOC_IDS, 'book.bookmark', 'book.cleanText', 'doc.cleanText'] // (the last three: the reader's own listeners)
  const APP_IDS = [
    ...WIDGET_ITEMS.map((w) => `widget.${w.id}`),
    'view.fullscreen', 'view.scrollbars', 'view.readingMode', 'view.keepScreenOn',
  ]

  /** Next (+1) / previous (-1) tab of this window in strip order, wrapping at the ends. */
  function stepTab(by: number) {
    const list = tabStore.tabsIn(appWindowKey)
    const at = list.findIndex((tab) => tab.id === pane.activeTabId.value)
    const next = at < 0 ? list[0] : list[(at + by + list.length) % list.length]
    if (next) tabStore.switchTab(next.id)
  }

  /** Returns true when the event was consumed. */
  function handlePageShortcut(e: KeyboardEvent): boolean {
    // Settings is recording a new combination (it takes the key itself).
    if (shortcuts.capturing) return false

    // Ctrl+Tab / Ctrl+Shift+Tab - fixed. With a tab strip: next / previous tab in strip order,
    // wrapping, like Chromium. In single tab mode there is one tab,
    // so the same keys walk the tab's own history instead.
    if (e.ctrlKey && !e.altKey && e.code === 'Tab') {
      if (hasTabStrip()) stepTab(e.shiftKey ? -1 : 1)
      else if (!e.repeat && e.shiftKey) pane.goForward()
      else if (!e.repeat) pane.goBack()
      return true
    }

    if (e.ctrlKey && !e.altKey && !e.shiftKey) {
      // Fixed: let go of, these would be the browser's (find bar, view-source, new window).
      if (e.code === 'KeyF') {
        // Let a focused search input keep its own Ctrl+F.
        if (hostWindow.document.activeElement?.closest('[data-ctrlf-enabled]')) return false
        if (isBookViewActive.value) bookViewStore.openSearch()
        else if (isFastDocViewActive.value) sendFastDocViewCommand('openSearch')
        return true
      }
      if (e.code === 'KeyU') {
        navigateInNewTab('אזור אישי')
        return true
      }
      // Only the desktop app has another window to open (windows.new).
      if (!hasNativeChromeTabs && e.code === 'KeyN') return true
    }
    // Ctrl+Shift+N (incognito window) too.
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyN') return true
    // Single tab mode (Word's pane, dev): no tab rows, but Ctrl+T must still not open a browser tab.
    if (!hasTabStrip() && e.ctrlKey && !e.altKey && e.code === 'KeyT') return true

    const id = shortcuts.which(e, PANE_IDS)
      ?? (isBookViewActive.value ? shortcuts.which(e, BOOK_IDS) : null)
      ?? (isFastDocViewActive.value ? shortcuts.which(e, DOC_IDS) : null)
    if (!id) {
      // The history moved to another key: Ctrl+H still never opens the browser's own history page.
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.code === 'KeyH') return true
      // A reader key while its reader is not the active page: swallowed, as it always was.
      const hit = shortcuts.capturing ? [] : shortcuts.idsFor(e)
      return hit.some((h) => READER_IDS.includes(h))
    }

    if (QUICK_NAV[id]) {
      navigateInNewTab(QUICK_NAV[id]!)
      return true
    }

    switch (id) {
      case 'go.settings':
        navigateInNewTab('הגדרות')
        return true
      case 'nav.workspaces':
        options.toggleWorkspaces()
        return true
      case 'nav.back':
      case 'nav.forward': {
        // The tab's own Back/Forward, like a browser. stopPropagation too: plain-arrow handlers
        // (tile grids, list navigation) don't check modifiers, and this must not also move their focus.
        e.stopPropagation()
        // A view with its own back/forward (the PDF view's link jumps) takes the key first, while
        // focus is in it: it marks itself [data-local-history] and cancels the 'localhistory'
        // event when it moved. Nothing to go back to there: the tab's history, as everywhere.
        const back = id === 'nav.back'
        // Focus on the body (after a click on a non-focusable spot) counts as in the page's view.
        const focused = hostWindow.document.activeElement as Element | null
        const local = focused === hostWindow.document.body
          ? hostWindow.document.querySelector('[data-local-history]')
          : focused?.closest('[data-local-history]')
        if (local && !local.dispatchEvent(new hostWindow.CustomEvent('localhistory', { cancelable: true, detail: { back } }))) return true
        tabStore.goHistory(keyTabId.value, back ? -1 : 1)
        return true
      }
      // Remove the current page (or all pages) from both history stacks.
      case 'pages.close':
        tabStore.closeCurrentPage(keyTabId.value)
        return true
      case 'pages.closeAll':
        tabStore.closeAllPages(keyTabId.value)
        return true
      // Closing a tab is meaningless where there is only ever one tab - the store would just
      // replace it with a fresh home tab - so there it removes pages, like Alt+W/X.
      case 'tabs.close':
        if (hasTabStrip()) pane.closeTab(pane.activeTabId.value)
        else pane.closeCurrentPage()
        return true
      case 'tabs.closeAll':
        // A place that owns Ctrl+X (the PDF thumbnails panel with pages selected: cut them) keeps it,
        // and a text field keeps it for Cut, should the reader have bound this to Ctrl+X.
        if (e.code === 'KeyX' && hostWindow.document.activeElement?.closest('[data-ctrlx-enabled], input, textarea, [contenteditable="true"]')) return false
        if (hasTabStrip()) pane.closeAllTabs()
        else pane.closeAllPages()
        return true
      case 'tabs.mode':
        closeTabList(appWindowKey)
        if (!e.repeat) settingsStore.tabsEnabled = !settingsStore.tabsEnabled
        return true
      // Only with a tab strip is there somewhere to put a new tab (the registry lists these only there).
      case 'tabs.new':
        pane.openNewTab()
        return true
      case 'tabs.list':
        toggleTabList(appWindowKey)
        return true
      case 'tabs.reopenClosed':
        useTabStore().reopenClosedTab()
        return true
      // Strip order, wrapping at the ends, like a browser (no switcher list).
      case 'tabs.next':
      case 'tabs.previous':
        stepTab(id === 'tabs.next' ? 1 : -1)
        return true
      case 'tabs.moveNext':
      case 'tabs.movePrevious': {
        const at = tabStore.tabsIn(appWindowKey).findIndex((tab) => tab.id === pane.activeTabId.value)
        if (at >= 0) tabStore.reorderTab(pane.activeTabId.value, at + (id === 'tabs.moveNext' ? 1 : -1))
        return true
      }
      case 'windows.new':
        if (!e.repeat) tabStore.openNewWindow()
        return true
      case 'view.toolbar':
        // A field that owns Ctrl+B (the PDF outline's "add entry" while editable) keeps it.
        if (e.code === 'KeyB' && hostWindow.document.activeElement?.closest('[data-ctrlb-enabled]')) return false
        // The PDF view shows the book view's toolbar setting.
        if (isBookViewActive.value || activeTab.value?.route === '/pdf-view') bookViewStore.toggleToolbar()
        else if (isFastDocViewActive.value) sendFastDocViewCommand('toggleToolbar')
        return true
      case 'nav.addressBar':
        // The reader is in the split's second pane: its own bar takes the key (AppTitleBar splitPane).
        if (keyTabId.value !== pane.activeTabId.value) return false
        options.toggleAddressBar()
        return true
      case 'nav.history':
        if (!e.repeat) options.toggleHistory()
        return true
      case 'nav.home':
        // Alt+Home: list navigation takes Home without looking at Alt (as nav.back above).
        e.stopPropagation()
        // In the second pane: that pane goes home (the tab's own Home would switch tabs).
        if (keyTabId.value !== pane.activeTabId.value) tabStore.updateTab(keyTabId.value, { route: '/', title: t('stores.tabTitle.home') })
        else pane.goHome()
        return true
      case 'view.appBar':
        titleBarVisible.value = !titleBarVisible.value
        return true
      case 'view.splitView':
        options.toggleSplit()
        return true
      case 'view.theme':
        themeStore.toggleDarkMode()
        return true
      // The nav menu as a dropdown, or docked as the rail: two presentations of one menu.
      case 'nav.mainMenu':
        options.toggleNavDropdown()
        return true
      case 'nav.sidebar':
        settingsStore.setNavSidebarVisible(!settingsStore.getNavSidebarVisible())
        return true
      case 'book.commentaryBottom':
        bookViewStore.toggleCommentaryPanel('bottom')
        return true
      case 'book.commentaryRight':
        bookViewStore.toggleCommentaryPanel('side')
        return true
      case 'book.commentaryLeft':
        bookViewStore.toggleCommentaryPanel('side-left')
        return true
      case 'book.toc':
        bookViewStore.toggleTocPanel()
        return true
      case 'book.searchPanel':
        bookViewStore.toggleSearchPanel()
        return true
      case 'book.findNext':
        bookViewStore.findAgain('forward')
        return true
      case 'book.findPrevious':
        bookViewStore.findAgain('backward')
        return true
      // The current book's word-link marker signs (all visible -> hide all; otherwise show all).
      case 'book.markers':
        if (activeTab.value?.bookId != null) void settingsStore.toggleWordLinkMarkersForBook(activeTab.value.bookId)
        return true
      // The notes pane sits where the book view's bottom commentary does.
      case 'doc.notes':
        sendFastDocViewCommand('toggleNotes')
        return true
      case 'doc.toc':
        sendFastDocViewCommand('toggleToc')
        return true
      case 'doc.searchPanel':
        sendFastDocViewCommand('toggleSearchPanel')
        return true
      case 'doc.findNext':
        sendFastDocViewCommand('findNext')
        return true
      case 'doc.findPrevious':
        sendFastDocViewCommand('findPrevious')
        return true
      default:
        return false
    }
  }

  /** Returns true when the event was consumed. */
  function handleAppWide(e: KeyboardEvent): boolean {
    if (shortcuts.capturing) return false
    // Ctrl+1..8: that tab of this window, Ctrl+9: the last (fixed, tabs.goTo). Also while typing in a field.
    if (hasTabStrip() && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey && /^Digit[1-9]$/.test(e.code)) {
      const list = useTabStore().tabsIn(appWindowKey)
      const n = Number(e.code.slice(5))
      const tab = n === 9 ? list[list.length - 1] : list[n - 1]
      if (tab) useTabStore().switchTab(tab.id)
      return true
    }
    const id = shortcuts.which(e, APP_IDS)
    // Widgets & tools: app-wide, focus may sit inside a widget, outside the page.
    if (id?.startsWith('widget.')) {
      widgets.toggle(id.slice('widget.'.length) as WidgetId)
      return true
    }
    switch (id) {
      case 'view.fullscreen':
        toggleFullscreen()
        return true
      // Hide scrollbars completely except while scrolling (persisted setting).
      case 'view.scrollbars':
        toggleScrollbarsHidden()
        return true
      // Reading mode: hide/show all chrome at once. Check-all semantics live in `toggleReadingMode`.
      case 'view.readingMode':
        toggleReadingMode()
        return true
      // Keep the screen on: off <-> the last mode chosen in settings.
      case 'view.keepScreenOn': {
        // Safety: always say which way it went, so it never stays on unnoticed.
        const on = settingsStore.toggleKeepScreenOn()
        showToast(t(on ? 'settings.keepScreenOn.toastOn' : 'settings.keepScreenOn.toastOff'))
        return true
      }
    }
    // Swallow the browser print dialog. preventDefault-only (no stopPropagation): the PDF view's
    // own Ctrl+P (usePdfReaderShortcuts) still sees this keydown and prints the document.
    if (e.ctrlKey && e.code === 'KeyP') return true
    // A default Ctrl key the user moved away and left unbound: still kept from the browser.
    return shortcuts.isOrphanedDefault(e)
  }

  useEventListener(hostWindow, 'keydown',
    (e: KeyboardEvent) => {
      if (!shortcuts.capturing && (isTextEditingKey(e.target, shortcuts.idsFor(e)) || explorerKey(e))) return
      // Under a modal dialog (the open-file dialog) the page and the tabs take no keys, as under Windows' own; nor does the browser.
      if (!shortcuts.capturing && (e.target as Element | null)?.closest?.('[data-modal-dialog]')) {
        const isBrowserKey = e.ctrlKey && !e.altKey && (/^(Key[FNPTU]|Digit[1-9]|Tab)$/.test(e.code))
        if (isBrowserKey || shortcuts.which(e, PANE_IDS) || handleAppWide(e)) e.preventDefault()
        return
      }
      if (handlePageShortcut(e)) {
        e.preventDefault()
        return
      }
      if (handleAppWide(e)) e.preventDefault()
    },
    { capture: true },
  )
}
