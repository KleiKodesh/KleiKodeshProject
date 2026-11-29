/**
 * A backdrop over a viewer (a note editor's, the floating side panel's) sits on top of the text,
 * so a Ctrl+wheel there would never reach the viewer's own zoom (book view / PDF) - the browser
 * would zoom the page instead. Call this from the backdrop's `wheel` handler: with Ctrl it hands
 * the wheel to whatever is under the backdrop at the pointer (the viewer's own zoom logic runs),
 * and keeps the browser's page zoom out of it. Without Ctrl it does nothing (plain scrolling is
 * the backdrop's to block).
 */
export function forwardCtrlWheel(event: WheelEvent, backdrop: Element | null): void {
  if (!event.ctrlKey || !backdrop) return
  event.preventDefault()
  const doc = backdrop.ownerDocument
  const below = doc.elementsFromPoint(event.clientX, event.clientY).find((el) => el !== backdrop && !backdrop.contains(el))
  if (!below) return
  const View = doc.defaultView as (Window & { WheelEvent: typeof WheelEvent }) | null
  if (!View) return
  below.dispatchEvent(new View.WheelEvent('wheel', {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: event.screenX,
    screenY: event.screenY,
    deltaX: event.deltaX,
    deltaY: event.deltaY,
    deltaZ: event.deltaZ,
    deltaMode: event.deltaMode,
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  }))
}

/** Per backdrop: the element a two-finger pinch is being handed to, while it lasts. */
const pinchTargets = new WeakMap<Element, Element>()

/**
 * The touch side of the same: a two-finger pinch on a backdrop goes to the viewer under it (its own
 * pinch zoom, which listens for touchstart / touchmove / touchend on its scroller). Touch events
 * stay with the element the first finger landed on - the backdrop - so they are re-sent there.
 * The second finger's touchstart is sent with BOTH fingers as new, so the viewer sees the pair.
 * One finger is not handed on (a tap on the backdrop closes it, as before).
 */
export function forwardTouchPinch(event: TouchEvent, backdrop: Element | null): void {
  if (!backdrop) return
  const doc = backdrop.ownerDocument
  let target = pinchTargets.get(backdrop)
  if (!target) {
    if (event.type !== 'touchstart' || event.touches.length < 2) return
    const a = event.touches[0]!, b = event.touches[1]!
    const x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2
    target = doc.elementsFromPoint(x, y).find((el) => el !== backdrop && !backdrop.contains(el))
    if (!target) return
    pinchTargets.set(backdrop, target)
  }
  const View = doc.defaultView as (Window & { TouchEvent: typeof TouchEvent }) | null
  if (!View) return
  const startingPinch = event.type === 'touchstart' && event.touches.length === 2
  target.dispatchEvent(new View.TouchEvent(event.type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    touches: [...event.touches],
    targetTouches: [...event.touches],
    changedTouches: startingPinch ? [...event.touches] : [...event.changedTouches],
    ctrlKey: event.ctrlKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  }))
  if (event.cancelable) event.preventDefault()
  if ((event.type === 'touchend' || event.type === 'touchcancel') && event.touches.length === 0) pinchTargets.delete(backdrop)
}
