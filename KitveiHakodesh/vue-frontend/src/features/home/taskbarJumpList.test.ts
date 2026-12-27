// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { nextTick } from 'vue'

/** The workspaces in the taskbar menu: what is sent to the host, and what a click there does. */
const host = vi.hoisted(() => ({
  sent: [] as { items: unknown[]; workspaces: { id: string; title: string }[] }[],
  listeners: [] as ((msg: Record<string, unknown>) => void)[],
}))
vi.mock('@/webview-host/bridge', async (original) => ({
  ...(await original<typeof import('@/webview-host/bridge')>()),
  sendTaskbarJumpList: async (_category: string, items: unknown[], workspaces: { id: string; title: string }[]) => {
    host.sent.push({ items, workspaces })
    return []
  },
}))
vi.mock('@/webview-host/seforimDb', async (original) => ({
  ...(await original<typeof import('@/webview-host/seforimDb')>()),
  onWebviewEvent: (fn: (msg: Record<string, unknown>) => void) => { host.listeners.push(fn) },
}))

import { useWorkspaceStore } from '@/stores/workspaceStore'
import { installTaskbarJumpList } from './taskbarJumpList'

vi.setConfig({ testTimeout: 30_000 })

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  host.sent.length = 0
  host.listeners.length = 0
  setActivePinia(createPinia())
  useWorkspaceStore().init()
  installTaskbarJumpList()
})

async function settle() {
  await nextTick()
  await vi.advanceTimersByTimeAsync(6000)
}

it('sends the workspaces once there is more than one, at most ten', async () => {
  const store = useWorkspaceStore()
  await settle()
  expect(host.sent.at(-1)!.workspaces).toEqual([])
  const second = await store.createWorkspace('second')
  await settle()
  expect(host.sent.at(-1)!.workspaces.map((w) => w.id)).toEqual(['default', second.id])
  expect(host.sent.at(-1)!.workspaces[1]!.title).toContain('second')
  for (let i = 0; i < 12; i++) await store.createWorkspace('w' + i)
  await settle()
  expect(host.sent.at(-1)!.workspaces).toHaveLength(10)
})

it('a click switches to the workspace; a deleted one changes nothing', async () => {
  const store = useWorkspaceStore()
  const second = await store.createWorkspace('second')
  const click = async (id: string) => {
    host.listeners.forEach((fn) => fn({ event: 'hostSwitchWorkspace', id }))
    await nextTick()
  }
  await click('gone')
  expect(store.activeId).toBe('default')
  await click(second.id)
  expect(store.activeId).toBe(second.id)
})
