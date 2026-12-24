import { onScopeDispose } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/**
 * For something laid over a place in the text: `follow` runs in the next frame after what may have moved that place (a scroll, the
 * window or a watched element resized, its view drawn again or zoomed, the theme, a font come), and again every frame for as long as
 * it returns true (still moving). Nothing moves: nothing runs. (VS Code contentWidgets.ts ViewContentWidgets: its handlers onScrollChanged,
 * onZonesChanged, onLinesChanged... ask for a render, which places the widgets; there is no loop.)
 */
export function useWhenPlacesMove(follow: () => boolean) {
  const hostWindow = useHostWindow()
  const { document } = hostWindow
  let frame = 0
  let isStopped = false
  function look(): void {
    if (frame || isStopped) return
    frame = hostWindow.requestAnimationFrame(() => {
      frame = 0
      if (follow()) look()
    })
  }
  useEventListener(document, 'scroll', look, { capture: true, passive: true })
  useEventListener(hostWindow, 'resize', look)
  // a movement that began after the frame that looked: where it ended
  useEventListener(document, ['transitionend', 'animationend'], look)
  if (document.fonts) useEventListener(document.fonts, 'loadingdone', look)

  const sizes = new hostWindow.ResizeObserver(look)
  const drawings = new hostWindow.MutationObserver(look)
  let watched: readonly Element[] = []
  /** The elements whose size the place depends on, and the view whose drawing it is in; the same again: nothing done. */
  function watchThese(elements: readonly Element[], view: Element): void {
    if (elements.length === watched.length && elements.every((element, at) => element === watched[at])) return
    watched = elements
    sizes.disconnect()
    drawings.disconnect()
    for (const element of elements) sizes.observe(element)
    drawings.observe(view, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    for (const element of [document.documentElement, document.body]) drawings.observe(element, { attributes: true })
  }
  onScopeDispose(() => {
    isStopped = true
    hostWindow.cancelAnimationFrame(frame)
    sizes.disconnect()
    drawings.disconnect()
  })
  return { look, watchThese }
}
