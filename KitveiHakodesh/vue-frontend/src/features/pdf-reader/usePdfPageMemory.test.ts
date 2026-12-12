import { describe, expect, it, vi } from 'vitest'
import { ref, shallowRef } from 'vue'
import { usePdfPageMemory } from './usePdfPageMemory'

// The pages are drawn in the app window's document; doc.cleanup() makes PDF.js forget it (FontLoader.clear).
describe('usePdfPageMemory idle cleanup', () => {
  function setup(cleanupResult: () => Promise<void>) {
    const handlers = new Map<string, () => void>()
    const eventBus = { on: (name: string, fn: () => void) => handlers.set(name, fn) }
    const windowDocument = { id: 'the window the pages are drawn in' } as unknown as Document
    const container = ref({ ownerDocument: windowDocument, addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as HTMLElement)
    const queue: { idleCleanupDelay?: number; onIdle?: () => void } = {}
    const viewer = shallowRef({ cleanup: vi.fn(), renderingQueue: queue })
    const calls: string[] = []
    const doc = {
      cleanup: vi.fn(() => { calls.push('cleanup'); return cleanupResult() }),
      useFontsIn: vi.fn(() => { calls.push('useFontsIn') }),
    }
    usePdfPageMemory(container as never, eventBus as never, viewer as never, shallowRef(doc) as never)
    handlers.get('pagesinit')!()
    return { queue, doc, windowDocument, calls }
  }

  it('registers the drawing window for fonts again after the document cleanup', async () => {
    const { queue, doc, windowDocument, calls } = setup(() => Promise.resolve())
    queue.onIdle!()
    await Promise.resolve(); await Promise.resolve()
    expect(doc.useFontsIn).toHaveBeenCalledWith(windowDocument)
    expect(calls).toEqual(['cleanup', 'useFontsIn'])
  })

  it('leaves the registration alone when the cleanup is refused (nothing was cleared)', async () => {
    const { queue, doc } = setup(() => Promise.reject(new Error('Page 3 is currently rendering')))
    queue.onIdle!()
    await new Promise((r) => setTimeout(r, 0))
    expect(doc.useFontsIn).not.toHaveBeenCalled()
  })
})
