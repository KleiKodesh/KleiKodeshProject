import { beforeEach, describe, expect, it, vi } from 'vitest'

// The Word pane and the desktop app: two pages, each with its own copy of every module, on one stored state. A change in each
// must be kept, and each must show the other's once it is told. Every store is loaded twice here (vi.resetModules).
const disk = vi.hoisted(() => ({ ls: new Map<string, string>(), db: new Map<string, unknown>() }))
const bus = vi.hoisted(() => ({ page: 0, listeners: [] as { page: number; name: string; reload: () => unknown }[] }))

vi.mock('@/utils/persistence', () => ({
  lsGet: (key: string) => (disk.ls.has(key) ? JSON.parse(disk.ls.get(key)!) : null),
  lsSet: (key: string, value: unknown) => { disk.ls.set(key, JSON.stringify(value)) },
  lsDelete: (key: string) => { disk.ls.delete(key) },
  registerLocalStorageReclaimer: () => {},
  dbGet: async (db: string, key: string) => structuredClone(disk.db.get(`${db}/${key}`) ?? null),
  dbUpdate: async (db: string, key: string, change: (v: unknown) => unknown) => {
    disk.db.set(`${db}/${key}`, JSON.parse(JSON.stringify(change(structuredClone(disk.db.get(`${db}/${key}`) ?? null)))))
  },
}))
vi.mock('@/webview-host/sharedData', () => ({
  announceSharedChange: () => {},
  onSharedChange: (name: string, reload: () => unknown) => { bus.listeners.push({ page: bus.page, name, reload }); return () => {} },
  withSharedLock: (_name: string, work: () => Promise<unknown>) => work(),
}))
vi.mock('@/webview-host/bridge', () => ({ setTheme: () => {}, hasNativeChromeTabs: true, isVstoEnvironment: false }))
vi.mock('@/theme/themes', () => ({
  applyTheme: () => {}, getTheme: () => ({}), tintTheme: () => undefined, toggleThemeMode: (t: string) => t, BACKGROUND_TINT_DEFAULT: 100,
  dimThemeText: () => undefined, TEXT_BRIGHTNESS_DEFAULT: 100,
}))
vi.mock('@/i18n', () => ({ t: (key: string) => key, uiLanguage: 'en' }))

/** Loads a module afresh, as another page does, with its own pinia. */
async function page<T>(load: () => Promise<T>): Promise<T & { told: () => Promise<void> }> {
  vi.resetModules()
  const mine = ++bus.page
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const loaded = await load()
  return { ...loaded, told: async () => { for (const l of bus.listeners) if (l.page === mine) await l.reload() } }
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

beforeEach(() => { disk.ls.clear(); disk.db.clear(); bus.listeners.length = 0; (globalThis as { window?: unknown }).window ??= {} })

describe('two pages keep each other\'s changes', () => {
  it('keyboard shortcuts', async () => {
    const load = async () => ({ store: (await import('@/shortcuts/shortcutsStore')).useShortcutsStore(), all: (await import('@/shortcuts/shortcutRegistry')).activeShortcuts() })
    const word = await page(load)
    const app = await page(load)
    const [a, b] = word.all.filter((d) => !d.fixed && d.defaults.length).map((d) => d.id)
    word.store.clear(a!)
    app.store.clear(b!)
    expect(app.store.isOverridden(a!) && app.store.isOverridden(b!)).toBe(true)
    await word.told()
    expect(word.store.isOverridden(b!)).toBe(true)
  })

  it('recent searches', async () => {
    const load = async () => ({ list: (await import('@/composables/useRecentSearches')).useRecentSearches({ key: 'k' }) })
    const word = await page(load)
    const app = await page(load)
    word.list.record('one')
    app.list.record('two')
    expect(app.list.suggestions.value).toEqual(['two', 'one'])
    await word.told()
    expect(word.list.suggestions.value).toEqual(['two', 'one'])
  })

  it('added widgets', async () => {
    const load = async () => ({ store: (await import('@/features/widgets/widgetWindowStore')).useWidgetWindowStore() })
    const word = await page(load)
    const app = await page(load)
    const added = word.store.addCustom('C:\\a.html')
    await settle()
    app.store.addCustom('C:\\b.html')
    expect(app.store.customWidgets.map((w) => w.filePath)).toEqual(['C:\\a.html', 'C:\\b.html'])
    app.store.removeCustom(added.id)
    await word.told()
    expect(word.store.customWidgets.map((w) => w.filePath)).toEqual(['C:\\b.html'])
  })

  it('frequent folders: pins and visits', async () => {
    const load = async () => ({ store: (await import('@/stores/frequentFoldersStore')).useFrequentFoldersStore() })
    const word = await page(load)
    const app = await page(load)
    await word.store.getList(); await app.store.getList()
    word.store.trackFolderVisit('C:\\a'); await settle()
    word.store.togglePin('C:\\a'); await settle()
    app.store.trackFolderVisit('C:\\b'); await settle()
    const both = (await app.store.getList()).map((e) => [e.path, !!e.pinned])
    expect(both).toEqual([['C:\\a', true], ['C:\\b', false]])
    await word.told()
    expect((await word.store.getList()).length).toBe(2)
  })

  it('theme: each page changed another part of it', async () => {
    const load = async () => ({ store: (await import('@/theme/themeStore')).useThemeStore(), vue: await import('vue') })
    ;(globalThis as { document?: unknown }).document ??= { documentElement: { style: { setProperty: () => {} } } }
    const word = await page(load); word.store.init()
    const app = await page(load); app.store.init()
    word.store.backgroundTint = 40; word.store.textBrightness = 60; await word.vue.nextTick()
    app.store.readingBackground = 'sepia'; await app.vue.nextTick()
    expect(JSON.parse(disk.ls.get('app.theme')!)).toMatchObject({ backgroundTint: 40, textBrightness: 60, readingBackground: 'sepia' })
    const before = disk.ls.get('app.theme')
    await word.told(); await word.vue.nextTick()
    expect(word.store.readingBackground).toBe('sepia')
    expect(disk.ls.get('app.theme')).toBe(before)   // taking a change saves nothing
  })
})
