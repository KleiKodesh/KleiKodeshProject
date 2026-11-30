import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

vi.mock('@/webview-host/bridge', () => ({ disposeLocalFileHost: vi.fn() }))
import { trackTabFileRegistrations } from './tabFileRegistrations'

type T = { id: string; localFileVirtualUrl?: string; localFilePath?: string }

function setup(initial: T[] = [{ id: '1' }]) {
  const tabs = ref<T[]>(initial)
  const released: string[] = []
  const ledger = trackTabFileRegistrations(tabs, (p) => released.push(p))
  const tab = (id: string) => tabs.value.find((x) => x.id === id)!
  return { tabs, released, ledger, tab }
}

describe('tab file registrations: one release per registration, when the tab really drops it', () => {
  it('moving in place releases the old file only once the new one is registered', () => {
    const { released, tab } = setup()
    Object.assign(tab('1'), { localFilePath: 'A', localFileVirtualUrl: 'u-a' })
    expect(released).toEqual([])
    // The tab points at B first (placed before the restore answers): A is still held.
    Object.assign(tab('1'), { localFilePath: 'B', localFileVirtualUrl: undefined })
    expect(released).toEqual([])
    tab('1').localFileVirtualUrl = 'u-b'
    expect(released).toEqual(['A'])
  })

  it('the same file served again (reload, Back to it) nets to one count, never zero in between', () => {
    const { released, tab, ledger } = setup()
    Object.assign(tab('1'), { localFilePath: 'A', localFileVirtualUrl: 'u-a' })
    tab('1').localFileVirtualUrl = undefined
    tab('1').localFileVirtualUrl = 'u-a'
    expect(released).toEqual(['A'])
    expect(ledger.held().get('1')).toBe('A')
  })

  it('a failed restore (no new address) keeps the old registration', () => {
    const { released, tab } = setup()
    Object.assign(tab('1'), { localFilePath: 'A', localFileVirtualUrl: 'u-a' })
    tab('1').localFilePath = 'B'
    expect(released).toEqual([])
  })

  it('leaving files (home) releases at once; closing releases once; nothing twice', () => {
    const { tabs, released, tab } = setup([{ id: '1' }, { id: '2' }])
    Object.assign(tab('1'), { localFilePath: 'A', localFileVirtualUrl: 'u-a' })
    Object.assign(tab('2'), { localFilePath: 'P', localFileVirtualUrl: 'u-p' })
    Object.assign(tab('1'), { localFilePath: undefined, localFileVirtualUrl: undefined })
    expect(released).toEqual(['A'])
    tab('1').localFilePath = undefined
    expect(released).toEqual(['A'])
    tabs.value = tabs.value.filter((x) => x.id !== '2')
    expect(released).toEqual(['A', 'P'])
    tabs.value = []
    expect(released).toEqual(['A', 'P'])
  })

  it('a tab that never got a served address releases nothing', () => {
    const { tabs, released, tab } = setup()
    tab('1').localFilePath = 'A'
    tabs.value = []
    expect(released).toEqual([])
  })
})
