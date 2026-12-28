import { describe, expect, it } from 'vitest'
import { THING, type ThingInText } from '@/features/notebooks/notebookDomText'
import { TextWithThings } from './fastDocViewTextWithThings'
import { deleteWordLeftFrom, deleteWordRightTo, wordLeft, wordRight } from './fastDocViewWordOperations'

/** '*' seen, '-' draws nothing, '#' seen and not taken. */
function made(drawn: string): TextWithThings {
  const things: ThingInText[] = []
  let text = ''
  for (const letter of drawn) if ('*-#'.includes(letter)) things.push({ offset: text.length, isSeen: letter !== '-', isKept: letter === '#' }); else text += letter
  return new TextWithThings(text, things)
}

describe('a text with a letter for each thing without one', () => {
  it('every place goes there and back; what draws nothing is behind the caret', () => {
    const text = made('ab*-*cd-')
    expect(text.text).toBe(`ab${THING}${THING}cd`)
    expect(Array.from({ length: 7 }, (_, index) => text.placeAt(index))).toEqual([{ offset: 0 }, { offset: 1 }, { offset: 2, places: 0 }, { offset: 2, places: 1 }, { offset: 2, places: 3 }, { offset: 3 }, { offset: 4, places: 0 }])
    for (let index = 0; index < 7; index++) expect(text.indexOf(text.placeAt(index))).toBe(index)
    expect(text.indexOf({ offset: 2, places: 2 })).toBe(3)
  })
  it('knows which thing is at a letter', () => {
    const text = made('a*b#')
    expect([0, 1, 2, 3].map((index) => text.thingAt(index)?.isKept)).toEqual([undefined, false, undefined, true])
  })
})

/** Where LibreOffice 24.2 stops and deletes to, asked of it (docs/CARET-PLACES-DESIGN.md), '*' a picture; the one difference is VS Code's: spaces ahead of a Ctrl+Delete go alone. */
describe('words beside a picture', () => {
  const at = (drawn: string) => ({ text: made(drawn.replace('|', '')).text, from: made(drawn.slice(0, drawn.indexOf('|'))).text.length })
  const stops = (drawn: string, forward: boolean) => {
    const text = made(drawn).text, found: number[] = []
    for (let offset = forward ? 0 : text.length; forward ? offset < text.length : offset > 0;)
      found.push(offset = (forward ? wordRight({ block: 0, offset }, () => text, 1) : wordLeft({ block: 0, offset }, () => text))!.offset)
    return found
  }
  it('a move stops on both sides of each', () => {
    expect(stops('ab**gh', true)).toEqual([2, 3, 4, 6])
    expect(stops('ab**gh', false)).toEqual([4, 3, 2, 0])
  })
  it('Ctrl+Backspace', () => {
    const left = (drawn: string) => { const { text, from } = at(drawn); return text.slice(deleteWordLeftFrom(text, from), from).split(THING).join('*') }
    expect(['ab * |', 'ab *|', 'ab*cd|', 'ab**|', 'ab*  |'].map(left)).toEqual(['* ', '*', 'cd', '*', '  '])
  })
  it('Ctrl+Delete', () => {
    const right = (drawn: string) => { const { text, from } = at(drawn); return text.slice(from, deleteWordRightTo(text, from)).split(THING).join('*') }
    expect(['ab|* cd', '|ab*cd', 'ab| * gh', 'ab|**'].map(right)).toEqual(['*', 'ab', ' ', '*'])
  })
})
