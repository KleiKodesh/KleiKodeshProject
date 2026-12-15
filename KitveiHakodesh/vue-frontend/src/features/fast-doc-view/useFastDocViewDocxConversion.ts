import { ref } from 'vue'
import type { ConversionActionState } from '@/components/ConversionActionButton.vue'
import { dismissToast, showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { useTabStore } from '@/stores/tabStore'
import { cancelLocalFileConversion, convertFileToDocx, pickDocxSavePath } from '@/webview-host/bridge'
import { rememberEditing } from './fastDocViewFileEditing'
import { followWordConversion } from './wordConversionStages'

const STAGES = ['startingWord', 'startingWord', 'openingDocument', 'preparingDocument', 'writingDocx'] as const

/**
 * A file that is no .docx converted to one by Word, where the user picks, with the progress toast of "Open as PDF"; then the
 * .docx opens in the same tab for editing (Back returns to the file, which is never changed). It goes on when the reader moves
 * to another tab meanwhile.
 */
export function useFastDocViewDocxConversion(tabId: string, filePath: string) {
  const tabStore = useTabStore()
  const state = ref<ConversionActionState>('idle')
  /** Bumped by a cancel: the conversion that was running no longer opens or reports anything. */
  let generation = 0
  let toastId = 0
  const isTabStillHere = () =>
    tabStore.tabs.some((tab) => tab.id === tabId && tab.route === '/fast-doc-view' && tab.localFilePath === filePath)
  const stageText = (stage: number) => t(`fastDocView.${stage === 4 ? 'editFile' : 'pdfConversion'}.${STAGES[stage]!}`)
  const fail = (error: unknown) => {
    console.error('[FastDocView] converting to .docx failed', error)
    showToast(t('fastDocView.editFile.convertFailed', { message: error instanceof Error ? error.message : String(error) }), { variant: 'error', duration: 6000 })
  }

  async function convert() {
    if (state.value !== 'idle') return
    let target: string | null
    try {
      target = await pickDocxSavePath(filePath.replace(/\.[^.\\/]*$/, '') + '.docx')
    } catch (error) {
      return fail(error)
    }
    if (!target || state.value !== 'idle') return
    state.value = 'busy'
    const running = ++generation
    toastId = showToast(stageText(0), { duration: 0, progress: 0 })
    void followWordConversion(filePath, toastId, stageText, () => running === generation && state.value === 'busy')
    try {
      await convertFileToDocx(filePath, target)
    } catch (error) {
      if (running !== generation) return
      state.value = 'idle'
      dismissToast(toastId)
      return fail(error)
    }
    if (running !== generation) return
    state.value = 'idle'
    dismissToast(toastId)
    showToast(t('fastDocView.editFile.converted'), { variant: 'success' })
    if (!isTabStillHere()) return
    const localFileName = target.replace(/^.*[\\/]/, '')
    rememberEditing(target, true)
    tabStore.updateTab(tabId, { localFilePath: target, localFileName, title: localFileName.replace(/\.docx$/i, ''), editingFile: target })
  }

  function cancel() {
    if (state.value !== 'busy') return
    generation++
    state.value = 'idle'
    dismissToast(toastId)
    cancelLocalFileConversion(filePath)
  }
  return { state, convert, cancel }
}
