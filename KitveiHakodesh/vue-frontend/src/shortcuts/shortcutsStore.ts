/**
 * The user's own key combinations for the shortcuts in `shortcutRegistry.ts`.
 *
 * Only the changes are stored: `shortcuts.bindings` (lsGet/lsSet, like every other setting)
 * holds `{ [id]: Combo[] }` for each changeable shortcut whose keys differ from its defaults
 * (an empty array = the user removed it). Everything else follows the registry, so a default
 * changed in a later version reaches everyone who never touched that row. Word's pane and the
 * standalone app each have their own WebView2 profile, so each keeps its own shortcuts.
 * "Reset settings" clears this key with the other preferences.
 *
 * Fixed rows and changeable rows are ONE index here: matching and conflict checks read the
 * same table, so a fixed row and a user row can never both own a key.
 */
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'
import { t } from '@/i18n'
import { comboFromEvent, comboText, isFunctionKey, isWellFormedCombo, makeCombo, parseCombo, type Combo } from './shortcutCombo'
import { activeShortcuts, isActiveShortcut, SHORTCUTS_BY_ID, scopesOverlap, type ShortcutDef, type ShortcutScope } from './shortcutRegistry'

const STORAGE_KEY = 'shortcuts.bindings'

type Overrides = Record<string, Combo[]>

function sameCombos(a: readonly Combo[], b: readonly Combo[]): boolean {
  return a.length === b.length && a.every((c, i) => c === b[i])
}

/** Drops unknown ids, fixed rows, malformed combinations and entries equal to the default. */
function sanitize(raw: unknown): Overrides {
  const out: Overrides = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [id, combos] of Object.entries(raw as Record<string, unknown>)) {
    const def = SHORTCUTS_BY_ID.get(id)
    if (!def || def.fixed || !Array.isArray(combos)) continue
    const clean = [...new Set(combos.filter(isWellFormedCombo))]
    if (!sameCombos(clean, def.defaults)) out[id] = clean
  }
  return out
}

/** Every Ctrl combination some row has by default. While no row holds one any more (the user
 *  moved it), the app still swallows it: unbound, Ctrl+G/E/H/L/J/N... would reach the browser. */
const defaultCtrlCombos = computed<ReadonlySet<Combo>>(() => new Set(
  activeShortcuts().flatMap((d) => d.defaults).filter((c) => parseCombo(c).ctrl),
))

export interface ShortcutConflict { def: ShortcutDef; combo: Combo }

export const useShortcutsStore = defineStore('shortcuts', () => {
  const overrides = ref<Overrides>(sanitize(lsGet(STORAGE_KEY)))

  /** The stored changes: the Word pane and the desktop app share them, so every change here starts from these. */
  function readStored(): void {
    const stored = sanitize(lsGet(STORAGE_KEY))
    if (JSON.stringify(stored) !== JSON.stringify(overrides.value)) overrides.value = stored
  }
  function save(next: Overrides): void {
    overrides.value = next
    lsSet(STORAGE_KEY, next)
    announceSharedChange(STORAGE_KEY)
  }
  onSharedChange(STORAGE_KEY, readStored, (key) => key === STORAGE_KEY)

  /** Settings is recording a new combination: every shortcut handler stands aside. */
  const capturing = ref(false)

  function combosFor(id: string): readonly Combo[] {
    const own = overrides.value[id]
    if (own) return own
    const def = SHORTCUTS_BY_ID.get(id)
    if (!def || !isActiveShortcut(def)) return []
    // A default added in a later version never takes a key the user gave to another row before it.
    return def.fixed ? def.defaults : def.defaults.filter((combo) => !isTakenByUser(def, combo))
  }

  /** The user gave `combo` to another row active together with `def` (not one meant to share it, see conflictsFor). */
  function isTakenByUser(def: ShortcutDef, combo: Combo): boolean {
    return Object.entries(overrides.value).some(([id, combos]) => {
      const other = SHORTCUTS_BY_ID.get(id)!
      return id !== def.id && isActiveShortcut(other) && combos.includes(combo) && !other.defaults.includes(combo) && scopesOverlap(def.scope, other.scope)
    })
  }

  /** combination → ids (several when they live in views never active together). */
  const index = computed(() => {
    const map = new Map<Combo, string[]>()
    for (const def of activeShortcuts()) {
      for (const combo of combosFor(def.id)) {
        const ids = map.get(combo)
        if (ids) ids.push(def.id)
        else map.set(combo, [def.id])
      }
    }
    return map
  })

  const NONE: readonly string[] = []

  /**
   * The shortcut ids this keydown is (fixed and changeable). A bare F-key binding also takes
   * the key with Shift/Alt held (F1, F8, F9, F11 always did), unless that exact combination is
   * bound to something else. Alt+F4 is the exception: Windows closes the window with it.
   */
  function idsFor(e: KeyboardEvent): readonly string[] {
    const combo = comboFromEvent(e)
    if (!combo) return NONE
    const exact = index.value.get(combo)
    if (exact) return exact
    // Alt+F4 stays Windows' "close window", never the bare F4 binding.
    if (isFunctionKey(e.code) && !(e.ctrlKey || e.metaKey) && !(e.altKey && e.code === 'F4')) return index.value.get(makeCombo(e.code)) ?? NONE
    return NONE
  }

  /** True when this keydown is shortcut `id`. */
  function is(id: string, e: KeyboardEvent): boolean {
    return !capturing.value && idsFor(e).includes(id)
  }

  /** The first of `ids` (all changeable, in scopes the caller knows are active) this keydown is. */
  function which<T extends string>(e: KeyboardEvent, ids: readonly T[]): T | null {
    if (capturing.value) return null
    const hit = idsFor(e)
    return ids.find((id) => hit.includes(id)) ?? null
  }

  /** A Ctrl key some row owns by default that no row holds now: swallow it, don't let the browser have it. */
  function isOrphanedDefault(e: KeyboardEvent): boolean {
    const combo = comboFromEvent(e)
    return combo != null && defaultCtrlCombos.value.has(combo) && !index.value.has(combo)
  }

  function isOverridden(id: string): boolean {
    return id in overrides.value
  }

  /** What `combo` would collide with if given to `id`: same combination, scopes active together. */
  function conflictsFor(id: string, combo: Combo, scope?: ShortcutScope): ShortcutConflict[] {
    const own = scope ?? SHORTCUTS_BY_ID.get(id)?.scope
    if (!own) return []
    return (index.value.get(combo) ?? [])
      .filter((other) => other !== id && scopesOverlap(own, SHORTCUTS_BY_ID.get(other)!.scope))
      // both hold it by default: a pair meant to share it (a text-editing key over an app key), never a conflict
      .filter((other) => !(SHORTCUTS_BY_ID.get(id)?.defaults.includes(combo) && SHORTCUTS_BY_ID.get(other)!.defaults.includes(combo)))
      .map((other) => ({ def: SHORTCUTS_BY_ID.get(other)!, combo }))
  }

  function write(id: string, combos: Combo[]): void {
    const def = SHORTCUTS_BY_ID.get(id)
    if (!def || def.fixed) return
    const next = { ...overrides.value }
    if (sameCombos(combos, def.defaults)) delete next[id]
    else next[id] = combos
    save(next)
  }

  /** Give `id` exactly this combination; the changeable rows it collided with lose it (the
   *  caller asked the user first, and refused a fixed collision). */
  function assign(id: string, combo: Combo): void {
    readStored()
    for (const { def } of conflictsFor(id, combo)) {
      if (!def.fixed) write(def.id, combosFor(def.id).filter((c) => c !== combo))
    }
    write(id, [combo])
  }

  function clear(id: string): void {
    readStored()
    write(id, [])
  }

  /**
   * Back to the defaults - except any another row was given since: those stay with that row
   * (taking them back silently would break a change made on purpose). Returns them.
   */
  function reset(id: string): ShortcutConflict[] {
    readStored()
    const def = SHORTCUTS_BY_ID.get(id)
    if (!def || !isOverridden(id)) return []
    const taken: ShortcutConflict[] = []
    const kept = def.defaults.filter((combo) => {
      const hit = conflictsFor(id, combo)
      taken.push(...hit)
      return hit.length === 0
    })
    write(id, kept)
    return taken
  }

  function resetAll(): void {
    save({})
  }

  /** The keys of shortcut `id` as text for tooltips and menus ("Ctrl+Shift+1"), '' when it has none. */
  function textFor(id: string): string {
    const arrows = {
      left: t('settings.shortcutsList.leftArrow'), right: t('settings.shortcutsList.rightArrow'),
      up: t('settings.shortcutsList.upArrow'), down: t('settings.shortcutsList.downArrow'),
    }
    return combosFor(id).map((c) => comboText(c, arrows)).join(' / ')
  }

  const hasOverrides = computed(() => Object.keys(overrides.value).length > 0)

  return { capturing, combosFor, idsFor, is, which, isOrphanedDefault, isOverridden, textFor, conflictsFor, assign, clear, reset, resetAll, hasOverrides }
})
