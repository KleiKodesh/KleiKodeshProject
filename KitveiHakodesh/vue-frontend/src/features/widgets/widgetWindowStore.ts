import { defineStore } from 'pinia'
import { ref } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'

/**
 * Widgets & tools: small tools (dictionary, calendar, halachic units, and the home date
 * bar's world clock, zmanim and daily learning) that open in a window of their own
 * (DetachedWindow, the same way a commentary panel does) instead of taking over a tab.
 * One window per widget; opening an open one brings it to the front. Where each window
 * sits and how big it is the host remembers, by the window's name.
 */
export type BuiltinWidgetId = 'dict' | 'calendar' | 'ruler' | 'worldClock' | 'zmanim' | 'learning' | 'keepScreenOn' | 'biographies' | 'annotations' | 'about'
/** A widget the user added: a local HTML page or an Otzaria add-in. */
export type CustomWidgetId = `custom:${string}`
export type WidgetId = BuiltinWidgetId | CustomWidgetId

export interface CustomWidget {
  id: CustomWidgetId
  name: string
  filePath: string
}

const CUSTOM_WIDGETS_KEY = 'widgets.custom'

export interface WidgetWindowState {
  id: WidgetId
  /** Bumped to bring an already open window to the front. */
  focusRequest: number
  /**
   * Opened by the installer's calendar shortcut (--calendar): the calendar then opens like a
   * program of its own - larger, month view, side panel shown - in a window remembered apart
   * from the one the app's menu opens.
   */
  fromShortcut?: boolean
}

/**
 * A widget window's first size (suits the small tools); also the size
 * of a panel moved to its own window (DetachedWindow). After that the host keeps the
 * size the user gives it.
 */
export const WIDGET_WINDOW_SIZE = { width: 440, height: 560 }
/**
 * The extended calendar: the picked day's zmanim and daily learning beside the month (the
 * calendar widget, also what the installer's calendar shortcut opens: --calendar). Its window
 * opens large enough for all three and never reopens too narrow for them.
 */
export const CALENDAR_EXTENDED = true
const CALENDAR_EXTENDED_SIZE = { width: 1040, height: 760 }
/** A user-added widget is a whole web page (an Otzaria add-in): it starts larger, at the installer window's size. */
const CUSTOM_SIZE = { width: 640, height: 460 }

export const useWidgetWindowStore = defineStore('widgetWindows', () => {
  const windows = ref<WidgetWindowState[]>([])

  function open(id: WidgetId, fromShortcut = false): void {
    if (windows.value.some((w) => w.id === id)) { focus(id); return }
    windows.value.push({ id, focusRequest: 0, fromShortcut })
  }

  function toggle(id: WidgetId): void {
    if (windows.value.some((w) => w.id === id)) close(id)
    else open(id)
  }

  function focus(id: WidgetId): void {
    const w = windows.value.find((win) => win.id === id)
    if (w) w.focusRequest++
  }

  function close(id: WidgetId): void {
    windows.value = windows.value.filter((win) => win.id !== id)
  }

  function isOpen(id: WidgetId): boolean {
    return windows.value.some((w) => w.id === id)
  }

  // ── User-added widgets ──────────────────────────────────────────────────────
  const customWidgets = ref<CustomWidget[]>(lsGet<CustomWidget[]>(CUSTOM_WIDGETS_KEY) ?? [])

  /** The stored list: the Word pane and the desktop app share it, so every change starts from it. A removed widget's window closes. */
  function readStored(): void {
    const stored = lsGet<CustomWidget[]>(CUSTOM_WIDGETS_KEY) ?? []
    if (JSON.stringify(stored) === JSON.stringify(customWidgets.value)) return
    for (const gone of customWidgets.value) if (!stored.some((w) => w.id === gone.id)) close(gone.id)
    customWidgets.value = stored
  }
  function save(next: CustomWidget[]): void {
    customWidgets.value = next
    lsSet(CUSTOM_WIDGETS_KEY, next)
    announceSharedChange(CUSTOM_WIDGETS_KEY)
  }
  onSharedChange(CUSTOM_WIDGETS_KEY, readStored, (key) => key === CUSTOM_WIDGETS_KEY)

  function addCustom(filePath: string): CustomWidget {
    readStored()
    const existing = customWidgets.value.find((w) => w.filePath === filePath)
    if (existing) return existing
    const widget: CustomWidget = { id: `custom:${Date.now().toString(36)}`, name: widgetNameFromPath(filePath), filePath }
    save([...customWidgets.value, widget])
    return widget
  }

  function removeCustom(id: CustomWidgetId): void {
    close(id)
    readStored()
    save(customWidgets.value.filter((w) => w.id !== id))
  }

  return { windows, open, toggle, focus, close, isOpen, customWidgets, addCustom, removeCustom }
})

/** The size a widget's window first opens at; after that the host keeps the user's. */
export function widgetWindowSize(id: WidgetId, fromShortcut = false): { width: number; height: number; minWidth?: number } {
  // The calendar from the shortcut fits the month and its side panel; from the app's menu it
  // opens like the other widgets (side panel hidden).
  if (id === 'calendar' && CALENDAR_EXTENDED && fromShortcut) return CALENDAR_EXTENDED_SIZE
  return id.startsWith('custom:') ? CUSTOM_SIZE : WIDGET_WINDOW_SIZE
}

/**
 * index.html says nothing (every add-in's entry point is called that), so the folder
 * names the widget; any other page is named by its file.
 */
function widgetNameFromPath(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean)
  const file = parts[parts.length - 1] ?? filePath
  const base = file.replace(/\.html?$/i, '')
  return /^index$/i.test(base) && parts.length > 1 ? parts[parts.length - 2]! : base
}
