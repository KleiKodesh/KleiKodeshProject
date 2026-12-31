// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive, type App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'

const h = vi.hoisted(() => ({
  tab: null as unknown as Record<string, unknown>,
  state: null as Record<string, unknown> | null,
  written: null as Record<string, unknown> | null,
  onLoad: null as (() => void) | null,
  frames: null as unknown as Map<string, unknown>,
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@/webview-host/bridge', () => ({ htmlPageIsNative: async () => true }))
vi.mock('@/stores/localFileStore', () => ({ useLocalFileStore: () => ({ restoreTab: vi.fn() }) }))
vi.mock('@/stores/tabStatePersistence', () => ({ peekTabViewState: () => h.written }))
vi.mock('@/stores/tabStore', () => ({
  useTabStore: () => ({
    tabs: [h.tab],
    getTabViewState: async () => h.state,
    setTabViewState: async (_id: string, state: Record<string, unknown>) => { h.state = h.written = state },
    updateTabWithoutHistory: (_id: string, patch: object) => Object.assign(h.tab, patch),
    updateTab: vi.fn(), renameLocation: vi.fn(),
  }),
}))
vi.mock('@/composables/usePaneNavigation', () => ({ usePaneNavigation: () => ({ activeTabId: 't1', get activeTab() { return h.tab } }) }))
vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => window }))
vi.mock('@/features/websites/websiteFrameSource', () => ({ isFromWebsiteFrame: () => false }))
vi.mock('./useOtzariaAddinBridge', () => ({ useOtzariaAddinBridge: () => ({ onIframeLoaded: vi.fn() }) }))
vi.mock('@/composables/useUiChromeVisibility', () => ({ useIframeScrollbarsHidden: () => ({ apply: vi.fn() }) }))
vi.mock('./htmlPageAnchors', () => ({ acquirePageAnchor: vi.fn(), releasePageAnchor: vi.fn() }))
vi.mock('./htmlFrames', async () => {
  const { reactive } = await import('vue')
  h.frames = reactive(new Map())
  return {
    htmlFrames: h.frames, claimHtmlFrame: vi.fn(() => ({})), setHtmlFrameOrigin: vi.fn(), releaseHtmlFrame: vi.fn(),
    htmlFrameAnchorName: () => '--frame', onHtmlFrameLoad: (_id: string, run: (() => void) | null) => { h.onLoad = run },
  }
})

import HtmlViewPage from './HtmlViewPage.vue'
import { capturePositionsForTab } from '@/webview-host/persistenceFlush'

const A = 'C:\\files\\a.txt'
const B = 'C:\\files\\b.txt'

describe('HtmlViewPage: the scroll belongs to the file', () => {
  let app: App
  let frame: HTMLIFrameElement
  let sent: { type: string; scrollTop?: number }[]
  const flush = async () => { for (let i = 0; i < 6; i++) { await Promise.resolve(); await nextTick() } }
  const scrolledTo = () => sent.filter((m) => m.type === 'htmlViewScrollTo').map((m) => m.scrollTop)
  const post = (scrollTop: number, source: Window | null = frame.contentWindow) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'htmlViewScroll', scrollTop }, source }))

  async function open(tab: Record<string, unknown>, state: Record<string, unknown> | null) {
    h.tab = reactive({ id: 't1', route: '/html-view', localFileVirtualUrl: 'http://x/page', ...tab })
    h.state = state
    h.written = null
    app = createApp(HtmlViewPage)
    app.config.globalProperties.$t = ((key: string) => key) as never
    app.mount(document.body.appendChild(document.createElement('div')))
    await flush()
    h.onLoad!()
    await flush()
  }
  beforeEach(() => {
    setActivePinia(createPinia())
    sent = []
    frame = document.body.appendChild(document.createElement('iframe'))
    vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(((message: never) => { sent.push(message) }) as never)
    h.frames.clear()
    h.frames.set('t1', { el: frame, src: 'http://x/page', loaded: true })
  })
  afterEach(() => { app.unmount(); document.body.innerHTML = '' })

  it('opens another file at its top, not at the scroll of the file before', async () => {
    await open({ localFilePath: B }, { htmlViewFile: A, htmlViewScrollTop: 900 })
    expect(scrolledTo()).toEqual([])
  })
  it('opens the same file at its saved scroll', async () => {
    await open({ localFilePath: A }, { htmlViewFile: A, htmlViewScrollTop: 900 })
    expect(scrolledTo()).toEqual([900])
  })
  it('a return opens at its own place and takes it once', async () => {
    // the kept frame still holds the page before when this page mounts
    h.frames.set('t1', { el: frame, src: 'http://x/before', loaded: true })
    await open({ localFilePath: A, openFilePlace: { htmlViewScrollTop: 700 } }, { htmlViewFile: B, htmlViewScrollTop: 50 })
    expect(scrolledTo()).toEqual([700])
    expect(h.tab.openFilePlace).toBeUndefined()
  })
  it('leaving at once saves the last scroll with its file, and only this page\'s own', async () => {
    await open({ localFilePath: A }, { searchZoom: 120 })
    post(300)
    post(5, window)
    capturePositionsForTab('t1')
    expect(h.state).toEqual({ searchZoom: 120, htmlViewFile: A, htmlViewScrollTop: 300 })
  })
})
