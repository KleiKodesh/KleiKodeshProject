import { watch } from 'vue'
import { explorerKey } from './explorerKeys'
import { parentOf } from './explorerPaths'
import type { FileCommands } from './useFileCommands'
import type { FileOpening } from './useFileOpening'
import type { PickerItems } from './usePickerItems'

/** What the keys need of the list as it is drawn (FilePickerItems.vue). */
export interface DrawnList {
  columns: number
  /** It runs down in columns. */
  sideways: boolean
  step: (from: number, by: number) => number
  page: () => number
  reveal: (index: number) => void
}

/** The browser's own (a new window, print, a new tab, the page's source, tabs by number): nothing to do in the dialog's window, as in Windows' dialog. */
const isBrowserKey = (event: KeyboardEvent) => event.ctrlKey && !event.altKey && /^(Key[NPTU]|Digit[1-9]|Tab)$/.test(event.code)

/** The keys: in the list, in the search field, and the explorer's own (explorerKeys.ts). */
export function usePickerKeys(o: {
  items: PickerItems
  commands: FileCommands
  opening: FileOpening
  inPanel: boolean
  list: () => DrawnList | null
  isRtl: () => boolean
  toSearch: () => void
  editAddress: () => void
  /** Escape in the dialog; none on a page. */
  close?: () => void
}) {
  const { folder: { canBack, canForward, canUp, back, forward, up }, shown, selection, renaming, query, searching, search, found, itemAt, itemCount, activeIndex, choose, chosen, inFolder } = o.items
  const { canChange, verb, paste, undo, askDelete, properties, reload, deleting } = o.commands
  const { openItem, openChosen, problem } = o.opening

  // ── The search field ──
  /** Enter pressed before the answer: the first of what is found then opens, not of what was there before. */
  let enterWaits: { newTab: boolean } | null = null
  watch(search.searching, (busy) => {
    if (busy || !enterWaits) return
    const item = itemAt(0), { newTab } = enterWaits
    enterWaits = null
    if (item) openItem(item, newTab)
  })
  /** The arrows go through what was found, Enter opens the chosen one, or the first. */
  function onSearchKeydown(event: KeyboardEvent) {
    enterWaits = null
    if (explorerKey(event)) return
    if (event.code === 'Escape' && query.value) { event.preventDefault(); event.stopPropagation(); query.value = ''; return }
    if (!searching.value) {
      const isText = event.key.length === 1 && !event.ctrlKey && !event.metaKey
      // While the field itself shows, the editing keys are its own; under the path they are the list's.
      const isFieldShown = !(event.target as Element).closest('.is-hidden')
      if (!o.inPanel || isText || event.altKey || (isFieldShown && event.ctrlKey) || (event.code === 'Backspace' && event.repeat) || !listKey(event)) return
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (event.code === 'Enter' || event.code === 'NumpadEnter') {
      if (search.searching.value) enterWaits = { newTab: event.ctrlKey }
      else { const item = found.index >= 0 ? found.chosen : itemAt(0); if (item) openItem(item, event.ctrlKey) }
    }
    else if (event.code === 'F2') { if (!listKey(event)) return }
    else if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(event.code) || !listKey(event)) return
    event.preventDefault()
    event.stopPropagation()
  }

  // ── The whole dialog ──
  function onKeydown(event: KeyboardEvent) {
    // A message over the dialog has the keys.
    if (event.defaultPrevented || problem.value || deleting.value) return
    if (event.code === 'Escape' && o.close) { event.preventDefault(); event.stopPropagation(); o.close(); return }
    if (o.close && isBrowserKey(event)) { event.preventDefault(); return }
    const target = event.target as Element
    const inField = !!target.closest('input')
    if (explorerKey(event) ? !wayKey(event) : event.altKey || inField || target.closest('.preview, .folder-tree') || (target.closest('button') && ['Enter', 'Space'].includes(event.code)) || !listKey(event)) return
    event.preventDefault()
    event.stopPropagation()
  }
  function wayKey(event: KeyboardEvent): boolean {
    const key = explorerKey(event)
    if (key === 'refresh') reload()
    else if (key === 'search' || (key === 'address' && o.inPanel)) o.toSearch()
    else if (key === 'address') o.editAddress()
    else if (key === 'up') { if (canUp.value) void up() }
    else if (key === 'back') { if (canBack.value) void back() }
    else if (key === 'forward') { if (canForward.value) void forward() }
    else if (key === 'properties') properties()
    else return false
    return true
  }

  // ── The list ──
  function listKey(event: KeyboardEvent): boolean {
    const { code } = event
    if (event.ctrlKey && (code === 'KeyZ' || (code === 'KeyY' && !event.shiftKey))) { void undo(code === 'KeyY' || event.shiftKey); return true }
    const item = chosen.value
    if (event.ctrlKey) {
      if (event.shiftKey || (!inFolder.value && !searching.value)) return false
      if (code === 'KeyV') { if (inFolder.value) void paste() }
      else if ((code === 'KeyC' || (code === 'KeyX' && item && canChange(item))) && item) void verb(code === 'KeyC' ? 'copy' : 'cut', parentOf(item.path), [item.path])
      else return false
      return true
    }
    // Rows run right to left in Hebrew: the left arrow goes on; in English the right one.
    const list = o.list(), perLine = list?.columns ?? 1, from = activeIndex.value, page = list?.page() ?? 10
    // The list view runs down in columns: down is the next item, sideways the next column.
    const line = (by: number) => list?.step(from, by) ?? from, next = (by: number) => from + by
    const [upDown, across] = list?.sideways ? [next, line] : [line, next]
    const steps: Record<string, number> = { ArrowDown: from < 0 ? 0 : upDown(1), ArrowUp: from < 0 ? 0 : upDown(-1), Home: 0, End: itemCount.value - 1, PageDown: from + page, PageUp: from - page }
    if (perLine > 1 || list?.sideways) { const on = o.isRtl() ? 1 : -1; steps.ArrowLeft = from < 0 ? 0 : across(on); steps.ArrowRight = from < 0 ? 0 : across(-on) }
    if (steps[code] !== undefined) moveTo(steps[code]!)
    else if (code === 'Enter' || code === 'NumpadEnter') void openChosen()
    else if (code === 'F2') { if (item && canChange(item)) renaming.value = item.path }
    else if (code === 'Delete') { if (item && !event.repeat && canChange(item)) void askDelete(item, event.shiftKey) }
    else if (code === 'Backspace') { if (canBack.value) void back() }
    else if (event.key.length === 1 && !searching.value) jumpTo(event.key)
    else return false
    return true
  }
  function moveTo(index: number) {
    if (!itemCount.value) return
    const to = Math.min(itemCount.value - 1, Math.max(0, index))
    choose(to)
    o.list()?.reveal(to)
  }
  /** Letters typed one after another go to the name that begins so, as in Windows' lists; the same letter again goes to the next one. */
  let letters = '', lettersAt = 0
  function jumpTo(key: string) {
    const now = Date.now()
    letters = (now - lettersAt < 1000 ? letters : '') + key.toLowerCase()
    lettersAt = now
    const same = [...letters].every((letter) => letter === letters[0])
    const start = same ? letters[0]! : letters, count = shown.value.length
    const from = Math.max(0, selection.active.value + (same ? 1 : 0))
    for (let i = 0; i < count; i++) if (shown.value[(from + i) % count]!.name.toLowerCase().startsWith(start)) return moveTo((from + i) % count)
  }

  return { onKeydown, onSearchKeydown }
}
