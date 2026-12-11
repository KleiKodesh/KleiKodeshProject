import { describe, expect, it } from 'vitest'
import type { FastDocViewApi, FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { acquireSharedOpen, releaseSharedOpen, retireSharedOpen, sharedOpenHolders } from './fastDocViewSharedOpens'

function fakeApi() {
  const opened: string[] = []
  const closed: string[] = []
  const api = {
    open: async (path: string) => { opened.push(path); return { documentId: `doc-${opened.length}` } as FastDocViewSummary },
    close: async (id: string) => { closed.push(id) },
  } as unknown as FastDocViewApi
  return { api, opened, closed }
}

describe('fastDocViewSharedOpens', () => {
  it('shares one copy per file; the last holder closes it', async () => {
    const { api, opened, closed } = fakeApi()
    const [a, b] = await Promise.all([acquireSharedOpen(api, 'C:/x.docx', '1'), acquireSharedOpen(api, 'c:\\X.docx', '2')])
    expect(opened).toHaveLength(1)
    expect(a.documentId).toBe(b.documentId)
    expect(sharedOpenHolders(api, a.documentId)).toBe(2)
    await releaseSharedOpen(api, a.documentId)
    expect(closed).toEqual([])
    await releaseSharedOpen(api, b.documentId)
    expect(closed).toEqual(['doc-1'])
  })

  it('a retired copy is not shared again and closes with its last holder', async () => {
    const { api, opened, closed } = fakeApi()
    const a = await acquireSharedOpen(api, 'C:/x.docx', '1')
    retireSharedOpen(api, a.documentId)
    const b = await acquireSharedOpen(api, 'C:/x.docx', '2')
    expect(opened).toHaveLength(2)
    expect(b.documentId).not.toBe(a.documentId)
    await releaseSharedOpen(api, a.documentId)
    expect(closed).toEqual(['doc-1'])
  })

  it('groups keep copies apart', async () => {
    const { api, opened } = fakeApi()
    await acquireSharedOpen(api, 'C:/x.docx', '1')
    await acquireSharedOpen(api, 'C:/x.docx', '2', 'notebook-edit')
    expect(opened).toHaveLength(2)
  })
})
