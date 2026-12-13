/**
 * The find reveal's scroll, as VS Code's viewLines.ts (main) computes and applies it:
 * - _computeScrollTopToRevealRange, VerticalRevealType.CenterIfOutsideViewport (padding 0): a box inside the viewport is
 *   not scrolled to; else its middle goes to the viewport's middle; a box taller than the viewport goes to its top
 *   ("the box is larger than the viewport ... scroll to its top": newScrollTop = boxStartY).
 * - onRevealRangeRequest: `scrollTopDelta <= this._lineHeight ? ScrollType.Immediate : e.scrollType`.
 * Rule a (block index for line index): the box is the blocks' rows; a block taller than the viewport (a VS Code view line
 * never is) gives way to the match's own rect.
 */

export interface VerticalSpan { top: number; bottom: number }

/** The scroll (px, + is down) that reveals the box, or null when none is needed. `matchRect`: read only when needed. */
export function revealScroll(view: VerticalSpan, blockBox: VerticalSpan, matchRect: () => VerticalSpan | null): number | null {
  const height = view.bottom - view.top
  let box = blockBox
  if (blockBox.bottom - blockBox.top > height) box = matchRect() ?? { top: blockBox.top, bottom: blockBox.top }
  if (box.top >= view.top && box.bottom <= view.bottom) return null
  if (box.bottom - box.top > height) return box.top - view.top
  return (box.top + box.bottom) / 2 - (view.top + view.bottom) / 2
}

/** Scrolls by `delta`: at once when it is at most one line (ScrollType.Immediate), else smooth. Returns the behavior. */
export function applyRevealScroll(viewport: HTMLElement, delta: number, lineHeight: number): ScrollBehavior {
  const behavior: ScrollBehavior = Math.abs(delta) <= lineHeight ? 'instant' : 'smooth'
  viewport.scrollBy({ top: delta, behavior })
  return behavior
}

/**
 * The text's line height (px): the computed line-height; for 'normal' the first line box's height (the first character's
 * rect), else 1.2 x the font size - never the paragraph's height.
 */
export function lineHeightOf(root: HTMLElement): number {
  const style = root.ownerDocument.defaultView!.getComputedStyle(root)
  const computed = parseFloat(style.lineHeight)
  if (Number.isFinite(computed) && computed > 0) return computed
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node as Text).data.length) continue
    const range = root.ownerDocument.createRange()
    range.setStart(node, 0)
    range.setEnd(node, 1)
    const first = range.getClientRects()[0]
    if (first && first.height > 0) return first.height
    break
  }
  return (parseFloat(style.fontSize) || 16) * 1.2
}
