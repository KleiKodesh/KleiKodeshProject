/**
 * A drag over the Pages view's text that ends off it: in a footer, a header, a margin, between two pages, or (while editing) in the endnotes
 * drawn after the text. The browser selects by the order of the elements there, so the end is put where the page shows it.
 * And which places a page shows: it holds more of its paragraphs than its own lines.
 */
import type { Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { caretBox, drawnCaretBox } from './fastDocViewCaretLines'

const PAGE_BLOCK = '.paged-block[data-block]'
/** A row of a long table that a page has but does not lay out: it stands on another one (FastDocView pagedOwnRows.ts). */
const ROW_ELSEWHERE = '.paged-row-elsewhere'
/** Where such a row with `node` in it stands: on a page before (-1) or after (1); null: `node` is in none. */
export function sideOfRowElsewhere(node: Node | null | undefined): number | null {
  const row = elementOf(node)?.closest(ROW_ELSEWHERE)
  if (!row) return null
  for (let next = row.nextElementSibling; next; next = next.nextElementSibling) if (!next.matches(ROW_ELSEWHERE)) return -1
  return 1
}
/** Steps in which the nearest line to a point off a page's text is looked for, px: less than a line. */
const NEAR_STEP = 8
const elementOf = (node: Node | null | undefined) => node ? (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement) : null
const endnoteOf = (element: Element | null) => element?.closest<HTMLElement>(PAGE_BLOCK)?.querySelector(':scope > .paged-endnote') ? element.closest<HTMLElement>(PAGE_BLOCK) : null
/** The body block `node` is in. */
const textBlockOf = (node: Node | null | undefined) => { const element = elementOf(node); return endnoteOf(element) ? null : element?.closest<HTMLElement>(PAGE_BLOCK) ?? null }

/** The part of the page's text area a rectangle is in, or false (the hidden columns beside it, or another page). */
export function isShownOnPage(rect: DOMRect | undefined, root: Element): boolean {
  const body = root.closest('.paged-page-body')
  if (!rect || !body) return false
  if (rect.width === 0 && rect.height === 0 && rect.x === 0 && rect.y === 0) return true    // nothing to measure: left alone
  const box = body.getBoundingClientRect()
  // a caret after a line's last spaces hangs past the text area's edge (a justified line's always), and a table may be wider than it: still on the
  // page, whose hidden columns are two page widths away (pagedView.ts buildPage: the body's column gap)
  const hang = box.width
  // the line whose middle the page shows: letters stand higher than their line where the line is set closer than the font (the first line of a page
  // then began above its text area, and no page was found to show it)
  const middle = (rect.top + rect.bottom) / 2
  if (rect.left < box.left - hang || rect.right > box.right + hang) return false
  // (a line higher than the page, a picture's: on each page that shows a part of it)
  return rect.height > box.height ? rect.top < box.bottom && rect.bottom > box.top : middle >= box.top && middle <= box.bottom
}

/** Whether a page shows the caret put at (node, offset). `endsLine`: a caret at a wrapped line's end counts as on that line. */
export function isShownAt(node: Node, offset: number, endsLine = false): boolean {
  const block = elementOf(node)?.closest<HTMLElement>(PAGE_BLOCK)
  const box = block && drawnCaretBox(node, offset)
  // (no box: nothing to measure, left alone; but a row of a long table that stands on another page is not laid out here)
  if (!box) return !elementOf(node)?.closest(ROW_ELSEWHERE)
  return isShownOnPage(box, block) || (endsLine && isShownOnPage(caretBox(node, offset) ?? undefined, block))
}

export function useFastDocViewPagedDrag(options: {
  /** The Pages view's scrolling element (null while the continuous view shows). */
  host: Ref<HTMLElement | null>
  isEditable: boolean
}) {
  const hostWindow = useHostWindow()
  /** Where the drag of the mouse began, in the text. */
  let dragFrom: { node: Node; offset: number } | null = null
  useEventListener(hostWindow.document, 'pointerdown', (event: PointerEvent) => {
    dragFrom = null
    if (event.button !== 0 || !options.host.value?.contains(event.target as Node)) return
    if (event.shiftKey) {
      // the selection goes on from where it began
      const { anchorNode: node, anchorOffset: offset } = hostWindow.getSelection() ?? { anchorNode: null, anchorOffset: 0 }
      if (node && options.host.value.contains(node) && textBlockOf(node)) dragFrom = { node, offset }
      return
    }
    if (!(event.target as Element).closest('.paged-page-body')) return
    const at = hostWindow.document.caretRangeFromPoint?.(event.clientX, event.clientY)
    if (at && textBlockOf(at.startContainer)) dragFrom = { node: at.startContainer, offset: at.startOffset }
  }, { capture: true })
  useEventListener(hostWindow.document, 'pointercancel', () => { dragFrom = null }, { capture: true })
  // selected text dragged away: no pointerup, and not a selection
  useEventListener(hostWindow.document, 'dragstart', () => { dragFrom = null }, { capture: true })
  useEventListener(hostWindow.document, 'pointerup', (event: PointerEvent) => {
    const from = dragFrom
    dragFrom = null
    if (!from?.node.isConnected) return
    const under = hostWindow.document.elementFromPoint(event.clientX, event.clientY)
    if (!under?.closest('.paged-page-body')) {
      const to = nearestShownPlace(event.clientX, event.clientY)
      if (to) selectSoon(from, to)
      return
    }
    const endnote = options.isEditable ? endnoteOf(under) : null
    if (!endnote) return
    // a drag from the text into the endnotes (locked, not text): the browser cannot end the selection there and leaves it collapsed in
    // the endnote - Word selects from where the drag began to the text's end: the last block of the text drawn before the endnote
    const last = [...options.host.value?.querySelectorAll<HTMLElement>(PAGE_BLOCK) ?? []]
      .filter((block) => !endnoteOf(block) && block.compareDocumentPosition(endnote) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    if (last) selectSoon(from, { node: last, offset: last.childNodes.length })
  }, { capture: true })
  /** The selection from one place to another, once the browser made its own of the drag. */
  function selectSoon(from: { node: Node; offset: number }, to: { node: Node; offset: number }): void {
    hostWindow.requestAnimationFrame(() => {
      if (!from.node.isConnected || !to.node.isConnected) return
      if (options.isEditable) options.host.value?.focus({ preventScroll: true })
      hostWindow.getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset)
    })
  }
  /**
   * The shown text place nearest to a point outside the pages' text: a drag that ends in a footer, a header, a margin or between two
   * pages. The browser selects by the order of the elements there: up over the whole page, or into the copy the next page hides.
   * (LibreOffice trvlfrm.cxx SwRootFrame::GetModelPositionForViewPoint: the page at the point, borders and gaps counted to one;
   * SwPageFrame::GetModelPositionForViewPoint: the point brought into it, the nearest text there.)
   */
  function nearestShownPlace(x: number, y: number): { node: Node; offset: number } | null {
    const host = options.host.value
    if (!host) return null
    const view = host.getBoundingClientRect()
    let area: DOMRect | null = null, least = Number.POSITIVE_INFINITY
    for (const body of host.querySelectorAll('.paged-page-body')) {
      const box = body.getBoundingClientRect(), page = (body.closest('.paged-page') ?? body).getBoundingClientRect()
      const away = Math.max(page.top - y, y - page.bottom, 0) + Math.max(page.left - x, x - page.right, 0)
      if (box.width > 0 && box.bottom > view.top && box.top < view.bottom && away < least) { area = box; least = away }
    }
    if (!area) return null
    const top = Math.max(area.top, view.top) + 1, bottom = Math.min(area.bottom, view.bottom) - 1
    const across = Math.min(Math.max(x, area.left + 1), area.right - 1), start = Math.min(Math.max(y, top), bottom)
    // the page may end above (begin below) that: from there into the page
    const step = start > (top + bottom) / 2 ? -NEAR_STEP : NEAR_STEP
    for (let at = start; at >= top && at <= bottom; at += step) {
      const hit = hostWindow.document.caretPositionFromPoint(across, at)
      const block = textBlockOf(hit?.offsetNode)
      if (hit && block && host.contains(block) && isShownAt(hit.offsetNode, hit.offset, true)) return { node: hit.offsetNode, offset: hit.offset }
    }
    return null
  }
}
