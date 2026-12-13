// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

// setDbPath goes to the service: mocked, so pickDbPath's save step can fail on demand.
const serviceCall = vi.fn()
vi.mock('./serviceClient', () => ({
  serviceCall: (...args: unknown[]) => serviceCall(...args),
  serviceCallVoid: vi.fn(),
  serviceStream: vi.fn(),
}))

const { pickDbPath, pickFolder, pickLibraryArchivePath, pickLocalFile } = await import('./bridge')

// The host bridge (JsBridge.cs) REJECTS a reply that carries an `error` field. Pickers must turn
// that into null (logged), never an uncaught rejection.
function hostRejects() {
  const err = Object.assign(new Error('DialogFailed'), { detail: 'host detail' })
  window.__webviewAction = vi.fn(() => Promise.reject(err)) as unknown as typeof window.__webviewAction
  return err
}

describe('pickers when the host rejects', () => {
  afterEach(() => {
    delete (window as { __webviewAction?: unknown }).__webviewAction
    vi.restoreAllMocks()
    serviceCall.mockReset()
  })

  it.each([
    ['pickFolder', () => pickFolder('t')],
    ['pickLocalFile', () => pickLocalFile()],
    ['pickDbPath (throwSaveErrors)', () => pickDbPath({ throwSaveErrors: true })],
    ['pickLibraryArchivePath', () => pickLibraryArchivePath()],
  ])('%s returns null and logs the rejection', async (_name, pick) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const err = hostRejects()
    await expect(pick()).resolves.toBeNull()
    expect(log.mock.calls.some((call) => call.includes(err))).toBe(true)
  })

  it('pickFolder still returns the folder the host gives', async () => {
    window.__webviewAction = vi.fn(() => Promise.resolve({ folderPath: 'C:\\x' })) as unknown as typeof window.__webviewAction
    await expect(pickFolder()).resolves.toBe('C:\\x')
  })

  it('pickDbPath still throws a save error with throwSaveErrors', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    window.__webviewAction = vi.fn(() => Promise.resolve({ path: 'C:\\lib.db' })) as unknown as typeof window.__webviewAction
    serviceCall.mockResolvedValue({ path: '', error: 'file not found' })
    await expect(pickDbPath({ throwSaveErrors: true })).rejects.toThrow('file not found')
    await expect(pickDbPath()).resolves.toBeNull()
  })
})
