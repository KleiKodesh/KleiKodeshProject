/**
 * The text roots the browser itself typed in since they were drawn: only these can show a text their HTML does not hold.
 * (VS Code draws every key itself, so its lines never do: viewLines.ts ViewLines.onLinesChanged marks the changed lines alone.)
 */
const typedRoots = new WeakMap<Element, { isHeld: () => boolean; replaced: () => void }>()

/**
 * The browser types in `root`; `isHeld`: that typing is not in the file yet (buffered, in flight, or being composed); `replaced`: called
 * when our own code replaced its nodes, moved it or took it out (an IME composing in it is gone then).
 */
export function rootTypedInto(root: Element, isHeld: () => boolean, replaced: () => void = () => {}): void {
  typedRoots.set(root, { isHeld, replaced })
}

/**
 * Told by whoever replaced the nodes of `root`, moved it or took it out, right then (FastDocViewBlock, the Pages view) - never for what
 * the browser's own editing takes out: an IME goes on after that.
 */
export function rootReplaced(root: Element): void {
  typedRoots.get(root)?.replaced()
}

/** `root` shows its HTML again. */
export function rootDrawn(root: Element): void {
  typedRoots.delete(root)
}

/** The browser typed in `root`, and the editor holds none of it any more: what is read from the file is the truth. */
export function isTypedRootLetGo(root: Element): boolean {
  return typedRoots.get(root)?.isHeld() === false
}
