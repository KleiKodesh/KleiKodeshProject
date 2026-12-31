import { beforeEach, describe, expect, it, vi } from 'vitest'

const disk = vi.hoisted(() => new Map<string, string>())
const host = vi.hoisted(() => ({ isDark: null as null | { value: boolean }, sent: [] as unknown[][], reload: () => {} }))

vi.mock('@/utils/persistence', () => ({
  lsGet: (key: string) => (disk.has(key) ? JSON.parse(disk.get(key)!) : null),
  lsSet: (key: string, value: unknown) => { disk.set(key, JSON.stringify(value)) },
}))
vi.mock('@/webview-host/sharedData', () => ({ announceSharedChange: () => {}, onSharedChange: (_: string, reload: () => void) => { host.reload = reload } }))
vi.mock('@/webview-host/bridge', () => ({ setTheme: (...args: unknown[]) => { host.sent.push(args) } }))
vi.mock('@/webview-host/hostTheme', async () => ({ hostIsDark: host.isDark = (await import('vue')).ref(false) }))
vi.mock('@/i18n', () => ({ uiLanguage: 'he' }))
vi.mock('./themes', async (original) => ({ ...(await original<object>()), applyTheme: () => {} }))

const stored = () => JSON.parse(disk.get('app.theme')!)

async function open() {
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const store = (await import('./themeStore')).useThemeStore()
  store.init()
  return { store, settle: (await import('vue')).nextTick }
}

beforeEach(() => { disk.clear(); host.sent.length = 0; if (host.isDark) host.isDark.value = false })

describe('dark mode as the host is', () => {
  it('cycles light, dark, host, light', async () => {
    const { store } = await open()
    const seen = [store.darkMode]
    for (let i = 0; i < 3; i++) { store.cycleDarkMode(); seen.push(store.darkMode) }
    expect(seen).toEqual(['light', 'dark', 'host', 'light'])
  })

  it('takes the host\'s change, tells the host, and saves nothing (Word and the app may differ)', async () => {
    const { store, settle } = await open()
    store.themePreset = 'fluent-light'; store.setDarkMode('host'); await settle()
    const before = disk.get('app.theme')
    expect(stored()).toMatchObject({ themePreset: 'fluent-light', followHost: true })
    host.isDark!.value = true; await settle()
    expect(store.themePreset).toBe('fluent-dark')
    expect(host.sent.at(-1)![0]).toBe(true)
    expect(host.sent.at(-1)![6]).toBe(true)
    expect(disk.get('app.theme')).toBe(before)
  })

  it('does not follow the host when the user chose a mode', async () => {
    const { store, settle } = await open()
    host.isDark!.value = true; await settle()
    expect(store.themePreset).toBe('default-light')
  })

  it('leaving it keeps the chosen mode, also when that is what was shown', async () => {
    const { store, settle } = await open()
    store.setDarkMode('host'); await settle()
    host.isDark!.value = true; await settle()
    store.setDarkMode('dark'); await settle()
    expect(stored()).toMatchObject({ themePreset: 'default-dark', followHost: false })
  })

  it('another theme of the host\'s side keeps following, one of the other side ends it', async () => {
    const { store } = await open()
    store.setDarkMode('host')
    store.themePreset = 'fluent-light'
    expect(store.darkMode).toBe('host')
    store.themePreset = 'fluent-dark'
    expect([store.darkMode, store.themePreset]).toEqual(['dark', 'fluent-dark'])
  })

  it('takes the choice made in the other app', async () => {
    const { store, settle } = await open()
    host.isDark!.value = true
    disk.set('app.theme', JSON.stringify({ themePreset: 'fluent-light', followHost: true }))
    host.reload(); await settle()
    expect([store.darkMode, store.themePreset]).toEqual(['host', 'fluent-dark'])
    expect(stored().themePreset).toBe('fluent-light')
  })
})
