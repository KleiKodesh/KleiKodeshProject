import { nextTick, shallowRef } from 'vue'
import type { HostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PaneNavigation } from '@/composables/usePaneNavigation'

export interface OpenFileRequest {
  /** Where the chosen file opens. */
  pane: PaneNavigation
  newTab: boolean
  /** The folder to start in; '' = the last one. */
  folder: string
  /** The window that asked: its AppShell opens the dialog's own window. */
  hostWindow: HostWindow
}

/** The open-file dialog asked for: one at a time, as Windows' own. AppShell draws it (FilePickerWindow.vue). Set by `askOpenFile`. */
export const openFileRequest = shallowRef<OpenFileRequest | null>(null)

/** Opens the dialog, or brings the open one to the front. Open for another window, it closes there first: its own window's name is free again only then. */
export async function askOpenFile(request: OpenFileRequest): Promise<void> {
  if (openFileRequest.value && openFileRequest.value.hostWindow !== request.hostWindow) {
    openFileRequest.value = null
    await nextTick()
  }
  openFileRequest.value = request
}

/** The open-file page asked for, perhaps while it is on screen already: its search field takes the focus. `tabId` undefined = the side panel's. */
export const openFilePageAsked = shallowRef<{ hostWindow: Window; tabId?: number | string } | null>(null)
