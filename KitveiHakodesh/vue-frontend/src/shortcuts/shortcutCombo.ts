/**
 * A key combination as one string: `Ctrl+Alt+Shift+<KeyboardEvent.code>`, modifiers always in
 * that order, e.g. `Ctrl+KeyJ`, `Ctrl+Shift+KeyD`, `F8`, `Alt+ArrowRight`.
 *
 * Built on `e.code` (the physical key), never `e.key`: `e.key` is the character the key types,
 * which changes with the keyboard language (with Hebrew active, Ctrl+J arrives as key "ח").
 *
 * No Vue, no store.
 */

import { hasNativeChromeTabs } from '@/webview-host/bridge'

export type Combo = string

const MODIFIER_CODES = new Set([
  'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'CapsLock', 'NumLock', 'ScrollLock',
])

type KeyLike = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>

/** The combination a keydown makes, or null for a lone modifier press (or an unknown key). */
export function comboFromEvent(e: KeyLike): Combo | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null
  return makeCombo(e.code, { ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, shift: e.shiftKey })
}

export function makeCombo(code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean } = {}): Combo {
  return `${mods.ctrl ? 'Ctrl+' : ''}${mods.alt ? 'Alt+' : ''}${mods.shift ? 'Shift+' : ''}${code}`
}

export interface ParsedCombo { ctrl: boolean; alt: boolean; shift: boolean; code: string }

export function parseCombo(combo: Combo): ParsedCombo {
  const parts = combo.split('+')
  // The code is always the last part; '+' never occurs inside a code ('Equal', 'NumpadAdd').
  return { ctrl: parts.includes('Ctrl'), alt: parts.includes('Alt'), shift: parts.includes('Shift'), code: parts[parts.length - 1]! }
}

/** True for a string this module could have produced (drops junk read back from storage). */
export function isWellFormedCombo(value: unknown): value is Combo {
  if (typeof value !== 'string' || value.length === 0) return false
  const p = parseCombo(value)
  return makeCombo(p.code, p) === value && /^[A-Za-z0-9]+$/.test(p.code) && !MODIFIER_CODES.has(p.code)
}

export const isFunctionKey = (code: string) => /^F([1-9]|1[0-2])$/.test(code)

/**
 * Why a combination may not be chosen, or null when it may.
 *
 * - `browser`: keys the browser / WebView2 / Word takes before the page, or acts on even when the
 *   page cancels them: Ctrl+R/F5 reload, F12 DevTools, F7 caret
 *   browsing, F10 the menu; Word's pane never receives Ctrl+Shift+J/K/Q/0 (measured 2026-11-16).
 * - `editing`: copy, paste, cut, select all, undo/redo, print and find belong to every text field
 *   and document; Ctrl+U is view-source if the app ever let it through.
 * - `system`: Windows acts on these before any program sees them.
 * - `altGr`: Ctrl+Alt is AltGr on a Hebrew keyboard - it types characters (shekel sign, maqaf).
 * - `unsupported`: the key would be lost inside a Torah website's frame, where only this set
 *   reaches the app (siteFrameShortcutKeys.ts / AppViewerSiteShortcuts.cs). Keeping every choice
 *   inside that set is what makes a re-bound shortcut work there too, with no per-user rule in C#.
 *   Also: without Ctrl a key types, scrolls or moves focus, so only F-keys, Alt+Left/Right/Home/W/X and Alt+1..9
 *   are allowed bare of Ctrl.
 */
export type ComboProblem = 'browser' | 'editing' | 'system' | 'altGr' | 'unsupported'

const BROWSER = new Set([
  'Ctrl+Shift+KeyQ', 'Ctrl+Shift+KeyJ', 'Ctrl+Shift+KeyK', 'Ctrl+Shift+KeyI', 'Ctrl+Shift+Digit0',
  'Ctrl+KeyR', 'Ctrl+Shift+KeyR', 'F5', 'Ctrl+F5', 'Shift+F5', 'F12', 'F7', 'F10', 'Shift+F10',
])
/** Word's own (words-only underline, close the document); what its pane gets of them is not tested. */
const WORD = new Set(['Ctrl+Shift+KeyW', 'Ctrl+F4'])
const EDITING = new Set([
  'Ctrl+KeyA', 'Ctrl+KeyC', 'Ctrl+KeyV', 'Ctrl+KeyX', 'Ctrl+KeyZ', 'Ctrl+KeyY', 'Ctrl+Shift+KeyZ',
  'Ctrl+KeyP', 'Ctrl+KeyF', 'Ctrl+KeyU', 'Ctrl+Shift+KeyV', 'Ctrl+Shift+KeyC',
])
const SYSTEM = new Set(['Alt+F4', 'Ctrl+Escape', 'Ctrl+Shift+Escape'])

/** Mirrors siteFrameShortcutKeys.ts `isAppShortcutKey` (and the C# copy) exactly. */
function reachesAppFromSiteFrame(p: ParsedCombo): boolean {
  if (isFunctionKey(p.code)) return true
  if (p.ctrl && p.alt) return false
  if (p.alt) return ['ArrowLeft', 'ArrowRight', 'Home', 'KeyW', 'KeyX'].includes(p.code) || /^Digit[1-9]$/.test(p.code)
  if (!p.ctrl) return false
  if (p.code === 'KeyF') return p.shift
  return /^(Key[A-Z]|Digit\d)$/.test(p.code) || ['Tab', 'PageUp', 'PageDown', 'Equal', 'Minus', 'Backslash'].includes(p.code)
}

export function comboProblem(combo: Combo): ComboProblem | null {
  const p = parseCombo(combo)
  if (SYSTEM.has(combo)) return 'system'
  if (BROWSER.has(combo) || (!hasNativeChromeTabs && WORD.has(combo))) return 'browser'
  if (EDITING.has(combo)) return 'editing'
  if (p.ctrl && p.alt) return 'altGr'
  // Ctrl+Tab is the tab switcher (fixed); zoom keys are fixed rows - their conflicts say so.
  if (!reachesAppFromSiteFrame(p)) return 'unsupported'
  return null
}

export interface ArrowNames { left: string; right: string; up: string; down: string }

/** Visible label of a key code. */
export function keyLabel(code: string, arrows: ArrowNames): string {
  if (code.startsWith('Key')) return code.slice(3)
  if (code.startsWith('Digit')) return code.slice(5)
  if (code.startsWith('Numpad')) return 'Num ' + code.slice(6)
  switch (code) {
    case 'ArrowLeft': return arrows.left
    case 'ArrowRight': return arrows.right
    case 'ArrowUp': return arrows.up
    case 'ArrowDown': return arrows.down
    case 'Escape': return 'Esc'
    case 'Backslash': return '\\'
    case 'Minus': return '-'
    case 'Equal': return '+'
    case 'PageUp': return 'PgUp'
    case 'PageDown': return 'PgDn'
    case 'ShiftRight': return 'Right Shift'
    case 'ShiftLeft': return 'Left Shift'
    default: return code
  }
}

/** The keys of a combination in reading order, one <kbd> each. */
export function comboKeys(combo: Combo, arrows: ArrowNames): string[] {
  const p = parseCombo(combo)
  const keys: string[] = []
  if (p.ctrl) keys.push('Ctrl')
  if (p.alt) keys.push('Alt')
  if (p.shift) keys.push('Shift')
  keys.push(keyLabel(p.code, arrows))
  return keys
}

export function comboText(combo: Combo, arrows: ArrowNames): string {
  return comboKeys(combo, arrows).join('+')
}
