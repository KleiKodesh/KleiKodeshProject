import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'

/** A run format over what the text has: `clear`: over plain text. */
export interface PendingFormat { format: FastDocViewRunFormat; clear: boolean }

/** `first`, then `second` on it. */
export function withPending(first: PendingFormat | null, second: PendingFormat | null): PendingFormat | null {
  if (!first || !second || second.clear) return second ?? first
  return { format: { ...first.format, ...second.format }, clear: first.clear }
}

/**
 * The run formats sent and not drawn yet. A command decides on them (Bold pressed twice at once: on, then off) and the ribbon
 * shows them, not the drawing, which follows once the service answers. LibreOffice has the first press in the model when the
 * second comes: txtattr.cxx SwTextShell::ExecCharAttr reads GetCurAttr and sets the attribute in the command itself.
 */
export function createSentFormats<P>(compare: (a: P, b: P) => number, changed: () => void) {
  let sent: (PendingFormat & { start: P; end: P })[] = []
  return {
    /** Returns what takes it out again: drawn, or not made. */
    add(start: P, end: P, format: FastDocViewRunFormat, clear = false): () => void {
      const one = { start, end, format, clear }
      sent.push(one)
      return () => {
        if (!sent.includes(one)) return
        sent = sent.filter((other) => other !== one)
        changed()
      }
    },
    /** An undo: what the drawing will show is not known from here. */
    forget(): void {
      if (!sent.length) return
      sent = []
      changed()
    },
    /** What the first character of [start, end) gets, a caret the text before it. */
    at(start: P, end: P): PendingFormat | null {
      const isCaret = compare(start, end) === 0
      let pending: PendingFormat | null = null
      for (const one of sent) {
        const from = compare(start, one.start), to = compare(start, one.end)
        if (compare(one.start, one.end) === 0 ? isCaret && from === 0 : isCaret ? from > 0 && to <= 0 : from >= 0 && to < 0) pending = withPending(pending, one)
      }
      return pending
    },
  }
}
