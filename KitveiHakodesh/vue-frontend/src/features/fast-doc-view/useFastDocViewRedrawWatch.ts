/** Which rows our own code drew again since the browser typed in them: such a row does not show that typing any more. */
import { ROOT_SELECTOR } from './fastDocViewEditorParts'
import { watch, onScopeDispose } from 'vue'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewRedrawWatchFunctions {
  redrawnRoots: WeakSet<Element>
}

export function useFastDocViewRedrawWatch({
  host, caretState, compositionDropped,
}: Pick<EditorFunctions,
  'host' | 'caretState' | 'compositionDropped'>) {
  const redrawnRoots = new WeakSet<Element>()
  /** Roots marked by the last mutation batch (the live test's cost probe). */
  let markedRoots = 0
  /** The redraw observer's cost (the live test prints it): batches, mutation records, roots marked, total and worst ms. */
  const redrawWatchCost = { batches: 0, records: 0, roots: 0, ms: 0, maxMs: 0 }
  const redrawWatch = new MutationObserver((mutations) => {
    const t0 = performance.now()
    markRedrawn(mutations)
    const ms = performance.now() - t0
    redrawWatchCost.batches++; redrawWatchCost.records += mutations.length; redrawWatchCost.roots += markedRoots
    redrawWatchCost.ms += ms; if (ms > redrawWatchCost.maxMs) redrawWatchCost.maxMs = ms
  })
  function markRedrawn(mutations: readonly MutationRecord[]) {
    markedRoots = 0
    for (const mutation of mutations) {
      // nodes replaced inside a root: that root (a wrapper above roots changes only by adding / removing rows: below)
      const node = mutation.target
      const element = node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement
      const root = element?.closest(ROOT_SELECTOR)
      if (root) { redrawnRoots.add(root); markedRoots++ }
      // an added row (new, moved or recycled) and every root inside it
      for (const added of mutation.addedNodes) {
        if (added.nodeType !== Node.ELEMENT_NODE) continue
        const addedElement = added as Element
        if (addedElement.matches(ROOT_SELECTOR)) { redrawnRoots.add(addedElement); markedRoots++ }
        for (const inner of addedElement.querySelectorAll(ROOT_SELECTOR)) { redrawnRoots.add(inner); markedRoots++ }
      }
    }
  }
  watch(host, (element) => {
    redrawWatch.disconnect()
    const composedIn = caretState.composedRoot ?? caretState.composeBox
    if (composedIn && !element?.contains(composedIn)) compositionDropped()      // the other view shown
    if (element) redrawWatch.observe(element, { subtree: true, childList: true })
  }, { immediate: true })
  onScopeDispose(() => { redrawWatch.disconnect(); caretState.composedRoot = null })

  return { redrawnRoots, markedRoots: () => markedRoots, redrawWatchCost, markRedrawn }
}
