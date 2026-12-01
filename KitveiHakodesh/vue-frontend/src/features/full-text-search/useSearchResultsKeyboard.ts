import { useEventListener } from '@vueuse/core'
import type { Ref } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/**
 * A focused field that owns EVERY one of these keys: the search field, where the
 * forwarding above runs anyway with the recent-searches dropdown ahead of it, any
 * other text input on the page, and `select`, whose options the arrows pick.
 */
function focusedElementOwnsTheseKeys(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
}

/**
 * A focused control that Enter ACTIVATES: taking Enter there would open a result
 * instead of pressing the filter button. The arrows mean nothing to these, so they
 * keep only the one key — deliberately, and not as tidiness.
 *
 * Caret browsing is the reason. With it on, Chromium moves DOM focus to focusable
 * elements as the caret travels through the text, and every result row carries two
 * icon buttons. Were these to keep the arrows too, the list would stop responding
 * to them for as long as the caret happened to rest on a button: the bug this whole
 * change is about, back intermittently and nearly impossible to describe.
 */
function focusedElementOwnsEnter(element: Element | null): boolean {
  if (!(element instanceof HTMLElement)) return false
  return element.getAttribute('role') === 'button' || ['BUTTON', 'A'].includes(element.tagName)
}

/**
 * The results' keyboard from ANYWHERE on a search page, not only from its search field - the library search's
 * page and the folder search's page alike. `onResultsKeydown` is the results list's handler (true = consumed).
 */
export function useSearchResultsKeyboard(isActive: Ref<boolean>, onResultsKeydown: (event: KeyboardEvent) => boolean) {
  const hostWindow = useHostWindow()
  // The same keys from ANYWHERE on this page, not only from the search field.
//
// Bound to the field alone the feature was unreachable in practice, because focus is
// usually not in the field by the time the reader wants the arrows:
//
//   · Running the first search teleports the bar out of the empty page's card into
//     the dock. A Teleport MOVES the DOM node, and Chromium blurs a focused element
//     that leaves the document even for an instant — so focus is on <body> exactly
//     when the results appear.
//   · The results scroller carries tabindex="0", so a click anywhere in the list —
//     to scroll it, to select a word — focuses the scroller.
//
// From either state the field's keydown never fired and the arrows fell through to
// whatever Chromium does with them on the focused scroller. For this app's readers
// that is usually CARET BROWSING (F7): it is their normal working mode, not an edge
// case — it is how they walk a book line by line — so with it on the arrows drag the
// document caret through the result text while the highlight never moves and Enter
// never arrives. That is the Word task pane's normal state, which is where it was
// reported.
//
// Guarded like the title bar's and the book view's shortcuts: the active tab
// actually being the search page. That guard IS the rule for
// where the caret keeps the arrows and where the list takes them: the book view's
// lines pane is another route, where this page is not mounted at all and the caret
// goes on being driven by the arrows exactly as before. Caret browsing is never
// turned off and no key is taken outside this page.
//
// CAPTURE phase, as those two also use: arrow scrolling, the caret-browsing caret
// move and the scroller's own Home/End are all DEFAULT actions, which Blink runs
// after dispatch and only for a key nobody cancelled — so preventDefault settles
// the precedence, and capture gets there before any of the page's own handlers.
// stopPropagation as well, so a key taken here never reaches the scroller's
// viewport: a keydown there is what marks a scroll as the reader's own for the
// scrollbar's position label, and the landing this handler performs would otherwise
// raise that label's bubble over the bar for a keystroke that scrolled nothing by
// hand. (The label is upstream's and is untouched; it still shows for real
// scrolling — wheel, drag, hover.)
useEventListener(
  hostWindow,
  'keydown',
  (event: KeyboardEvent) => {
    if (event.defaultPrevented) return
    if (!isActive.value) return
    if (focusedElementOwnsTheseKeys(hostWindow.document.activeElement)) return
    // Space activates a focused button just as Enter does.
    if ((event.code === 'Enter' || event.code === 'Space') && focusedElementOwnsEnter(hostWindow.document.activeElement)) return
    // A dialog sits above the whole page: its own Enter must not open a result too.
    if (hostWindow.document.querySelector('.dlg-backdrop')) return
    if (!onResultsKeydown(event)) return
    event.preventDefault()
    event.stopPropagation()
  },
  { capture: true },
)
}
