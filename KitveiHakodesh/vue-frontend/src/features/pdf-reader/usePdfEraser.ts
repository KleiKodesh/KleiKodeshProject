import { useEventListener } from '@vueuse/core'
import { watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { PdfScroller } from './usePdfScroller'
import type { PdfEditing } from './usePdfEditing'
import type { usePdfHighlightDelete } from './usePdfHighlightDelete'

/* eslint-disable @typescript-eslint/no-explicit-any */
type Obj = any

/** How far (px) from the pointer a mark still counts as touched. */
const REACH = 4
/** The centre and a ring around it: a stroke is thin, a pointer is not exact. */
const PROBES: [number, number][] = [[0, 0], [REACH, 0], [-REACH, 0], [0, REACH], [0, -REACH]]

/**
 * The eraser: press or drag over a mark to delete it - highlights, text, drawings, pictures and
 * signatures, the ones made in this session and the ones saved in the file (also after it was
 * saved and reopened). The deleting is PDF.js's own editor delete (one undo step each; saving
 * drops the mark from the file).
 *
 * PDF.js turns every saved mark into an editor as soon as any editing mode is on, so the eraser
 * keeps the highlight mode on (usePdfEditing.toggleEraser) and puts itself in front of the pages:
 * the press never reaches PDF.js, so nothing is selected, drawn or highlighted by it.
 */
export function usePdfEraser(pdf: PdfScroller, editing: PdfEditing, highlights: ReturnType<typeof usePdfHighlightDelete>) {
  const hostWindow = useHostWindow()
  const uiManager = (): Obj => pdf.editManagers.getUiManager()
  const container = () => (pdf.viewer.value as Obj)?.container as HTMLElement | undefined

  /** Whether the pointer is on the editor's mark: its box, and for a drawing its own stroke. */
  function touches(editor: Obj, x: number, y: number): boolean {
    const box = (editor.div as HTMLElement).getBoundingClientRect()
    if (x < box.left - REACH || x > box.right + REACH || y < box.top - REACH || y > box.bottom + REACH) return false
    if (editor.editorType !== 'ink') return true
    const paths = (editor.div as HTMLElement).querySelectorAll('path')
    if (!paths.length) return true
    for (const path of paths) {
      const matrix = path.getScreenCTM()
      if (!matrix) continue
      const inverse = matrix.inverse()
      for (const [dx, dy] of PROBES) {
        const point = new DOMPoint(x + dx, y + dy).matrixTransform(inverse)
        if (path.isPointInStroke(point) || path.isPointInFill(point)) return true
      }
    }
    return false
  }

  function eraseAt(x: number, y: number) {
    const ui = uiManager()
    const viewer = pdf.viewer.value as Obj
    if (!ui || !viewer) return
    const doomed: Obj[] = []
    for (let page = 0; page < viewer.pagesCount; page++) {
      for (const editor of ui.getEditors(page)) {
        if (editor.editorType === 'highlight' || editor.deleted || !editor.div || editor.isEmpty?.()) continue
        if (touches(editor, x, y)) doomed.push(editor)
      }
    }
    if (doomed.length) {
      ui.setSelected(doomed[0])
      for (const editor of doomed.slice(1)) ui.toggleSelected(editor)
      ui.delete()
    }
    // Highlights: by their own text rectangles, not the box around the whole mark.
    const targets = highlights.find([new DOMRect(x - REACH, y - REACH, 2 * REACH, 2 * REACH)])
    if (!highlights.isEmpty(targets)) void highlights.remove(targets)
  }

  let dragging = false
  useEventListener(container, 'pointerdown', (e: PointerEvent) => {
    if (!editing.erasing.value || e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    dragging = true
    eraseAt(e.clientX, e.clientY)
  }, { capture: true })
  useEventListener(hostWindow, 'pointermove', (e: PointerEvent) => {
    if (dragging) eraseAt(e.clientX, e.clientY)
  })
  useEventListener(hostWindow, ['pointerup', 'pointercancel'], () => { dragging = false })

  // The cursor says the eraser is on (pdfReaderTheme.css: .kk-eraser).
  watch(editing.erasing, (on) => container()?.classList.toggle('kk-eraser', on))
}
