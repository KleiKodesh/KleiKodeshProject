import { shallowRef } from 'vue'
import type { PaneNavigation } from '@/composables/usePaneNavigation'

export interface OpenFileRequest {
  /** Where the chosen file opens. */
  pane: PaneNavigation
  newTab: boolean
  /** The folder to start in; '' = the last one. */
  folder: string
  /** The window that asked: the dialog is drawn in it. */
  hostWindow: Window
}

/** The open-file dialog asked for: one at a time, as Windows' own. AppShell draws it (FileExplorerDialog.vue). */
export const openFileRequest = shallowRef<OpenFileRequest | null>(null)

/** The open-file page asked for, perhaps while it is on screen already: its search field takes the focus. `tabId` undefined = the side panel's. */
export const openFilePageAsked = shallowRef<{ hostWindow: Window; tabId?: number | string } | null>(null)
