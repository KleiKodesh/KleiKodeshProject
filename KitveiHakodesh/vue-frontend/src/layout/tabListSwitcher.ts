import { reactive } from 'vue'

/**
 * Each app window's tab-list dropdown (AppTabList), opened from the strip's chevron or the
 * tabs.list key. Holds only whether it is open.
 */
export interface TabListState {
  /** Bumped on every open, so the list resets its highlight. */
  openSeq: number
}

const open = reactive(new Map<string, TabListState>())
let seq = 0

export function tabListState(windowKey: string): TabListState | undefined {
  return open.get(windowKey)
}

/** Open the list, or close it if open. */
export function toggleTabList(windowKey: string): void {
  if (open.has(windowKey)) open.delete(windowKey)
  else open.set(windowKey, { openSeq: ++seq })
}

export function closeTabList(windowKey: string): void {
  open.delete(windowKey)
}
