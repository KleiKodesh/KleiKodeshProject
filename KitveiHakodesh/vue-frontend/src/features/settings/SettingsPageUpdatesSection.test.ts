// @vitest-environment jsdom
// The updates section and the nav's update row through one install: what is shown and what can be clicked at each moment.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, type App } from 'vue'

const progress = ref({ downloadingVersion: '', percent: 0, readyVersion: '' })
const bridge = {
  getUpdateStatus: vi.fn(), checkForUpdateNow: vi.fn(), installReadyUpdate: vi.fn(), installUpdateWithoutWaiting: vi.fn(),
}
vi.mock('@/webview-host/bridge', () => ({
  getUpdateStatus: () => bridge.getUpdateStatus(),
  checkForUpdateNow: () => bridge.checkForUpdateNow(),
  installReadyUpdate: () => bridge.installReadyUpdate(),
  installUpdateWithoutWaiting: () => bridge.installUpdateWithoutWaiting(),
  getTurnOffUpdates: async () => false, setTurnOffUpdates: async () => {},
  isOwnSeforimLibraryInUse: async () => false, getTurnOffLibraryUpdates: async () => false, setTurnOffLibraryUpdates: async () => {},
}))
vi.mock('@/composables/useUpdateDownloadProgress', () => ({ useUpdateDownloadProgress: () => ({ progress }) }))
vi.mock('./SettingsPageReportProblemRow.vue', () => ({ default: { render: () => null } }))
vi.mock('./SettingsPageErrorReportsRow.vue', () => ({ default: { render: () => null } }))

const READY = { readyVersion: 'v1', installedVersion: 'v0', checkError: '' }
let app: App | null = null
let root: HTMLElement
let nav: ReturnType<(typeof import('@/layout/appNavUpdateItem'))['useAppNavUpdateItem']>

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  progress.value = { downloadingVersion: '', percent: 0, readyVersion: '' }
  Object.values(bridge).forEach((f) => f.mockReset())
  bridge.getUpdateStatus.mockResolvedValue(READY)
  bridge.installUpdateWithoutWaiting.mockResolvedValue(true)
  const { i18n } = await import('@/i18n')
  const { useAppNavUpdateItem } = await import('@/layout/appNavUpdateItem')
  const { useUpdateNavState } = await import('@/composables/useUpdateNavState')
  const { default: Section } = await import('./SettingsPageUpdatesSection.vue')
  root = document.body.appendChild(document.createElement('div'))
  app = createApp(Section).use(i18n)
  app.runWithContext(() => { nav = useAppNavUpdateItem(); useUpdateNavState().devRefs.readyVersion.value = 'v1' })
  app.mount(root)
  await settle()
})
afterEach(() => { app?.unmount(); app = null; document.body.innerHTML = ''; vi.useRealTimers() })

async function settle() { for (let i = 0; i < 5; i++) { await Promise.resolve(); await nextTick() } }
const buttons = () => [...root.querySelectorAll<HTMLButtonElement>('.updates-buttons button')]
const labels = () => buttons().map((b) => b.textContent!.trim() + (b.disabled ? ' (off)' : ''))
const status = () => root.querySelector('.updates-status')!.textContent!
function running() {
  let answer!: (ok: boolean) => void
  bridge.installReadyUpdate.mockReturnValue(new Promise<boolean>((r) => (answer = r)))
  return (ok: boolean) => { answer(ok); return settle() }
}

it('check now is beside install now while an update is ready', () => {
  expect(labels()).toEqual(['התקן עכשיו', 'בדוק עכשיו'])
})

it('a quick install: no skip offered, a double click starts it once, and nothing says "up to date" after it', async () => {
  const answer = running()
  buttons()[0]!.click(); await settle()
  buttons()[0]!.click(); await settle()
  progress.value = { downloadingVersion: 'v2', percent: 1, readyVersion: 'v1' }; await settle()
  buttons()[0]!.click(); void nav.install(); await settle()
  expect(bridge.installReadyUpdate).toHaveBeenCalledTimes(1)
  expect(bridge.installUpdateWithoutWaiting).not.toHaveBeenCalled()
  progress.value = { downloadingVersion: '', percent: 0, readyVersion: 'v2' }
  await answer(true)
  expect(status()).toContain('המתקין הופעל')
  expect(status()).not.toContain('העדכנית ביותר')
  expect(labels()).toEqual(['התקן עכשיו', 'בדוק עכשיו'])
})

it('a slow one: percentage in settings and nav, and after 2 seconds install without waiting', async () => {
  const answer = running()
  buttons()[0]!.click(); await settle()
  expect(nav.item.value!.text).toContain('בודק')
  expect(nav.item.value!.disabled).toBe(true)
  progress.value = { downloadingVersion: 'v2', percent: 40, readyVersion: 'v1' }; await settle()
  expect(status()).toContain('40%')
  expect(nav.item.value!.text).toContain('40%')
  vi.advanceTimersByTime(2000); await settle()
  expect(labels()[0]).toBe('התקן את גרסה v1 בלי לחכות')
  expect(nav.item.value!.disabled).toBe(false)
  buttons()[0]!.click(); await settle()
  expect(bridge.installUpdateWithoutWaiting).toHaveBeenCalledTimes(1)
  expect(status()).toContain('פותח את המתקין')
  expect(nav.item.value!.text).toContain('פותח את המתקין')
  await answer(true)
  expect(status()).toContain('המתקין הופעל')
})

it('a click on the nav row skips too, and a skip that did not arrive can be clicked again', async () => {
  running()
  void nav.install(); await settle()
  vi.advanceTimersByTime(2000); await settle()
  bridge.installUpdateWithoutWaiting.mockResolvedValue(false)
  void nav.install(); await settle()
  expect(labels()[0]).toBe('התקן את גרסה v1 בלי לחכות')
  void nav.install(); await settle()
  expect(bridge.installUpdateWithoutWaiting).toHaveBeenCalledTimes(2)
})

it('the installer did not start: said in both places, and install can be tried again', async () => {
  const answer = running()
  buttons()[0]!.click(); await settle()
  await answer(false)
  expect(status()).toContain('לא ניתן היה להפעיל את ההתקנה')
  expect(nav.item.value!.tone).toBe('failed')
  expect(labels()).toEqual(['התקן עכשיו', 'בדוק עכשיו'])
})
