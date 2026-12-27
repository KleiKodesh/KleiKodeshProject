import { onScopeDispose, shallowRef } from 'vue'
import { PDF_READ_ONLY } from '@/webview-host/bridge'

export type PdfReadOnlyChoice = 'clear' | 'copy' | 'cancel'

/**
 * Saving into a PDF marked read-only in Windows: the host refuses it (PDF_READ_ONLY), the reader is
 * asked (PdfReadOnlyDialog), and only their yes takes the mark off.
 */
export function usePdfReadOnlyPrompt() {
  const isOpen = shallowRef(false)
  let resolve: ((choice: PdfReadOnlyChoice) => void) | null = null

  function answer(choice: PdfReadOnlyChoice) {
    isOpen.value = false
    resolve?.(choice)
    resolve = null
  }
  // The view went away, with the question open or about to be: nothing is written.
  let disposed = false
  onScopeDispose(() => { disposed = true; answer('cancel') })

  /**
   * Run a write that returns an error message or null. `onAsk` / `onResume` surround the question
   * (the caller's progress message). Throws on any other error; 'copy' / 'cancel' = nothing was written.
   */
  async function write(
    attempt: (clearReadOnly: boolean) => Promise<string | null>,
    progress?: { onAsk: () => void; onResume: () => void },
  ): Promise<'written' | 'copy' | 'cancel'> {
    let error = await attempt(false)
    if (error === PDF_READ_ONLY) {
      if (disposed) return 'cancel'
      progress?.onAsk()
      const choice = await new Promise<PdfReadOnlyChoice>((done) => { resolve = done; isOpen.value = true })
      if (choice !== 'clear') return choice
      progress?.onResume()
      error = await attempt(true)
    }
    if (error) throw new Error(error)
    return 'written'
  }

  return { isOpen, answer, write }
}
