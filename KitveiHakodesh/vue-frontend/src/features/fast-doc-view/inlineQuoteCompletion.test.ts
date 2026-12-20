import { describe, expect, it, vi } from 'vitest'
import { acceptNextWordLength, ghostOf, InlineQuoteCompletion, matchesSubString, type CaretText, type InlineCompletionShown } from './inlineQuoteCompletion'

describe('matchesSubString (filters.ts)', () => {
  it('finds the characters in order', () => expect(matchesSubString('אשת', 'אשית ברא')).toEqual([0, 1, 3]))
  it('null when one is missing or out of order', () => {
    expect(matchesSubString('תא', 'אשית')).toBeNull()
    expect(matchesSubString('אשיתא', 'אשית')).toBeNull()
  })
  it('an empty word matches', () => expect(matchesSubString('', 'abc')).toEqual([]))
})

describe('ghostOf (inlineCompletionIsVisible + computeGhostText, subwordSmart)', () => {
  it('at a paragraph end: the words after a space, the rest of a word typed in part', () => {
    expect(ghostOf('אמר רבי ', '', 'יוחנן משום', 8)).toEqual({ parts: [{ offset: 0, text: 'יוחנן משום' }], replaced: 0, text: 'יוחנן משום' })
    expect(ghostOf('אמר רבי יוח', '', 'יוחנן משום', 8)?.parts).toEqual([{ offset: 0, text: 'נן משום' }])
  })
  it('mid-paragraph before a space: shown at the caret, the text after it pushed along', () => {
    expect(ghostOf('אמר רבי יוח', ' ועוד', 'יוחנן משום', 8)).toEqual({ parts: [{ offset: 0, text: 'נן משום' }], replaced: 0, text: 'נן משום' })
  })
  it('mid-word: the letters after the caret are kept, the ghost goes where the suggestion adds', () => {
    // typed "יוח", the line has "נן" after the caret: only " משום" is added, after the word
    expect(ghostOf('אמר רבי יוח', 'נן ועוד', 'יוחנן משום', 8)).toEqual({ parts: [{ offset: 2, text: ' משום' }], replaced: 2, text: 'נן משום' })
    // letters after the caret that are a subsequence: parts between them
    expect(ghostOf('רבי י', 'נן', 'יוחנן', 4)?.parts).toEqual([{ offset: 0, text: 'וח' }])
  })
  it('none where VS Code shows none', () => {
    expect(ghostOf('אמר רבי יוח', 'זה', 'יוחנן משום', 8)).toBeNull()      // the word after is not in the suggestion
    expect(ghostOf('אמר רבי שמ', '', 'יוחנן', 8)).toBeNull()              // the typed part does not start it
    expect(ghostOf('רבי יוחנן', '', 'יוחנן', 4)).toBeNull()               // all typed: nothing left
  })
})

describe('acceptNextWordLength (VS Code acceptNextWord)', () => {
  it('takes the word at the start', () => expect(acceptNextWordLength('נן משום')).toBe(2))
  it('takes only the leading space before a word', () => expect(acceptNextWordLength(' משום רבי')).toBe(1))
  it('takes all of a last word', () => expect(acceptNextWordLength('משום')).toBe(4))
})

function rig(answer: (text: string) => { words: string[]; text: string }, around: CaretText | null = { before: 'אמר רבי ', after: '' }) {
  const timers: (() => void)[] = []
  const shows: (InlineCompletionShown | null)[] = []
  let text = around
  const fetch = vi.fn(async (sent: string, _signal: AbortSignal) => answer(sent))
  const completion = new InlineQuoteCompletion({
    readText: async () => text,
    fetch,
    show: (shown) => shows.push(shown),
    setTimer: (run) => { timers.push(run); return timers.length },
    clearTimer: (handle) => { timers[(handle as number) - 1] = () => {} },
  })
  const fire = async () => { const run = timers.pop(); run?.(); await new Promise((resolve) => setTimeout(resolve, 0)) }
  return { completion, fetch, shows, fire, setText: (next: CaretText | null) => { text = next }, timers }
}
const ghost = (shown: InlineCompletionShown | null) => shown?.parts.map((part) => part.text).join('|') ?? null

describe('InlineQuoteCompletion', () => {
  it('debounces: only the last change fetches, and shows its ghost', async () => {
    const r = rig((text) => ({ words: ['יוחנן'], text }))
    r.completion.changed('א')
    r.completion.changed('ב')
    await r.fire()
    expect(r.fetch).toHaveBeenCalledTimes(1)
    expect(r.fetch.mock.calls[0]![0]).toBe('אמר רבי ')
    expect(ghost(r.completion.current)).toBe('יוחנן')
  })

  it('drops a stale answer (the echoed text differs)', async () => {
    const r = rig(() => ({ words: ['יוחנן'], text: 'other' }))
    r.completion.changed(null)
    await r.fire()
    expect(r.completion.current).toBeNull()
  })

  it('a new change aborts the request in flight', async () => {
    let signal: AbortSignal | null = null
    let finish!: (value: { words: string[]; text: string }) => void
    const r = rig(() => ({ words: [], text: '' }))
    r.fetch.mockImplementationOnce((_text, s) => { signal = s; return new Promise((resolve) => { finish = resolve }) })
    r.completion.changed(null)
    await r.fire()
    r.completion.changed(null)
    expect(signal!.aborted).toBe(true)
    finish({ words: ['יוחנן'], text: 'אמר רבי ' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(r.completion.current).toBeNull()
  })

  it('typing the ghost\'s letters keeps the rest, no new request', async () => {
    const r = rig((text) => ({ words: ['יוחנן', 'משום'], text }))
    r.completion.changed(null)
    await r.fire()
    r.completion.changed('י')
    r.completion.changed('ו')
    expect(ghost(r.completion.current)).toBe('חנן משום')
    expect(r.completion.current?.before).toBe('אמר רבי יו')
    expect(r.timers.length).toBe(0)   // no timer set: no request
    r.completion.changed('x')
    expect(r.completion.current).toBeNull()
  })

  it('Tab takes all; Ctrl+Right takes a word and keeps the rest', async () => {
    const r = rig((text) => ({ words: ['יוחנן', 'משום'], text }))
    r.completion.changed(null)
    await r.fire()
    expect(r.completion.takeNextWord()).toEqual({ skip: 0, replaced: 0, text: 'יוחנן' })
    expect(ghost(r.completion.current)).toBe(' משום')
    expect(r.completion.takeNextWord()).toEqual({ skip: 0, replaced: 0, text: ' ' })
    expect(r.completion.takeAll()).toEqual({ skip: 0, replaced: 0, text: 'משום' })
    expect(r.completion.current).toBeNull()
  })

  it('mid-line: shows where it fits; Tab replaces the word\'s rest; Ctrl+Right steps over the kept letters', async () => {
    const r = rig((text) => ({ words: ['יוחנן', 'משום'], text }), { before: 'רבי יוח', after: 'נן ועוד' })
    r.completion.changed(null)
    await r.fire()
    expect(r.completion.current?.parts).toEqual([{ offset: 2, text: ' משום' }])
    expect(r.completion.takeNextWord()).toEqual({ skip: 2, replaced: 0, text: ' ' })
    expect(r.completion.current?.parts).toEqual([{ offset: 0, text: 'משום' }])
    expect(r.completion.takeAll()).toEqual({ skip: 0, replaced: 0, text: 'משום' })
  })

  it('mid-line where it does not fit: nothing shown', async () => {
    const r = rig((text) => ({ words: ['יוחנן'], text }), { before: 'רבי יוח', after: 'זה' })
    r.completion.changed(null)
    await r.fire()
    expect(r.completion.current).toBeNull()
  })

  it('shows nothing where no text is read (a selection)', async () => {
    const r = rig((text) => ({ words: ['יוחנן'], text }), null)
    r.completion.changed(null)
    await r.fire()
    expect(r.fetch).not.toHaveBeenCalled()
  })
})
