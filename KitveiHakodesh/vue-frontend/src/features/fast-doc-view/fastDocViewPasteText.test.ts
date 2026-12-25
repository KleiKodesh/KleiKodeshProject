import { describe, expect, it } from 'vitest'
import { pastedTextLines } from './fastDocViewPasteText'

describe('the lines of a pasted plain text', () => {
  it('drops the last line end alone', () => {
    expect(pastedTextLines('one')).toEqual(['one'])
    expect(pastedTextLines('one\r\n')).toEqual(['one'])
    expect(pastedTextLines('one\ntwo\n')).toEqual(['one', 'two'])
    expect(pastedTextLines('one\n\n')).toEqual(['one', ''])
    expect(pastedTextLines('\none')).toEqual(['', 'one'])
    expect(pastedTextLines('\n')).toEqual([''])
    expect(pastedTextLines('')).toEqual([''])
  })
  it('reads every kind of line break, and leaves out what a document cannot hold', () => {
    expect(pastedTextLines('a\rb\vc' + String.fromCharCode(0x2029) + 'd' + String.fromCharCode(1) + '\te')).toEqual(['a', 'b', 'c', 'd\te'])
  })
})
