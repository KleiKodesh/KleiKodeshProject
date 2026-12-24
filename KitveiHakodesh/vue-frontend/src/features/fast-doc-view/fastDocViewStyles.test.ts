// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, ref, shallowRef } from 'vue'
import { useFastDocViewStyles } from './useFastDocViewStyles'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('several undos in a row read the gallery once, after the last', async () => {
  const quickStyles = vi.fn(async () => [])
  let wholeChange = () => {}
  const scope = effectScope()
  scope.run(() => useFastDocViewStyles({
    editor: {} as never, paragraph: { looks: shallowRef(null), refresh: () => {} } as never, host: ref(null), quickStyles,
    onWholeChange: (listener) => { wholeChange = listener; return () => {} },
  }))
  quickStyles.mockClear()      // the first read
  for (let undo = 0; undo < 5; undo++) { wholeChange(); await vi.advanceTimersByTimeAsync(80) }
  expect(quickStyles).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(500)
  expect(quickStyles).toHaveBeenCalledTimes(1)
  scope.stop()
})
