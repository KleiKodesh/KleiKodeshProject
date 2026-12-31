// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import type { FastDocViewApi } from '@/webview-host/fastDocViewApi'
import { useFastDocViewFileWatch } from './useFastDocViewFileWatch'

type Ask = { id: string; seen: string; signal: AbortSignal; answer: (changed: boolean) => void; fail: (error: Error) => void }

function setup() {
  const asks: Ask[] = []
  const api = {
    watchFile: (id: string, seen: string, signal: AbortSignal) => new Promise<{ changed: boolean; stamp: string }>((done, fail) => {
      asks.push({ id, seen, signal, answer: (changed) => done({ changed, stamp: changed ? 'stamp' : '' }), fail })
      signal.addEventListener('abort', () => fail(new Error('aborted')))
    }),
  } as unknown as FastDocViewApi
  const id = ref<string | undefined>('doc1')
  const changed = vi.fn(async (_id: string) => {})
  const scope = effectScope()
  scope.run(() => useFastDocViewFileWatch({ api, documentId: () => id.value, changed, hostWindow: window }))
  return { asks, id, changed, scope }
}
const settle = () => vi.advanceTimersByTimeAsync(0)

describe('useFastDocViewFileWatch', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('tells of a change, and asks again after a quiet answer', async () => {
    const { asks, changed, scope } = setup()
    asks[0]!.answer(false)
    await settle()
    expect(changed).not.toHaveBeenCalled()
    expect(asks).toHaveLength(2)
    asks[1]!.answer(true)
    await settle()
    expect(changed).toHaveBeenCalledTimes(1)
    expect(asks).toHaveLength(2)      // the same copy still: not at once
    await vi.advanceTimersByTimeAsync(2000)
    expect(asks).toHaveLength(3)
    expect(asks.map((ask) => ask.seen)).toEqual(['', '', 'stamp'])      // a file that does not open is not opened over and over
    scope.stop()
  })

  it('follows the copy shown, and stops with the page', async () => {
    const { asks, id, scope } = setup()
    id.value = 'doc2'
    await nextTick()
    await settle()
    expect(asks.map((ask) => ask.id)).toEqual(['doc1', 'doc2'])
    expect(asks[0]!.signal.aborted).toBe(true)
    scope.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asks[1]!.signal.aborted).toBe(true)
    expect(asks).toHaveLength(2)
  })

  it('looks at once when the window gets the focus', async () => {
    const { asks, scope } = setup()
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(asks).toHaveLength(2)
    expect(asks[0]!.signal.aborted).toBe(true)
    scope.stop()
  })

  it('rests after a failure', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { asks, scope } = setup()
    asks[0]!.fail(new Error('service down'))
    await vi.advanceTimersByTimeAsync(4000)
    expect(asks).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1000)
    expect(asks).toHaveLength(2)
    scope.stop()
    error.mockRestore()
  })
})
