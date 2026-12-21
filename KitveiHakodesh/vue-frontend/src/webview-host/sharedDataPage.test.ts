import { beforeEach, describe, expect, it, vi } from 'vitest'

// The page side of the pipe (sharedData.ts itself), and the settings taking another page's change.
const pipe = vi.hoisted(() => ({ sent: [] as { name: string; sender: string }[], push: (_: { name: string; sender: string }) => {} }))
vi.mock('@/webview-host/serviceClient', () => ({
  serviceCallVoid: (_op: string, args: { name: string; sender: string }) => { pipe.sent.push(args) },
  serviceStream: async function* () {
    const queue = [{ name: '', sender: '' }]
    let wake = () => {}
    pipe.push = (f) => { queue.push(f); wake() }
    for (;;) {
      while (queue.length) yield queue.shift()!
      await new Promise<void>((resolve) => { wake = resolve })
    }
  },
}))
vi.mock('@/webview-host/bridge', () => ({ hasAppZoom: false, hasNativeChromeTabs: false, isVstoEnvironment: false, setPageZoom: () => {}, getHbLocalFolderFromRegistry: async () => '', setHbLocalFolderInRegistry: async () => {} }))
vi.mock('@/i18n', () => ({ t: (key: string) => key, uiLanguage: 'en' }))

vi.setConfig({ testTimeout: 60_000 })   // each test imports the modules afresh, slow on a busy machine

const events = new Map<string, ((e: unknown) => void)[]>()
const stored = new Map<string, string>()
const PREFIX = 'kitvei-hakodesh.'
const fire = (type: string, e: unknown = {}) => events.get(type)?.forEach((f) => f(e))
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

beforeEach(() => {
  vi.resetModules(); events.clear(); stored.clear(); pipe.sent.length = 0
  const addEventListener = (type: string, f: (e: unknown) => void) => { events.set(type, [...(events.get(type) ?? []), f]) }
  vi.stubGlobal('document', { documentElement: { style: { setProperty: () => {}, removeProperty: () => {} }, setAttribute: () => {}, removeAttribute: () => {} }, getElementById: () => null, createElement: () => ({}), head: { appendChild: () => {} }, addEventListener: () => {} })
  vi.stubGlobal('window', { addEventListener, document })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) }, removeItem: (k: string) => { stored.delete(k) },
    key: (i: number) => [...stored.keys()][i] ?? null, get length() { return stored.size },
  })
})

describe('sharedData', () => {
  it('reloads on registering, on another page\'s change, on a storage event and on focus; never on its own change', async () => {
    const { announceSharedChange, onSharedChange } = await import('./sharedData')
    let reloads = 0
    const stop = onSharedChange('a', () => { reloads++ }, (key) => key === 'a.key')
    await wait(10); expect(reloads).toBe(1)   // the first frame: read everything again
    pipe.push({ name: 'a', sender: 'other' }); pipe.push({ name: 'a', sender: 'other' })
    await wait(120); expect(reloads).toBe(2)  // a burst reloads once
    pipe.push({ name: 'b', sender: 'other' })
    announceSharedChange('a')
    pipe.push(pipe.sent[0]!)                  // its own announcement comes back
    await wait(120); expect(reloads).toBe(2)
    fire('storage', { key: `${PREFIX}a.key` }); fire('storage', { key: `${PREFIX}other` }); fire('storage', { key: 'a.key' })
    await wait(5); expect(reloads).toBe(3)
    fire('focus'); await wait(5); expect(reloads).toBe(4)
    stop(); fire('focus'); await wait(5); expect(reloads).toBe(4)
  })

  it('a burst of saves is announced at once and once more after it', async () => {
    const { announceSharedChange } = await import('./sharedData')
    for (let i = 0; i < 50; i++) announceSharedChange('a')
    expect(pipe.sent.length).toBe(1)
    await wait(200); expect(pipe.sent.length).toBe(2)
  })
})

describe('settings changed in another page', () => {
  async function load() {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const settings = (await import('@/stores/settingsStore')).useSettingsStore()
    settings.init()
    await wait(20)
    return settings
  }
  /** The other page writes localStorage; this one is told by the pipe. */
  async function told() { pipe.push({ name: 'settings', sender: 'other' }); await wait(120) }

  it('is taken, is not written back, and a later change here is saved', async () => {
    const settings = await load()
    const byDefault = settings.fontSize
    const key = [...(await keyOf(settings, () => { settings.fontSize = 111 }))][0]!
    await wait(200)      // this page's own announcements are out
    stored.set(key, '140'); pipe.sent.length = 0
    await told()
    expect(settings.fontSize).toBe(140)
    expect(pipe.sent.length).toBe(0)
    settings.fontSize = 150; await wait(5); expect(stored.get(key)).toBe('150')
    settings.fontSize = 140; await wait(5); expect(stored.get(key)).toBe('140')
    stored.delete(key)   // the other page reset its settings
    await told()
    expect(settings.fontSize).toBe(byDefault)
  })

  it('an old build\'s stored value is read as at start, not raw', async () => {
    const settings = await load()
    const key = [...(await keyOf(settings, () => { settings.divineNameMode = 'none' }))][0]!
    stored.set(key, 'true')   // a boolean in builds before the modes
    await told()
    expect(typeof settings.divineNameMode).toBe('string')
  })

  async function keyOf(_: unknown, change: () => void): Promise<Set<string>> {
    const before = new Map(stored)
    change(); await wait(5)
    return new Set([...stored].filter(([k, v]) => before.get(k) !== v).map(([k]) => k))
  }
})
