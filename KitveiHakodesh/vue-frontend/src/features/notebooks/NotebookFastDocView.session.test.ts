// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createPinia } from 'pinia'
import type { FastDocViewEditingSession } from '@/features/fast-doc-view/fastDocViewEditing'

/** The page is left out: what it is given to edit with is what is checked. */
const page = vi.hoisted(() => ({ session: null as FastDocViewEditingSession | null, calls: [] as [string, unknown[]][] }))
vi.mock('@/features/fast-doc-view/FastDocViewPage.vue', () => ({ default: defineComponent({ props: ['editing'], setup: (props) => { page.session = props.editing; return () => h('div') } }) }))
vi.mock('@/features/fast-doc-view/ribbon/FastDocViewRibbon.vue', () => ({ default: defineComponent({ setup: () => () => h('div') }) }))
vi.mock('./useNotebookDocument', async (original) => ({
  ...await original<object>(),
  /** Every function of it notes what it was called with. */
  useNotebookDocument: () => {
    const state: Record<string, unknown> = { summary: ref({ documentId: 'one', blockCount: 1 }), filePath: () => 'C:/a.docx', isLoading: ref(false), error: ref(null), hasUnsavedEdits: ref(false) }
    return new Proxy(state, { get: (from, name: string) => name in from || typeof name !== 'string' || name.startsWith('__v')
      ? from[name] : (from[name] = (...args: unknown[]) => { page.calls.push([name, args]); return Promise.resolve(null) }) })
  },
}))

import NotebookFastDocView from './NotebookFastDocView.vue'

let end = () => {}
afterEach(() => end())

it('the page\'s calls reach the notebook with everything they were given', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(NotebookFastDocView, { location: { folder: '', categoryPath: [], title: 'a', filePath: 'C:/a.docx' } })
  app.use(createPinia())
  app.config.globalProperties.$t = (key: string) => key
  app.config.warnHandler = () => {}
  app.mount(host)
  end = () => { app.unmount(); host.remove() }
  await vi.waitFor(() => expect(page.session).not.toBeNull())
  await nextTick()
  const { session } = page
  // a cut whose `beforeEdit` was left out here deleted what no clipboard held: the types allow it, so it is asked of each call (as many as the interface gives it)
  const given = { edit: 5, drawLocally: 4, paragraphText: 2, knownText: 1, noteTyped: 1, inputsWait: 1, selectionText: 5, selectionHtml: 5, noteText: 2, paragraphLooks: 4, headerFooterState: 1, headerFooterText: 1, find: 3, findPlaces: 2, findTexts: 3 }
  for (const [name, count] of Object.entries(given)) {
    page.calls.length = 0
    const args = Array.from({ length: count }, (_, i) => `argument ${i}`)
    void (session as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!(...args)
    expect([name, page.calls]).toEqual([name, [[name, args]]])
  }
})
