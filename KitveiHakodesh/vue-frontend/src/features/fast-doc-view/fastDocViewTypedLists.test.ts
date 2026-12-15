import { describe, expect, it } from 'vitest'
import { LONGEST_TYPED_LIST_MARKER, typedListMarker } from './fastDocViewTypedLists'

describe('a list marker typed as text', () => {
  it.each([
    ['- ', 'bullet:•'], ['* ', 'bullet:•'], ['1. ', 'new=1:number:decimal:%1.'], ['1) ', 'new=1:number:decimal:%1)'],
    ['12. ', 'new=12:number:decimal:%1.'], ['א. ', 'new=1:number:hebrew1:%1.'], ['ב) ', 'new=2:number:hebrew1:%1)'], ['י. ', 'new=10:number:hebrew1:%1.'],
  ])('%j makes %j', (typed, list) => {
    expect(typedListMarker(typed)).toBe(list)
    expect(typed.length).toBeLessThanOrEqual(LONGEST_TYPED_LIST_MARKER)
  })
  it.each(['-', '-- ', '1 ', '1.', '123. ', 'a. ', 'אב. ', ' - ', 'כ. ', '1.  ', ''])('%j is text', (typed) => expect(typedListMarker(typed)).toBeNull())
})
