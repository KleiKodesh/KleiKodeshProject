// @vitest-environment jsdom
import { encode } from '@msgpack/msgpack'
import { beforeEach, expect, it, vi } from 'vitest'

/** The host: the memory it shares, and the fetches of the page that wait for its answers. */
let memory: ArrayBuffer
let frames: (() => void)[]
let sent: { url: string; answer: (envelope: object) => void; fail: () => void }[]
let client: typeof import('./serviceClient')
let replies: typeof import('./serviceReplyBuffer')

const press = (type: string) => window.dispatchEvent(new Event(type))
const frame = () => frames.splice(0).forEach((one) => one())
const good = (value: number) => ({ Ok: true, Result: encode({ Value: value }) })
const numberOf = (url: string) => Number(new URL(url).searchParams.get('reply'))
/** As ServiceReplyBuffer.Write. */
function write(number: number, envelope: object) {
  const bytes = encode(envelope)
  new Uint8Array(memory, 8).set(bytes)
  new Int32Array(memory, 0, 2)[1] = bytes.length
  new Int32Array(memory, 0, 2)[0] = number
}
const call = () => client.serviceCall<{ value: number }>('edit', {}, undefined, { frameOf: replies.clickedWindow() })
const settled = async (promise: Promise<unknown>) => Promise.race([promise.then(() => true, () => true), new Promise((resolve) => setTimeout(() => resolve(false), 5))])

beforeEach(async () => {
  vi.resetModules()
  memory = new ArrayBuffer(1024)
  frames = []
  sent = []
  let give: ((event: object) => void) | null = null
  Object.assign(window, {
    __webviewAction: () => {},
    chrome: { webview: { addEventListener: (_: string, listener: (event: object) => void) => { give = listener }, removeEventListener: () => {} } },
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
  })
  vi.stubGlobal('fetch', (url: string) => {
    if (url.endsWith('/reply-buffer')) { give!({ additionalData: { event: 'serviceReplyBuffer' }, getBuffer: () => memory }); return Promise.resolve(new Response('')) }
    return new Promise((resolve, reject) => sent.push({ url, answer: (envelope) => resolve(new Response(encode(envelope).slice().buffer as ArrayBuffer)), fail: () => reject(new Error('gone')) }))
  })
  client = await import('./serviceClient')
  replies = await import('./serviceReplyBuffer')
  replies.clickedWindow()      // the first edit: asks for the memory
})

it('a click: the answer is taken in its frame, and the ordinary one after it is dropped', async () => {
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), good(1))
  expect(await settled(answer)).toBe(false)
  frame()
  expect(await answer).toEqual({ value: 1 })
  sent[0]!.answer(good(2))
  expect(await answer).toEqual({ value: 1 })
})

it('not there by the frame (late, or larger than the memory and never written): the ordinary answer ends it, and the memory is not looked at again', async () => {
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  frame()
  write(numberOf(sent[0]!.url), good(1))
  expect(frames).toHaveLength(0)
  expect(await settled(answer)).toBe(false)
  sent[0]!.answer(good(2))
  expect(await answer).toEqual({ value: 2 })
})

it('no frame comes (a hidden window): the ordinary answer ends it', async () => {
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), good(1))
  sent[0]!.answer(good(1))
  expect(await answer).toEqual({ value: 1 })
})

it('a refusal is told once, by the ordinary answer', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), { Ok: false, Error: 'no' })
  frame()
  expect(await settled(answer)).toBe(false)
  sent[0]!.answer({ Ok: false, Error: 'no' })
  await expect(answer).rejects.toThrow('no')
})

it('another reply is there: not taken; and one such request is out at a time', async () => {
  press('pointerup')
  const first = call(), second = call()
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  const [one, two] = sent
  expect(two!.url).not.toContain('reply=')
  write(numberOf(one!.url) + 1, good(9))
  frame()
  two!.answer(good(2))
  expect(await second).toEqual({ value: 2 })
  expect(await settled(first)).toBe(false)
  one!.answer(good(1))
  expect(await first).toEqual({ value: 1 })
  press('pointerup')
  const third = call()
  await vi.waitFor(() => expect(sent).toHaveLength(3))
  expect(numberOf(sent[2]!.url)).toBe(numberOf(one!.url) + 1)
  sent[2]!.answer(good(3))
  await third
})

it('answered in the frame, then the ordinary way fails: the edit is not sent again', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), good(1))
  frame()
  expect(await answer).toEqual({ value: 1 })
  sent[0]!.fail()
  await new Promise((resolve) => setTimeout(resolve, 200))
  expect(sent).toHaveLength(1)
})

it('a service that takes 200 ms: the frame does not wait, and its ordinary answer is drawn when it comes', async () => {
  press('pointerup')
  const answer = call(), started = performance.now()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  frame()
  expect(performance.now() - started).toBeLessThan(150)
  setTimeout(() => sent[0]!.answer(good(4)), 200)
  expect(await answer).toEqual({ value: 4 })
  expect(sent).toHaveLength(1)
})

it('the service dies before it answers: asked again as any call, and answered', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  frame()
  sent[0]!.fail()
  await vi.waitFor(() => expect(sent).toHaveLength(2))
  sent[1]!.answer(good(5))
  expect(await answer).toEqual({ value: 5 })
})

it('two windows: the answer is read in the frame of the one clicked, and a closed one is asked for none', async () => {
  const otherFrames: (() => void)[] = []
  const other = Object.assign(new EventTarget(), { closed: false, requestAnimationFrame: (callback: () => void) => otherFrames.push(callback) })
  const { registerDetachedWindow } = await import('@/composables/detachedWindow/hostWindow')
  registerDetachedWindow(other as never)
  other.dispatchEvent(new Event('pointerup'))
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect([frames.length, otherFrames.length]).toEqual([0, 1])
  write(numberOf(sent[0]!.url), good(6))
  otherFrames[0]!()
  expect(await answer).toEqual({ value: 6 })
  sent[0]!.answer(good(6))
  other.dispatchEvent(new Event('pointerup'))
  other.closed = true
  expect(replies.clickedWindow()).toBeNull()
})

it('drawn by the page: its answer comes the ordinary way', async () => {
  press('pointerup')
  replies.shownByPage()
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]!.url).not.toContain('reply=')
  expect(frames).toHaveLength(0)
  sent[0]!.answer(good(1))
  await answer
})

it('nothing is held back any more (a task ran since the click), as after a key: no frame is asked for', async () => {
  press('pointerup')
  await new Promise((resolve) => setTimeout(resolve))
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  expect(sent[0]!.url).not.toContain('reply=')
  expect(frames).toHaveLength(0)
  sent[0]!.answer(good(1))
  await answer
})

it('bytes that are no answer: the ordinary answer ends it', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), good(1))
  new Int32Array(memory, 0, 2)[1] = 3      // (cut in the middle)
  frame()
  expect(await settled(answer)).toBe(false)
  expect(warn).toHaveBeenCalled()
  sent[0]!.answer(good(2))
  expect(await answer).toEqual({ value: 2 })
})

it('written again under its number while it is read: not taken', async () => {
  press('pointerup')
  const answer = call()
  await vi.waitFor(() => expect(sent).toHaveLength(1))
  write(numberOf(sent[0]!.url), good(1))
  const load = vi.spyOn(Atomics, 'load') as unknown as { mockReturnValueOnce(value: number): typeof load; mockRestore(): void }
  load.mockReturnValueOnce(numberOf(sent[0]!.url)).mockReturnValueOnce(0)      // (ServiceReplyBuffer.Write takes it away first)
  frame()
  load.mockRestore()
  expect(await settled(answer)).toBe(false)
  sent[0]!.answer(good(2))
  expect(await answer).toEqual({ value: 2 })
})
