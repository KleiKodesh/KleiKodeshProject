import { beforeEach, describe, expect, it, vi } from 'vitest'

// Waiting for the index: always on what the service says now, never on the state held from an earlier stream.

type Frame = { isReady: boolean, isIndexing: boolean, isUpdating?: boolean, dbMissing?: boolean, failed?: boolean }
let push: (frame: Frame | null) => void = () => {}
const serviceStream = vi.fn(() => {
  const queue: (Frame | null)[] = []
  let wake = () => {}
  push = (frame) => { queue.push(frame); wake() }
  return (async function* () {
    for (;;) {
      while (!queue.length) await new Promise<void>((resolve) => { wake = resolve })
      const frame = queue.shift()!
      if (!frame) return
      yield frame
    }
  })()
})
vi.mock('@/webview-host/serviceClient', () => ({ serviceStream }))
vi.mock('@/composables/useSearchIndexStatus', () => ({ reportSearchIndexStatus: vi.fn() }))

const always = () => true
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('whenFullTextSearchIndex', () => {
  let status: typeof import('./useFullTextSearchIndexingStatus')
  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    status = await import('./useFullTextSearchIndexingStatus')
  })

  it('does not answer before the first status', async () => {
    const answered = vi.fn()
    void status.whenFullTextSearchIndex(status.isIndexSettled, always).then(answered)
    await aWhile()
    expect(answered).not.toHaveBeenCalled()
    push({ isReady: true, isIndexing: false })
    await aWhile()
    expect(answered).toHaveBeenCalledWith(true)
  })

  it('asks again after the stream ended ready: the index may be replaced since', async () => {
    status.watchFullTextSearchIndexStatus()
    push({ isReady: true, isIndexing: false })
    push(null)
    await aWhile()
    const answered = vi.fn()
    void status.whenFullTextSearchIndex(status.isIndexSearchable, always).then(answered)
    push({ isReady: false, isIndexing: true })
    await aWhile()
    expect(serviceStream).toHaveBeenCalledTimes(2)
    expect(answered).not.toHaveBeenCalled()
    push({ isReady: true, isIndexing: true })
    await aWhile()
    expect(answered).toHaveBeenCalledTimes(1)
  })

  it('goes on after a failed build, which it tells: a later build may succeed', async () => {
    vi.useFakeTimers()
    try {
      const answered = vi.fn()
      const unavailable = vi.fn()
      void status.whenFullTextSearchIndex(status.isIndexSettled, always, unavailable).then(answered)
      push({ isReady: false, isIndexing: false, failed: true })
      push(null)   // the service has nothing more to say
      await vi.advanceTimersByTimeAsync(status.INDEX_ASK_AGAIN_MS - 1)
      expect(unavailable).toHaveBeenCalledTimes(1)
      expect(serviceStream).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(serviceStream).toHaveBeenCalledTimes(2)
      push({ isReady: true, isIndexing: false })
      await vi.advanceTimersByTimeAsync(1)
      expect(answered).toHaveBeenCalledWith(true)
    } finally { vi.useRealTimers() }
  })

  it('is not settled while the index is updated, though it can be searched', async () => {
    const settled = vi.fn()
    void status.whenFullTextSearchIndex(status.isIndexSettled, always).then(settled)
    const searchable = status.whenFullTextSearchIndex(status.isIndexSearchable, always)
    push({ isReady: true, isIndexing: false, isUpdating: true })
    expect(await searchable).toBe(true)
    await aWhile()
    expect(settled).not.toHaveBeenCalled()
    push({ isReady: true, isIndexing: false, isUpdating: false })
    await aWhile()
    expect(settled).toHaveBeenCalledWith(true)
  })

  it('lets go of who does not wait any more', async () => {
    let wanted = true
    const waited = status.whenFullTextSearchIndex(status.isIndexSettled, () => wanted)
    push({ isReady: false, isIndexing: true })
    wanted = false
    push({ isReady: false, isIndexing: true })
    expect(await waited).toBe(false)
  })
})
