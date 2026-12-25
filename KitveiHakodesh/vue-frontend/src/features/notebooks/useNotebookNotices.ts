import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { revealFileInFolder } from '@/webview-host/bridge'
import type { useNotebookDocument } from './useNotebookDocument'

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** The service says so in the kept version's name (DocxSetAside.NewKeptPathFor). */
const isTextOnly = (keptPath: string) => /\(text only\) \(kept [^/\\]*$/.test(keptPath)

/**
 * What a notebook view tells its user, in the window it is drawn in: a failed save, edits the journal could not bring
 * back, Word holding or changing the file (keep this version or take the file's; a version that cannot go over the file
 * is saved beside it, and its path told). Returns the save-failure report, for the view's own saves.
 */
export function useNotebookNotices(notebook: ReturnType<typeof useNotebookDocument>, isUserFile: () => boolean = () => false, onRecovered: () => void = () => {}, onRescued: (path: string) => void = () => {}) {
  const hostWindow = useHostWindow()
  const reportSaveFailed = (error: unknown) => {
    console.error('[notebooks] save failed', error)
    showToast(t(isUserFile() ? 'fastDocView.saveFile.failed' : 'notebooks.saveFailed', { message: messageOf(error) }), { variant: 'error', duration: 6000 })
  }
  notebook.onSaveFailed(reportSaveFailed)
  notebook.onChangedOutside(
    () => hostWindow.confirm(t('notebooks.changedOutsideKeepMine')),
    (kept) => {
      hostWindow.alert(t(kept.nothingToKeep ? 'notebooks.cannotOverwriteNothingToKeep' : kept.editedTextOnly ? 'notebooks.cannotOverwriteEditedTextOnly' : kept.textOnly ? 'notebooks.cannotOverwriteTextOnly' : 'notebooks.cannotOverwrite', { path: kept.path }))
    },
  )
  // `stays`: what the user cannot learn again, or that a "saved" or a failed opening right after it would cover
  notebook.onNotice((notice, path, count, onEnd) => {
    if (notice === 'droppedEdits') showToast(t('notebooks.droppedEdits'), { variant: 'error', duration: 8000, stays: true, onEnd })
    else if (notice === 'keptVersion') showToast(t('notebooks.keptVersion', { count: count! }) + (isTextOnly(path!) ? ' ' + t('notebooks.keptVersionTextOnly') : ''), { duration: 10000, stays: true, onEnd, onClick: () => { void revealFileInFolder(path!) } })
    else if (notice === 'undoDropped') showToast(t('notebooks.undoDropped'), { variant: 'error', duration: 8000, stays: true })
    else if (notice === 'undoDroppedReopened') showToast(t('notebooks.undoDroppedReopened'), { duration: 8000, stays: true })
    else if (notice === 'recovered') onRecovered()
    else if (notice === 'rescuedEdits') onRescued(path!)
    else if (notice === 'fileBusyNotSaved') showToast(t('fastDocView.saveFile.busy'), { variant: 'error', duration: 8000 })
    else showToast(t('notebooks.fileBusy'), { duration: 6000 })
  })
  return { reportSaveFailed, messageOf }
}
