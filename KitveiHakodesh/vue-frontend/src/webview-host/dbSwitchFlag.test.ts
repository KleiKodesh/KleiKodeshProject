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
vi.mock('@/stores/recentLocations', () => ({ pruneStoredLibraryLocations: async () => {}, isLibraryDependent: () => false }))
vi.mock('@/stores/visitHistory', () => ({ pruneLibraryVisits: async () => {} }))
import { checkAndExecPendingDbSwitchCleanup as start, DB_SWITCH_LS_KEY as FLAG, didStartDuringSwitch, finishDbSwitch } from './dbSwitchCleanup'

// The browser's lock: held = the switching page is alive.
let held = false
beforeEach(() => {
  stored.clear(); sealed.length = dropped.length = 0; held = true
  vi.stubGlobal('navigator', { locks: { request: async (_: string, _options: unknown, work: (lock: object | null) => unknown) => work(held ? null : {}) } })
})

it('a page starting during a switch leaves the flag to the switching page, and saves nothing', async () => {
  stored.set(FLAG, String(Date.now() - 5000))
  await start()
  expect(stored.has(FLAG)).toBe(true)
  expect(dropped).toEqual([])
  expect(sealed.length).toBeGreaterThan(0)
  expect(didStartDuringSwitch()).toBe(true)
})

it('a fresh flag whose page died is finished at start, without waiting', async () => {
  held = false
  stored.set(FLAG, String(Date.now() - 5000))
  await start()
  expect(stored.has(FLAG)).toBe(false)
  expect(dropped.length).toBeGreaterThan(0)
  expect(sealed).toEqual([])   // this session saves as usual
})

it.each(['1', String(Date.now() - 200_000)])('a flag left by a dead page or a failed wipe (%s) is finished at start', async (flag) => {
  held = false
  stored.set(FLAG, flag)
  await start()
  expect(stored.has(FLAG)).toBe(false)
  expect(dropped.length).toBeGreaterThan(0)
})

it('two pages starting together on a dead page\'s flag: one wipes, the other waits for it', async () => {
  held = false
  vi.stubGlobal('navigator', { locks: { request: async (_: string, _options: unknown, work: (lock: object | null) => unknown) => {
    if (held) return work(null)
    held = true
    try { return await work({}) } finally { held = false }
  } } })
  stored.set(FLAG, '1')
  await Promise.all([start(), start()])
  expect(stored.has(FLAG)).toBe(false)
  expect(new Set(dropped).size).toBe(dropped.length)   // every database dropped once
})

it('a switch whose wipe failed leaves the wipe to the next start', () => {
  finishDbSwitch(false); expect(stored.get(FLAG)).toBe('1')
  finishDbSwitch(true); expect(stored.has(FLAG)).toBe(false)
})
