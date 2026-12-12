import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useSelectAllInContainer } from './useSelectAllInContainer'

export function useScopedKeys(
  containerRef: Ref<HTMLElement | null>,
  options?: {
    /** False blocks Ctrl+A (the key is still swallowed, so the page is not selected either). */
    canSelectAll?: () => boolean
    onCtrlF?: () => void
    /**
     * Takes over plain Ctrl+C. The copy paths need to load data before writing the
     * clipboard (see the copy menus' prepareAndCopy), which the native copy event
     * cannot wait for — so the key is handled here and the copy is fired from code.
     */
    onCtrlC?: () => void
    onCtrlShiftV?: () => void
    onCtrlShiftC?: () => void
  },
) {
  const hostWindow = useHostWindow()

  // Select-all detection lives in a standalone composable so features that only need
  // the boolean (not the key handling) can reuse it. Ctrl+A here just drives it.
  const { isSelectAll, selectAll: selectAllInContainer } = useSelectAllInContainer(containerRef)

  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    const container = containerRef.value
    if (!container || hostWindow.document.activeElement !== container) return
    const ctrl = event.ctrlKey || event.metaKey
    if (!ctrl) return

    if (event.code === 'KeyA') {
      event.preventDefault()
      if (options?.canSelectAll?.() !== false) selectAllInContainer()
    } else if (event.code === 'KeyF' && options?.onCtrlF) {
      event.preventDefault()
      options.onCtrlF()
    } else if (event.code === 'KeyV' && event.shiftKey && options?.onCtrlShiftV) {
      event.preventDefault()
      options.onCtrlShiftV()
    } else if (event.code === 'KeyC' && event.shiftKey && options?.onCtrlShiftC) {
      event.preventDefault()
      options.onCtrlShiftC()
    } else if (event.code === 'KeyC' && !event.shiftKey && options?.onCtrlC) {
      event.preventDefault()
      options.onCtrlC()
    }
  })

  return { selectAllInContainer, isSelectAll }
}
