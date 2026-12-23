/**
 * Rows the browser has drawn into since they were rendered (typing, an IME, a delete, a drop). VS Code compares a line's
 * new render input with its last one and draws nothing when they are equal (viewLine.ts renderLine): sound there, as its
 * lines are changed by the view alone (nativeEditContext.ts takes the input elsewhere). Here the browser types into the
 * row, so equal HTML says nothing about such a row: the next reading of its block draws it anew
 * (viewLayer.ts _finishRenderingInvalidLines replaces the line's node).
 */
const drawnInto = new WeakSet<Element>()
let composingIn: WeakRef<Element> | null = null

export const markBrowserDrawn = (root: Element) => { drawnInto.add(root) }

/** The row an IME is composing in: never drawn anew under it (the composition's end reads the block again). */
export function setComposingRoot(root: Element | null): void {
  composingIn = root && new WeakRef(root)
}

/** The row was rendered: its nodes are the model's again. */
export const clearBrowserDrawn = (root: Element) => { drawnInto.delete(root) }

export const mustDrawAnew = (root: Element) => drawnInto.has(root) && composingIn?.deref() !== root
