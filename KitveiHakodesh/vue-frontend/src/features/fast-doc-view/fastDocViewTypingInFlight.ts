import { nextCharLength, prevCharLength } from './fastDocViewGraphemes'

export interface FastDocViewPlace { block: number; offset: number }

/**
 * Typing sent for one paragraph and not in the service yet: the paragraph's text as that typing left it - or `unknown`
 * once another view's splice over its block or a whole-content change made that text no longer the paragraph's (the
 * flight stays until it lands: until then nothing about that paragraph's drawing is trusted).
 */
export interface FastDocViewTypingFlight { block: number; readonly text: string; /** The paragraph without it. */ readonly was: string; unknown: boolean }

/**
 * Paragraph texts as the typing sent for them left them, until the service has them (knownText lags until then): a key
 * typed into a row whose drawing lost that typing (a relayout drew it from the copy meanwhile) is not typed on top of
 * the stale drawing - it goes to the model, after the sent typing, in order.
 *
 * A flight goes only when its edit settles. Every edit settles: serviceCall throws once its retries end (minutes when
 * the service is gone), and a reload of the session (drawn from the file: allUnknown) never waits for it. Until then
 * only that paragraph's keys take the model path - which queues behind that same edit anyway (edits run in order).
 */
export class FastDocViewTypingInFlight {
  private readonly flights = new Set<FastDocViewTypingFlight>()

  get size(): number { return this.flights.size }

  /** Typing sent for `block`: a newer send replaces an older one still out (its text includes the older's). */
  send(block: number, text: string, was: string): FastDocViewTypingFlight {
    for (const flight of this.flights) if (flight.block === block) {
      was = flight.was
      this.flights.delete(flight)
    }
    const flight: FastDocViewTypingFlight = { block, text, was, unknown: false }
    this.flights.add(flight)
    return flight
  }

  /** The service has it (or refused it): gone, by identity - wherever a splice moved it since. */
  landed(flight: FastDocViewTypingFlight): void { this.flights.delete(flight) }

  /** The flight for `block`: its text, 'unknown' (not to be trusted until it lands), or undefined (none). */
  stateOf(block: number): string | 'unknown' | undefined {
    for (const flight of this.flights) if (flight.block === block) return flight.unknown ? 'unknown' : flight.text
    return undefined
  }

  /** The paragraph's text without what is in flight for it (undefined: nothing is). */
  textWithout(block: number): string | undefined {
    for (const flight of this.flights) if (flight.block === block) return flight.was
    return undefined
  }

  /**
   * Blocks [first, oldLast] became [first, newLast]: a flight past them moves with its block (as the editor's moved()).
   * Inside them the two differ on purpose: moved() clamps a place into the new range, a flight's text cannot be clamped.
   * This view's own splice there drops it - safe: an Enter / join / delete this view drew told the session the
   * paragraphs' texts as drawn (drawLocally - the typing included), and its own undrawn edits are queued after the
   * typing. Another view's splice there marks it unknown, kept until it lands: the drawing and the session's text may
   * both still lack the typing, so keys there go to the model.
   */
  spliced(first: number, oldLast: number, newLast: number, own: boolean): void {
    for (const flight of [...this.flights]) {
      if (flight.block > oldLast) flight.block += newLast - oldLast
      else if (flight.block >= first) {
        if (own) this.flights.delete(flight)
        else { flight.unknown = true; flight.block = Math.min(flight.block, newLast) }
      }
    }
  }

  /** The whole content changed (reopened, replaced) or was drawn from the file again: every flight unknown until it lands. */
  allUnknown(): void { for (const flight of this.flights) flight.unknown = true }

  /** The view goes: nothing lands for it any more. */
  clear(): void { this.flights.clear() }
}

/**
 * The text the page's drawing of a paragraph can be typed on (the editor's drawnTextKnown): the flight's text when typing
 * is in flight, else the session's; only when the drawing shows exactly that text. A flight marked unknown: never.
 */
export function drawnTextMatch(flight: string | 'unknown' | undefined, sessionText: string | undefined, drawn: string | null): string | null {
  if (flight === 'unknown') return null
  const known = flight ?? sessionText
  return known !== undefined && drawn !== null && drawn === known ? known : null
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
  /** The user moved the caret meanwhile: nothing more is done. */
  isMoved: () => boolean
  gaveUp: () => void
}): Promise<void> {
  if (!steps.from || steps.atModel) { steps.domMove(); return }
  const isPlaced = await steps.placeAt(steps.from)
  if (steps.isMoved()) return
  if (isPlaced) { steps.domMove(); return }
  steps.setModel(steps.from)
  steps.caretSoon(steps.from)
  steps.gaveUp()
}
