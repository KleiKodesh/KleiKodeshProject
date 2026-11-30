import { WIDGET_ITEMS } from '@/features/widgets/widgetItems'
import { useTabStore } from '@/stores/tabStore'
import { useWidgetWindowStore } from '@/features/widgets/widgetWindowStore'
import { computed, onScopeDispose, type ComputedRef, type Ref } from 'vue'
import { hasHostBridge } from '@/webview-host/seforimDb'
import { onWebviewEvent } from '@/webview-host/seforimDb'
import { isFromWebsiteFrame } from '@/features/websites/websiteFrameSource'
import { sendFastDocViewCommand } from '@/composables/fastDocViewCommands'
import { useEventListener } from '@vueuse/core'
import { useAppNavigation } from '@/composables/useAppNavigation'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useThemeStore } from '@/theme/themeStore'
import { toggleFullscreen, hasNativeChromeTabs, toggleChromeTabList } from '@/webview-host/bridge'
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
 * `Ctrl+1`..`Ctrl+9` and `F1` go through `navigateInNewTab` with the Hebrew
 * destination labels, so they stay in sync with the home tiles and the nav
 * dropdown — see `useAppNavigation`.
 *
 * F1 differs from `Ctrl+1`..`Ctrl+9` in where it lands, not in how it is wired:
 * settings is the one destination unique per window, so a second F1 switches to the
 * open settings tab rather than opening another. That rule lives with the tab
 * store's `SINGLE_TAB_ROUTES`, not here.
 *
 * All matching is on `e.code`, never `e.key`: `e.key` returns the character the
 * key produces, which changes with the active keyboard language and would break
 * every shortcut the moment the user types Hebrew.
 *
 * The user-facing reference is `ShortcutsReferenceList.vue` — update it whenever
 * a binding here changes.
 */
export function useAppTitleBarShortcuts(options: {
  pane: Pane
  /** Ctrl+H toggles this. Shared ref from `useUiChromeVisibility`. */
  titleBarVisible: Ref<boolean>
  /** Ctrl+E. Owned by the component because the
   *  address bar's visibility drives its template. */
  toggleAddressBar: () => void
  /** Ctrl+M. Owned by the component for the same reason. */
  toggleNavDropdown: () => void
  /** F8. Owned by the component, which holds the picker's open state. */
  toggleWorkspaces: () => void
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

  const activeTab = computed(() => pane.activeTab.value)
  const isBookViewActive = computed(() => activeTab.value?.route === '/book-view')
  const isFastDocViewActive = computed(() => activeTab.value?.route === '/fast-doc-view')

  /** Quick-nav destinations for Ctrl+1..Ctrl+9, in order. */
  const QUICK_NAV_LABELS = [
    'קטלוג הספרים',
    'חיפוש',
    'היברו-בוקס',
    'פתח קובץ',
    'חיפוש קבצים',
    'אזור אישי',
    // In development, like its menu row (appNavItems).
    import.meta.env.DEV ? 'חיפוש תוכן בקבצים אישיים במחשב' : '',
    '',
    'אתרים ותוספים',
  ]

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

  /** Returns true when the event was consumed. */
  function handlePageShortcut(e: KeyboardEvent): boolean {
    if (!e.ctrlKey) {
      if (e.code === 'F1') {
        navigateInNewTab('הגדרות')
        return true
      }
      // F8 - open the workspace picker. A bare function key rather than a Ctrl pair
      // because every Ctrl+letter left is one the BROWSER takes before the page ever
      // sees it: Ctrl+Shift+W closes the window outright, and preventDefault cannot
      // call that back. F8 has no Chromium binding at all, and it joins the F-key
      // family this app already has - F1 settings, F9 reading mode, F11 fullscreen.
      if (e.code === 'F8') {
        options.toggleWorkspaces()
        return true
      }
      // Alt+Arrow — the tab's own Back/Forward, like a browser. RTL: back is the
      // RIGHT arrow, matching the title-bar button icons. Ctrl+Arrow stays with
      // the book view's section navigation, which is why the modifier is Alt.
      // stopPropagation too: plain-arrow handlers (tile grids, list navigation)
      // don't check modifiers, and this must not also move their focus.
      if (e.altKey && (e.code === 'ArrowRight' || e.code === 'ArrowLeft')) {
        e.stopPropagation()
        // A view with its own back/forward (the PDF view's link jumps) takes the key first, while
        // focus is in it: it marks itself [data-local-history] and cancels the 'localhistory'
        // event when it moved. Nothing to go back to there: the tab's history, as everywhere.
        const back = e.code === 'ArrowRight'
        // Focus on the body (after a click on a non-focusable spot) counts as in the page's view.
        const focused = hostWindow.document.activeElement as Element | null
        const local = focused === hostWindow.document.body
          ? hostWindow.document.querySelector('[data-local-history]')
          : focused?.closest('[data-local-history]')
        if (local && !local.dispatchEvent(new hostWindow.CustomEvent('localhistory', { cancelable: true, detail: { back } }))) return true
        if (back) pane.goBack()
        else pane.goForward()
        return true
      }
      // Alt+W / Alt+X — history-aware close for the native-strip host, where
      // Ctrl+W/X own the real tab close. Same semantics as Ctrl+W/X in VSTO/dev:
      // remove the current page (or all pages) from both history stacks.
      if (e.altKey && e.code === 'KeyW') {
        pane.closeCurrentPage()
        return true
      }
      if (e.altKey && e.code === 'KeyX') {
        pane.closeAllPages()
        return true
      }
      return false
    }

    // Ctrl+Tab / Ctrl+Shift+Tab.
    //
    // With a native strip, this opens the strip's tab-list dropdown as an Alt+Tab-style
    // switcher: it stays up while Ctrl is held, each further Tab steps the highlight, and
    // releasing Ctrl activates the highlighted tab. Nothing loads until release, so
    // stepping past five tabs costs one remount instead of five.
    //
    // The page cannot drive that hold — the native popup takes OS focus as it opens, so no
    // keyup ever arrives here. We hand the direction to C# and it owns the rest, including
    // the repeat presses (which reach the focused popup, not this handler).
    //
    // Everywhere else there is exactly one tab by construction, so the same keys walk the
    // tab's own history instead — the same thing the title bar's back/forward arrows do.
    if (e.code === 'Tab') {
      if (e.repeat) return true
      if (hasNativeChromeTabs) toggleChromeTabList(e.shiftKey ? -1 : 1)
      else if (e.shiftKey) pane.goForward()
      else pane.goBack()
      return true
    }

    // Ctrl+1..Ctrl+9 — quick-nav in a new tab. Ctrl+Shift+digit is the widgets' (handleAppWide).
    if (!e.shiftKey && e.code.startsWith('Digit')) {
      const index = Number(e.code.slice(5)) - 1
      const label = QUICK_NAV_LABELS[index]
      if (!label) return false
      navigateInNewTab(label)
      return true
    }

    switch (e.code) {
      // Closing is meaningless where there is only ever one tab — the store would just
      // replace it with a fresh home tab, which reads as "my document vanished".
      // In VSTO and dev (no native strip), Ctrl+W instead removes the current page
      // from both the per-tab history stack and recentLocations, then goes back.
      // Ctrl+X does the same for all pages at once (clears everything, goes home).
      case 'KeyW':
        if (hasNativeChromeTabs) pane.closeTab(pane.activeTabId.value)
        else pane.closeCurrentPage()
        return true
      case 'KeyX':
        // A place that owns Ctrl+X (the PDF thumbnails panel with pages selected: cut them) keeps it.
        if (hostWindow.document.activeElement?.closest('[data-ctrlx-enabled]')) return false
        if (hasNativeChromeTabs) pane.closeAllTabs()
        else pane.closeAllPages()
        return true
      case 'KeyB':
        // A field that owns Ctrl+B (the PDF outline's "add entry" while editable) keeps it.
        if (hostWindow.document.activeElement?.closest('[data-ctrlb-enabled]')) return false
        // The PDF view shows the book view's toolbar setting (Ctrl+B in either).
        if (isBookViewActive.value || activeTab.value?.route === '/pdf-view') bookViewStore.toggleToolbar()
        else if (isFastDocViewActive.value) sendFastDocViewCommand('toggleToolbar')
        return true
      case 'KeyJ':
        // Ctrl+J toggles the bottom commentary panel, Ctrl+Shift+J the right-side
        // one, Ctrl+Alt+J the left-side one.
        if (isBookViewActive.value) {
          const slot = e.altKey ? 'side-left' : e.shiftKey ? 'side' : 'bottom'
          bookViewStore.toggleCommentaryPanel(slot)
        } else if (isFastDocViewActive.value && !e.altKey && !e.shiftKey) {
          // The notes pane sits where the book view's bottom commentary does: Ctrl+J.
          sendFastDocViewCommand('toggleNotes')
        }
        return true
      case 'KeyK':
        // Ctrl+Shift+K: the side panel on its search results tab.
        if (isBookViewActive.value) {
          if (e.shiftKey) bookViewStore.toggleSearchPanel()
          else bookViewStore.toggleTocPanel()
        } else if (isFastDocViewActive.value) sendFastDocViewCommand(e.shiftKey ? 'toggleSearchPanel' : 'toggleToc')
        return true
      case 'KeyU':
        // Ctrl+U — UserSpace in a new tab, same as Ctrl+6 (also keeps
        // the browser's view-source away).
        // Ctrl+Shift+U — toggle the current book's word-link marker signs (all visible →
        // hide all; otherwise show all). No-op on books without markers and on
        // schema-v1 DBs.
        if (!e.shiftKey) navigateInNewTab('אזור אישי')
        else if (isBookViewActive.value && activeTab.value?.bookId != null)
          void settingsStore.toggleWordLinkMarkersForBook(activeTab.value.bookId)
        return true
      case 'KeyF':
        // Let a focused search input keep its own Ctrl+F.
        if (hostWindow.document.activeElement?.closest('[data-ctrlf-enabled]')) return false
        if (isBookViewActive.value) bookViewStore.openSearch()
        else if (isFastDocViewActive.value) sendFastDocViewCommand('openSearch')
        return true
      case 'KeyN':
        // Swallow the browser's new-window; new tab is Ctrl+T.
        return true
      case 'KeyE':
        options.toggleAddressBar()
        return true
      // Only the desktop-app host has somewhere to put a new tab. The VSTO task pane
      // shows one tab with no strip, and the dev browser has no strip either — in
      // both, Ctrl+T would open a tab the user can never navigate back to.
      // Ctrl+Shift+T is the tab list, and the native strip is the only thing that has one.
      case 'KeyT':
        if (!hasNativeChromeTabs) return true
        if (e.shiftKey) toggleChromeTabList()
        else pane.openNewTab()
        return true
      case 'KeyG':
        // Ctrl+Alt+G is the PDF viewer's "go to page", not home.
        if (e.altKey) return false
        pane.goHome()
        return true
      case 'KeyH':
        // Ctrl+Shift+H is the app-wide hidden-scrollbars toggle — let it fall
        // through to handleAppWide instead of also flipping the title bar.
        if (e.shiftKey) return false
        titleBarVisible.value = !titleBarVisible.value
        return true
      case 'KeyL':
        themeStore.toggleDarkMode()
        return true
      case 'KeyM':
        // Ctrl+M opens the nav menu as a dropdown, Ctrl+Shift+M docks the same menu
        // as the rail — one family, since they are two presentations of one menu.
        if (e.shiftKey) {
          settingsStore.setNavSidebarVisible(!settingsStore.getNavSidebarVisible())
          return true
        }
        options.toggleNavDropdown()
        return true
      default:
        return false
    }
  }

  /** Returns true when the event was consumed. */
  function handleAppWide(e: KeyboardEvent): boolean {
    // Ctrl+Shift+1..8 — the widgets & tools (dictionary, calendar, halachic units, world
    // clock, zmanim, daily learning, keep screen on, biographies). App-wide: focus may sit inside a widget, outside the page.
    if (e.ctrlKey && e.shiftKey && !e.altKey && e.code.startsWith('Digit')) {
      const widget = WIDGET_ITEMS[Number(e.code.slice(5)) - 1]
      if (!widget) return false
      widgets.toggle(widget.id)
      return true
    }
    if (e.code === 'F11') {
      toggleFullscreen()
      return true
    }
    // Ctrl+Shift+H — hide scrollbars completely except while scrolling
    // (persisted setting). App-wide because the mode sits on the one shared
    // root element. Sits in the Ctrl+H "hide chrome" family; the pane-scoped
    // KeyH case explicitly lets the Shift variant through.
    if (e.ctrlKey && e.shiftKey && e.code === 'KeyH') {
      toggleScrollbarsHidden()
      return true
    }
    // F9 — reading mode: hide/show all chrome at once (title bars, book
    // toolbars, scrollbars). Check-all semantics live in `toggleReadingMode`.
    // F9 is Firefox's Reader View key — the closest convention for this — and
    // has no default in Chromium/WebView2, so there is nothing to suppress.
    if (e.code === 'F9') {
      toggleReadingMode()
      return true
    }
    // F4 - keep the screen on: off <-> the last mode chosen in settings. There is no
    // common key for this in other apps (keep-awake tools all leave it to the user), so
    // it joins this app's F-key family; F4 has no Chromium/WebView2 binding.
    if (e.code === 'F4' && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      // Safety: always say which way it went, so it never stays on unnoticed.
      const on = settingsStore.toggleKeepScreenOn()
      showToast(t(on ? 'settings.keepScreenOn.toastOn' : 'settings.keepScreenOn.toastOff'))
      return true
    }
    if (!e.ctrlKey) return false
    if (e.shiftKey && e.code === 'KeyF') {
      toggleFullscreen()
      return true
    }
    // Swallow the browser print dialog. This is preventDefault-only (no
    // stopPropagation): the PDF view's own Ctrl+P (usePdfReaderShortcuts) still
    // sees this keydown and prints the document.
    if (e.code === 'KeyP') return true
    return false
  }

  useEventListener(hostWindow, 'keydown',
    (e: KeyboardEvent) => {
      if (handlePageShortcut(e)) {
        e.preventDefault()
        return
      }
      if (handleAppWide(e)) e.preventDefault()
    },
    { capture: true },
  )
}
