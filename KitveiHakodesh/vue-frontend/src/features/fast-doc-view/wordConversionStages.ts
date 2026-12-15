import { updateToast } from '@/composables/useToast'
import { getLocalFileConversionStage } from '@/webview-host/bridge'

const STAGE_POLL_MS = 300
/** The bar's percent at each step (bridge getLocalFileConversionStage). Word reports no percent of its own, so the bar moves step by step. */
const STAGE_PERCENTS = [0, 10, 30, 55, 70] as const

/** Moves the toast along the steps of Word's conversion of `filePath` while `isRunning`; `textOf`: a step's text. */
export async function followWordConversion(filePath: string, toastId: number, textOf: (stage: number) => string, isRunning: () => boolean) {
  let shown = 0
  while (isRunning()) {
    const stage = await getLocalFileConversionStage(filePath)
    if (!isRunning()) return
    if (stage > shown && stage < STAGE_PERCENTS.length) {
      shown = stage
      updateToast(toastId, textOf(stage), STAGE_PERCENTS[stage]!)
    }
    await new Promise((resolve) => setTimeout(resolve, STAGE_POLL_MS))
  }
}
