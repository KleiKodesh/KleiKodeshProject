import { beforeEach, expect, it, vi } from 'vitest'

// The library changed while no page saw it: the next start wipes what belongs to the old one, once.
const stored = new Map<string, string>()
const KEY = '__knownLibrary'
const clearStaleBookData = vi.fn(async () => { stored.delete(KEY) })
const finishDbSwitch = vi.fn()
const reloadWhenSafe = vi.fn()
const holdDbSwitch = vi.fn(async () => {})
vi.mock('@/utils/persistence', () => ({ lsGetRaw: (k: string) => stored.get(k) ?? null, lsSetRaw: (k: string, v: string) => { stored.set(k, v) } }))
vi.mock('./dbSwitchCleanup', () => ({
  KNOWN_LIBRARY_LS_KEY: '__knownLibrary',
  didStartDuringSwitch: () => false,
  clearStaleBookData: () => clearStaleBookData(), finishDbSwitch: (wiped: boolean) => finishDbSwitch(wiped), holdDbSwitch: () => holdDbSwitch(),
}))
vi.mock('./wipesInOtherPages', () => ({ reloadWhenSafe: () => reloadWhenSafe() }))
const serviceCall = vi.fn()
const paths: string[] = []
const onDbPathChanged = vi.fn()
vi.mock('./serviceClient', () => ({ serviceCall: (op: string) => serviceCall(op) }))
vi.mock('./bridge', () => ({ expectServiceRestart: async () => {}, waitForServiceRestart: async () => {}, getDbPathInfo: async () => ({ path: paths.shift() }) }))
vi.mock('./seforimDb', () => ({ onDbPathChanged: (a: string, b: string) => onDbPathChanged(a, b) }))

const sessionStored = new Map<string, string>()
vi.stubGlobal('window', {})
vi.stubGlobal('sessionStorage', { getItem: (k: string) => sessionStored.get(k) ?? null, setItem: (k: string, v: string) => { sessionStored.set(k, v) }, removeItem: (k: string) => { sessionStored.delete(k) } })
const start = async (path: string, more = {}) => { vi.resetModules(); await (await import('./knownLibrary')).startCleanOnAnotherLibrary({ path, ...more }) }

beforeEach(() => { stored.clear(); paths.length = 0; vi.clearAllMocks() })

it('the first start remembers the library and wipes nothing', async () => {
  await start('C:\\otzaria\\seforim.db')
  expect(stored.get(KEY)).toBe('C:\\otzaria\\seforim.db')
  expect(clearStaleBookData).not.toHaveBeenCalled()
})

it('the same library, written another way: nothing', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  await start('c:/Otzaria/seforim.db')
  expect(reloadWhenSafe).not.toHaveBeenCalled()
})

it('another library: a clean slate and a reload, and the start after that is quiet', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  await start('C:\\app\\books\\seforim.db')
  expect(clearStaleBookData).toHaveBeenCalledOnce()
  expect(finishDbSwitch).toHaveBeenCalledWith(true)
  expect(reloadWhenSafe).toHaveBeenCalledOnce()
  await start('C:\\app\\books\\seforim.db')
  await start('C:\\app\\books\\seforim.db')
  expect(reloadWhenSafe).toHaveBeenCalledOnce()
})

it('our own library in a folder that moved (a stick with another letter) is the same one', async () => {
  await start('E:\\app\\books\\seforim.db', { isOwn: true })
  await start('F:\\app\\books\\seforim.db', { isOwn: true })
  expect(reloadWhenSafe).not.toHaveBeenCalled()
  await start('C:\\otzaria\\seforim.db')
  expect(reloadWhenSafe).toHaveBeenCalledOnce()
})

it('our own library noted by its path, then as our own, is the same one', async () => {
  await start('C:\\app\\books\\seforim.db')
  await start('C:\\app\\books\\seforim.db', { isOwn: true })
  expect(reloadWhenSafe).not.toHaveBeenCalled()
  expect(stored.get(KEY)).toBe('own')
})

it('the chosen library is on a drive that is not connected: nothing is wiped', async () => {
  stored.set(KEY, 'E:\\library\\seforim.db')
  await start('C:\\otzaria\\seforim.db', { choiceAway: true })
  expect(reloadWhenSafe).not.toHaveBeenCalled()
  expect(stored.get(KEY)).toBe('E:\\library\\seforim.db')
})

it('a file the app was launched with opens again after the reload, once', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  vi.stubGlobal('window', { __webviewStartupEvents: [{ type: 'open' }] })
  await start('C:\\app\\books\\seforim.db')
  vi.stubGlobal('window', {})
  const { takeLaunchEvents } = await import('./knownLibrary')
  expect(takeLaunchEvents()).toEqual([{ type: 'open' }])
  expect(takeLaunchEvents()).toBeUndefined()
})

it('a wipe that fails is left to the next start, and does not reload for ever', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  clearStaleBookData.mockRejectedValueOnce(new Error('disk'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await start('C:\\app\\books\\seforim.db')
  expect(finishDbSwitch).toHaveBeenCalledWith(false)
  await start('C:\\app\\books\\seforim.db')
  expect(reloadWhenSafe).toHaveBeenCalledOnce()
})

it('another page wiped while this one waited: only the reload', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  holdDbSwitch.mockImplementationOnce(async () => { stored.delete(KEY) })
  await start('C:\\app\\books\\seforim.db')
  expect(clearStaleBookData).not.toHaveBeenCalled()
  expect(reloadWhenSafe).toHaveBeenCalledOnce()
})

it('a switch made in this page is not taken for one made elsewhere', async () => {
  stored.set(KEY, 'C:\\otzaria\\seforim.db')
  vi.resetModules()
  const known = await import('./knownLibrary')
  known.libraryIsSwitching()
  await known.startCleanOnAnotherLibrary({ path: 'C:\\app\\books\\seforim.db' })
  expect(reloadWhenSafe).not.toHaveBeenCalled()
})

const remove = async () => { vi.resetModules(); return (await import('./ownLibraryOffer')).deleteOwnLibrary() }

it('deleting the library in use: clean on the one that is left, or on none', async () => {
  serviceCall.mockResolvedValue({ restarting: true })
  paths.push('C:\\app\\books\\seforim.db', '')
  expect(await remove()).toBe('deleted')
  expect(onDbPathChanged).toHaveBeenCalledWith('C:\\app\\books\\seforim.db', '')
})

it('still there after the restart: says so and wipes nothing', async () => {
  serviceCall.mockResolvedValue({ restarting: true })
  paths.push('C:\\app\\books\\seforim.db', 'C:\\app\\books\\seforim.db')
  expect(await remove()).toBe('inUse')
  expect(onDbPathChanged).not.toHaveBeenCalled()
})

it('a download cancelled while another library is in use: that one stays, no reload', async () => {
  serviceCall.mockResolvedValue({ restarting: false })
  paths.push('C:\\otzaria\\seforim.db')
  expect(await remove()).toBe('deleted')
  expect(onDbPathChanged).not.toHaveBeenCalled()
})

it('the notes could not be copied: not deleted, and told why', async () => {
  serviceCall.mockResolvedValue({ restarting: false, error: 'notes' })
  paths.push('C:\\app\\books\\seforim.db')
  expect(await remove()).toBe('notes')
  expect(onDbPathChanged).not.toHaveBeenCalled()
})
