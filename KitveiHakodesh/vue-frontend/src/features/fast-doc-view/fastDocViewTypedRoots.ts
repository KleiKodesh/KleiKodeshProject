/**
 * The text roots the browser itself typed in since they were drawn: only these can show a text their HTML does not hold.
 * (VS Code draws every key itself, so its lines never do: viewLines.ts ViewLines.onLinesChanged marks the changed lines alone.)
 */
const typedRoots = new WeakMap<Element, () => boolean>()

/** The browser types in `root`; `isHeld`: that typing is not in the file yet (buffered, in flight, or being composed). */
export function rootTypedInto(root: Element, isHeld: () => boolean): void {
  typedRoots.set(root, isHeld)
}

/** `root` shows its HTML again. */
export function rootDrawn(root: Element): void {
  typedRoots.delete(root)
}

/** The browser typed in `root`, and the editor holds none of it any more: what is read from the file is the truth. */
export function isTypedRootLetGo(root: Element): boolean {
  return typedRoots.get(root)?.() === false
}
