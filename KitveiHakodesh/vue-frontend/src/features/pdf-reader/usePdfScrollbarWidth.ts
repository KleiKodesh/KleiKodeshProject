import { computed, onScopeDispose, ref, type Ref } from 'vue'
import type { EventBus } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'

/**
 * The width the PDF scroller's vertical scrollbar takes now (0 when all pages fit), as
 * `--pdf-scrollbar-width` on the scroller: with hidden scrollbars the pages are centred by it
 * (pdfReaderTheme.css).
 */
export function usePdfScrollbarWidth(container: Ref<HTMLElement | null>, eventBus: EventBus) {
  const pagesInit = ref(0)
  const onPagesInit = () => pagesInit.value++
  eventBus.on('pagesinit', onPagesInit)
  onScopeDispose(() => eventBus.off('pagesinit', onPagesInit))

  function measure() {
    const el = container.value
    if (el) el.style.setProperty('--pdf-scrollbar-width', `${el.offsetWidth - el.clientWidth}px`)
  }
  // The scroller keeps its size when the bar comes or goes; the pages box inside it does not.
  const pagesBox = computed(() => (pagesInit.value, container.value?.querySelector<HTMLElement>('.pdfViewer') ?? null))
  useHostResizeObserver([container, pagesBox], measure)
}
