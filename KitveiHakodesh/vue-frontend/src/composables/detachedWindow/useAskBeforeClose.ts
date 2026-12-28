import { onScopeDispose } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from './hostWindow'

declare global {
  interface Window {
    __khsAskBeforeClose?: () => 'asked' | 'clean'
  }
}

/**
 * The reader closes a detached window themselves (its X): `ask` tells whether something in it is unsaved, and then asks, in that window; its answer closes the
 * window, or not (VS Code: auxiliaryWindowService.ts `vetoSilently`, "for a component that asks the user itself, and closes the window afterwards").
 * The desktop host holds the close and calls the function here (AppViewerPopup.cs, FormClosing). A browser knows only its own "leave?" question.
 * Closed by the app, nothing is asked (openDetachedWindow.ts).
 */
export function useAskBeforeClose(isUnsaved: () => boolean, ask: () => void): void {
  const hostWindow = useHostWindow()
  hostWindow.__khsAskBeforeClose = () => {
    if (!isUnsaved()) return 'clean'
    ask()
    return 'asked'
  }
  onScopeDispose(() => { delete hostWindow.__khsAskBeforeClose })
  useEventListener(hostWindow, 'beforeunload', (event: BeforeUnloadEvent) => {
    if (!isUnsaved()) return
    event.preventDefault()
    event.returnValue = ''
  })
}
