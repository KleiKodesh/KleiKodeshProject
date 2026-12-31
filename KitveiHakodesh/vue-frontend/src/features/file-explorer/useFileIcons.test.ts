import { beforeEach, expect, it, vi } from 'vitest'
const windows = vi.hoisted(() => ({ calls: [] as string[], answer: async (_path: string): Promise<{ key: string; png: string | null }> => ({ key: 'k', png: 'AAAA' }) }))
vi.mock('@/webview-host/fileExplorerApi', () => ({ explorerIcon: (path: string, _folder: boolean, pixels: number) => { windows.calls.push(`${path}@${pixels}`); return windows.answer(path) } }))
import { clearFileIcons, iconFor } from './useFileIcons'

const settle = () => new Promise((done) => setTimeout(done))
beforeEach(() => { clearFileIcons(); windows.calls = []; windows.answer = async () => ({ key: 'k', png: 'AAAA' }) })

it("the app's icon at once, the computer's when it arrives", async () => {
  expect(iconFor('D:\\a.pdf', false, 16).kind).toBe('app')
  await settle()
  expect(iconFor('D:\\a.pdf', false, 16)).toEqual({ kind: 'windows', url: 'data:image/png;base64,AAAA' })
})
it('one question for a thousand files of a type, one more for another size', async () => {
  for (let i = 0; i < 1000; i++) iconFor(`D:\\${i}.PDF`, false, 16)
  await settle()
  iconFor('D:\\x.pdf', false, 16)
  iconFor('D:\\x.pdf', false, 32)
  await settle()
  expect(windows.calls).toEqual(['D:\\0.PDF@16', 'D:\\x.pdf@32'])
})
it("none given, or an error: the app's icon stays and it is not asked again", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  windows.answer = async (path) => { if (path.endsWith('.txt')) throw new Error('no'); return { key: '', png: null } }
  for (let i = 0; i < 2; i++) {
    expect(iconFor('D:\\a.docx', false, 16).kind).toBe('app')
    expect(iconFor('D:\\a.txt', false, 16).kind).toBe('app')
    await settle()
  }
  expect(windows.calls).toHaveLength(2)
})
it('cleared: asked again', async () => {
  iconFor('D:\\a.pdf', false, 16); await settle(); clearFileIcons()
  expect(iconFor('D:\\a.pdf', false, 16).kind).toBe('app'); await settle()
  expect(windows.calls).toHaveLength(2)
})
