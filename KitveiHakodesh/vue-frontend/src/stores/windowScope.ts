declare global {
  interface Window {
    /** This desktop-app window's id, injected by the C# host (MainForm / AppViewer.WindowId). */
    __webviewWindowId?: string
    /** Injected by the C# host for a launch that opens no app window (the calendar alone): the tabs wait. */
    __khsStartHidden?: boolean
    /**
     * Injected by the desktop app: this page's own window only hosts it and never shows; every
     * window the reader sees is one the page opened (AppWindowLayer.vue), so '' holds no tabs.
     */
    __khsPageHost?: boolean
    /** Injected by the desktop app for its first load only: the workspace it was started with (startInLaunchWorkspace). */
    __khsStartWorkspace?: string
  }
}

/**
 * Which desktop-app window this page is. The desktop app can show several windows, and
 * each keeps its own tabs and per-tab state, so those workspace-scoped storage keys
 * carry the window's id (see `windowScopedId`). Recents are shared: keyed by workspace only.
 *
 * The first window, and the dev browser, has '' and uses the plain workspace id - exactly
 * what single-window builds wrote, so nothing saved before needs moving. The Word task
 * panes have 'word': they share the desktop app's browser profile (AddinCommands).
 */
export const windowId: string =
  typeof window !== 'undefined' && typeof window.__webviewWindowId === 'string' ? window.__webviewWindowId : ''

/** The storage id of a workspace inside one window: `wsId` for window '', else `wsId@win`. */
export function windowScopedId(wsId: string, win: string = windowId): string {
  return win ? `${wsId}@${win}` : wsId
}
