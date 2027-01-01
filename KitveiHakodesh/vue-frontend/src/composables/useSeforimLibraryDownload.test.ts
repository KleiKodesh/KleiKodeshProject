import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

// The service's stream, fed by hand: each pushed frame reaches the page as one pushed by the service would.
type Frame = { phase: number; received: number; total: number; failure: number; running: boolean; replacedPath: string }
let push: (frame: Partial<Frame>) => Promise<void>
const dbReady = ref(false)
const onDbPathChanged = vi.fn(async (_previous: string, _next: string) => { dbReady.value = true })
const expectServiceRestart = vi.fn(async () => {})

vi.mock('@/i18n', () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${values.percent}` : key) }))
const probeDbReady = vi.fn(async () => true)
vi.mock('@/webview-host/seforimDb', () => ({ dbReady, probeDbReady: () => probeDbReady(), onDbPathChanged: (previous: string, next: string) => onDbPathChanged(previous, next) }))
vi.mock('@/webview-host/bridge', () => ({ expectServiceRestart: () => expectServiceRestart() }))
vi.mock('@/webview-host/serviceClient', () => ({
  serviceCall: vi.fn(),
  serviceStream: async function* () {
    for (;;) yield await new Promise<Frame>((resolve) => {
      push = async (frame) => {
        resolve({ phase: 0, received: 0, total: 0, failure: 0, running: false, replacedPath: '', ...frame })
        await new Promise((r) => setTimeout(r))
        await nextTick()
      }
    })
  },
}))

async function open() {
  const { useSeforimLibraryDownload } = await import('./useSeforimLibraryDownload')
  const download = useSeforimLibraryDownload()
  await nextTick()
  return download
}

describe('the library download as the catalog shows it', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    dbReady.value = false
  })

  it('shows a download that was already running when the page opened, with its percentage', async () => {
    const download = await open()
    expect(download.isLibraryOnTheWay.value).toBe(false)
    await push({ phase: 2, received: 25, total: 100, running: true })
    expect(download.isLibraryOnTheWay.value).toBe(true)
    expect(download.percent.value).toBe(25)
    expect(download.hasFailed.value).toBe(false)
  })

  it('says why it stopped', async () => {
    const download = await open()
    await push({ phase: 7, failure: 1 })
    expect(download.isLibraryOnTheWay.value).toBe(true)
    expect(download.hasFailed.value).toBe(true)
  })

  it('leaves the catalog alone when there is a library: its daily update is silent', async () => {
    dbReady.value = true
    const download = await open()
    await push({ phase: 2, received: 25, total: 100, running: true })
    expect(download.isLibraryOnTheWay.value).toBe(false)
  })

  it('a library the user asked for in place of the one in use: shown above its books, and switched to as another library', async () => {
    dbReady.value = true
    const download = await open()
    await push({ phase: 2, received: 25, total: 100, running: true, replacedPath: 'C:\\otzaria\\seforim.db' })
    expect(download.isLibraryOnTheWay.value).toBe(false)
    expect(download.isReplacementOnTheWay.value).toBe(true)
    await push({ phase: 6, replacedPath: 'C:\\otzaria\\seforim.db' })
    await vi.waitFor(() => expect(onDbPathChanged).toHaveBeenCalledWith('C:\\otzaria\\seforim.db', 'downloaded'))
    expect(expectServiceRestart).toHaveBeenCalledOnce()
  })

  it('goes when the user closes the message that it stopped', async () => {
    dbReady.value = true
    const download = await open()
    await push({ phase: 7, failure: 1, replacedPath: 'C:\\otzaria\\seforim.db' })
    expect(download.isReplacementOnTheWay.value).toBe(true)
    download.dismissFailure()
    expect(download.isReplacementOnTheWay.value).toBe(false)
  })

  it('stays until the page reloads with the new library', async () => {
    const download = await open()
    await push({ phase: 2, received: 99, total: 100, running: true })
    await push({ phase: 6 })
    expect(download.isLibraryOnTheWay.value).toBe(true)
  })
})
