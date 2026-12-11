import { describe, expect, it, vi } from 'vitest'

vi.mock('@/webview-host/seforimApi', () => ({ findCatalogBooks: async () => [] }))
import { atPartAtCaret } from './useAtBookSuggestions'

describe('atPartAtCaret', () => {
  it('finds the typed book name after the last @, caret at the end', () => {
    const q = 'כה תאמר @בית אה'
    expect(atPartAtCaret(q, q.length)).toEqual({ start: q.indexOf('@') + 1, text: 'בית אה' })
  })
  it('skips spaces after @ and completes the last of several @ parts', () => {
    const q = 'כי ביצחק @רשי @  רמ'
    expect(atPartAtCaret(q, q.length)).toEqual({ start: q.length - 2, text: 'רמ' })
  })
  it('none without @, with nothing typed after it, or with the caret before the end', () => {
    expect(atPartAtCaret('כה תאמר', 7)).toBeNull()
    expect(atPartAtCaret('כה תאמר @ ', 10)).toBeNull()
    expect(atPartAtCaret('כה תאמר @בית', 3)).toBeNull()
  })
})
