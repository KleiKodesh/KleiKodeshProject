// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

const calls = vi.hoisted(() => [] as string[])
vi.mock('./serviceClient', async (original) => ({ ...await original<object>(), serviceCall: vi.fn(async (op: string, args: { openId?: string }) => { calls.push(args.openId ? `${op} ${args.openId}` : op); return {} }) }))
import { fastDocViewEdit, fastDocViewStopReplace } from './notebooksApi'

it('a Replace All stopped while it waited to be sent: the stop is told again just ahead of it, once', async () => {
  const replace = { action: 'replacePlain', block: 0, offset: 0, endBlock: 1, endOffset: 9, text: '', preserveCase: false, query: 'a', matchCase: true, wholeWord: false, isRegex: true, stopId: 'one' } as const
  await fastDocViewStopReplace('one')
  await fastDocViewEdit('d', replace)
  await fastDocViewEdit('d', replace)
  expect(calls).toEqual(['fastDocViewCancelOpen one', 'fastDocViewCancelOpen one', 'fastDocViewEdit', 'fastDocViewEdit'])
})
