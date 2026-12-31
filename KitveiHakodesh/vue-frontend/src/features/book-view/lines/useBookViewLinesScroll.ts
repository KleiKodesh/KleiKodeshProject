/**
 * Manages scroll position for the book view lines scroller (a WindowedScroller).
 *
 * Position: captureScrollPos reads the first visible row and the pixel offset
 * into it straight from the DOM — the scroller mounts real rows, so there is no
 * estimated position to mistrust.
 *
 * Scroll restore: there is no restore STEP. A windowed scroller shows "the rows from
 * index N", and N is an argument of its creation — the saved line (or a requested
 * one) is simply the row the scroller is created with (`initialIndex` /
 * `initialOffsetPx`, passed by BookViewLinesBase). BookViewPage creates this pane
 * only once the saved position has been read, so the start row is final at setup.
 * Never add code here that opens at the top and moves to the saved line afterwards,
 * waits for a position to arrive, or guards a late move against reader input: that
 * is the virtualizer model this pane left behind. This composable saves nothing (the main
 * text's save is useBookViewLinesSave): it holds the save until the first window is on screen (then the scroller's isLanding()
 * holds it through its own landings) and runs what needs the rows in
 * the DOM (focus, the keyboard caret, the search mark, the deep-link flash).
 */
import { onBeforeUnmount } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import type { LinkPassage } from '@/utils/appDeepLink'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { SCROLL_LANDING_GAP_PX, SEARCH_BAR_INSET_PX } from './useBookViewLinesNavigation'
import { placeCaretAtViewportStart } from './lineCaret'
import { claimPassageLanding, FLASH_DURATION_MS, flashPassage, LINK_PASSAGE_CLASS } from './linkPassage'
import { INLINE_NOTE_BODY_SELECTOR, markerBeforeBody } from './lineNotes'
import { SEARCH_LANDING_CLASS } from './useBookViewLineRenderer'

// ── Props shape accepted by this composable ───────────────────────────────────

export interface BookViewLinesScrollProps {
  initialLineIndex?: number
  initialScrollIndex?: number
  initialScrollOffset?: number
  flashLineOnOpen?: boolean
  /** The exact text a link opened: landed on and lit once. */
  openPassage?: LinkPassage
  searchHighlightLineIndex?: number
  /** True when EITHER commentary panel is open. */
  commentaryVisible?: boolean
  /**
   * The alternate version being rendered, or null for the merged text. Part of the
   * line renderer's cache key — a swap changes a line's text while its index and id
   * stay the same, which the cache would otherwise read as "nothing to re-render".
   */
  activeVersionId?: number | null
  selectedLineId?: number | null
  searchBarVisible?: boolean
}

// ── Composable ────────────────────────────────────────────────────────────────

export function useBookViewLinesScroll(
  scroller: () => WindowedScrollerApi | null,
  props: BookViewLinesScrollProps,
  emit: (
    event: 'scrolled',
    firstVisible: number,
    firstFull: number,
    isUserScroll: boolean,
  ) => void,
  /** Whether the view takes the keyboard focus when it opens (the main text does). */
  takesFocusOnOpen: () => boolean = () => true,
) {
  const hostWindow = useHostWindow()

  // ── Scroll capture ──────────────────────────────────────────────────────────

  function captureScrollPos() {
    const first = scroller()?.readFirstVisible(0)
    if (!first) return null
    return {
      scrollIndex: first.index,
      scrollOffset: Math.max(0, first.offsetWithinRow),
    }
  }

  // ── Position-save hold ──────────────────────────────────────────────────────

  // The row this pane opens at: a requested line (TOC, search result, deep link) or
  // the saved one; undefined = the top. FINAL at setup — BookViewPage creates the
  // pane only once the saved position has been read, and the scroller is created
  // with this row as its start. Nothing arrives later, so nothing here waits.
  const startRow = props.initialLineIndex ?? props.initialScrollIndex
  // Until the first window is on screen there is no reader position to save: the
  // rows are not there yet. Opening at the top needs no hold - the top is the
  // reader's place from the start.
  let isAwaitingFirstWindow = startRow != null

  /**
   * Not a moment to persist the position, nor to take a scroll for the reader's: the
   * first window is not built yet, or one of the scroller's own landings (a jump, the
   * first window, a nudge to a mark) is under way or its scroll has not ended. The
   * scroller knows - see its isLanding().
   */
  function isSaveHeld(): boolean {
    return isAwaitingFirstWindow || (scroller()?.isLanding() ?? false)
  }

  // ── Once the first window is on screen ──────────────────────────────────────
  //
  // The scroller opened AT the start row (see WindowedScroller.vue, "The first
  // window") — this composable does not put it anywhere. What follows is only what
  // has to happen once the rows are in the DOM: focus, the caret, the search mark,
  // the deep-link flash.

  let openingFollowUpsCancelled = false
  let flashTimer: number | null = null
  let stopPassageFlash: (() => void) | null = null

  /** Ends the opening's follow-ups: a jump elsewhere supersedes them, and an unmount must leave nothing behind. */
  function cancelOpeningFollowUps() {
    openingFollowUpsCancelled = true
    isAwaitingFirstWindow = false
    stopPassageFlash?.()
    if (flashTimer != null) { clearTimeout(flashTimer); flashTimer = null }
  }

  /**
   * Centres the clicked search result's spot. In a long line the search words can
   * appear pages apart, so the spot the search located (the renderer's landing point,
   * at the snippet's raw offset); without one, the line's first mark. Through the
   * scroller's nudge: part of the opening landing, not the reader.
   */
  function centreOnSearchSpot() {
    const hitRow = props.searchHighlightLineIndex != null
      ? scroller()?.rowElement(props.searchHighlightLineIndex)
      : null
    centreOn(hitRow?.querySelector(`.${SEARCH_LANDING_CLASS}`) ?? hitRow?.querySelector('mark.search-match'))
  }

  function centreOn(spot: Element | null | undefined) {
    const element = scroller()?.scrollerElement
    if (!element || !spot) return
    if (!spot.getClientRects().length) {
      // In a hidden note text (inlineNoteBodies.css): its marker is the place.
      const body = spot.closest(INLINE_NOTE_BODY_SELECTOR), line = body?.closest('.line')
      spot = (body && line && markerBeforeBody(body, line)) || spot
    }
    const viewportRect = element.getBoundingClientRect()
    // The first line of it: a link's text can be taller than the view, and is read from its start.
    const spotRect = spot.getClientRects()[0] ?? spot.getBoundingClientRect()
    scroller()?.nudge(
      (spotRect.top + spotRect.height / 2) - (viewportRect.top + viewportRect.height / 2),
    )
  }

  /** The scroller's first window is on screen — wired to its `opened` event (emitted for the top too). */
  function onScrollerOpened() {
    if (openingFollowUpsCancelled) return
    // From here the scroller's own isLanding() holds the save through the first
    // window's scroll, until that scroll has ended.
    isAwaitingFirstWindow = false
    const element = scroller()?.scrollerElement
    // Never from an input the reader is typing in (an open search bar); otherwise the
    // keys drive the reader at once.
    const active = hostWindow.document.activeElement as HTMLElement | null
    const isTypingElsewhere = !!active && !element?.contains(active) &&
      (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
    const takeFocus = !!element && !isTypingElsewhere && takesFocusOnOpen()
    if (takeFocus) element?.focus({ preventScroll: true })
    // Focus says which element the keys reach; it does not say where in the text they
    // start from. Caret browsing (F7) moves the DOCUMENT's caret, and without one in
    // the opened line the browser starts from the top of the mounted window — rows
    // above the start row — so the first arrow key left the line the reader was
    // given. At the top too: the browser's own starting point is only coincidentally
    // the first row. See lineCaret.ts.
    if (takeFocus) placeCaretAtViewportStart(element)
    if (startRow == null) return
    const target = startRow
    // FTS: bring the clicked result's spot into view.
    if (props.searchHighlightLineIndex != null) centreOnSearchSpot()
    // Deep-link open (otzaria:// / zayit://): momentarily flash the target line's
    // background so the user sees where the link landed. One-shot; the class is
    // removed imperatively after the animation.
    // A link to exact text lands on that text and flashes it alone, not the whole line.
    const landsOnPassage = !!props.openPassage && claimPassageLanding(props.openPassage)
    const passageText = landsOnPassage && scroller()?.rowElement(target)?.querySelector(`.${LINK_PASSAGE_CLASS}`)
    if (passageText && element) {
      centreOn(passageText)
      stopPassageFlash = flashPassage(element)
    } else if (props.flashLineOnOpen && (landsOnPassage || !props.openPassage)) {
      const row = scroller()?.rowElement(target)?.querySelector('.line')
      if (row) {
        row.classList.add('flash-open')
        flashTimer = window.setTimeout(() => {
          row.classList.remove('flash-open')
          flashTimer = null
        }, FLASH_DURATION_MS)
      }
    }
  }

  // ── The position to save ────────────────────────────────────────────────────

  let lastKnownPos: { scrollIndex: number; scrollOffset: number } | null = null

  /** The reader's place as it is saved: the last scroll's, else read from the rows. */
  function savablePosition() {
    return lastKnownPos ?? captureScrollPos()
  }

  onBeforeUnmount(cancelOpeningFollowUps)

  // ── Scroll handler ──────────────────────────────────────────────────────────

  /**
   * Which line is at the top of the view RIGHT NOW: the first line meaningfully
   * visible below the top — below the search bar when it overlays the scroller, and
   * past a sliver allowance slightly larger than the landing gap.
   *
   * The sliver allowance: a programmatic landing deliberately stops
   * SCROLL_LANDING_GAP_PX above its target, leaving that many pixels of the PREVIOUS
   * line at the top. Counting that sliver would report the previous line, whose TOC
   * entry is the previous section — a click on "daf 142a" answered by a sync
   * announcing "daf 141b". For reader scrolling the allowance is imperceptible.
   *
   * Always current: the scroller mounts the rows around a jump BEFORE setting the
   * scroll, so a scroll event never describes a stale window.
   */
  function readCurrentPosition(): { lineIndex: number; fullLineIndex: number } | null {
    const api = scroller()
    if (!api) return null
    const inset = props.searchBarVisible ? SEARCH_BAR_INSET_PX : 0
    const firstVisible = api.readFirstVisible(inset + SCROLL_LANDING_GAP_PX + 4) ?? api.readFirstVisible(0)
    if (!firstVisible) return null
    // Fully visible means fully visible BELOW the search bar too — a short line
    // hidden entirely under the bar is not something auto-select should act on.
    const firstFull = api.readFirstVisible(inset, true) ?? firstVisible
    return { lineIndex: firstVisible.index, fullLineIndex: firstFull.index }
  }

  // Reports the scroller's position on EVERY scroll, programmatic ones included.
  // isSaveHeld() is a statement about saving, not about where the reader is: the
  // breadcrumb, the active TOC entry and auto-select track the CURRENT position and
  // are just as right after a programmatic jump as after a wheel.
  function onScroll() {
    const position = readCurrentPosition()
    if (!position) return
    const { lineIndex, fullLineIndex } = position
    lastKnownPos = captureScrollPos()
    // The third argument says whether the READER moved the view, as opposed to a
    // jump the app performed. The scroller draws exactly that line (isLanding: its
    // own landings and nudges until their scroll ends) — and unlike a `wheel`
    // listener it also catches scrollbar drags and keyboard scrolling.
    emit('scrolled', lineIndex, fullLineIndex, !isSaveHeld())
  }

  return {
    captureScrollPos,
    readCurrentPosition,
    cancelOpeningFollowUps,
    onScrollerOpened,
    isPositionSaveHeld: isSaveHeld,
    savablePosition,
    onScroll,
  }
}
