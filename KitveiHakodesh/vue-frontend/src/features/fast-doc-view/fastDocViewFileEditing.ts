import { inject, provide, type InjectionKey, type Ref } from 'vue'
import type { ConversionActionState } from '@/components/ConversionActionButton.vue'
import { getFileLastEditing, setFileLastEditing } from '@/stores/bookLastRead'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'

/**
 * The edit toggle of a file on the disk: the route page gives it; the reading toolbar starts it, the ribbon stops it. A .docx
 * goes between reading and editing; any other file is never edited: `start` offers to convert it to a .docx.
 */
export interface FastDocViewFileEditing {
  /** 'busy' while the file is being converted: the toolbar's button then cancels. */
  state: Readonly<Ref<ConversionActionState>>
  start(): void
  stop(): void
  cancel(): void
}
const FILE_EDITING: InjectionKey<FastDocViewFileEditing> = Symbol('fastDocViewFileEditing')
export const provideFileEditing = (fileEditing: FastDocViewFileEditing) => provide(FILE_EDITING, fileEditing)
/** Null in a notebook, and in a release build (the editor is in the dev build only). */
export const useFileEditing = (): FastDocViewFileEditing | null => inject(FILE_EDITING, null)

/**
 * Whether the tab edits `filePath`: kept on the tab (tab switches, session restore), and by "remember last position" (its
 * setting) also for the next time the file is opened.
 */
export function isEditingFile(tabId: string, filePath: string): boolean {
  return useTabStore().tabs.find((tab) => tab.id === tabId)?.editingFile === filePath
}
/** The tab knows how it shows the file (a tab reading it stays so when another tab edits it). */
export function isFileModeKnown(tabId: string, filePath: string): boolean {
  return isEditingFile(tabId, filePath) || useTabStore().tabs.find((tab) => tab.id === tabId)?.readingFile === filePath
}
export function keepFileMode(tabId: string, filePath: string, editing: boolean): void {
  useTabStore().updateTabWithoutHistory(tabId, editing ? { editingFile: filePath, readingFile: undefined } : { editingFile: undefined, readingFile: filePath })
}
export function setEditingFile(tabId: string, filePath: string, on: boolean): void {
  keepFileMode(tabId, filePath, on)
  rememberEditing(filePath, on)
}
export function rememberEditing(filePath: string, on: boolean): void {
  if (!useSettingsStore().resumeLastRead) return
  setFileLastEditing(filePath, on).catch((error) => console.error('[FastDocView] remembering the editing mode failed', error))
}
/** The file as it was last left, when the setting remembers it. */
export async function wasLastEdited(filePath: string): Promise<boolean> {
  return useSettingsStore().resumeLastRead && await getFileLastEditing(filePath)
}
