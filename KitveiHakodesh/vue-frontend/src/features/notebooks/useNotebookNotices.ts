import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { editRefusalReason } from '@/features/fast-doc-view/useFastDocViewEditor'
import { t } from '@/i18n'
import { FAST_DOC_VIEW_EDIT_REFUSED } from '@/webview-host/notebooksApi'
import { typedServiceError } from '@/webview-host/serviceClient'
import type { useNotebookDocument } from './useNotebookDocument'

/** A refused edit or save whose reason has a text is told by it, anything else by the error's own words. */
const messageOf = (error: unknown) => {
  const typed = typedServiceError(error)
  const reason = typed?.code === FAST_DOC_VIEW_EDIT_REFUSED ? editRefusalReason(typed.data.reason) : 'Other'
  if (reason !== 'Other') return t(`fastDocView.formatBar.refusedReason.${reason}`)
  return error instanceof Error ? error.message : String(error)
}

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
      if ('path' in kept) hostWindow.alert(t(kept.textOnly ? 'notebooks.cannotOverwriteTextOnly' : 'notebooks.cannotOverwrite', { path: kept.path }))
      else hostWindow.alert(t('notebooks.keepAsCopyFailed', { message: messageOf(kept.error) }))
    },
  )
  notebook.onNotice((notice, path) => {
    if (notice === 'droppedEdits') showToast(t('notebooks.droppedEdits'), { variant: 'error', duration: 8000 })
    else if (notice === 'undoDropped') showToast(t('notebooks.undoDropped'), { variant: 'error', duration: 8000 })
    else if (notice === 'recovered') onRecovered()
    else if (notice === 'rescuedEdits') onRescued(path!)
    else if (notice === 'fileBusyNotSaved') showToast(t('fastDocView.saveFile.busy'), { variant: 'error', duration: 8000 })
    else showToast(t('notebooks.fileBusy'), { duration: 6000 })
  })
  return { reportSaveFailed, messageOf }
}
