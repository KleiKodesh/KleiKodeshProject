import { reactive } from 'vue'

/**
 * Each app window's tab-list dropdown (AppTabList), opened from the strip's chevron, Ctrl+T or
 * Ctrl+Tab. `quick` is the Ctrl+Tab switcher: it stays up while Ctrl is held, every further Tab
 * moves the highlight, releasing Ctrl activates the highlighted tab (nothing loads before that).
 */
export interface TabListState {
  quick: boolean
  /** Steps asked for before the list could place its highlight (it does so on open). */
  pendingStep: number
  /** Bumped on every further step so the open list moves its highlight. */
  stepSeq: number
}

const open = reactive(new Map<string, TabListState>())

export function tabListState(windowKey: string): TabListState | undefined {
  return open.get(windowKey)
}

/**
 * step 0: open the plain list, or close it if open.
 * step +1 / -1: Ctrl+Tab / Ctrl+Shift+Tab - open the switcher one tab away, or step it if open.
 */
export function toggleTabList(windowKey: string, step = 0): void {
  const state = open.get(windowKey)
  if (state && step !== 0) {
    state.pendingStep = step
    state.stepSeq++
    return
  }
  if (state) {
    open.delete(windowKey)
    return
  }
  open.set(windowKey, { quick: step !== 0, pendingStep: step, stepSeq: 0 })
}

export function closeTabList(windowKey: string): void {
  open.delete(windowKey)
}
