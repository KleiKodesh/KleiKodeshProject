import { onScopeDispose } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

/** LibreOffice's MAX_INPUT_DELAY (sfx2 bindings.cxx SfxBindings::NextJob_Impl): the controls' state is read once no input came for this long. */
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
