import { onScopeDispose, type Ref } from 'vue'
import { unrefElement, type MaybeElementRef } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useHostBoundingUpdates, useHostResizeObserver } from '@/composables/useHostResizeObserver'

/**
 * App rule: a dimming overlay (dialog backdrop, popup scrim) never covers the app's chrome - the
 * tab strip, the title bar and the nav rail stay undimmed. This publishes the area an overlay may
 * cover (the shell's main row minus the rail) as insets on the window's root:
 * --app-overlay-top / -right / -bottom / -left. Overlays use the global class `app-overlay-area`
 * (main.css) instead of `inset: 0`.
 */
export function useAppOverlayArea(mainEl: Ref<HTMLElement | null>, railEl: MaybeElementRef, contentEl: Ref<HTMLElement | null>) {
  const hostWindow = useHostWindow()
  const root = hostWindow.document.documentElement

  function update() {
    const main = mainEl.value?.getBoundingClientRect()
    if (!main) return
    let { left, right } = main
    const rail = (unrefElement(railEl) as HTMLElement | null | undefined)?.getBoundingClientRect()
    if (rail && rail.width > 0) {
      // The rail sits on one edge of the main row (right in RTL): cut it from that edge.
      if (rail.left + rail.width / 2 > main.left + main.width / 2) right = Math.min(right, rail.left)
      else left = Math.max(left, rail.right)
    }
    const viewW = root.clientWidth
    const viewH = root.clientHeight
    root.style.setProperty('--app-overlay-top', `${Math.max(0, main.top)}px`)
    root.style.setProperty('--app-overlay-bottom', `${Math.max(0, viewH - main.bottom)}px`)
    root.style.setProperty('--app-overlay-left', `${Math.max(0, left)}px`)
    root.style.setProperty('--app-overlay-right', `${Math.max(0, viewW - right)}px`)
  }

  useHostBoundingUpdates(mainEl, update)
  // The content beside the rail resizes when the rail shows or hides.
  useHostResizeObserver([railEl, contentEl], () => update())
  onScopeDispose(() => {
    for (const side of ['top', 'right', 'bottom', 'left']) root.style.removeProperty(`--app-overlay-${side}`)
  })
}
