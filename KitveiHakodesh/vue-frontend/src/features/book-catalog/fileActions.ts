import { markRaw, type Component } from 'vue'
import { IconCopy20Regular, IconFolderOpen20Regular, IconWindowArrowUp20Regular } from '@iconify-prerendered/vue-fluent'
import { t } from '@/i18n'
import { showToast } from '@/composables/useToast'
import { copyTextToClipboard } from '@/utils/clipboard'
import { openFileInDefaultApp, revealFileInFolder } from '@/webview-host/bridge'

export interface FileAction {
  key: string
  title: string
  icon: Component
  run: () => void
}

/** What a computer file's row, card or tile offers without opening it - the same three as file search. */
export function fileActions(path: string): FileAction[] {
  return [
    { key: 'copy', title: t('localFileSearch.copyPath'), icon: markRaw(IconCopy20Regular), run: () => void copyPath(path) },
    { key: 'reveal', title: t('localFileSearch.openFileLocation'), icon: markRaw(IconFolderOpen20Regular), run: () => void revealFileInFolder(path) },
    { key: 'open', title: t('localFileSearch.openInDefaultApp'), icon: markRaw(IconWindowArrowUp20Regular), run: () => void openInDefaultApp(path) },
  ]
}

async function copyPath(path: string) {
  if (await copyTextToClipboard(path)) showToast(t('localFileSearch.pathCopied'))
  else showToast(t('localFileSearch.copyPathFailed'), { variant: 'error' })
}

async function openInDefaultApp(path: string) {
  if (!(await openFileInDefaultApp(path))) showToast(t('fastDocView.openInDefaultAppFailed'), { variant: 'error', duration: 6000 })
}
