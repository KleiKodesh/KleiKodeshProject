/**
 * What the settings page looked like when you left it, for THIS SESSION ONLY:
 * the search query and the scroll position.
 *
 * Both are needed to restore the view, and they must be restored TOGETHER — the
 * query decides which sections are visible, so a scroll offset means something
 * different under a different query. Restoring the offset alone would land in the
 * wrong place whenever a filter was active.
 *
 * The set of hidden sections is NOT stored: `applyFilter` recomputes it from the
 * query every time, so the query is the whole state and the hidden set is a
 * derivation of it. Storing both would be storing the same fact twice.
 *
 * One memory per PLACE, not per tab: settings is unique across tabs (SINGLE_TAB_ROUTES in
 * tabStore), and the rail's side panel shows its own copy of the page. Closing the tab
 * clears the tab's memory, so a freshly opened settings page starts clean; the panel's stays.
 *
 * Persisted to localStorage so a settings tab restored on the next launch reopens
 * at the same query and offset. Settings VALUES live in the settings store; this is
 * only the view state.
 */
import { lsGet, lsSet } from '@/utils/persistence'

interface SettingsViewState { scrollTop: number; searchQuery: string; activeSection: string }

export type SettingsViewPlace = 'tab' | 'panel'
const STORAGE_KEYS: Record<SettingsViewPlace, string> = { tab: 'settings-view-state', panel: 'settings-view-state-panel' }

function load(place: SettingsViewPlace): SettingsViewState {
  return { scrollTop: 0, searchQuery: '', activeSection: '', ...lsGet<Partial<SettingsViewState>>(STORAGE_KEYS[place]) }
}
const states: Record<SettingsViewPlace, SettingsViewState> = { tab: load('tab'), panel: load('panel') }

// Coalesced: scroll fires every frame, and a localStorage write per frame is waste.
const saveTimers: Partial<Record<SettingsViewPlace, ReturnType<typeof setTimeout>>> = {}

/** The state as last left; `activeSection` is the category page shown (Edge-style: one at a time). */
export function getSettingsViewState(place: SettingsViewPlace): Readonly<SettingsViewState> {
  return states[place]
}

export function setSettingsViewState(place: SettingsViewPlace, patch: Partial<SettingsViewState>): void {
  Object.assign(states[place], patch)
  clearTimeout(saveTimers[place])
  saveTimers[place] = setTimeout(() => lsSet<SettingsViewState>(STORAGE_KEYS[place], states[place]), 200)
}

/** Called when a settings tab closes, so the next one opens clean. */
export function clearSettingsViewState(): void {
  setSettingsViewState('tab', { scrollTop: 0, searchQuery: '', activeSection: '' })
}
