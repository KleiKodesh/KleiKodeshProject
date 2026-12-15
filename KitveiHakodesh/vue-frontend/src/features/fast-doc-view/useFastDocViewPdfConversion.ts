import { effectScope, onBeforeUnmount, ref, watch, type EffectScope } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ConversionActionState } from '@/components/ConversionActionButton.vue'
import { dismissToast, showToast, updateToast } from '@/composables/useToast'
import { useTabStore } from '@/stores/tabStore'
import { cancelLocalFileConversion, getLocalFileConversionStage, openLocalFile, type LocalFileOpenResult } from '@/webview-host/bridge'

const STAGE_POLL_MS = 300
/** The bar's percent and text at each step. Word reports no percent of its own, so the bar moves step by step. */
const STAGES = [
  { percent: 0, text: 'startingWord' },
  { percent: 10, text: 'startingWord' },
  { percent: 30, text: 'openingDocument' },
  { percent: 55, text: 'preparingDocument' },
  { percent: 70, text: 'writingPdf' },
] as const

/**
 * "Convert to PDF through Word": a toast with the step, a bar and a percent while it runs, then a toast whose
 * click opens the PDF in this tab. It goes on when the reader moves to another tab meanwhile.
 */
export function useFastDocViewPdfConversion(options: {
  tabId: string
  filePath: string | null | undefined
  canConvert: boolean
  /** Saves the reading position before the tab moves to the PDF, so Back returns to it. */
  savePosition: () => Promise<void>
}) {
  const { tabId, filePath, canConvert, savePosition } = options
  const { t } = useI18n()
  const tabStore = useTabStore()

  /** idle -> busy (converting; the button cancels) -> done (a check; the click opens the result). */
  const pdfState = ref<ConversionActionState>('idle')
  let convertedPdf: LocalFileOpenResult | null = null
  /** Bumped by a cancel: the conversion that was running no longer opens or reports anything. */
  let generation = 0
  let toastId = 0
  let isMounted = true
  onBeforeUnmount(() => { isMounted = false })

  /** The tab still shows this document (it may have been closed or moved on while Word worked). */
  const isTabStillHere = () =>
    tabStore.tabs.some((tab) => tab.id === tabId && tab.route === '/fast-doc-view' && tab.localFilePath === filePath)

  /** Closes this conversion's toast once its tab is closed or moves on; outlives the page (a tab switch unmounts it). */
  let tabWatch: EffectScope | null = null
  function watchTab() {
    tabWatch?.stop()
    tabWatch = effectScope(true)
    tabWatch.run(() => watch(isTabStillHere, (isHere) => { if (!isHere) closeToast() }))
  }
  function closeToast() {
    dismissToast(toastId)
    tabWatch?.stop()
    tabWatch = null
  }

  const stageText = (stage: number) => t(`fastDocView.pdfConversion.${STAGES[stage]!.text}`)

  async function followStages(running: number) {
    let shown = 0
    while (running === generation && pdfState.value === 'busy') {
      const stage = await getLocalFileConversionStage(filePath!)
      if (running !== generation || pdfState.value !== 'busy') return
      if (stage > shown && stage < STAGES.length) {
        shown = stage
        updateToast(toastId, stageText(stage), STAGES[stage]!.percent)
      }
      await new Promise((resolve) => setTimeout(resolve, STAGE_POLL_MS))
    }
  }

  async function openAsPdf() {
    if (!filePath || !canConvert || pdfState.value !== 'idle') return
    pdfState.value = 'busy'
    const running = ++generation
    toastId = showToast(stageText(0), { duration: 0, progress: 0 })
    watchTab()
    void followStages(running)
    const opened = await openLocalFile(filePath)
    if (running !== generation) return
    closeToast()
    if (!opened?.url) {
      pdfState.value = 'idle'
      if (!isTabStillHere()) return
      showToast(t('fastDocView.openAsPdfFailed'), { variant: 'error', duration: 6000 })
      return
    }
    convertedPdf = { url: opened.url, kind: opened.kind }
    pdfState.value = 'done'
    if (!isTabStillHere()) return
    toastId = showToast(t('fastDocView.openConvertedPdf'), {
      variant: 'success',
      duration: 0,
      onClick: () => { void openConvertedPdf() },
    })
    watchTab()
  }

  /** Opens the converted PDF in this tab: a navigation, so Back returns here at the same block. */
  async function openConvertedPdf() {
    if (!filePath || !convertedPdf) return
    closeToast()
    let pdf: LocalFileOpenResult | null = convertedPdf
    if (isMounted) await savePosition()
    // Clicked from another tab: nothing watched the file meanwhile. Unchanged, this answers from the converted
    // copy; changed, it converts again.
    else pdf = await openLocalFile(filePath)
    if (!pdf) {
      showToast(t('fastDocView.openAsPdfFailed'), { variant: 'error', duration: 6000 })
      return
    }
    if (!isTabStillHere()) return
    tabStore.updateTab(tabId, {
      route: pdf.kind === 'html' ? '/html-view' : '/pdf-view',
      localFileName: filePath.substring(Math.max(filePath.lastIndexOf('\\'), filePath.lastIndexOf('/')) + 1),
      localFilePath: filePath,
      localFileVirtualUrl: pdf.url,
      isOtzariaAddin: false,
    })
    // The toast was clicked from another tab: show the one the PDF is in.
    if (!isMounted) tabStore.switchTab(tabId)
  }

  function cancelOpenAsPdf() {
    if (!filePath || pdfState.value !== 'busy') return
    generation++
    pdfState.value = 'idle'
    closeToast()
    cancelLocalFileConversion(filePath)
  }

  /** The file changed on disk: a PDF converted from the old file is stale. */
  function dropConvertedPdf() {
    if (pdfState.value !== 'done') return
    convertedPdf = null
    pdfState.value = 'idle'
    closeToast()
  }

  return { pdfState, openAsPdf, openConvertedPdf, cancelOpenAsPdf, dropConvertedPdf }
}
