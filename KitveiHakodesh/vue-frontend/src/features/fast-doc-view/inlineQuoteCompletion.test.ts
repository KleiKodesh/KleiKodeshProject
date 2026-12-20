import { describe, expect, it, vi } from 'vitest'
import { acceptNextWordLength, ghostTextFor, InlineQuoteCompletion, type InlineCompletionShown } from './inlineQuoteCompletion'

describe('ghostTextFor', () => {
  it('joins the words after a space', () => {
    expect(ghostTextFor('אמר רבי ', ['יוחנן', 'משום'])).toBe('יוחנן משום')
  })
  it('shows only the rest of a word typed in part', () => {
    expect(ghostTextFor('אמר רבי יוח', ['יוחנן', 'משום'])).toBe('נן משום')
  })
  it('shows nothing for no words, or a first word that does not continue the typed part', () => {
    expect(ghostTextFor('אמר ', [])).toBe('')
    expect(ghostTextFor('אמר רבי יוח', ['שמעון'])).toBe('')
  })
})

describe('acceptNextWordLength (VS Code acceptNextWord)', () => {
  it('takes the word at the start', () => expect(acceptNextWordLength('נן משום')).toBe(2))
  it('takes only the leading space before a word', () => expect(acceptNextWordLength(' משום רבי')).toBe(1))
  it('takes all of a last word', () => expect(acceptNextWordLength('משום')).toBe(4))
})

function rig(answer: (text: string) => { words: string[]; text: string }) {
  const timers: (() => void)[] = []
  const shows: (InlineCompletionShown | null)[] = []
  let text: string | null = 'אמר רבי '
  const fetch = vi.fn(async (sent: string, _signal: AbortSignal) => answer(sent))
  const completion = new InlineQuoteCompletion({
    readText: async () => text,
    fetch,
    show: (shown) => shows.push(shown),
    setTimer: (run) => { timers.push(run); return timers.length },
    clearTimer: (handle) => { timers[(handle as number) - 1] = () => {} },
  })
  const fire = async () => { const run = timers.pop(); run?.(); await new Promise((resolve) => setTimeout(resolve, 0)) }
  return { completion, fetch, shows, fire, setText: (next: string | null) => { text = next }, timers }
}

describe('InlineQuoteCompletion', () => {
  it('debounces: only the last change fetches, and shows its ghost', async () => {
    const r = rig((text) => ({ words: ['יוחנן'], text }))
    r.completion.changed('א')
    r.completion.changed('ב')
    await r.fire()
    expect(r.fetch).toHaveBeenCalledTimes(1)
    expect(r.completion.current).toEqual({ text: 'אמר רבי ', ghost: 'יוחנן' })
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
    expect(r.completion.current).toEqual({ text: 'אמר רבי יו', ghost: 'חנן משום' })
    expect(r.timers.length).toBe(0)   // no timer set: no request
    r.completion.changed('x')
    expect(r.completion.current).toBeNull()
  })

  it('Tab takes all; Ctrl+Right takes a word and keeps the rest', async () => {
    const r = rig((text) => ({ words: ['יוחנן', 'משום'], text }))
    r.completion.changed(null)
    await r.fire()
    expect(r.completion.takeNextWord()).toBe('יוחנן')
    expect(r.completion.current?.ghost).toBe(' משום')
    expect(r.completion.takeNextWord()).toBe(' ')
    expect(r.completion.takeAll()).toBe('משום')
    expect(r.completion.current).toBeNull()
  })

  it('shows nothing where no text is read (a selection, text after the caret)', async () => {
    const r = rig((text) => ({ words: ['יוחנן'], text }))
    r.setText(null)
    r.completion.changed(null)
    await r.fire()
    expect(r.fetch).not.toHaveBeenCalled()
  })
})
