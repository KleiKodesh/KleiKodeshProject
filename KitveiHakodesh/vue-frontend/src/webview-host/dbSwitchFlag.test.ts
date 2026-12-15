import { beforeEach, expect, it, vi } from 'vitest'

// The library-switch flag: whose it is to take down, and when an old one means a page died.
const stored = new Map<string, string>()
const sealed: string[] = []
const dropped: string[] = []
vi.mock('@/utils/persistence', () => ({
  lsGetRaw: (k: string) => stored.get(k) ?? null, lsSetRaw: (k: string, v: string) => { stored.set(k, v) }, lsDeleteRaw: (k: string) => { stored.delete(k) },
  lsKeys: () => [], lsDelete: () => {}, dropDatabase: async (n: string) => { dropped.push(n) },
  sealDatabase: (n: string) => { sealed.push(n) }, sealLocalStorageKeys: () => {},
}))
vi.mock('@/stores/recentLocations', () => ({ pruneStoredLibraryLocations: async () => {} }))
import { checkAndExecPendingDbSwitchCleanup as start, DB_SWITCH_LS_KEY as FLAG, dbSwitchMsLeft, finishDbSwitch } from './dbSwitchCleanup'

beforeEach(() => { stored.clear(); sealed.length = dropped.length = 0 })

it('a page starting during a switch leaves the flag to the switching page, and saves nothing', async () => {
  stored.set(FLAG, String(Date.now() - 5000))
  await start()
  expect(stored.has(FLAG)).toBe(true)
  expect(dropped).toEqual([])
  expect(sealed.length).toBeGreaterThan(0)
  expect(dbSwitchMsLeft()).toBeGreaterThan(100_000)
})

it.each(['1', String(Date.now() - 200_000)])('a flag left by a dead page or a failed wipe (%s) is finished at start', async (flag) => {
  stored.set(FLAG, flag)
  expect(dbSwitchMsLeft()).toBe(0)
  await start()
  expect(stored.has(FLAG)).toBe(false)
  expect(dropped.length).toBeGreaterThan(0)
})

it('a switch whose wipe failed leaves the wipe to the next start', () => {
  finishDbSwitch(false); expect(stored.get(FLAG)).toBe('1')
  finishDbSwitch(true); expect(stored.has(FLAG)).toBe(false)
})
