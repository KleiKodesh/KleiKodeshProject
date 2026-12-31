// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

// setDbPath goes to the service: mocked, so pickDbPath's save step can fail on demand.
const serviceCall = vi.fn()
vi.mock('./serviceClient', () => ({
  serviceCall: (...args: unknown[]) => serviceCall(...args),
  serviceCallVoid: vi.fn(),
  serviceStream: vi.fn(),
}))

const { PDF_READ_ONLY, pickDbPath, pickFolder, pickLibraryArchivePath, pickLocalFile, writePdfFile, writePdfTail } = await import('./bridge')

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

// The page asks about a read-only file only when the error is exactly PDF_READ_ONLY.
describe('PDF writes when the host rejects', () => {
  afterEach(() => {
    delete (window as { __webviewAction?: unknown }).__webviewAction
  })

  const bytes = new Uint8Array([1])
  it.each([
    ['writePdfTail', () => writePdfTail('C:\\a.pdf', 0, bytes, bytes, 1)],
    ['writePdfFile', () => writePdfFile('C:\\a.pdf', bytes)],
  ])('%s returns the host error as it is', async (_name, write) => {
    window.__webviewAction = vi.fn(() => Promise.reject(new Error('read-only'))) as unknown as typeof window.__webviewAction
    await expect(write()).resolves.toBe(PDF_READ_ONLY)
  })
})
