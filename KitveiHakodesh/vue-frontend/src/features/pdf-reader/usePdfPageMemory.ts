import type { Ref, ShallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { EventBus, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs'
import { logged } from '@/utils/errorLog'

/**
 * The old viewer's memory tuning (legacy-pdf/public-pdfjs/CUSTOMIZATIONS.md), done through the public API
 * of our pdf.js fork. Measured on a 1827-page scanned book: each drawn page holds its canvas plus its
 * decoded scan (~50 MB together), and PDF.js keeps up to 10 drawn pages.
 *
 * - Drawn pages kept: 3 (current + one each side), not PDF.js's 10. Same rule as PDF.js's
 *   PDFPageViewBuffer: a page joins when it starts drawing ("pagerender"), the visible pages
 *   (`viewer.visiblePageNumbers`) are kept, the least recent beyond max(3, 2 x visible + 1) are released
 *   (`viewer.releasePage`: canvas and page data).
 * - Idle cleanup after 5 s: when nothing is left to draw, the viewer's rendering queue calls `onIdle` after
 *   `idleCleanupDelay`; we free the drawn pages' leftovers and the worker's caches (PDF.js app's `_cleanup`).
 * - A scroll jump bigger than one screen (scrollbar drag, Home / End, page box, thumbnails) cancels the draws
 *   still running for the pages left behind (`viewer.cancelPendingRenders`), so the new place draws at once
 *   (the old viewer's fork commit 87223b8bd) and the cancelled pages draw again when shown.
 */
const KEEP_DRAWN_PAGES = 3
const IDLE_CLEANUP_MS = 5000

export function usePdfPageMemory(
  container: Ref<HTMLElement | null>,
  eventBus: EventBus,
  viewer: ShallowRef<PDFViewer | null>,
  pdfDocument: ShallowRef<PDFDocumentProxy | null>,
) {
  // --- drawn pages kept (PDFPageViewBuffer with 3): page numbers, least recently used first ---
  const drawn = new Set<number>()
  let keep = KEEP_DRAWN_PAGES
  function touch(pageNumber: number) {
    drawn.delete(pageNumber)
    drawn.add(pageNumber)
  }
  function trim() {
    while (drawn.size > keep) {
      const oldest = drawn.values().next().value as number
      drawn.delete(oldest)
      viewer.value?.releasePage(oldest)
    }
  }
  eventBus.on('pagerender', (e: { pageNumber: number }) => {
    touch(e.pageNumber)
    trim()
  })
  eventBus.on('updateviewarea', () => {
    const visible = viewer.value?.visiblePageNumbers
    if (!visible) return
    keep = Math.max(KEEP_DRAWN_PAGES, 2 * visible.size + 1)
    for (const pageNumber of [...drawn]) {
      if (visible.has(pageNumber)) touch(pageNumber)
    }
    trim()
  })
  // A new document: the old page views are gone.
  eventBus.on('pagesinit', () => drawn.clear())

  // --- idle cleanup (PDF.js app's _cleanup) ---
  function cleanup() {
    const v = viewer.value
    const doc = pdfDocument.value
    if (!v || !doc) return
    v.cleanup()
    const win = container.value?.ownerDocument
    // Refused while a page (e.g. a thumbnail) is still drawing; the next idle tries again.
    // A cleanup makes PDF.js forget the windows it copies fonts to, so register ours again.
    void doc.cleanup()
      .then(() => win && doc.useFontsIn?.(win))
      .catch(logged('usePdfPageMemory: doc.cleanup'))
  }
  eventBus.on('pagesinit', () => {
    const queue = viewer.value?.renderingQueue
    if (!queue) return
    queue.idleCleanupDelay = IDLE_CLEANUP_MS
    queue.onIdle = cleanup
  })

  // --- a jump cancels the draws left behind ---
  let lastTop = 0
  let lastLeft = 0
  useEventListener(container, 'scroll', () => {
    const el = container.value
    if (!el) return
    const jumped = Math.abs(el.scrollTop - lastTop) > el.clientHeight || Math.abs(el.scrollLeft - lastLeft) > el.clientWidth
    lastTop = el.scrollTop
    lastLeft = el.scrollLeft
    if (!jumped) return
    // Runs before PDF.js's own scroll update (it waits for the next frame), as the fork's patch.
    viewer.value?.cancelPendingRenders()
  }, { passive: true })

  return {
    dispose: () => {
      const queue = viewer.value?.renderingQueue
      if (queue) queue.onIdle = null
    },
  }
}
