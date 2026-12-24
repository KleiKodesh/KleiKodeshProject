import { onScopeDispose } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/**
 * For something laid over a place in the text: `follow` runs in the next frame after what may have moved that place (a scroll, the
 * window or a watched element resized, its view moved, drawn again or zoomed, the theme, a font come), and again every frame for as long as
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
  /** Drawn but not shown (the other view's page, display: none): its size tells when it is shown, no drawing elsewhere does. */
  let hidden: Element | null = null
  const drawings = new hostWindow.MutationObserver(() => { if (!hidden?.isConnected) look() })
  let watched: readonly Element[] = []
  /** The view's place itself (a panel beside it changing sides moves it, no size changed): told once it no longer fills the box it was in. */
  let still: IntersectionObserver | null = null
  let stillAt = ''
  function watchPlace(view: Element): void {
    const { top, left, right, bottom, width, height } = view.getBoundingClientRect()
    const box = [top, hostWindow.innerWidth - right, hostWindow.innerHeight - bottom, left].map((side) => -Math.floor(side))
    const at = box.join()
    if (at === stillAt || !width || !height) return
    stillAt = at
    still?.disconnect()
    const observe = (threshold: number) => {
      let isFirst = true
      still = new hostWindow.IntersectionObserver((seen) => {
        const { intersectionRatio } = seen.at(-1)!
        if (isFirst) {      // how it is now: parts of a pixel may be outside the box already
          isFirst = false
          if (intersectionRatio === threshold || threshold < 1) return
          still!.disconnect()
          observe(intersectionRatio || 1e-7)
          return
        }
        stillAt = ''
        look()
      }, { rootMargin: box.map((side) => `${side}px`).join(' '), threshold })
      still.observe(view)
    }
    observe(1)
  }
  /** The elements whose size the place depends on, and the view whose drawing it is in; the same again: nothing done. */
  function watchThese(elements: readonly Element[], view: Element): void {
    watchPlace(view)
    if (elements.length === watched.length && elements.every((element, at) => element === watched[at])) return
    watched = elements
    hidden = null
    sizes.disconnect()
    drawings.disconnect()
    for (const element of elements) sizes.observe(element)
    drawings.observe(view, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    for (const element of [document.documentElement, document.body]) drawings.observe(element, { attributes: true })
  }
  /**
   * The place is not drawn (the other view shown instead, scrolled far away): rows drawn or numbered anew may bring it, not a style or a
   * class. Each frame with such a change looks for it once: a lookup, nothing measured unless it is there. `place`: there, not shown.
   */
  function watchForDrawing(place: Element | null = null): void {
    if (watched.length === 1 && watched[0] === document.body && hidden === place) return
    watched = [document.body]
    hidden = place
    stillAt = ''
    still?.disconnect()
    sizes.disconnect()
    drawings.disconnect()
    if (place) sizes.observe(place)
    drawings.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-block', 'data-index'] })
  }
  onScopeDispose(() => {
    isStopped = true
    still?.disconnect()
    hostWindow.cancelAnimationFrame(frame)
    sizes.disconnect()
    drawings.disconnect()
  })
  return { look, watchThese, watchForDrawing }
}
