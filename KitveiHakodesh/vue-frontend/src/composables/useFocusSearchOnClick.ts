import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'

/** What a click must reach for itself: it keeps its own focus. */
const INTERACTIVE = 'input, textarea, select, button, a[href], [contenteditable=""], [contenteditable="true"], [tabindex]:not([tabindex="-1"])'

/**
 * A click anywhere in a search page puts focus in its search field (the first `input` in
 * `.top-search-bar`, or `focusSearch` when the page's field lives elsewhere). The page's
 * keyboard navigation runs from that field (useInputListNavigation), so without this a click
 * on the page - or into the rail's side panel - left the keys going somewhere else.
 *
 * Left alone: a click on something that takes focus itself, and a click that ends a text
 * selection (focusing the field would drop it).
 *
 * `afterButtons`: a mouse click on a button does its work and then gives the focus to the field too, so
 * Enter opens the highlighted result instead of pressing that button again. Not when the button moved the
 * focus itself (a panel's own field), not inside `[data-keeps-focus]`, and not for a button pressed from
 * the keyboard (detail 0): Tab + Enter keeps working as usual.
 */
export function useFocusSearchOnClick(
  root: Readonly<Ref<HTMLElement | null>>, focusSearch?: () => void, options?: { afterButtons?: boolean },
) {
  // Capture: the result rows' buttons stop their click from bubbling.
  if (options?.afterButtons) useEventListener(root, 'click', (event: MouseEvent) => {
    const button = (event.target as Element | null)?.closest('button')
    if (!button || !event.detail || button.closest('[data-keeps-focus]')) return
    const doc = button.ownerDocument
    doc.defaultView?.requestAnimationFrame(() => {
      const active = doc.activeElement
      if (root.value && (active === button || active === doc.body)) focusSearch?.()
    })
  }, { capture: true })
  useEventListener(root, 'click', (event: MouseEvent) => {
    const el = root.value
    const target = event.target as Element | null
    if (!el || !target || target.closest(INTERACTIVE)) return
    const selection = el.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed) return
    if (focusSearch) {
      focusSearch()
      return
    }
    el.querySelector<HTMLInputElement>('.top-search-bar input')?.focus({ preventScroll: true })
  })
}
