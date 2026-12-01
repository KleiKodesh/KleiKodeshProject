/**
 * Shows the book title and a TOC path beside the pointer while it is on the lines scroller's
 * scrollbar: after a short hover-intent delay when it only hovers, at once while the bar is
 * held (thumb dragged, track or arrow pressed). Scrolling with the wheel, touch or keys shows
 * nothing.
 *
 * The label names the line a seek to that point lands on - "where would this take me?" - or
 * the current line while the pointer is on the resting thumb, so the bar can be read like an
 * index before committing to a jump. `getActiveTocEntry` + `getTocPath` turn a line index into
 * the displayed path - the same pair the copy-with-source menu and the breadcrumb use. When
 * the selected alternate TOC (daf, parasha...) has an entry covering that line, its label
 * joins the same path line. Title and path are kept as separate fields so the label can weight
 * them differently; with no path resolved the title alone still answers the question.
 *
 * It never accepts the pointer (that would fight the thumb drag underneath it) and closes when
 * the pointer leaves the bar or the press ends. The only timer is the hover-intent delay.
 */
import { onScopeDispose, ref, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { TocEntry } from '@/webview-host/queries.types'
import type { WindowedScrollerMoveSource } from 'vue-windowed-scroller'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

export interface ScrollbarTocTooltipData {
  /** Viewport Y of the pointer, so the label sits beside the pointer on the track. */
  pointerY: number
  /** Set while the label follows the thumb through a scroll: it glides with it. */
  followsThumb?: boolean
  /** Physical side the scrollbar is on — the label goes on its inner side. */
  side: 'left' | 'right'
  /** Viewport X of the scrollbar's inner edge. */
  edgeX: number
  bookTitle: string
  /** Empty when no TOC entry covers the current line — the title then stands alone. */
  path: string
}

/** Hover-intent delay before the label first shows (it follows the pointer at once after that). */
const HOVER_DELAY_MS = 500

export function useBookViewScrollbarTocTooltip(
  scrollbarElement: Ref<HTMLElement | null>,
  options: {
    /** The first visible row index — the reader's current position in the book. */
    getCurrentLineIndex: () => number | null
    /** What the bar has under a viewport Y: the thumb, or the line a seek there lands on. */
    getTargetLineIndex: (clientY: number) => { index: number; onThumb: boolean } | null
    getBookTitle: () => string
    getActiveTocEntry?: () => ((lineIndex: number) => TocEntry | null) | undefined
    getActiveAltTocEntry?: () => ((lineIndex: number) => TocEntry | null) | undefined
    getTocPath?: () => ((entry: TocEntry) => string) | undefined
    /** Full path of every alt TOC covering a line; replaces the single alt label. */
    getAltTocPaths?: () => ((lineIndex: number) => string[]) | undefined
    /**
     * Title and path for a row, for a list whose rows each belong to their own book
     * (the commentary panel's groups). Given, it replaces getBookTitle and the TOC
     * lookups.
     */
    getLabelAt?: (index: number) => { bookTitle: string; path: string }
    /**
     * Fetches what a row's label needs when the row is not mounted (its book title and TOC path are
     * loaded on demand for the rows on screen only). Asked once per row the pointer reaches; the
     * label is shown again when it resolves, so it fills in under a resting pointer.
     */
    requestLabelAt?: (index: number) => Promise<void>
    /**
     * While true the label is not shown: the list is growing under the bar (search
     * results streaming in), so the thumb moves without the reader moving it.
     */
    isSuspended?: () => boolean
  },
) {
  const scrollbarTocTooltip = ref<ScrollbarTocTooltipData | null>(null)
  const hostWindow = useHostWindow()
  /** The reader holds the scrollbar (thumb, track or arrow): the only time the label shows. */
  let isBarPressed = false
  // Where the pointer last was on the bar, so a refresh during a drag re-reads the same spot.
  let lastPointerY = 0
  /** The pointer is over the bar (not held): a label fetched for the row under it may still be shown. */
  let isHovering = false
  /** The row whose label was last asked for (requestLabelAt): asked again only for another row. */
  let lastRequestedIndex: number | null = null

  let hoverTimer: ReturnType<typeof setTimeout> | null = null

  function clearHoverTimer() {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer)
      hoverTimer = null
    }
  }

  function closeScrollbarTocTooltip() {
    clearHoverTimer()
    lastRequestedIndex = null
    isBarPressed = false
    scrollbarTocTooltip.value = null
  }

  /** The bar's physical side and inner edge - the label hangs off that edge. */
  function barPlacement(bar: HTMLElement): { side: 'left' | 'right'; edgeX: number } {
    // In RTL the bar sits on the physical left.
    const onLeft = getComputedStyle(bar).direction === 'rtl'
    const rect = bar.getBoundingClientRect()
    return { side: onLeft ? 'left' : 'right', edgeX: onLeft ? rect.right : rect.left }
  }

  /** The path at a line, or '' when the book has no TOC or none covers it. */
  function pathAtLine(index: number): string {
    if (options.getLabelAt) return options.getLabelAt(index).path
    const getEntry = options.getActiveTocEntry?.()
    const getPath = options.getTocPath?.()
    const entry = getEntry && getPath ? getEntry(index) : null
    const path = entry ? getPath!(entry) || entry.text || '' : ''
    // Every alternate TOC covering the line adds its own full path, one per line.
    const getAltPaths = options.getAltTocPaths?.()
    const altPaths = getAltPaths
      ? getAltPaths(index)
      : [options.getActiveAltTocEntry?.()?.(index)?.text ?? ''].filter(Boolean)
    const lines = path ? [path] : []
    for (const alt of altPaths) if (!lines.some((l) => l.includes(alt))) lines.push(alt)
    return lines.join('\n')
  }

  function titleAt(index: number | null): string {
    if (!options.getLabelAt) return options.getBookTitle()
    return index == null ? '' : options.getLabelAt(index).bookTitle
  }

  /** The line the label describes for a pointer at `clientY`. */
  function lineIndexForPointer(clientY: number): number | null {
    const target = options.getTargetLineIndex(clientY)
    if (target && !target.onThumb) return target.index
    // On the resting thumb the exact current line wins (a drag is a target above).
    return options.getCurrentLineIndex() ?? target?.index ?? null
  }

  /** Shows (or refreshes) the label for the pointer at `clientY`. */
  function show(clientY: number) {
    const bar = scrollbarElement.value
    if (!bar) return
    if (options.isSuspended?.()) {
      scrollbarTocTooltip.value = null
      return
    }
    lastPointerY = clientY
    const index = lineIndexForPointer(clientY)
    // Asked before anything is shown: a row with nothing cached yet has no label until it arrives.
    if (index != null && index !== lastRequestedIndex && options.requestLabelAt) {
      lastRequestedIndex = index
      void options.requestLabelAt(index).then(() => {
        if (lastRequestedIndex === index && (isBarPressed || scrollbarTocTooltip.value || isHovering)) show(lastPointerY)
      })
    }
    const bookTitle = titleAt(index)
    const path = index == null ? '' : pathAtLine(index)
    // Nothing to say at all - no title and no path.
    if (!bookTitle && !path) {
      scrollbarTocTooltip.value = null
      return
    }
    scrollbarTocTooltip.value = { pointerY: clientY, ...barPlacement(bar), bookTitle, path }
  }

  useEventListener(scrollbarElement, 'pointerdown', (event: PointerEvent) => {
    isBarPressed = true
    show(event.clientY)
  })
  // pointermove, not mousemove: while the thumb is dragged it holds pointer capture, and
  // Chromium then stops delivering the compat mouse events to the bar.
  useEventListener(scrollbarElement, 'pointermove', (event: PointerEvent) => {
    // A finger has no hover: touch shows the label only while the bar is held.
    if (event.pointerType === 'touch' && !isBarPressed) return
    isHovering = true
    lastPointerY = event.clientY
    // Already open or held: follow the pointer at once, so it reads as one continuous label.
    if (isBarPressed || scrollbarTocTooltip.value) {
      show(event.clientY)
      return
    }
    clearHoverTimer()
    hoverTimer = setTimeout(() => {
      hoverTimer = null
      show(lastPointerY)
    }, HOVER_DELAY_MS)
  })
  // Leaving the bar closes the label - unless the bar is held (a captured drag keeps going).
  useEventListener(scrollbarElement, 'mouseleave', () => {
    clearHoverTimer()
    isHovering = false
    if (!isBarPressed) scrollbarTocTooltip.value = null
  })
  // A tab switch or book change can land while the pointer is on the track: no timer may read
  // position off a detached scroller.
  onScopeDispose(clearHoverTimer)
  // The release can land anywhere (the pointer is captured, or left the bar mid-drag).
  useEventListener(hostWindow, 'pointerup', closeScrollbarTocTooltip, { capture: true })
  useEventListener(hostWindow, 'pointercancel', closeScrollbarTocTooltip, { capture: true })

  /**
   * The scroller's `move`. Dragging the thumb is exactly when the path changes fastest, and
   * the pointer is not moving during it - so without this the label would sit frozen on a
   * stale section for the whole drag.
   */
  function onScrollerMove(_source: WindowedScrollerMoveSource) {
    if (isBarPressed || scrollbarTocTooltip.value) show(lastPointerY)
  }

  return { scrollbarTocTooltip, closeScrollbarTocTooltip, onScrollerMove }
}
