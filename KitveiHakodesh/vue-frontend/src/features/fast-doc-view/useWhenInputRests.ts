import { onScopeDispose } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/**
 * LibreOffice reads the controls' state only once no input at all came for 200 ms (sfx2 bindings.cxx SfxBindings::NextJob_Impl:
 * MAX_INPUT_DELAY against Application::GetLastInputInterval, tried again every TIMEOUT_UPDATING, 20 ms), and first looks
 * TIMEOUT_FIRST, 300 ms, after the change (SfxBindings::Invalidate). Here the 200 ms count from the last change asked about (a key, a
 * caret move, a redraw), with no first wait: the ribbon follows sooner, and a pointer only moving over the page does not hold it back.
 */
export const INPUT_REST_MS = 200

/** `work` once, when nobody asked for it again for INPUT_REST_MS: many keys or caret moves in a row cost one read, after the last. */
export function useWhenInputRests(work: () => void): () => void {
  const hostWindow = useHostWindow()
  let timer: number | undefined
  onScopeDispose(() => hostWindow.clearTimeout(timer))
  return () => {
    hostWindow.clearTimeout(timer)
    timer = hostWindow.setTimeout(work, INPUT_REST_MS)
  }
}
