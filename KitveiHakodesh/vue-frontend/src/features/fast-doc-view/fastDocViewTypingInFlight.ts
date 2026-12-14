import { nextCharLength, prevCharLength } from './fastDocViewGraphemes'

export interface FastDocViewPlace { block: number; offset: number }

/** Typing sent for one paragraph and not in the service yet: the paragraph's text as that typing left it. */
export interface FastDocViewTypingFlight { block: number; readonly text: string }

/**
 * Paragraph texts as the typing sent for them left them, until the service has them (knownText lags until then): a key
 * typed into a row whose drawing lost that typing (a relayout drew it from the copy meanwhile) is not typed on top of
 * the stale drawing - it goes to the model, after the sent typing, in order.
 */
export class FastDocViewTypingInFlight {
  private readonly flights = new Set<FastDocViewTypingFlight>()

  get size(): number { return this.flights.size }

  /** Typing sent for `block`: a newer send replaces an older one still out (its text includes the older's). */
  send(block: number, text: string): FastDocViewTypingFlight {
    for (const flight of this.flights) if (flight.block === block) this.flights.delete(flight)
    const flight: FastDocViewTypingFlight = { block, text }
    this.flights.add(flight)
    return flight
  }

  /** The service has it (or refused it): gone, by identity - wherever a splice moved it since. */
  landed(flight: FastDocViewTypingFlight): void { this.flights.delete(flight) }

  textOf(block: number): string | undefined {
    for (const flight of this.flights) if (flight.block === block) return flight.text
    return undefined
  }

  /**
   * Blocks [first, oldLast] became [first, newLast]: a flight past them moves with its block. One inside them is
   * dropped, which is safe: an Enter / join / delete this view drew there told the session the paragraphs' texts as
   * drawn (drawLocally - the typing included), and any other splice comes from an edit queued after the typing, so the
   * text read for those blocks afterwards holds the typing; until it is read, knownText is unknown and keys go to the
   * model (in order) - never onto a stale drawing.
   */
  spliced(first: number, oldLast: number, newLast: number): void {
    for (const flight of [...this.flights]) {
      if (flight.block > oldLast) flight.block += newLast - oldLast
      else if (flight.block >= first) this.flights.delete(flight)
    }
  }

  /** Blocks drawn again from the file by something other than this page's typing (an undo, another view): dropped. */
  redrawn(first: number, last: number): void {
    for (const flight of [...this.flights]) if (flight.block >= first && flight.block <= last) this.flights.delete(flight)
  }

  clear(): void { this.flights.clear() }
}

/**
 * A character step from `from`, as VS Code's MoveOperations.leftPosition / rightPosition (cursorMoveOperations.ts): one
 * grapheme (strings.ts prevCharLength / nextCharLength - a letter with its points is one step); at a paragraph's edge the
 * previous paragraph's end / the next one's start; at the document's edges it stays. Null when a paragraph's text is not
 * known here (`textOf` undefined): the drawn rows decide then.
 */
export function characterStep(from: FastDocViewPlace, forward: boolean, textOf: (block: number) => string | undefined, blockCount: number): FastDocViewPlace | null {
  const text = textOf(from.block)
  if (text === undefined) return null
  if (forward) {
    if (from.offset < text.length) return { block: from.block, offset: from.offset + nextCharLength(text, from.offset) }
    if (from.block + 1 >= blockCount) return from
    return textOf(from.block + 1) === undefined ? null : { block: from.block + 1, offset: 0 }
  }
  if (from.offset > 0) return { block: from.block, offset: from.offset - prevCharLength(text, from.offset) }
  if (from.block === 0) return from
  const previous = textOf(from.block - 1)
  return previous === undefined ? null : { block: from.block - 1, offset: previous.length }
}

/**
 * A move over the drawn rows taken in turn: from the model's caret. When the drawn caret is elsewhere it is placed at
 * the model's caret first; if its row is never drawn (a hidden window: no frames), the move is not made - the model
 * caret stays where the inputs left it, and its placing is tried again (caretSoon) so the next key finds it.
 */
export async function moveOverDrawnRows(steps: {
  from: FastDocViewPlace | null
  atModel: boolean
  placeAt: (place: FastDocViewPlace) => Promise<boolean>
  domMove: () => void
  setModel: (place: FastDocViewPlace) => void
  caretSoon: (place: FastDocViewPlace) => void
  gaveUp: () => void
}): Promise<void> {
  if (!steps.from || steps.atModel) { steps.domMove(); return }
  if (await steps.placeAt(steps.from)) { steps.domMove(); return }
  steps.setModel(steps.from)
  steps.caretSoon(steps.from)
  steps.gaveUp()
}
