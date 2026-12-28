/**
 * A paragraph's text with one letter (THING) for each thing that has a place and no letter and is seen there: a picture, a note's mark. What goes by words reads this
 * one, as LibreOffice's break iterator reads the text with the character such a thing has in it (swcrsr.cxx SwCursor::GoNextWordWT, GoPrevWordWT).
 * What draws nothing is not in it: the caret stops at no side of it.
 */
import { THING, type ThingInText } from '@/features/notebooks/notebookDomText'

interface PlaceInText { offset: number; places?: number }

export class TextWithThings {
  readonly text: string

  /** `things`: all of `plain`'s, in order (thingsInText). */
  constructor(plain: string, private readonly things: readonly ThingInText[]) {
    let text = '', from = 0
    for (const { offset, isSeen } of things) if (isSeen) { text += plain.slice(from, offset) + THING; from = offset }
    this.text = text + plain.slice(from)
  }

  /** Where `place` of the paragraph is in this text. */
  indexOf({ offset, places = 0 }: PlaceInText): number {
    let index = offset, here = 0
    for (const thing of this.things) {
      if (thing.offset > offset || (thing.offset === offset && here++ >= places)) break
      if (thing.isSeen) index++
    }
    return index
  }

  /** The place of the paragraph at `index` of this text; `places` only where something stands. */
  placeAt(index: number): { offset: number; places?: number } {
    let before = 0
    for (const { offset, isSeen } of this.things) if (isSeen && offset + before < index) before++
    const offset = index - before, here = this.things.filter((thing) => thing.offset === offset)
    if (here.length === 0) return { offset }
    let seen = before - this.things.filter((thing) => thing.isSeen && thing.offset < offset).length, places = 0
    while (seen > 0) if (here[places++]!.isSeen) seen--
    return { offset, places }
  }

  /** The seen thing that is the letter at `index`; undefined: the letter there is the paragraph's own. */
  thingAt(index: number): ThingInText | undefined {
    if (this.text[index] !== THING) return undefined
    let left = 0
    for (let at = 0; at < index; at++) if (this.text[at] === THING) left++
    return this.things.filter((thing) => thing.isSeen)[left]
  }
}
