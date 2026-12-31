// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

vi.mock('@/webview-host/seforimApi', () => ({
  findCatalogCategoryTitles: async () => ['תלמוד בבלי', 'תלמוד'],
  findCatalogBooks: async () => [{ id: 1, title: 'תלמוד' }, { id: 2, title: 'תלמוד קטן' }, { id: 3, title: 'תלמוד קטן' }],
}))
import { atPartAtCaret, useAtBookSuggestions } from './useAtBookSuggestions'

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

describe('useAtBookSuggestions', () => {
  it('lists the categories first, then the books, a shared name once; a pick writes the category', async () => {
    vi.useFakeTimers()
    const input = document.createElement('input')
    document.body.append(input)
    const query = ref('')
    const at = useAtBookSuggestions(query, ref(input))
    input.focus()
    input.value = 'אמר רבא @תלמ'
    query.value = input.value
    await nextTick()
    await vi.advanceTimersByTimeAsync(200)
    expect(at.open.value).toBe(true)
    expect(at.suggestions.value).toEqual(['תלמוד בבלי', 'תלמוד', 'תלמוד קטן'])
    expect(at.suggestions.value.map(at.isCategory)).toEqual([true, true, false])
    at.select('תלמוד בבלי')
    expect(query.value).toBe('אמר רבא @תלמוד בבלי')
    vi.useRealTimers()
  })
})
