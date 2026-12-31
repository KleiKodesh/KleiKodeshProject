/**
 * The file explorer's keys that the app has a use for too: while the focus is in the explorer they are its own (the title bar's
 * handler lets them by). Chromium's (accelerator_table.cc): Ctrl+F / F3 find, Ctrl+E search, Ctrl+L / Alt+D the address, Alt+arrows back and forward; Explorer's:
 * Alt+Up, Alt+Enter. By their place, so a Hebrew keyboard works too. Explorer's F4 and Ctrl+Shift+N are not here: the app and the browsers use them for other things.
 */
export function explorerKey(event: KeyboardEvent): 'search' | 'address' | 'back' | 'forward' | 'up' | 'properties' | 'refresh' | null {
  const root = (event.target as Element | null)?.closest?.('[data-explorer-keys]')
  if (!root || event.shiftKey || event.metaKey || (event.ctrlKey && event.altKey)) return null
  const { code } = event
  if (event.ctrlKey) return code === 'KeyF' || code === 'KeyE' ? 'search' : code === 'KeyL' ? 'address' : null
  if (!event.altKey) return code === 'F3' ? 'search' : code === 'F5' ? 'refresh' : null
  if (code === 'KeyD') return 'address'
  if (code === 'ArrowUp') return 'up'
  if (code === 'Enter' || code === 'NumpadEnter') return 'properties'
  // Back is the right arrow, as everywhere in the app. A page with no way of its own left leaves the key to the tab's.
  const way = code === 'ArrowRight' ? 'back' : code === 'ArrowLeft' ? 'forward' : null
  return way && root.getAttribute('data-explorer-keys')!.includes(way) ? way : null
}
