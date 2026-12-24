import type { FastDocViewRunFormat } from '@/webview-host/notebooksApi'

/** A run format over what the text has: `clear`: over plain text. */
export interface PendingFormat { format: FastDocViewRunFormat; clear: boolean }

/** `first`, then `second` on it. */
export function withPending(first: PendingFormat | null, second: PendingFormat | null): PendingFormat | null {
  if (!first || !second || second.clear) return second ?? first
  const format = { ...first.format, ...second.format }
  // a size takes the steps before it away; steps go on the size and the steps before them
  if (second.format.fontSizeHalfPoints && !second.format.growSteps) delete format.growSteps
  else if (first.format.growSteps && second.format.growSteps) format.growSteps = first.format.growSteps + second.format.growSteps
  return { format, clear: first.clear }
}

export interface SentPlace { block: number; offset: number }
export interface SentFormat {
  /** The block whose drawing tells that the format is drawn, by its number now. */
  seen: () => number
  /** Drawn, or not made. */
  done: () => void
}

/**
 * A place that moves with the text: the block it was put in, as the blocks [first, last] it is drawn in now, and its text then.
 * `isJoined`: the paragraph after it was joined to it, what stands after its text is not typed there.
 */
interface Edge { first: number; last: number; offset: number; text: string | null; isJoined?: boolean }

/**
 * The run formats sent and not drawn yet. A command decides on them (Bold pressed twice at once: on, then off) and the ribbon
 * shows them, not the drawing, which follows once the service answers. LibreOffice has the first press in the model when the
 * second comes: txtattr.cxx SwTextShell::ExecCharAttr (super / subscript, underline, small caps) reads GetCurAttr and sets the
 * attribute in the command itself.
 *
 * Their places follow the text typed meanwhile (VS Code: decorations move with the edits, intervalTree.ts nodeAcceptEdit): an
 * Enter or a join by `spliced`, letters by what is new in the edge's own paragraph, looked at only when a format is asked for.
 * `textOf`: a block's text as drawn, null when it is not drawn.
 */
export function createSentFormats(textOf: (block: number) => string | null, changed: () => void) {
  let sent: (PendingFormat & { start: Edge; end: Edge; seen: Edge })[] = []
  const edgeAt = ({ block, offset }: SentPlace): Edge => ({ first: block, last: block, offset, text: textOf(block) })

  function placeOf({ first, last, offset, text, isJoined }: Edge): SentPlace {
    const texts = text === null ? [] : Array.from({ length: last - first + 1 }, (_, index) => textOf(first + index))
    if (text === null || texts.includes(null)) return { block: first, offset }
    const now = texts.join('\n')
    let same = 0, tail = 0
    const shorter = Math.min(text.length, now.length)
    while (same < shorter && text[same] === now[same]) same++
    while (tail < shorter - same && text[text.length - 1 - tail] === now[now.length - 1 - tail]) tail++
    // joined: its old text stands on, whatever was typed at one place of it
    const typed = isJoined ? now.indexOf(text.slice(same), same) - same : 0
    if (typed > 0) return { block: first, offset: offset >= same ? offset + typed : offset }
    let at = !isJoined && offset >= text.length - tail ? now.length - (text.length - offset) : Math.min(offset, same)
    let block = first
    for (const one of texts) {
      if (at <= one!.length || block === last) break
      at -= one!.length + 1
      block++
    }
    return { block, offset: at }
  }
  const compare = (a: SentPlace, b: SentPlace) => (a.block === b.block ? 0 : a.block - b.block) || a.offset - b.offset

  return {
    /** `seen`: the block of the format's range that is drawn now. */
    add(start: SentPlace, end: SentPlace, format: FastDocViewRunFormat, clear = false, seen = start.block): SentFormat {
      const one = { start: edgeAt(start), end: edgeAt(end), seen: { first: seen, last: seen, offset: 0, text: null }, format, clear }
      sent.push(one)
      return {
        seen: () => one.seen.first,
        done: () => {
          if (!sent.includes(one)) return
          sent = sent.filter((other) => other !== one)
          changed()
        },
      }
    },
    /** Blocks [first, oldLast] are [first, newLast] now. */
    spliced(first: number, oldLast: number, newLast: number): void {
      if (oldLast === newLast) return
      const shift = newLast - oldLast
      for (const one of sent)
        for (const edge of [one.start, one.end, one.seen]) {
          const isIn = edge.last >= first && edge.first <= oldLast
          if (isIn && shift < 0 && oldLast > edge.last) edge.isJoined = true
          edge.first = edge.first > oldLast ? edge.first + shift : isIn ? Math.min(edge.first, first) : edge.first
          edge.last = edge.last > oldLast ? edge.last + shift : isIn ? Math.max(edge.first, newLast) : edge.last
        }
    },
    /** An undo: what the drawing will show is not known from here. */
    forget(): void {
      if (!sent.length) return
      sent = []
      changed()
    },
    /** What the first character of [start, end) gets, a caret the text before it. */
    at(start: SentPlace, end: SentPlace): PendingFormat | null {
      const isCaret = compare(start, end) === 0
      let pending: PendingFormat | null = null
      for (const one of sent) {
        const first = placeOf(one.start), last = placeOf(one.end)
        const from = compare(start, first), to = compare(start, last)
        if (compare(first, last) === 0 ? isCaret && from === 0 : isCaret ? from > 0 && to <= 0 : from >= 0 && to < 0) pending = withPending(pending, one)
      }
      return pending
    },
  }
}
